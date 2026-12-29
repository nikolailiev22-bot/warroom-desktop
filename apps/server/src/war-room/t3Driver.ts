/* oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, t3code/no-global-process-runtime -- Isolated WarRoom driver uses Promise-based Node git/shell helpers */
/** In-process WarRoomDriver backed directly by T3 Code's Effect orchestration services. */

import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import {
  CommandId,
  MessageId,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
  type RunId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  liveQuestionRequestIds,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";

import type * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import type * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import type {
  DriverMergeReadiness,
  DriverMergeResult,
  DriverOpenPrResult,
  DriverProgressUpdate,
  DriverThreadSnapshot,
  DriverTurnResult,
  DriverUndoMergeResult,
  DriverVerifyResult,
  RepoDefaults,
  SendAndWaitInput,
  StartSessionInput,
  WarRoomDriver,
} from "./types.ts";

const execFileAsync = NodeUtil.promisify(NodeChildProcess.execFile);
const WAIT_SLICE_MS = 5_000;
const PROGRESS_SLICE_MS = 1_500;

export interface T3WarRoomServices {
  readonly launch: ThreadLaunchService.ThreadLaunchService["Service"];
  readonly threads: ThreadManagementService.ThreadManagementService["Service"];
}

function extractReplyAndError(
  projection: OrchestrationV2ThreadProjection,
  runId: RunId | null,
): { replyText: string; errorText: string | null } {
  const items = projection.turnItems;
  let replyText = "";
  let errorText: string | null = null;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!;
    if (runId && item.runId !== runId) continue;
    if (!replyText && item.type === "assistant_message" && item.status !== "cancelled") {
      replyText = item.text ?? "";
    }
    if (!errorText && item.type === "error") {
      errorText = item.failure.message ?? "Provider run failed";
    }
    if (replyText && errorText) break;
  }
  return { replyText, errorText };
}

function extractProgress(
  projection: OrchestrationV2ThreadProjection,
  runId: RunId | null,
): DriverProgressUpdate {
  const items = projection.turnItems;
  let text = "";
  let activeTool: string | null = null;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!;
    if (runId && item.runId !== runId) continue;
    if (!text && item.type === "assistant_message" && item.status !== "cancelled") {
      text = item.text ?? "";
    }
    if (!activeTool) {
      if (item.type === "command_execution" && item.status !== "completed") {
        const label = (item.description || item.input || "").replace(/\s+/g, " ").trim();
        activeTool = label ? `Running: ${label.slice(0, 48)}` : "Running command";
      } else if (item.type === "file_change" && item.status !== "completed") {
        const base = NodePath.basename(String(item.fileName ?? ""));
        activeTool = base ? `Editing ${base}` : "Editing files";
      } else if (item.type === "file_search" && item.status !== "completed") {
        activeTool = item.pattern ? `Searching: ${item.pattern.slice(0, 36)}` : "Searching files";
      } else if (item.type === "web_search" && item.status !== "completed") {
        const q = item.patterns?.[0];
        activeTool = q ? `Web: ${q.slice(0, 36)}` : "Searching web";
      } else if (item.type === "reasoning" && item.status !== "completed") {
        activeTool = "Reasoning...";
      }
    }
    if (text && activeTool) break;
  }
  return { text, activeTool };
}

const REPO_DEFAULTS_TTL_MS = 30_000;
const repoDefaultsCache = new Map<
  string,
  { readonly expiresAt: number; readonly value: RepoDefaults }
>();

export function invalidateProjectRepoDefaultsCache(projectPath: string): void {
  repoDefaultsCache.delete(projectPath);
}

