/* oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers, t3code/no-real-time-wait-in-tests -- Isolated WarRoom tests use temp SQLite fixtures and fake async delays */
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { WarRoomDB } from "./db.ts";
import { RoomBusyError, WarRoomEngine, WriterConflictError } from "./engine.ts";
import { findOutOfLaneFiles, parseMentions, parseReviewVerdict } from "./protocol.ts";
import type {
  DriverMergeReadiness,
  DriverMergeResult,
  DriverOpenPrResult,
  DriverThreadSnapshot,
  DriverTurnResult,
  DriverUndoMergeResult,
  DriverVerifyResult,
  SendAndWaitInput,
  StartSessionInput,
  TurnStatus,
  WarRoomDriver,
  WarRoomEvent,
  WarRoomParticipantInput,
} from "./types.ts";

interface FakeReply {
  readonly text?: string;
  readonly status?: TurnStatus;
  readonly delayMs?: number;
  readonly errorText?: string | null;
  readonly runtimeMode?: string | null;
  readonly worktreePath?: string | null;
}

interface FakeCall {
  readonly kind: "start" | "send";
  readonly provider: string;
  readonly threadId: string;
  readonly prompt: string;
  readonly worktreeBaseRef?: string | null | undefined;
  readonly worktreeBranch?: string | null | undefined;
}

class FakeWarRoomDriver implements WarRoomDriver {
  private counter = 0;
  private readonly queues = new Map<string, FakeReply[]>();
  private readonly threadProvider = new Map<string, string>();
  private readonly pendingByThread = new Map<string, boolean>();
  private activeTotal = 0;

  readonly calls: FakeCall[] = [];
  readonly stopped: string[] = [];
  maxConcurrentTotal = 0;
  diffText = "diff --git a/src/foo.ts b/src/foo.ts\n+export const ok = true;\n";
  diffStat = " src/foo.ts | 1 +\n 1 file changed, 1 insertion(+)";
  changedFiles: string[] = ["src/foo.ts"];
  mergeReadiness: DriverMergeReadiness = {
    status: "clean",
    conflictFiles: [],
    message: "Clean merge into main",
  };
  verifyResults: DriverVerifyResult[] = [];
  mergeResult: DriverMergeResult = {
    merged: true,
    strategy: "merge",
    commitHash: "abc1234",
    message: "Merged cleanly",
  };
  undoMergeResult: DriverUndoMergeResult = {
    reverted: true,
    commitHash: "rev9876",
    message: "Reverted abc1234 -> rev9876",
  };
  openPrResult: DriverOpenPrResult = {
    created: true,
    pushed: true,
    url: "https://github.com/example/repo/pull/42",
    message: "Opened PR: https://github.com/example/repo/pull/42",
  };
  lastPrInput: {
    title: string;
    body: string;
    branch: string;
    baseRef?: string | null | undefined;
  } | null = null;
  lastUndoCommit: string | null = null;
  responder: ((call: FakeCall) => FakeReply | string) | null = null;

  script(provider: string, ...replies: Array<FakeReply | string>): void {
    const q = this.queues.get(provider) ?? [];
    for (const r of replies) {
      q.push(typeof r === "string" ? { text: r } : r);
    }
    this.queues.set(provider, q);
  }

  setPendingQuestion(threadId: string, pending: boolean): void {
    this.pendingByThread.set(threadId, pending);
  }

  private nextReply(call: FakeCall): FakeReply {
    const q = this.queues.get(call.provider);
    if (q && q.length > 0) return q.shift()!;
    if (this.responder) {
      const r = this.responder(call);
      return typeof r === "string" ? { text: r } : r;
    }
    return { text: `[${call.provider}] ack` };
  }

