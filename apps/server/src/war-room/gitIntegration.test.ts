/* oxlint-disable effecttsgo/node-builtin-import -- Real Git and SQLite integration tests use node:child_process, node:fs, node:os, node:path, node:sqlite */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeUtil from "node:util";

import { describe, expect, it } from "vite-plus/test";

import { WarRoomDB } from "./db.ts";
import {
  checkGitWorktreeMergeReadiness,
  detectProjectRepoDefaults,
  listRepoFiles,
  mergeGitWorktreeBranch,
  readGitWorktreeChangedFiles,
  readGitWorktreeDiff,
  readGitWorktreeDiffStat,
  runShellVerifyCommand,
  undoGitWorktreeMerge,
} from "./t3Driver.ts";

const execFileAsync = NodeUtil.promisify(NodeChildProcess.execFile);

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", args, { cwd, windowsHide: true });
  return stdout.trim();
}

describe("Real Git worktree, merge radar, verify gate, and DB migration integration", () => {
  it("inspects diffs, detects clean vs conflicting merges, auto-commits worktree edits, and rolls back conflicts cleanly", async () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "warroom-git-int-"));
    const repoDir = NodePath.join(root, "repo");
    const wtCleanDir = NodePath.join(root, "wt-clean");
    const wtConflictDir = NodePath.join(root, "wt-conflict");
    const wtSquashDir = NodePath.join(root, "wt-squash");
    NodeFS.mkdirSync(repoDir, { recursive: true });

    try {
      await git(repoDir, "init", "-b", "main");
      await git(repoDir, "config", "user.name", "WarRoom Test");
      await git(repoDir, "config", "user.email", "warroom-test@example.com");
      NodeFS.writeFileSync(NodePath.join(repoDir, "app.ts"), "export const v = 1;\n", "utf8");
      await git(repoDir, "add", "-A");
      await git(repoDir, "commit", "-m", "initial commit");

      // Create two parallel worktrees from main.
      await git(repoDir, "worktree", "add", "-b", "war-room/clean-feature", wtCleanDir, "main");
      await git(
        repoDir,
        "worktree",
        "add",
        "-b",
        "war-room/conflict-feature",
        wtConflictDir,
        "main",
      );
      await git(repoDir, "worktree", "add", "-b", "war-room/squash-feature", wtSquashDir, "main");

      // Clean feature modifies a brand-new file (left uncommitted to test auto-commit on merge!).
      NodeFS.writeFileSync(
        NodePath.join(wtCleanDir, "feature.ts"),
        "export const feature = true;\n",
        "utf8",
      );
      const changed = await readGitWorktreeChangedFiles(wtCleanDir, "main");
      expect(changed).toContain("feature.ts");

      // Commit a file in squash worktree to verify diff + stat + clean merge radar.
      NodeFS.writeFileSync(
        NodePath.join(wtSquashDir, "squash.ts"),
        "export const squashed = 42;\n",
        "utf8",
      );
      await git(wtSquashDir, "add", "-A");
      await git(wtSquashDir, "commit", "-m", "add squash.ts");

      const diff = await readGitWorktreeDiff(wtSquashDir, "main");
      expect(diff).toContain("export const squashed = 42;");
      const stat = await readGitWorktreeDiffStat(wtSquashDir, "main");
      expect(stat).toContain("squash.ts");

      const cleanCheck = await checkGitWorktreeMergeReadiness({
        repoPath: repoDir,
        worktreePath: wtSquashDir,
        branch: "war-room/squash-feature",
        baseRef: "main",
      });
      expect(cleanCheck.status).toBe("clean");
      expect(cleanCheck.conflictFiles).toEqual([]);

      // Conflicting feature modifies app.ts on branch AND main also modifies app.ts.
      NodeFS.writeFileSync(
        NodePath.join(wtConflictDir, "app.ts"),
        "export const v = 999;\n",
        "utf8",
      );
      await git(wtConflictDir, "add", "-A");
      await git(wtConflictDir, "commit", "-m", "branch edit app.ts");

      NodeFS.writeFileSync(NodePath.join(repoDir, "app.ts"), "export const v = 2;\n", "utf8");
      await git(repoDir, "add", "-A");
      await git(repoDir, "commit", "-m", "main edit app.ts");

      // Dry-run conflict radar detects conflict without mutating main repo.
      const conflictCheck = await checkGitWorktreeMergeReadiness({
        repoPath: repoDir,
        worktreePath: wtConflictDir,
        branch: "war-room/conflict-feature",
        baseRef: "main",
      });
      expect(conflictCheck.status).toBe("conflict");
      expect(conflictCheck.conflictFiles).toContain("app.ts");
      expect(await git(repoDir, "status", "--porcelain")).toBe("");

      // Attempting merge on conflicting branch fails safely and rolls back cleanly.
      const conflictMerge = await mergeGitWorktreeBranch({
        repoPath: repoDir,
        worktreePath: wtConflictDir,
        branch: "war-room/conflict-feature",
        baseRef: "main",
      });
      expect(conflictMerge.merged).toBe(false);
      expect(conflictMerge.conflictFiles).toContain("app.ts");
      expect(await git(repoDir, "status", "--porcelain")).toBe("");

      // Dirty main checkout refuses merge safely.
      NodeFS.writeFileSync(NodePath.join(repoDir, "untracked.tmp"), "dirty\n", "utf8");
      const dirtyRefusal = await mergeGitWorktreeBranch({
        repoPath: repoDir,
        worktreePath: wtCleanDir,
        branch: "war-room/clean-feature",
        baseRef: "main",
      });
      expect(dirtyRefusal.merged).toBe(false);
      expect(dirtyRefusal.message).toContain("uncommitted changes");
      NodeFS.unlinkSync(NodePath.join(repoDir, "untracked.tmp"));

      // Clean merge auto-commits uncommitted worktree file and merges into main!
      const mergedClean = await mergeGitWorktreeBranch({
        repoPath: repoDir,
        worktreePath: wtCleanDir,
        branch: "war-room/clean-feature",
        baseRef: "main",
        strategy: "merge",
      });
      expect(mergedClean.merged).toBe(true);
      expect(mergedClean.commitHash).toBeTruthy();
      expect(NodeFS.existsSync(NodePath.join(repoDir, "feature.ts"))).toBe(true);

      // Squash merge succeeds cleanly too.
      const mergedSquash = await mergeGitWorktreeBranch({
        repoPath: repoDir,
        worktreePath: wtSquashDir,
        branch: "war-room/squash-feature",
        baseRef: "main",
        strategy: "squash",
      });
      expect(mergedSquash.merged).toBe(true);
      expect(NodeFS.existsSync(NodePath.join(repoDir, "squash.ts"))).toBe(true);

      // Undo squash merge cleanly removes squash.ts via git revert!
      const undoSquash = await undoGitWorktreeMerge({
        repoPath: repoDir,
        commitHash: mergedSquash.commitHash!,
        baseRef: "main",
      });
      expect(undoSquash.reverted).toBe(true);
      expect(NodeFS.existsSync(NodePath.join(repoDir, "squash.ts"))).toBe(false);

      // Undo real merge commit (2 parents -> -m 1) cleanly removes feature.ts!
      const undoClean = await undoGitWorktreeMerge({
        repoPath: repoDir,
        commitHash: mergedClean.commitHash!,
        baseRef: "main",
      });
      expect(undoClean.reverted).toBe(true);
      expect(NodeFS.existsSync(NodePath.join(repoDir, "feature.ts"))).toBe(false);

      // Auto-detect repo defaults + file listing on real git repo.
      NodeFS.writeFileSync(
        NodePath.join(repoDir, "package.json"),
        JSON.stringify({
          name: "demo",
          scripts: { test: "vitest run" },
          packageManager: "pnpm@10",
        }),
        "utf8",
      );
      const defaults = await detectProjectRepoDefaults(repoDir);
      expect(defaults.defaultBranch).toBe("main");
      expect(defaults.suggestedVerifyCommand).toBe("pnpm test");

      const files = await listRepoFiles(repoDir, "app", 10);
      expect(files).toContain("app.ts");
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  });

  it("executes real shell verification commands (pass and fail)", async () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "warroom-verify-"));
    try {
      const ok = await runShellVerifyCommand(dir, "node -e \"console.log('verify-ok')\"");
      expect(ok.passed).toBe(true);
      expect(ok.exitCode).toBe(0);
      expect(ok.output).toContain("verify-ok");

      const fail = await runShellVerifyCommand(
        dir,
        "node -e \"console.error('boom-fail'); process.exit(2)\"",
      );
      expect(fail.passed).toBe(false);
      expect(fail.exitCode).not.toBe(0);
      expect(fail.output).toContain("boom-fail");
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("migrates an existing v1 WarRoom SQLite database cleanly to v3 without losing data", () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "warroom-mig-"));
    const dbPath = NodePath.join(dir, "war-room.sqlite");
    try {
      // Simulate an older v1 database created before v2/v3 columns existed.
      const raw = new NodeSqlite.DatabaseSync(dbPath);
      raw.exec(`
        CREATE TABLE rooms (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          project_id TEXT NOT NULL,
          project_path TEXT NOT NULL,
          mode TEXT NOT NULL,
          writer_handle TEXT,
          lead_handle TEXT NOT NULL,
          max_hops INTEGER NOT NULL,
          status TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE TABLE participants (
          room_id INTEGER NOT NULL,
          handle TEXT NOT NULL,
          display_name TEXT NOT NULL,
          provider_instance_id TEXT NOT NULL,
          model TEXT NOT NULL,
          role_summary TEXT NOT NULL DEFAULT '',
          worktree TEXT,
          thread_id TEXT,
          runtime_mode TEXT,
          last_seen_seq INTEGER NOT NULL DEFAULT 0,
          enabled INTEGER NOT NULL DEFAULT 1,
          state TEXT NOT NULL,
          last_error TEXT,
          ord INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (room_id, handle)
        );
        CREATE TABLE messages (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          room_id INTEGER NOT NULL,
          author_type TEXT NOT NULL,
          author_handle TEXT NOT NULL,
          round_label TEXT,
          mentions_json TEXT NOT NULL,
          body TEXT NOT NULL,
          t3_run_id TEXT,
          created_at TEXT NOT NULL
        );
        CREATE TABLE runs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          room_id INTEGER NOT NULL,
          trigger_seq INTEGER NOT NULL,
          participant_handle TEXT NOT NULL,
          phase TEXT NOT NULL,
          status TEXT NOT NULL,
          hop_index INTEGER NOT NULL,
          started_at TEXT NOT NULL,
          ended_at TEXT,
          error_text TEXT
        );
        CREATE TABLE tasks (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          room_id INTEGER NOT NULL,
          title TEXT NOT NULL,
          description TEXT NOT NULL,
          owner_handle TEXT NOT NULL,
          reviewer_handle TEXT,
          base_ref TEXT,
          branch TEXT,
          worktree_path TEXT,
          thread_id TEXT,
          status TEXT NOT NULL,
          summary TEXT,
          review_verdict TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE room_events (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          room_id INTEGER NOT NULL,
          kind TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        INSERT INTO rooms (name, project_id, project_path, mode, lead_handle, max_hops, status, created_at)
        VALUES ('legacy-room', 'p1', '/tmp/p1', 'discuss', 'claude', 3, 'idle', '2026-01-01T00:00:00.000Z');
        INSERT INTO tasks (room_id, title, description, owner_handle, status, created_at, updated_at)
        VALUES (1, 'old task', 'legacy desc', 'claude', 'open', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
        PRAGMA user_version = 1;
      `);
      raw.close();

      const upgraded = new WarRoomDB(dbPath);
      try {
        const rooms = upgraded.listRooms();
        expect(rooms).toHaveLength(1);
        expect(rooms[0]!.name).toBe("legacy-room");
        expect(rooms[0]!.verifyCommand).toBeNull();
        expect(rooms[0]!.archived).toBe(false);

        const tasks = upgraded.listTasks(1);
        expect(tasks).toHaveLength(1);
        expect(tasks[0]!.ownedPaths).toEqual([]);
        expect(tasks[0]!.outOfLaneFiles).toEqual([]);
        expect(tasks[0]!.reviewRound).toBe(0);

        const adr = upgraded.createDecision({
          roomId: 1,
          title: "Migrated ADR",
          body: "Decisions table works after v1->v3 upgrade.",
        });
        expect(adr.id).toBe(1);
      } finally {
        upgraded.close();
      }
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });
});