export async function detectProjectRepoDefaults(projectPath: string): Promise<RepoDefaults> {
  const cached = repoDefaultsCache.get(projectPath);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  let isGitRepo = false;
  let hasCommits = false;
  let defaultBranch = "main";
  try {
    const { stdout: inside } = await execFileAsync("git", ["rev-parse", "--is-inside-work-tree"], {
      cwd: projectPath,
      windowsHide: true,
    });
    isGitRepo = inside.trim() === "true";
  } catch {
    isGitRepo = false;
  }

  if (isGitRepo) {
    try {
      await execFileAsync("git", ["rev-parse", "--verify", "HEAD"], {
        cwd: projectPath,
        windowsHide: true,
      });
      hasCommits = true;
    } catch {
      hasCommits = false;
    }

    try {
      const { stdout } = await execFileAsync(
        "git",
        ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"],
        { cwd: projectPath, windowsHide: true },
      );
      const cleaned = stdout.trim().replace(/^origin\//, "");
      if (cleaned) defaultBranch = cleaned;
    } catch {
      try {
        const { stdout } = await execFileAsync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
          cwd: projectPath,
          windowsHide: true,
        });
        const head = stdout.trim();
        if (head && head !== "HEAD") defaultBranch = head;
      } catch {
        // Keep defaultBranch = "main" for unborn repos.
      }
    }
  }

  let suggestedVerifyCommand: string | null = null;
  try {
    const pkgPath = NodePath.join(projectPath, "package.json");
    if (NodeFS.existsSync(pkgPath)) {
      const pkg = JSON.parse(NodeFS.readFileSync(pkgPath, "utf8")) as {
        scripts?: Record<string, string>;
        packageManager?: string;
      };
      const hasTest =
        typeof pkg.scripts?.test === "string" && !pkg.scripts.test.includes("no test specified");
      const hasCheck = typeof pkg.scripts?.typecheck === "string";
      const pm = pkg.packageManager?.startsWith("pnpm")
        ? "pnpm"
        : pkg.packageManager?.startsWith("bun") ||
            NodeFS.existsSync(NodePath.join(projectPath, "bun.lock")) ||
            NodeFS.existsSync(NodePath.join(projectPath, "bun.lockb"))
          ? "bun"
          : NodeFS.existsSync(NodePath.join(projectPath, "pnpm-lock.yaml"))
            ? "pnpm"
            : NodeFS.existsSync(NodePath.join(projectPath, "yarn.lock"))
              ? "yarn"
              : "npm";
      if (hasTest) suggestedVerifyCommand = pm === "npm" ? "npm test" : `${pm} test`;
      else if (hasCheck) suggestedVerifyCommand = `${pm} run typecheck`;
    } else if (
      NodeFS.existsSync(NodePath.join(projectPath, "pyproject.toml")) ||
      NodeFS.existsSync(NodePath.join(projectPath, "pytest.ini"))
    ) {
      suggestedVerifyCommand = "pytest";
    } else if (NodeFS.existsSync(NodePath.join(projectPath, "Cargo.toml"))) {
      suggestedVerifyCommand = "cargo test";
    } else if (NodeFS.existsSync(NodePath.join(projectPath, "go.mod"))) {
      suggestedVerifyCommand = "go test ./...";
    }
  } catch {
    // Ignore malformed manifests.
  }

  const value: RepoDefaults = { defaultBranch, suggestedVerifyCommand, isGitRepo, hasCommits };
  repoDefaultsCache.set(projectPath, { expiresAt: Date.now() + REPO_DEFAULTS_TTL_MS, value });
  return value;
}

export async function initializeGitRepo(projectPath: string): Promise<RepoDefaults> {
  const gitOpts = { cwd: projectPath, maxBuffer: 2 * 1024 * 1024, windowsHide: true };
  invalidateProjectRepoDefaultsCache(projectPath);
  const before = await detectProjectRepoDefaults(projectPath);
  if (!before.isGitRepo) {
    try {
      await execFileAsync("git", ["init", "-b", "main"], gitOpts);
    } catch {
      await execFileAsync("git", ["init"], gitOpts);
      await execFileAsync("git", ["checkout", "-b", "main"], gitOpts).catch(() => undefined);
    }
  }
  if (!before.hasCommits) {
    const entries = NodeFS.readdirSync(projectPath).filter((n) => n !== ".git");
    if (entries.length === 0) {
      NodeFS.writeFileSync(
        NodePath.join(projectPath, ".gitignore"),
        "node_modules/\n.DS_Store\ndist/\n",
        "utf8",
      );
    }
    await execFileAsync("git", ["add", "-A"], gitOpts);
    const hasName = await execFileAsync("git", ["config", "user.name"], gitOpts)
      .then((r) => r.stdout.trim().length > 0)
      .catch(() => false);
    const hasEmail = await execFileAsync("git", ["config", "user.email"], gitOpts)
      .then((r) => r.stdout.trim().length > 0)
      .catch(() => false);
    const commitArgs = [
      "-c",
      "commit.gpgsign=false",
      ...(hasName ? [] : ["-c", "user.name=WarRoom"]),
      ...(hasEmail ? [] : ["-c", "user.email=warroom@local"]),
      "commit",
      "--no-verify",
      "-m",
      "Initial commit (WarRoom)",
    ];
    await execFileAsync("git", commitArgs, gitOpts);
  }
  invalidateProjectRepoDefaultsCache(projectPath);
  return detectProjectRepoDefaults(projectPath);
}