  private async runCall(
    call: FakeCall,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<DriverTurnResult> {
    this.calls.push(call);
    this.activeTotal += 1;
    this.maxConcurrentTotal = Math.max(this.maxConcurrentTotal, this.activeTotal);
    try {
      const reply = this.nextReply(call);
      const delay = reply.delayMs ?? 0;
      if (delay > 0) {
        const waitMs = Math.min(delay, timeoutMs);
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, waitMs);
          signal?.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              resolve();
            },
            { once: true },
          );
        });
        if (signal?.aborted) {
          return {
            threadId: call.threadId,
            status: "cancelled",
            replyText: "",
            errorText: "aborted",
            runtimeMode: reply.runtimeMode ?? "approval-required",
            runId: null,
          };
        }
        if (delay > timeoutMs) {
          return {
            threadId: call.threadId,
            status: "timed_out",
            replyText: "",
            errorText: "timed out",
            runtimeMode: reply.runtimeMode ?? "approval-required",
            runId: null,
          };
        }
      }
      return {
        threadId: call.threadId,
        status: reply.status ?? "completed",
        replyText: reply.text ?? "",
        errorText: reply.errorText ?? null,
        runtimeMode: reply.runtimeMode ?? "approval-required",
        runId: `run-${this.calls.length}`,
        worktreePath:
          reply.worktreePath ?? (call.worktreeBranch ? `/wt/${call.worktreeBranch}` : null),
      };
    } finally {
      this.activeTotal -= 1;
    }
  }

  async startSession(input: StartSessionInput): Promise<DriverTurnResult> {
    this.counter += 1;
    const threadId = `fake-${input.providerInstanceId}-${this.counter}`;
    this.threadProvider.set(threadId, input.providerInstanceId);
    input.onThreadStarted?.({
      threadId,
      worktreePath: input.worktreeBranch ? `/wt/${input.worktreeBranch}` : null,
    });
    input.onProgress?.({ text: "thinking...", activeTool: "Reasoning" });
    return this.runCall(
      {
        kind: "start",
        provider: input.providerInstanceId,
        threadId,
        prompt: input.initialPrompt,
        worktreeBaseRef: input.worktreeBaseRef,
        worktreeBranch: input.worktreeBranch,
      },
      input.timeoutMs,
      input.signal,
    );
  }

  async readWorktreeDiffStat(): Promise<string> {
    return this.diffStat;
  }

  async readWorktreeChangedFiles(): Promise<ReadonlyArray<string>> {
    return this.changedFiles;
  }

  async checkWorktreeMergeReadiness(): Promise<DriverMergeReadiness> {
    return this.mergeReadiness;
  }

  async runVerifyCommand(): Promise<DriverVerifyResult> {
    return (
      this.verifyResults.shift() ?? {
        passed: true,
        exitCode: 0,
        output: "All tests passed",
        durationMs: 42,
      }
    );
  }

  async mergeWorktreeBranch(): Promise<DriverMergeResult> {
    return this.mergeResult;
  }

  async undoWorktreeMerge(input: {
    readonly repoPath: string;
    readonly commitHash: string;
    readonly baseRef?: string | null;
  }): Promise<DriverUndoMergeResult> {
    this.lastUndoCommit = input.commitHash;
    return this.undoMergeResult;
  }

  async openWorktreePr(input: {
    readonly repoPath: string;
    readonly worktreePath?: string | null;
    readonly branch: string;
    readonly baseRef?: string | null;
    readonly title: string;
    readonly body: string;
  }): Promise<DriverOpenPrResult> {
    this.lastPrInput = {
      title: input.title,
      body: input.body,
      branch: input.branch,
      baseRef: input.baseRef,
    };
    return this.openPrResult;
  }

  async sendAndWait(input: SendAndWaitInput): Promise<DriverTurnResult> {
    const provider = this.threadProvider.get(input.threadId) ?? "unknown";
    return this.runCall(
      {
        kind: "send",
        provider,
        threadId: input.threadId,
        prompt: input.prompt,
      },
      input.timeoutMs,
      input.signal,
    );
  }

  async readSession(threadId: string): Promise<DriverThreadSnapshot> {
    const pending = this.pendingByThread.get(threadId) ?? false;
    return {
      threadId,
      status: pending ? "waiting_user" : "idle",
      runtimeMode: "approval-required",
      worktreePath: null,
      pendingQuestion: pending,
    };
  }

  async stopSession(_projectId: string, threadId: string): Promise<void> {
    this.stopped.push(threadId);
  }

  async readWorktreeDiff(): Promise<string> {
    return this.diffText;
  }
}