export async function listRepoFiles(
  projectPath: string,
  query = "",
  limit = 30,
): Promise<string[]> {
  const q = query.trim().toLowerCase();
  let allFiles: string[] = [];
  try {
    const { stdout } = await execFileAsync("git", ["ls-files"], {
      cwd: projectPath,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    });
    allFiles = stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
  } catch {
    const ignored = new Set([
      "node_modules",
      ".git",
      "dist",
      "build",
      "target",
      ".venv",
      "__pycache__",
    ]);
    const walk = (dir: string, rel: string, depth: number) => {
      if (depth > 4 || allFiles.length >= 600) return;
      let entries: NodeFS.Dirent[];
      try {
        entries = NodeFS.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (ignored.has(entry.name)) continue;
        const nextRel = rel ? `${rel}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          walk(NodePath.join(dir, entry.name), nextRel, depth + 1);
        } else if (entry.isFile()) {
          allFiles.push(nextRel);
        }
      }
    };
    walk(projectPath, "", 0);
  }

  if (!q) return allFiles.slice(0, limit);
  const matches = allFiles.filter((f) => f.toLowerCase().includes(q));
  matches.sort((a, b) => {
    const aBase = NodePath.basename(a).toLowerCase().startsWith(q) ? 0 : 1;
    const bBase = NodePath.basename(b).toLowerCase().startsWith(q) ? 0 : 1;
    if (aBase !== bBase) return aBase - bBase;
    return a.length - b.length;
  });
  return matches.slice(0, limit);
}

export async function undoGitWorktreeMerge(input: {
  readonly repoPath: string;
  readonly commitHash: string;
  readonly baseRef?: string | null;
}): Promise<DriverUndoMergeResult> {
  const gitOpts = { cwd: input.repoPath, maxBuffer: 2 * 1024 * 1024, windowsHide: true };
  const { stdout: status } = await execFileAsync("git", ["status", "--porcelain"], gitOpts);
  if (status.trim()) {
    return {
      reverted: false,
      commitHash: null,
      message: "Main working tree has uncommitted changes. Commit or stash before undoing merge.",
    };
  }
  if (input.baseRef) {
    const { stdout: cur } = await execFileAsync(
      "git",
      ["rev-parse", "--abbrev-ref", "HEAD"],
      gitOpts,
    );
    if (cur.trim() !== input.baseRef) {
      await execFileAsync("git", ["checkout", input.baseRef], gitOpts);
    }
  }
  // Detect whether the target commit is a merge commit (2+ parents) or a single-parent squash commit.
  const { stdout: parentsLine } = await execFileAsync(
    "git",
    ["rev-list", "--parents", "-n", "1", input.commitHash],
    gitOpts,
  );
  const isMergeCommit = parentsLine.trim().split(/\s+/).length >= 3;
  const revertArgs = isMergeCommit
    ? ["revert", "--no-edit", "-m", "1", input.commitHash]
    : ["revert", "--no-edit", input.commitHash];
  try {
    await execFileAsync("git", revertArgs, gitOpts);
    const { stdout: sha } = await execFileAsync("git", ["rev-parse", "--short", "HEAD"], gitOpts);
    return {
      reverted: true,
      commitHash: sha.trim() || null,
      message: `Reverted merge commit ${input.commitHash} cleanly (revert commit ${sha.trim()}).`,
    };
  } catch (err) {
    await execFileAsync("git", ["revert", "--abort"], gitOpts).catch(() => undefined);
    const detail = err instanceof Error ? err.message : String(err);
    return {
      reverted: false,
      commitHash: null,
      message: `Undo merge aborted due to conflict: ${detail}`,
    };
  }
}

function parseGitHubRemoteHttps(remoteUrl: string): string | null {
  const trimmed = remoteUrl.trim().replace(/\.git$/i, "");
  const ssh = /^git@github\.com:([^/]+\/[^/]+)$/i.exec(trimmed);
  if (ssh?.[1]) return `https://github.com/${ssh[1]}`;
  const https = /^https?:\/\/github\.com\/([^/]+\/[^/]+)$/i.exec(trimmed);
  if (https?.[1]) return `https://github.com/${https[1]}`;
  return null;
}

export async function openGitWorktreePr(input: {
  readonly repoPath: string;
  readonly worktreePath?: string | null;
  readonly branch: string;
  readonly baseRef?: string | null;
  readonly title: string;
  readonly body: string;
}): Promise<DriverOpenPrResult> {
  const gitOpts = (cwd: string) => ({ cwd, maxBuffer: 2 * 1024 * 1024, windowsHide: true });
  const base = input.baseRef?.trim() || "main";

  // 1. Auto-commit uncommitted worktree changes so the pushed branch includes all edits.
  if (input.worktreePath) {
    const { stdout: wtStatus } = await execFileAsync(
      "git",
      ["status", "--porcelain"],
      gitOpts(input.worktreePath),
    ).catch(() => ({ stdout: "" }));
    if (wtStatus.trim()) {
      await execFileAsync("git", ["add", "-A"], gitOpts(input.worktreePath));
      await execFileAsync("git", ["commit", "-m", input.title], gitOpts(input.worktreePath));
    }
  }

  // 2. Push branch to origin.
  let pushed = false;
  try {
    await execFileAsync(
      "git",
      ["push", "-u", "origin", input.branch],
      gitOpts(input.worktreePath ?? input.repoPath),
    );
    pushed = true;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      created: false,
      pushed: false,
      url: null,
      message: `Could not push branch ${input.branch} to origin: ${detail}`,
    };
  }

  // 3. Create PR via gh CLI if available; otherwise return pre-filled GitHub compare URL.
  try {
    const { stdout } = await execFileAsync(
      "gh",
      [
        "pr",
        "create",
        "--base",
        base,
        "--head",
        input.branch,
        "--title",
        input.title,
        "--body",
        input.body,
      ],
      gitOpts(input.repoPath),
    );
    const url =
      stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => /^https?:\/\//i.test(l)) ?? null;
    return {
      created: true,
      pushed,
      url,
      message: url ? `Opened Pull Request: ${url}` : `Opened Pull Request for ${input.branch}`,
    };
  } catch {
    const { stdout: remoteOut } = await execFileAsync(
      "git",
      ["remote", "get-url", "origin"],
      gitOpts(input.repoPath),
    ).catch(() => ({ stdout: "" }));
    const repoHttps = parseGitHubRemoteHttps(remoteOut);
    const compareUrl = repoHttps
      ? `${repoHttps}/compare/${encodeURIComponent(base)}...${encodeURIComponent(input.branch)}?expand=1&title=${encodeURIComponent(input.title)}`
      : null;
    return {
      created: false,
      pushed,
      url: compareUrl,
      message: compareUrl
        ? `Branch ${input.branch} pushed. Open PR in browser: ${compareUrl}`
        : `Branch ${input.branch} pushed to origin.`,
    };
  }
}

export async function readGitWorktreeChangedFiles(
  cwd: string,
  baseRef?: string | null,
): Promise<string[]> {
  const files = new Set<string>();
  const runList = async (args: string[]) => {
    try {
      const { stdout } = await execFileAsync("git", args, {
        cwd,
        maxBuffer: 512 * 1024,
        windowsHide: true,
      });
      for (const line of stdout.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (trimmed) files.add(trimmed);
      }
    } catch {
      // Ignore if ref does not exist or folder is not git.
    }
  };
  if (baseRef) await runList(["diff", "--name-only", `${baseRef}...HEAD`]);
  await runList(["diff", "--name-only", "HEAD"]);
  await runList(["ls-files", "--others", "--exclude-standard"]);
  return [...files];
}

export async function checkGitWorktreeMergeReadiness(input: {
  readonly repoPath: string;
  readonly worktreePath?: string | null;
  readonly branch: string;
  readonly baseRef?: string | null;
}): Promise<DriverMergeReadiness> {
  const gitOpts = (cwd: string) => ({ cwd, maxBuffer: 1024 * 1024, windowsHide: true });
  const base = input.baseRef?.trim() || "HEAD";

  // Check if worktree has uncommitted edits (still checkable against committed branch, warn user).
  let uncommittedNote = "";
  if (input.worktreePath) {
    const { stdout: wtStatus } = await execFileAsync(
      "git",
      ["status", "--porcelain"],
      gitOpts(input.worktreePath),
    ).catch(() => ({ stdout: "" }));
    if (wtStatus.trim()) {
      uncommittedNote = " (uncommitted worktree edits will be auto-committed on merge)";
    }
  }

  try {
    await execFileAsync(
      "git",
      ["merge-tree", "--write-tree", "--name-only", base, input.branch],
      gitOpts(input.repoPath),
    );
    return {
      status: "clean",
      conflictFiles: [],
      message: `Clean merge into ${base}${uncommittedNote}`,
    };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    const out = `${e.stdout ?? ""}\n${e.stderr ?? ""}`;
    if (out.includes("CONFLICT")) {
      const conflicts = new Set<string>();
      for (const line of out.split(/\r?\n/)) {
        const m = /CONFLICT\s*\([^)]+\):\s*Merge conflict in\s+(.+)$/i.exec(line);
        if (m?.[1]) conflicts.add(m[1].trim());
      }
      const conflictFiles = [...conflicts];
      return {
        status: "conflict",
        conflictFiles,
        message:
          conflictFiles.length > 0
            ? `Merge conflict in ${conflictFiles.length} file(s) against ${base}`
            : `Merge conflict detected against ${base}`,
      };
    }
    return {
      status: "unknown",
      conflictFiles: [],
      message: (e.stderr || e.message || "Unable to dry-run merge").trim().slice(0, 180),
    };
  }
}

export async function readGitWorktreeDiffStat(
  cwd: string,
  baseRef?: string | null,
): Promise<string> {
  const args = baseRef ? ["diff", "--stat", `${baseRef}...HEAD`] : ["diff", "--stat", "HEAD"];
  try {
    const { stdout } = await execFileAsync("git", args, {
      cwd,
      maxBuffer: 512 * 1024,
      windowsHide: true,
    });
    if (stdout.trim()) return stdout.trim();
  } catch {
    // Fallback below
  }
  try {
    const { stdout } = await execFileAsync("git", ["diff", "--stat"], {
      cwd,
      maxBuffer: 512 * 1024,
      windowsHide: true,
    });
    return stdout.trim();
  } catch {
    return "";
  }
}

export async function runShellVerifyCommand(
  cwd: string,
  command: string,
  timeoutMs = 120_000,
): Promise<DriverVerifyResult> {
  const started = Date.now();
  const isWin = process.platform === "win32";
  const file = isWin ? "powershell.exe" : "/bin/sh";
  const args = isWin ? ["-NoProfile", "-NonInteractive", "-Command", command] : ["-c", command];
  try {
    const { stdout, stderr } = await execFileAsync(file, args, {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    });
    const combined = [stdout, stderr]
      .filter((s) => s.trim())
      .join("\n")
      .slice(0, 16_000);
    return {
      passed: true,
      exitCode: 0,
      output: combined || "(passed with no output)",
      durationMs: Date.now() - started,
    };
  } catch (err) {
    const e = err as { code?: number | string; stdout?: string; stderr?: string; message?: string };
    const exitCode = typeof e.code === "number" ? e.code : 1;
    const combined = [e.stdout ?? "", e.stderr ?? "", e.message ?? ""]
      .filter((s) => s.trim())
      .join("\n")
      .slice(0, 16_000);
    return {
      passed: false,
      exitCode,
      output: combined || "Verification command failed",
      durationMs: Date.now() - started,
    };
  }
}

export async function mergeGitWorktreeBranch(input: {
  readonly repoPath: string;
  readonly worktreePath?: string | null;
  readonly branch: string;
  readonly baseRef?: string | null;
  readonly strategy?: "merge" | "squash";
  readonly commitMessage?: string;
}): Promise<DriverMergeResult> {
  const strategy = input.strategy ?? "merge";
  const gitOpts = (cwd: string) => ({ cwd, maxBuffer: 2 * 1024 * 1024, windowsHide: true });

  // 1. If the worktree has uncommitted changes, commit them to its branch first.
  if (input.worktreePath) {
    const { stdout: wtStatus } = await execFileAsync(
      "git",
      ["status", "--porcelain"],
      gitOpts(input.worktreePath),
    ).catch(() => ({ stdout: "" }));
    if (wtStatus.trim()) {
      await execFileAsync("git", ["add", "-A"], gitOpts(input.worktreePath));
      await execFileAsync(
        "git",
        ["commit", "-m", input.commitMessage ?? `WarRoom task commit on ${input.branch}`],
        gitOpts(input.worktreePath),
      );
    }
  }

  // 2. Ensure main repo working tree is clean before merging.
  const { stdout: repoStatus } = await execFileAsync(
    "git",
    ["status", "--porcelain"],
    gitOpts(input.repoPath),
  );
  if (repoStatus.trim()) {
    return {
      merged: false,
      strategy,
      commitHash: null,
      message:
        "Main repository working tree has uncommitted changes. Commit or stash them before merging.",
    };
  }

  // 3. Ensure target baseRef is checked out if specified.
  if (input.baseRef) {
    const { stdout: currentBranch } = await execFileAsync(
      "git",
      ["rev-parse", "--abbrev-ref", "HEAD"],
      gitOpts(input.repoPath),
    );
    if (currentBranch.trim() !== input.baseRef) {
      await execFileAsync("git", ["checkout", input.baseRef], gitOpts(input.repoPath));
    }
  }

  // 4. Perform merge (or squash + commit) with clean conflict rollback.
  try {
    if (strategy === "squash") {
      await execFileAsync("git", ["merge", "--squash", input.branch], gitOpts(input.repoPath));
      await execFileAsync(
        "git",
        ["commit", "-m", input.commitMessage ?? `Merge ${input.branch} (WarRoom)`],
        gitOpts(input.repoPath),
      );
    } else {
      await execFileAsync(
        "git",
        [
          "merge",
          "--no-ff",
          "-m",
          input.commitMessage ?? `Merge ${input.branch} (WarRoom)`,
          input.branch,
        ],
        gitOpts(input.repoPath),
      );
    }
    const { stdout: sha } = await execFileAsync(
      "git",
      ["rev-parse", "--short", "HEAD"],
      gitOpts(input.repoPath),
    );
    return {
      merged: true,
      strategy,
      commitHash: sha.trim() || null,
      message: `Merged ${input.branch} into ${input.baseRef ?? "HEAD"} (${sha.trim()}).`,
    };
  } catch (err) {
    const { stdout: conflictOut } = await execFileAsync(
      "git",
      ["diff", "--name-only", "--diff-filter=U"],
      gitOpts(input.repoPath),
    ).catch(() => ({ stdout: "" }));
    const conflictFiles = conflictOut
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    await execFileAsync("git", ["merge", "--abort"], gitOpts(input.repoPath)).catch(async () => {
      if (strategy === "squash") {
        await execFileAsync("git", ["reset", "--hard", "HEAD"], gitOpts(input.repoPath)).catch(
          () => undefined,
        );
      }
    });
    const detail = err instanceof Error ? err.message : String(err);
    return {
      merged: false,
      strategy,
      commitHash: null,
      conflictFiles,
      message:
        conflictFiles.length > 0
          ? `Merge conflict in ${conflictFiles.length} file(s); aborted cleanly.`
          : `Merge failed: ${detail}`,
    };
  }
}

export async function readLocalGitWorkingDiff(repoPath: string): Promise<{
  readonly status: string;
  readonly stat: string;
  readonly diff: string;
}> {
  const opts = { cwd: repoPath, maxBuffer: 4 * 1024 * 1024, windowsHide: true };
  const status = await execFileAsync("git", ["status", "--short"], opts)
    .then((r) => r.stdout.trim())
    .catch(() => "");
  const stagedStat = await execFileAsync("git", ["diff", "--cached", "--stat"], opts)
    .then((r) => r.stdout.trim())
    .catch(() => "");
  const unstagedStat = await execFileAsync("git", ["diff", "--stat"], opts)
    .then((r) => r.stdout.trim())
    .catch(() => "");
  const stagedDiff = await execFileAsync("git", ["diff", "--cached"], opts)
    .then((r) => r.stdout)
    .catch(() => "");
  const unstagedDiff = await execFileAsync("git", ["diff"], opts)
    .then((r) => r.stdout)
    .catch(() => "");
  const stat = [stagedStat, unstagedStat].filter(Boolean).join("\n");
  const diff = [stagedDiff, unstagedDiff]
    .filter((s) => s.trim())
    .join("\n")
    .slice(0, 32_000);
  return { status, stat, diff };
}

export function writeProjectMemoryMarkdown(projectPath: string, markdown: string): string {
  const dir = NodePath.join(projectPath, ".warroom");
  NodeFS.mkdirSync(dir, { recursive: true });
  const target = NodePath.join(dir, "memory.md");
  NodeFS.writeFileSync(target, markdown, "utf8");
  return target;
}

export async function readGitWorktreeDiff(cwd: string, baseRef?: string | null): Promise<string> {
  const parts: string[] = [];
  if (baseRef) {
    try {
      const { stdout } = await execFileAsync("git", ["diff", `${baseRef}...HEAD`], {
        cwd,
        maxBuffer: 2 * 1024 * 1024,
        windowsHide: true,
      });
      if (stdout.trim()) parts.push(stdout);
    } catch {
      // Base ref may not exist as a commit in a non-git or fresh folder.
    }
  }
  try {
    const { stdout } = await execFileAsync("git", ["diff", "HEAD"], {
      cwd,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true,
    });
    if (stdout.trim()) parts.push(stdout);
  } catch {
    try {
      const { stdout } = await execFileAsync("git", ["diff"], {
        cwd,
        maxBuffer: 2 * 1024 * 1024,
        windowsHide: true,
      });
      if (stdout.trim()) parts.push(stdout);
    } catch {
      // Ignore if folder is not a git repo.
    }
  }
  return parts.join("\n");
}

export class T3WarRoomDriver implements WarRoomDriver {
  private readonly services: T3WarRoomServices;

  constructor(services: T3WarRoomServices) {
    this.services = services;
  }

  private async waitForRunCompletion(input: {
    readonly projectId: ProjectId;
    readonly threadId: ThreadId;
    readonly runId: RunId | null;
    readonly timeoutMs: number;
    readonly signal?: AbortSignal | undefined;
    readonly onProgress?: ((update: DriverProgressUpdate) => void) | undefined;
  }): Promise<DriverTurnResult> {
    const deadline = Date.now() + input.timeoutMs;
    const baseSliceMs = input.onProgress ? PROGRESS_SLICE_MS : WAIT_SLICE_MS;
    let lastProgressKey = "";

    const emitProgress = (proj: OrchestrationV2ThreadProjection) => {
      if (!input.onProgress) return;
      const update = extractProgress(proj, input.runId);
      const key = `${update.activeTool ?? ""}\0${update.text.length}\0${update.text.slice(-80)}`;
      if (key !== lastProgressKey) {
        lastProgressKey = key;
        input.onProgress(update);
      }
    };

    try {
      while (true) {
        if (input.signal?.aborted) {
          await this.stopSession(input.projectId, input.threadId).catch(() => undefined);
          return {
            threadId: input.threadId,
            status: "cancelled",
            replyText: "",
            errorText: "cancelled",
            runtimeMode: null,
            runId: input.runId,
          };
        }
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          return {
            threadId: input.threadId,
            status: "timed_out",
            replyText: "",
            errorText: `Turn exceeded timeout of ${Math.round(input.timeoutMs / 1000)}s`,
            runtimeMode: null,
            runId: input.runId,
          };
        }

        const sliceMs = Math.min(baseSliceMs, remaining);
        const waitPromise = Effect.runPromise(
          this.services.threads.waitForThread({
            projectId: input.projectId,
            threadId: input.threadId,
            ...(input.runId ? { runId: input.runId } : {}),
            timeoutMs: sliceMs,
          }),
        );

        let onAbort: (() => void) | undefined;
        const waitOutcome = input.signal
          ? await new Promise<
              | { readonly aborted: true }
              | {
                  readonly aborted: false;
                  readonly result: Awaited<typeof waitPromise>;
                }
            >((resolve, reject) => {
              if (input.signal!.aborted) {
                resolve({ aborted: true });
                return;
              }
              onAbort = () => resolve({ aborted: true });
              input.signal!.addEventListener("abort", onAbort, { once: true });
              waitPromise.then(
                (result) => resolve({ aborted: false, result }),
                (err) => reject(err),
              );
            }).finally(() => {
              if (onAbort) input.signal?.removeEventListener("abort", onAbort);
            })
          : { aborted: false as const, result: await waitPromise };

        if (waitOutcome.aborted) {
          await this.stopSession(input.projectId, input.threadId).catch(() => undefined);
          return {
            threadId: input.threadId,
            status: "cancelled",
            replyText: "",
            errorText: "cancelled",
            runtimeMode: null,
            runId: input.runId,
          };
        }

        const waitRes = waitOutcome.result;

        if (waitRes.pendingQuestionRequestIds && waitRes.pendingQuestionRequestIds.length > 0) {
          const proj = await Effect.runPromise(
            this.services.threads.getThreadProjection(input.threadId),
          );
          return {
            threadId: input.threadId,
            status: "waiting_user",
            replyText: "",
            errorText: `Waiting for ${waitRes.pendingQuestionRequestIds.length} answer(s) in WarRoom.`,
            runtimeMode: proj.thread.runtimeMode,
            runId: waitRes.run?.id ?? input.runId,
            worktreePath: proj.thread.worktreePath,
          };
        }

        if (!waitRes.timedOut) {
          const proj = await Effect.runPromise(
            this.services.threads.getThreadProjection(input.threadId),
          );
          const finalRun = waitRes.resultRun ?? waitRes.run;
          const effectiveRunId = finalRun?.id ?? input.runId;
          const { replyText, errorText } = extractReplyAndError(proj, effectiveRunId);
          const runStatus = finalRun?.status ?? "completed";
          if (runStatus === "completed") {
            return {
              threadId: input.threadId,
              status: "completed",
              replyText,
              errorText: null,
              runtimeMode: proj.thread.runtimeMode,
              runId: effectiveRunId,
              worktreePath: proj.thread.worktreePath,
            };
          }
          return {
            threadId: input.threadId,
            status:
              runStatus === "cancelled" || runStatus === "interrupted" ? "cancelled" : "failed",
            replyText,
            errorText: errorText ?? `Run finished with status ${runStatus}`,
            runtimeMode: proj.thread.runtimeMode,
            runId: effectiveRunId,
            worktreePath: proj.thread.worktreePath,
          };
        }

        // Between slices: emit live streaming progress & check pending questions.
        const proj = await Effect.runPromise(
          this.services.threads.getThreadProjection(input.threadId),
        );
        emitProgress(proj);
        const pending = liveQuestionRequestIds(proj);
        if (pending.length > 0) {
          return {
            threadId: input.threadId,
            status: "waiting_user",
            replyText: "",
            errorText: `Waiting for ${pending.length} answer(s) in WarRoom.`,
            runtimeMode: proj.thread.runtimeMode,
            runId: input.runId,
            worktreePath: proj.thread.worktreePath,
          };
        }
      }
    } finally {
      input.onProgress?.({ text: "", activeTool: null });
    }
  }

  async startSession(input: StartSessionInput): Promise<DriverTurnResult> {
    const projectId = ProjectId.make(input.projectId);
    const commandId = CommandId.make(`war-room-launch-${NodeCrypto.randomUUID()}`);
    const messageId = MessageId.make(`war-room-msg-${NodeCrypto.randomUUID()}`);
    const workspaceStrategy = input.worktreeBaseRef
      ? ({
          type: "worktree",
          baseRef: input.worktreeBaseRef,
          ...(input.worktreeBranch ? { branch: input.worktreeBranch } : {}),
        } as const)
      : ({ type: "root" } as const);

    const launched = await Effect.runPromise(
      this.services.launch.launch({
        commandId,
        projectId,
        title: input.title,
        titleRenamed: true,
        modelSelection: {
          instanceId: ProviderInstanceId.make(input.providerInstanceId),
          model: TrimmedNonEmptyString.make(input.model),
        },
        runtimeMode: input.runtimeMode,
        interactionMode: input.interactionMode ?? "default",
        workspaceStrategy,
        initialMessage: {
          messageId,
          text: input.initialPrompt,
          attachments: [],
        },
        createdBy: "user",
        creationSource: "server",
      }),
    );

    input.onThreadStarted?.({
      threadId: launched.threadId,
      worktreePath: launched.projection.thread.worktreePath,
    });

    const latestRun = launched.projection.runs.at(-1) ?? null;
    const turnResult = await this.waitForRunCompletion({
      projectId,
      threadId: launched.threadId,
      runId: latestRun?.id ?? null,
      timeoutMs: input.timeoutMs,
      signal: input.signal,
      onProgress: input.onProgress,
    });
    return {
      ...turnResult,
      runtimeMode: turnResult.runtimeMode ?? launched.projection.thread.runtimeMode,
      worktreePath: turnResult.worktreePath ?? launched.projection.thread.worktreePath,
    };
  }

  async sendAndWait(input: SendAndWaitInput): Promise<DriverTurnResult> {
    const projectId = ProjectId.make(input.projectId);
    const threadId = ThreadId.make(input.threadId);
    const commandId = CommandId.make(`war-room-send-${NodeCrypto.randomUUID()}`);
    const messageId = MessageId.make(`war-room-msg-${NodeCrypto.randomUUID()}`);

    const sent = await Effect.runPromise(
      this.services.threads.sendToThread({
        projectId,
        commandId,
        threadId,
        messageId,
        text: input.prompt,
        attachments: [],
        ...(input.modelSelection
          ? {
              modelSelection: {
                instanceId: ProviderInstanceId.make(input.modelSelection.providerInstanceId),
                model: TrimmedNonEmptyString.make(input.modelSelection.model),
              },
            }
          : {}),
        mode: "queue",
        createdBy: "user",
        creationSource: "server",
      }),
    );

    return this.waitForRunCompletion({
      projectId,
      threadId,
      runId: sent.run.id,
      timeoutMs: input.timeoutMs,
      signal: input.signal,
      onProgress: input.onProgress,
    });
  }

  async readSession(threadId: string): Promise<DriverThreadSnapshot> {
    const proj = await Effect.runPromise(
      this.services.threads.getThreadProjection(ThreadId.make(threadId)),
    );
    const pending = liveQuestionRequestIds(proj);
    const latestRun = proj.runs.at(-1);
    return {
      threadId: proj.thread.id,
      status: pending.length > 0 ? "waiting_user" : (latestRun?.status ?? "idle"),
      runtimeMode: proj.thread.runtimeMode,
      worktreePath: proj.thread.worktreePath,
      pendingQuestion: pending.length > 0,
    };
  }

  async stopSession(projectId: string, threadId: string): Promise<void> {
    await Effect.runPromise(
      this.services.threads.interruptThread({
        projectId: ProjectId.make(projectId),
        commandId: CommandId.make(`war-room-stop-${NodeCrypto.randomUUID()}`),
        threadId: ThreadId.make(threadId),
        reason: "War Room stopped by user",
      }),
    ).catch(() => undefined);
  }

  async readWorktreeDiff(worktreePath: string, baseRef?: string | null): Promise<string> {
    return readGitWorktreeDiff(worktreePath, baseRef);
  }

  async readLocalWorkingDiff(repoPath: string): Promise<{
    readonly status: string;
    readonly stat: string;
    readonly diff: string;
  }> {
    return readLocalGitWorkingDiff(repoPath);
  }

  async readWorktreeDiffStat(worktreePath: string, baseRef?: string | null): Promise<string> {
    return readGitWorktreeDiffStat(worktreePath, baseRef);
  }

  async readWorktreeChangedFiles(
    worktreePath: string,
    baseRef?: string | null,
  ): Promise<ReadonlyArray<string>> {
    return readGitWorktreeChangedFiles(worktreePath, baseRef);
  }

  async checkWorktreeMergeReadiness(input: {
    readonly repoPath: string;
    readonly worktreePath?: string | null;
    readonly branch: string;
    readonly baseRef?: string | null;
  }): Promise<DriverMergeReadiness> {
    return checkGitWorktreeMergeReadiness(input);
  }

  async runVerifyCommand(
    cwd: string,
    command: string,
    timeoutMs?: number,
  ): Promise<DriverVerifyResult> {
    return runShellVerifyCommand(cwd, command, timeoutMs);
  }

  async mergeWorktreeBranch(input: {
    readonly repoPath: string;
    readonly worktreePath?: string | null;
    readonly branch: string;
    readonly baseRef?: string | null;
    readonly strategy?: "merge" | "squash";
    readonly commitMessage?: string;
  }): Promise<DriverMergeResult> {
    return mergeGitWorktreeBranch(input);
  }

  async undoWorktreeMerge(input: {
    readonly repoPath: string;
    readonly commitHash: string;
    readonly baseRef?: string | null;
  }): Promise<DriverUndoMergeResult> {
    return undoGitWorktreeMerge(input);
  }

  async openWorktreePr(input: {
    readonly repoPath: string;
    readonly worktreePath?: string | null;
    readonly branch: string;
    readonly baseRef?: string | null;
    readonly title: string;
    readonly body: string;
  }): Promise<DriverOpenPrResult> {
    return openGitWorktreePr(input);
  }
}