const DEFAULT_PARTICIPANTS: WarRoomParticipantInput[] = [
  {
    handle: "claude",
    displayName: "Claude",
    providerInstanceId: "claudeAgent",
    model: "claude-sonnet-5-6",
  },
  { handle: "codex", displayName: "Codex", providerInstanceId: "codex", model: "gpt-6.3-astra" },
  {
    handle: "gemini",
    displayName: "Gemini",
    providerInstanceId: "antigravity",
    model: "gemini-4-carbon",
  },
];

function makeTempDb(): { db: WarRoomDB; dir: string; dbPath: string } {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-war-room-"));
  const dbPath = NodePath.join(dir, "war-room.sqlite");
  return { db: new WarRoomDB(dbPath), dir, dbPath };
}

describe("WarRoomDB & Protocol", () => {
  it("enforces WAL mode, append-only messages, and monotonic cursors", () => {
    const { db, dir } = makeTempDb();
    try {
      const modeRow = db.conn.prepare("PRAGMA journal_mode").get() as Record<string, unknown>;
      expect(String(modeRow.journal_mode).toLowerCase()).toBe("wal");

      const room = db.createRoom({
        name: "test",
        projectId: "proj-1",
        projectPath: dir,
        leadHandle: "claude",
        participants: DEFAULT_PARTICIPANTS,
      });
      const m1 = db.appendMessage({
        roomId: room.id,
        authorType: "user",
        authorHandle: "user",
        body: "first",
      });
      expect(() =>
        db.conn.prepare("UPDATE messages SET body = 'x' WHERE seq = ?").run(m1.seq),
      ).toThrow(/append-only/);
      expect(() => db.conn.prepare("DELETE FROM messages WHERE seq = ?").run(m1.seq)).toThrow(
        /append-only/,
      );

      expect(db.advanceCursor(room.id, "claude", 10).lastSeenSeq).toBe(10);
      expect(db.advanceCursor(room.id, "claude", 3).lastSeenSeq).toBe(10);
    } finally {
      db.close();
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("parses @mentions while ignoring emails, code blocks, and unknown handles", () => {
    const text =
      "Email a@codex.com, inline `@claude`, ```\n@gemini\n``` ping @codex @unknown @codex @all @user";
    expect(parseMentions(text, ["claude", "codex", "gemini"])).toEqual(["codex", "all", "user"]);
  });
});

describe("WarRoomEngine routing, hops, debates, locks, and tasks", () => {
  it("advances cursor only on completed turns and keeps unread deltas scoped", async () => {
    const { db, dir } = makeTempDb();
    const driver = new FakeWarRoomDriver();
    driver.script("codex", { status: "failed", errorText: "boom" }, { text: "recovered" });
    const engine = new WarRoomEngine(db, driver, { turnTimeoutMs: 500 });
    try {
      const room = engine.createRoom({
        name: "cursors",
        projectId: "proj-1",
        projectPath: dir,
        participants: DEFAULT_PARTICIPANTS,
      });
      const r1 = engine.postUserMessage(room.id, "@codex msg1");
      await engine.waitIdle(room.id);
      expect(db.getParticipant(room.id, "codex")?.lastSeenSeq).toBe(0);

      const r2 = engine.postUserMessage(room.id, "@codex msg2");
      await engine.waitIdle(room.id);
      expect(db.getParticipant(room.id, "codex")?.lastSeenSeq).toBe(r2.message.seq);
      expect(driver.calls[1]!.prompt).toContain(`[#${r1.message.seq} |`);
      expect(driver.calls[1]!.prompt).toContain(`[#${r2.message.seq} |`);
    } finally {
      db.close();
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("caps agent ping-pong at maxHops and returns control to @user", async () => {
    const { db, dir } = makeTempDb();
    const driver = new FakeWarRoomDriver();
    driver.responder = (call) =>
      call.provider === "claudeAgent" ? "@codex check this" : "@claude back to you";
    const engine = new WarRoomEngine(db, driver);
    try {
      const room = engine.createRoom({
        name: "hops",
        projectId: "proj-1",
        projectPath: dir,
        maxHops: 2,
        participants: DEFAULT_PARTICIPANTS,
      });
      engine.postUserMessage(room.id, "@claude go");
      await engine.waitIdle(room.id);
      expect(driver.calls).toHaveLength(3);
      const msgs = db.listMessages(room.id);
      expect(msgs.some((m) => m.authorType === "system" && m.body.includes("Hop budget (2)"))).toBe(
        true,
      );
    } finally {
      db.close();
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("runs blind parallel Round 1 -> rebuttal Round 2 -> synthesis without chaining", async () => {
    const { db, dir } = makeTempDb();
    const driver = new FakeWarRoomDriver();
    driver.responder = (call) => {
      if (call.prompt.includes("ROUND 1")) {
        return { text: `R1-${call.provider} @codex @claude @gemini`, delayMs: 60 };
      }
      if (call.prompt.includes("ROUND 2")) {
        return { text: `R2-${call.provider} @codex @claude`, delayMs: 20 };
      }
      return { text: "Final plan for @user" };
    };
    const engine = new WarRoomEngine(db, driver);
    try {
      const room = engine.createRoom({
        name: "debate",
        projectId: "proj-1",
        projectPath: dir,
        participants: DEFAULT_PARTICIPANTS,
      });
      await engine.runDebate(room.id, "SQLite vs Postgres?", true);
      expect(driver.maxConcurrentTotal).toBe(3);
      expect(driver.calls).toHaveLength(7);

      const r1Calls = driver.calls.filter((c) => c.prompt.includes("ROUND 1"));
      const r2Calls = driver.calls.filter((c) => c.prompt.includes("ROUND 2"));
      for (const c of r1Calls) {
        expect(c.prompt).not.toContain("R1-claudeAgent");
        expect(c.prompt).not.toContain("R1-codex");
      }
      for (const c of r2Calls) {
        expect(c.prompt).not.toContain(`R1-${c.provider}`);
      }
      expect(() => {
        engine.postUserMessage(room.id, "@claude busy");
        engine.startDebate(room.id, "cannot overlap");
      }).toThrow(RoomBusyError);
      await engine.waitIdle(room.id);
    } finally {
      db.close();
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("enforces single-writer lock, detects timeout waiting_user, and stops active turns", async () => {
    const { db, dir } = makeTempDb();
    const driver = new FakeWarRoomDriver();
    const engine = new WarRoomEngine(db, driver, { turnTimeoutMs: 120 });
    try {
      const r1 = engine.createRoom({
        name: "r1",
        projectId: "proj-1",
        projectPath: dir,
        participants: DEFAULT_PARTICIPANTS,
      });
      const r2 = engine.createRoom({
        name: "r2",
        projectId: "proj-1",
        projectPath: dir,
        participants: DEFAULT_PARTICIPANTS,
      });
      engine.setWriter(r1.id, "claude");
      expect(() => engine.setWriter(r2.id, "codex")).toThrow(WriterConflictError);

      // Timeout deadlock probe transitions to waiting_user.
      driver.script("codex", { text: "ok" }, { text: "hang", delayMs: 2_000 });
      engine.postUserMessage(r1.id, "@codex init");
      await engine.waitIdle(r1.id);
      const codexTid = db.getParticipant(r1.id, "codex")!.threadId!;
      driver.setPendingQuestion(codexTid, true);
      engine.postUserMessage(r1.id, "@codex trigger wait");
      await engine.waitIdle(r1.id);
      expect(db.getParticipant(r1.id, "codex")?.state).toBe("waiting_user");

      // Stop room cancels slow turn promptly.
      driver.script("claudeAgent", { text: "@gemini chain", delayMs: 5_000 });
      engine.postUserMessage(r1.id, "@claude slow");
      await new Promise((r) => setTimeout(r, 30));
      const stopped = await engine.stopRoom(r1.id);
      expect(stopped.status).toBe("stopped");
      expect(db.getParticipant(r1.id, "claude")?.state).toBe("idle");
    } finally {
      db.close();
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("delegates parallel tasks in isolated worktrees and reviews git diff", async () => {
    const { db, dir } = makeTempDb();
    const driver = new FakeWarRoomDriver();
    driver.script("claudeAgent", { text: "Implemented API in worktree", delayMs: 40 });
    driver.script(
      "codex",
      { text: "Implemented tests in worktree", delayMs: 40 },
      { text: "VERDICT: APPROVE\nClean implementation and passing tests." },
    );
    const engine = new WarRoomEngine(db, driver);
    try {
      const room = engine.createRoom({
        name: "parallel-tasks",
        projectId: "proj-1",
        projectPath: dir,
        participants: DEFAULT_PARTICIPANTS,
      });

      const t1 = engine.createTask(room.id, {
        title: "Build API endpoint",
        description: "Add /health endpoint",
        ownerHandle: "claude",
        reviewerHandle: "codex",
        baseRef: "main",
        branch: "task/api",
      });
      const t2 = engine.createTask(room.id, {
        title: "Write unit tests",
        description: "Add tests for /health",
        ownerHandle: "codex",
        reviewerHandle: "claude",
        baseRef: "main",
        branch: "task/tests",
      });

      engine.startTask(room.id, t1.id);
      engine.startTask(room.id, t2.id);
      await engine.waitIdle(room.id);

      expect(driver.maxConcurrentTotal).toBe(2);
      const t1After = db.getTask(t1.id)!;
      expect(t1After.status).toBe("in_review");
      expect(t1After.worktreePath).toBe("/wt/task/api");
      expect(t1After.threadId).toBeTruthy();

      const reviewed = await engine.reviewTask(room.id, t1.id);
      expect(reviewed.reviewVerdict).toBe("APPROVE");
      expect(reviewed.status).toBe("done");
      expect(driver.calls.at(-1)!.prompt).toContain("export const ok = true;");
    } finally {
      db.close();
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("auto-splits a high-level goal into parallel worktree tasks and exports markdown", async () => {
    const { db, dir } = makeTempDb();
    const driver = new FakeWarRoomDriver();
    driver.script(
      "claudeAgent",
      '```json\n[{"title":"Build cache layer","description":"Add LRU cache in cache.ts","ownerHandle":"claude","reviewerHandle":"codex","baseRef":"main","branch":"war-room/cache"},{"title":"Add cache benchmarks","description":"Benchmark hit rate","ownerHandle":"codex","reviewerHandle":"gemini","baseRef":"main","branch":"war-room/bench"}]\n```',
    );
    const engine = new WarRoomEngine(db, driver);
    try {
      const room = engine.createRoom({
        name: "auto-split",
        projectId: "proj-1",
        projectPath: dir,
        participants: DEFAULT_PARTICIPANTS,
      });
      const tasks = await engine.autoSplitTasks(
        room.id,
        "Add an LRU cache with benchmarks",
        "main",
      );
      expect(tasks).toHaveLength(2);
      expect(tasks[0]!.ownerHandle).toBe("claude");
      expect(tasks[0]!.branch).toBe("war-room/cache");
      expect(tasks[1]!.ownerHandle).toBe("codex");
      expect(tasks[1]!.reviewerHandle).toBe("gemini");

      const md = engine.exportMarkdown(room.id);
      expect(md).toContain("# WarRoom: auto-split");
      expect(md).toContain("Build cache layer");
      expect(md).toContain("war-room/bench");
    } finally {
      db.close();
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("runs verification gate, auto fix-loop, diff viewer, and branch merge", async () => {
    const { db, dir } = makeTempDb();
    const driver = new FakeWarRoomDriver();
    driver.verifyResults.push(
      { passed: false, exitCode: 1, output: "FAIL: missing null check", durationMs: 55 },
      { passed: true, exitCode: 0, output: "PASS: 12/12 tests", durationMs: 48 },
    );
    driver.script("claudeAgent", "Initial implementation", "Added null check and fixed tests");
    driver.script(
      "codex",
      "**VERDICT:** CHANGES_REQUESTED\nHandle null input in parse().",
      "VERDICT: APPROVE\nNull check looks good and verification passed.",
    );
    const engine = new WarRoomEngine(db, driver);
    try {
      const room = engine.createRoom({
        name: "fix-loop",
        projectId: "proj-1",
        projectPath: dir,
        verifyCommand: "pnpm test",
        participants: DEFAULT_PARTICIPANTS,
      });

      const task = engine.createTask(room.id, {
        title: "Harden parser",
        description: "Guard null inputs",
        ownerHandle: "claude",
        reviewerHandle: "codex",
        baseRef: "main",
        branch: "war-room/harden-parser",
      });

      const afterRun = await engine.runTask(room.id, task.id);
      expect(afterRun.verifyStatus).toBe("failed");
      expect(afterRun.verifyOutput).toContain("missing null check");

      const afterLoop = await engine.reviewTask(room.id, task.id, "codex", {
        autoFixLoop: true,
        maxRounds: 2,
      });
      expect(afterLoop.reviewVerdict).toBe("APPROVE");
      expect(afterLoop.reviewRound).toBe(2);
      expect(afterLoop.verifyStatus).toBe("passed");
      expect(afterLoop.status).toBe("done");

      const diff = await engine.getTaskDiff(room.id, task.id);
      expect(diff.diff).toContain("export const ok = true;");
      expect(diff.stat).toContain("src/foo.ts");

      const merged = await engine.mergeTask(room.id, task.id, { strategy: "squash" });
      expect(merged.result.merged).toBe(true);
      expect(merged.task.mergedAt).toBeTruthy();
      expect(merged.task.mergeCommitHash).toBe("abc1234");

      const undone = await engine.undoMergeTask(room.id, task.id);
      expect(undone.result.reverted).toBe(true);
      expect(driver.lastUndoCommit).toBe("abc1234");
      expect(undone.task.mergedAt).toBeNull();
      expect(undone.task.mergeCommitHash).toBeNull();
      expect(undone.task.status).toBe("in_review");

      engine.pinDecision(room.id, {
        title: "Strict null checks",
        body: "Reject null inputs at parser boundary.",
      });
      const pr = await engine.openTaskPr(room.id, task.id);
      expect(pr.result.created).toBe(true);
      expect(pr.task.prUrl).toBe("https://github.com/example/repo/pull/42");
      expect(driver.lastPrInput?.title).toContain("Harden parser");
      expect(driver.lastPrInput?.body).toContain("Strict null checks");
      expect(driver.lastPrInput?.body).toContain("APPROVE");

      expect(parseReviewVerdict('```json\n{"verdict":"APPROVE"}\n```')).toBe("APPROVE");
      expect(parseReviewVerdict("### VERDICT: CHANGES_REQUESTED\nFix it")).toBe(
        "CHANGES_REQUESTED",
      );
    } finally {
      db.close();
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("supports live streaming events, roster editing, and soft-archiving rooms", async () => {
    const { db, dir } = makeTempDb();
    const driver = new FakeWarRoomDriver();
    const engine = new WarRoomEngine(db, driver);
    try {
      const room = engine.createRoom({
        name: "roster",
        projectId: "proj-1",
        projectPath: dir,
        participants: DEFAULT_PARTICIPANTS,
      });
      const liveEvents: WarRoomEvent[] = [];
      const unsub = engine.subscribe(room.id, (ev) => liveEvents.push(ev));

      engine.postUserMessage(room.id, "@claude ping");
      await engine.waitIdle(room.id);
      expect(liveEvents.some((ev) => ev.kind === "stream" && ev.seq === 0)).toBe(true);
      unsub();

      // Add a 4th participant, swap model, remove participant.
      const copilot = engine.addParticipant(room.id, {
        handle: "copilot",
        displayName: "Copilot",
        providerInstanceId: "githubCopilot",
        model: "gpt-4.1",
        roleSummary: "Quick reviewer",
      });
      expect(copilot.handle).toBe("copilot");
      const swapped = engine.updateParticipantConfig(room.id, "copilot", { model: "gpt-5" });
      expect(swapped.model).toBe("gpt-5");
      engine.removeParticipant(room.id, "copilot");
      expect(db.getParticipant(room.id, "copilot")).toBeNull();

      // Soft-archive keeps append-only messages intact while hiding from listRooms(), and rejects new writes.
      await engine.archiveRoom(room.id);
      expect(db.listRooms()).toHaveLength(0);
      expect(db.listRooms(true)).toHaveLength(1);
      expect(db.listMessages(room.id).length).toBeGreaterThan(0);
      expect(() => engine.postUserMessage(room.id, "@claude should fail")).toThrow(/archived/i);
      expect(engine.exportMarkdown(room.id)).toContain("# WarRoom: roster");

      // Promoting a DISCUSS participant to IMPLEMENT writer cycles their read-only thread so next turn runs with write permissions.
      const r2 = engine.createRoom({
        name: "mode-cycle",
        projectId: "proj-1",
        projectPath: dir,
        participants: DEFAULT_PARTICIPANTS,
      });
      engine.postUserMessage(r2.id, "@claude discuss first");
      await engine.waitIdle(r2.id);
      const discussTid = db.getParticipant(r2.id, "claude")!.threadId;
      expect(discussTid).toBeTruthy();

      engine.setWriter(r2.id, "claude");
      expect(db.getParticipant(r2.id, "claude")!.threadId).toBeNull();
      expect(db.getParticipant(r2.id, "claude")!.runtimeMode).toBe("auto-accept-edits");

      engine.postUserMessage(r2.id, "@claude implement now");
      await engine.waitIdle(r2.id);
      const writerTid = db.getParticipant(r2.id, "claude")!.threadId;
      expect(writerTid).toBeTruthy();
      expect(writerTid).not.toBe(discussTid);
    } finally {
      db.close();
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("enforces file-ownership lanes, pinned ADR memory, multi-lens council review, merge radar, and fast debate", async () => {
    const { db, dir } = makeTempDb();
    const driver = new FakeWarRoomDriver();
    driver.changedFiles = ["apps/server/src/auth.ts", "apps/web/src/App.tsx"];
    driver.mergeReadiness = {
      status: "conflict",
      conflictFiles: ["apps/server/src/auth.ts"],
      message: "Merge conflict in 1 file against main",
    };

    const engine = new WarRoomEngine(db, driver);
    try {
      const room = engine.createRoom({
        name: "pro-features",
        projectId: "proj-1",
        projectPath: dir,
        participants: DEFAULT_PARTICIPANTS,
      });

      // 1. Pinned ADR memory injects into turns & tasks and exports in markdown.
      const adr = engine.pinDecision(room.id, {
        title: "Use WAL SQLite",
        body: "Keep WarRoom state isolated in war-room.sqlite.",
      });
      expect(adr.id).toBeGreaterThan(0);

      // 2. Fast Debate skips Round 2 straight to Synthesis with Minority Warnings.
      await engine.runDebate(room.id, "Caching strategy?", true, { fastConsensus: true });
      const debateMsgs = db.listMessages(room.id);
      expect(debateMsgs.some((m) => m.roundLabel === "round1")).toBe(true);
      expect(debateMsgs.some((m) => m.roundLabel === "round2")).toBe(false);
      expect(debateMsgs.some((m) => m.roundLabel === "synthesis")).toBe(true);
      expect(driver.calls.at(-1)!.prompt).toContain("Minority Warnings");
      expect(driver.calls.at(-1)!.prompt).toContain("Use WAL SQLite");

      // 3. File-ownership lane detects out-of-lane edit.
      expect(findOutOfLaneFiles(["apps/server/a.ts", "apps/web/b.ts"], ["apps/server/**"])).toEqual(
        ["apps/web/b.ts"],
      );
      const task = engine.createTask(room.id, {
        title: "Harden auth",
        description: "Update server auth checks",
        ownerHandle: "claude",
        baseRef: "main",
        branch: "war-room/auth",
        ownedPaths: ["apps/server/**"],
      });
      const afterTask = await engine.runTask(room.id, task.id);
      expect(afterTask.outOfLaneFiles).toEqual(["apps/web/src/App.tsx"]);

      // 4. Multi-lens Council Review runs peers in parallel; any rejection blocks approval.
      driver.script("codex", "VERDICT: CHANGES_REQUESTED\n[BLOCKER] Missing CSRF check.");
      driver.script("antigravity", "VERDICT: APPROVE\n[NIT] Clean structure.");
      const councilRejected = await engine.councilReviewTask(room.id, task.id);
      expect(councilRejected.reviewVerdict).toBe("CHANGES_REQUESTED");
      expect(councilRejected.status).toBe("in_review");

      driver.script("codex", "VERDICT: APPROVE\nSecurity looks solid.");
      driver.script("antigravity", "VERDICT: APPROVE\nArchitecture looks clean.");
      const councilApproved = await engine.councilReviewTask(room.id, task.id);
      expect(councilApproved.reviewVerdict).toBe("APPROVE");
      expect(councilApproved.status).toBe("done");

      // 5. Merge conflict radar + conflict resolution handoff.
      const readiness = await engine.checkTaskMergeReadiness(room.id, task.id);
      expect(readiness.status).toBe("conflict");
      expect(readiness.conflictFiles).toEqual(["apps/server/src/auth.ts"]);
      await engine.resolveTaskConflicts(room.id, task.id, readiness.conflictFiles);
      expect(driver.calls.at(-1)!.prompt).toContain("MERGE CONFLICT RESOLUTION REQUEST");
      expect(driver.calls.at(-1)!.prompt).toContain("apps/server/src/auth.ts");

      // 6. Export includes ADRs, then delete ADR works cleanly.
      const md = engine.exportMarkdown(room.id);
      expect(md).toContain("## Architecture Decisions (ADRs)");
      expect(md).toContain("Use WAL SQLite");
      engine.deleteDecision(room.id, adr.id);
      expect(db.listDecisions(room.id)).toHaveLength(0);

      // 7. 2-tier Project Memory Vault + Working Scratchpad + FTS5 Cross-Room Recall + Wave Winner + Mission Report.
      const projMem = engine.saveProjectMemory({
        projectId: "proj-1",
        projectPath: dir,
        category: "convention",
        title: "Always isolate SQLite stores",
        body: "Never mutate statev2.sqlite; write WarRoom state to war-room.sqlite.",
      });
      expect(projMem.id).toBeGreaterThan(0);

      const updatedRoom = engine.updateRoomScratchpad(
        room.id,
        "Current focus: harden auth middleware and ship ADR export.",
      );
      expect(updatedRoom.scratchpad).toContain("harden auth middleware");

      // Search cross-room memory across project memories, syntheses, and tasks.
      const hits = engine.searchMemory("proj-1", "SQLite");
      expect(hits.some((h) => h.source === "project_memory" && h.title.includes("SQLite"))).toBe(
        true,
      );

      // Verify a new room on the same project inherits Project Memory automatically.
      const room2 = engine.createRoom({
        name: "second-room",
        projectId: "proj-1",
        projectPath: dir,
        participants: DEFAULT_PARTICIPANTS,
      });
      engine.postUserMessage(room2.id, "@claude check rules");
      await engine.waitIdle(room2.id);
      expect(driver.calls.at(-1)!.prompt).toContain("Always isolate SQLite stores");

      // Synthesize wave winner picks a judge and updates the room scratchpad.
      const msgs = db.listMessages(room.id).filter((m) => m.authorType === "agent");
      const waveSeqs = msgs.slice(0, 2).map((m) => m.seq);
      driver.script("claudeAgent", "### Winning Recommendation\nGo with Redis + WAL.");
      const judge = engine.synthesizeWave(room.id, waveSeqs, "claude");
      expect(judge.judgeHandle).toBe("claude");
      await engine.waitIdle(room.id);
      expect(db.getRoom(room.id)!.scratchpad).toContain("Winning Recommendation");

      // Mission Report exports scratchpad, project memory, verdicts, and tasks.
      const report = engine.exportMissionReport(room.id);
      expect(report).toContain("# Mission Report: pro-features");
      expect(report).toContain("Always isolate SQLite stores");
      expect(report).toContain("Winning Recommendation");
    } finally {
      db.close();
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });
});
