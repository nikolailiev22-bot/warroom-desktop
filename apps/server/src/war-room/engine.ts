/* oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-timers, effecttsgo/extends-native-error, t3code/no-global-process-runtime, t3code/no-em-dash-copy, t3code/no-low-value-comments -- Isolated WarRoom orchestration engine uses standard Node/Promise primitives */
/** WarRoomEngine: routing, unread deltas, hop caps, blind debates, single-writer lock, worktree tasks, and diff review. */

import * as NodePath from "node:path";

import { WarRoomDB } from "./db.ts";
import {
  COUNCIL_REVIEW_LENSES,
  ROUND1_INSTRUCTION,
  ROUND2_INSTRUCTION,
  SYNTHESIS_INSTRUCTION,
  bootstrapPrompt,
  buildAutoSplitPrompt,
  buildDiffReviewPrompt,
  buildTaskPrompt,
  buildTurnPrompt,
  findOutOfLaneFiles,
  modeLine,
  parseAutoSplitTasks,
  parseMentions,
  parseReviewVerdict,
} from "./protocol.ts";
import type {
  AuthorType,
  DriverMergeReadiness,
  DriverMergeResult,
  DriverOpenPrResult,
  DriverTurnResult,
  DriverUndoMergeResult,
  DriverVerifyResult,
  MemorySearchHit,
  ProjectMemoryCategory,
  ProjectMemoryItem,
  TaskStatus,
  WarRoom,
  WarRoomDecision,
  WarRoomDriver,
  WarRoomEvent,
  WarRoomMessage,
  WarRoomParticipant,
  WarRoomParticipantInput,
  WarRoomTask,
} from "./types.ts";

export class RoomBusyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RoomBusyError";
  }
}

export class WriterConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WriterConflictError";
  }
}

export interface PostResult {
  readonly message: WarRoomMessage;
  readonly woken: ReadonlyArray<string>;
  readonly hint: string | null;
}

interface TurnOutcome {
  readonly handle: string;
  readonly replyText: string;
  readonly cursorTarget: number;
  readonly runId: string | null;
  readonly mentions: ReadonlyArray<string>;
}

class AsyncMutex {
  private chain: Promise<void> = Promise.resolve();

  async run<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this.chain;
    let release!: () => void;
    this.chain = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }
}

function normProjectPath(p: string): string {
  const resolved = NodePath.resolve(p);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

export class WarRoomEngine {
  readonly db: WarRoomDB;
  readonly driver: WarRoomDriver;
  readonly turnTimeoutMs: number;

  private readonly locks = new Map<string, AsyncMutex>();
  private readonly activeTasks = new Map<number, Set<Promise<void>>>();
  private readonly abortControllers = new Map<number, Set<AbortController>>();
  private readonly subscribers = new Map<number, Set<(event: WarRoomEvent) => void>>();

  constructor(db: WarRoomDB, driver: WarRoomDriver, options?: { readonly turnTimeoutMs?: number }) {
    this.db = db;
    this.driver = driver;
    this.turnTimeoutMs = options?.turnTimeoutMs ?? 300_000;
    this.recover();
  }

  recover(): void {
    for (const room of this.db.listRooms()) {
      if (room.status === "running") {
        this.db.updateRoom(room.id, { status: "idle" });
      }
      for (const p of this.db.listParticipants(room.id)) {
        if (p.state === "working") {
          this.db.updateParticipant(room.id, p.handle, { state: "idle" });
        }
      }
    }
  }

  private lockFor(roomId: number, handle: string): AsyncMutex {
    const key = `${roomId}:${handle}`;
    let lock = this.locks.get(key);
    if (!lock) {
      lock = new AsyncMutex();
      this.locks.set(key, lock);
    }
    return lock;
  }

  subscribe(roomId: number, listener: (event: WarRoomEvent) => void): () => void {
    let set = this.subscribers.get(roomId);
    if (!set) {
      set = new Set();
      this.subscribers.set(roomId, set);
    }
    set.add(listener);
    return () => {
      const current = this.subscribers.get(roomId);
      if (current) {
        current.delete(listener);
        if (current.size === 0) this.subscribers.delete(roomId);
      }
    };
  }

  private emit(
    roomId: number,
    kind: WarRoomEvent["kind"],
    payload: Record<string, unknown>,
  ): WarRoomEvent {
    const event = this.db.appendEvent(roomId, kind, payload);
    this.notifySubscribers(roomId, event);
    return event;
  }

  /** Emit an ephemeral live event (e.g. token stream preview) without bloating room_events. */
  private emitLive(
    roomId: number,
    kind: WarRoomEvent["kind"],
    payload: Record<string, unknown>,
  ): void {
    this.notifySubscribers(roomId, {
      seq: 0,
      kind,
      payload,
      createdAt: new Date().toISOString(),
    });
  }

  private notifySubscribers(roomId: number, event: WarRoomEvent): void {
    const subs = this.subscribers.get(roomId);
    if (!subs) return;
    for (const listener of subs) {
      try {
        listener(event);
      } catch {
        // Isolate subscriber errors.
      }
    }
  }

  private post(input: {
    readonly roomId: number;
    readonly authorType: AuthorType;
    readonly authorHandle: string;
    readonly body: string;
    readonly mentions?: ReadonlyArray<string>;
    readonly roundLabel?: string | null;
    readonly t3RunId?: string | null;
  }): WarRoomMessage {
    const msg = this.db.appendMessage(input);
    this.emit(input.roomId, "message", msg as unknown as Record<string, unknown>);
    return msg;
  }

  private setRoomStatus(roomId: number, status: WarRoom["status"]): WarRoom {
    const room = this.db.updateRoom(roomId, { status });
    this.emit(roomId, "room", room as unknown as Record<string, unknown>);
    return room;
  }

  private updateParticipant(
    roomId: number,
    handle: string,
    fields: Parameters<WarRoomDB["updateParticipant"]>[2],
  ): WarRoomParticipant {
    const participant = this.db.updateParticipant(roomId, handle, fields);
    this.emit(roomId, "participant", participant as unknown as Record<string, unknown>);
    return participant;
  }

  private updateTask(
    roomId: number,
    taskId: number,
    fields: Parameters<WarRoomDB["updateTask"]>[1],
  ): WarRoomTask {
    const task = this.db.updateTask(taskId, fields);
    this.emit(roomId, "task", task as unknown as Record<string, unknown>);
    return task;
  }

  private requireRoom(roomId: number, options?: { readonly allowArchived?: boolean }): WarRoom {
    const room = this.db.getRoom(roomId);
    if (!room) throw new Error(`War room ${roomId} not found`);
    if (room.archived && !options?.allowArchived) {
      throw new Error(`War room ${roomId} is archived`);
    }
    return room;
  }

  private hasActiveTasks(roomId: number): boolean {
    const set = this.activeTasks.get(roomId);
    return set !== undefined && set.size > 0;
  }

  private trackController(roomId: number): AbortController {
    const ac = new AbortController();
    let set = this.abortControllers.get(roomId);
    if (!set) {
      set = new Set();
      this.abortControllers.set(roomId, set);
    }
    set.add(ac);
    return ac;
  }

  private untrackController(roomId: number, ac: AbortController): void {
    const set = this.abortControllers.get(roomId);
    if (set) {
      set.delete(ac);
      if (set.size === 0) this.abortControllers.delete(roomId);
    }
  }

  private spawn(roomId: number, work: () => Promise<void>): Promise<void> {
    const room = this.requireRoom(roomId);
    if (room.status !== "running") {
      this.setRoomStatus(roomId, "running");
    }
    let set = this.activeTasks.get(roomId);
    if (!set) {
      set = new Set();
      this.activeTasks.set(roomId, set);
    }
    const promise = work()
      .catch(() => {
        // Individual turn/task errors are already recorded in the ledger.
      })
      .finally(() => {
        const cur = this.activeTasks.get(roomId);
        if (cur) {
          cur.delete(promise);
          if (cur.size === 0) {
            this.activeTasks.delete(roomId);
            const refreshed = this.db.getRoom(roomId);
            if (refreshed && refreshed.status !== "stopped") {
              this.setRoomStatus(roomId, "idle");
            }
          }
        }
      });
    set.add(promise);
    return promise;
  }

  async waitIdle(roomId: number): Promise<void> {
    while (true) {
      const pending = [...(this.activeTasks.get(roomId) ?? [])];
      if (pending.length === 0) return;
      await Promise.allSettled(pending);
    }
  }

  createRoom(input: {
    readonly name: string;
    readonly projectId: string;
    readonly projectPath: string;
    readonly leadHandle?: string | undefined;
    readonly maxHops?: number | undefined;
    readonly verifyCommand?: string | null | undefined;
    readonly participants: ReadonlyArray<WarRoomParticipantInput>;
  }): WarRoom {
    if (input.participants.length === 0) {
      throw new Error("At least one participant is required");
    }
    const handles = new Set<string>();
    for (const p of input.participants) {
      if (!/^[a-z][a-z0-9_-]{0,31}$/.test(p.handle)) {
        throw new Error(`Invalid participant handle: ${p.handle}`);
      }
      if (p.handle === "all" || p.handle === "user" || p.handle === "system") {
        throw new Error(`Reserved participant handle: ${p.handle}`);
      }
      if (handles.has(p.handle)) {
        throw new Error(`Duplicate participant handle: ${p.handle}`);
      }
      if (!p.providerInstanceId.trim() || !p.model.trim()) {
        throw new Error(`Participant @${p.handle} requires providerInstanceId and model`);
      }
      handles.add(p.handle);
    }
    const leadHandle =
      input.leadHandle && handles.has(input.leadHandle)
        ? input.leadHandle
        : input.participants[0]!.handle;
    return this.db.createRoom({
      name: input.name.trim(),
      projectId: input.projectId,
      projectPath: input.projectPath,
      mode: "discuss",
      maxHops: input.maxHops ?? 3,
      verifyCommand: input.verifyCommand?.trim() || null,
      leadHandle,
      participants: input.participants,
    });
  }

  updateRoomSettings(
    roomId: number,
    fields: {
      readonly name?: string;
      readonly leadHandle?: string;
      readonly maxHops?: number;
      readonly verifyCommand?: string | null;
    },
  ): WarRoom {
    this.requireRoom(roomId);
    const patch: Parameters<WarRoomDB["updateRoom"]>[1] = {};
    if (fields.name !== undefined && fields.name.trim()) patch.name = fields.name.trim();
    if (fields.leadHandle !== undefined) {
      const p = this.db.getParticipant(roomId, fields.leadHandle);
      if (!p) throw new Error(`Lead @${fields.leadHandle} not found in room ${roomId}`);
      patch.leadHandle = fields.leadHandle;
    }
    if (fields.maxHops !== undefined && Number.isFinite(fields.maxHops) && fields.maxHops >= 0) {
      patch.maxHops = Math.min(20, Math.floor(fields.maxHops));
    }
    if (fields.verifyCommand !== undefined) {
      patch.verifyCommand = fields.verifyCommand?.trim() || null;
    }
    const updated = this.db.updateRoom(roomId, patch);
    this.emit(roomId, "room", updated as unknown as Record<string, unknown>);
    return updated;
  }

  async archiveRoom(roomId: number): Promise<WarRoom> {
    this.requireRoom(roomId);
    if (this.hasActiveTasks(roomId)) {
      await this.stopRoom(roomId);
    }
    const archived = this.db.updateRoom(roomId, {
      archived: true,
      writerHandle: null,
      mode: "discuss",
    });
    this.emit(roomId, "room", archived as unknown as Record<string, unknown>);
    return archived;
  }

  addParticipant(roomId: number, input: WarRoomParticipantInput): WarRoomParticipant {
    this.requireRoom(roomId);
    const handle = input.handle.trim().toLowerCase();
    if (!/^[a-z][a-z0-9_-]{0,31}$/.test(handle)) {
      throw new Error(`Invalid participant handle: ${handle}`);
    }
    if (handle === "all" || handle === "user" || handle === "system") {
      throw new Error(`Reserved participant handle: ${handle}`);
    }
    if (this.db.getParticipant(roomId, handle)) {
      throw new Error(`Participant @${handle} already exists in room ${roomId}`);
    }
    if (!input.providerInstanceId.trim() || !input.model.trim()) {
      throw new Error(`Participant @${handle} requires providerInstanceId and model`);
    }
    const added = this.db.addParticipant(roomId, { ...input, handle });
    this.emit(roomId, "participant", added as unknown as Record<string, unknown>);
    this.post({
      roomId,
      authorType: "system",
      authorHandle: "system",
      body: `Added @${added.handle} (${added.providerInstanceId}/${added.model}) to the squad.`,
    });
    return added;
  }

  updateParticipantConfig(
    roomId: number,
    handle: string,
    fields: {
      readonly displayName?: string;
      readonly providerInstanceId?: string;
      readonly model?: string;
      readonly roleSummary?: string;
      readonly enabled?: boolean;
    },
  ): WarRoomParticipant {
    const room = this.requireRoom(roomId);
    const existing = this.db.getParticipant(roomId, handle);
    if (!existing) throw new Error(`Participant @${handle} not found in room ${roomId}`);
    const providerChanged =
      fields.providerInstanceId !== undefined &&
      fields.providerInstanceId !== existing.providerInstanceId;
    const updated = this.updateParticipant(roomId, handle, {
      ...fields,
      // Switching provider requires starting a fresh thread on the next turn.
      ...(providerChanged ? { threadId: null } : {}),
    });
    if (fields.enabled === false && room.writerHandle === handle) {
      this.setWriter(roomId, null);
    }
    return updated;
  }

  removeParticipant(roomId: number, handle: string): void {
    const room = this.requireRoom(roomId);
    const existing = this.db.getParticipant(roomId, handle);
    if (!existing) throw new Error(`Participant @${handle} not found in room ${roomId}`);
    const remaining = this.db.listParticipants(roomId).filter((p) => p.handle !== handle);
    if (remaining.length === 0) {
      throw new Error("Cannot remove the last participant in a room");
    }
    if (room.writerHandle === handle) {
      this.setWriter(roomId, null);
    }
    if (room.leadHandle === handle) {
      const nextLead = remaining.find((p) => p.enabled) ?? remaining[0]!;
      this.updateRoomSettings(roomId, { leadHandle: nextLead.handle });
    }
    this.db.removeParticipant(roomId, handle);
    this.emit(roomId, "participant", { roomId, handle, removed: true });
    this.post({
      roomId,
      authorType: "system",
      authorHandle: "system",
      body: `Removed @${handle} from the squad.`,
    });
  }

  private routeUserMessage(
    room: WarRoom,
    participants: ReadonlyArray<WarRoomParticipant>,
    mentions: ReadonlyArray<string>,
  ): { woken: string[]; hint: string | null } {
    const enabled = participants.filter((p) => p.enabled).map((p) => p.handle);
    const enabledSet = new Set(enabled);
    if (mentions.includes("all")) return { woken: enabled, hint: null };
    const peerMentions = mentions.filter((m) => m !== "user" && enabledSet.has(m));
    if (peerMentions.length > 0) return { woken: peerMentions, hint: null };
    if (mentions.length > 0) return { woken: [], hint: null };
    const defaultTarget =
      room.mode === "implement" && room.writerHandle ? room.writerHandle : room.leadHandle;
    if (enabledSet.has(defaultTarget)) {
      return { woken: [defaultTarget], hint: null };
    }
    return {
      woken: [],
      hint: `Default target @${defaultTarget} is disabled — mention an enabled @handle, @all, or run Debate.`,
    };
  }

  postUserMessage(roomId: number, body: string): PostResult {
    let room = this.requireRoom(roomId);
    if (room.status === "stopped") {
      room = this.setRoomStatus(roomId, "idle");
    }
    const participants = this.db.listParticipants(roomId);
    const known = participants.map((p) => p.handle);
    const mentions = parseMentions(body, known);
    const message = this.post({
      roomId,
      authorType: "user",
      authorHandle: "user",
      body,
      mentions,
    });
    const { woken, hint } = this.routeUserMessage(room, participants, mentions);
    if (hint) {
      this.post({ roomId, authorType: "system", authorHandle: "system", body: hint });
    }
    if (woken.length > 0) {
      this.spawn(roomId, () => this.runWave(roomId, message.seq, woken, 0));
    }
    return { message, woken, hint };
  }

  /** Mid-turn post initiated by an agent via WarRoom MCP tools: preserves agent identity and respects maxHops. */
  postAgentMcpMessage(roomId: number, authorHandle: string, body: string): PostResult {
    const room = this.requireRoom(roomId);
    if (room.status === "stopped") {
      throw new Error(`War room ${roomId} is stopped`);
    }
    const participants = this.db.listParticipants(roomId);
    const known = participants.map((p) => p.handle);
    const enabledOrder = participants.filter((p) => p.enabled).map((p) => p.handle);
    const enabledSet = new Set(enabledOrder);
    const mentions = parseMentions(body, known);
    const message = this.post({
      roomId,
      authorType: "agent",
      authorHandle,
      roundLabel: "mcp",
      body,
      mentions,
    });

    const targets = mentions.includes("all")
      ? enabledOrder.filter((h) => h !== authorHandle)
      : mentions.filter((m) => m !== "user" && m !== authorHandle && enabledSet.has(m));

    if (targets.length === 0) {
      return { message, woken: [], hint: null };
    }
    if (room.maxHops <= 0) {
      const hint = `Hop budget (0) prevented @${authorHandle} from waking peers via MCP.`;
      this.post({ roomId, authorType: "system", authorHandle: "system", body: hint });
      return { message, woken: [], hint };
    }
    this.spawn(roomId, () => this.runWave(roomId, message.seq, targets, 1));
    return { message, woken: targets, hint: null };
  }

  private waitingNotice(p: WarRoomParticipant): string {
    return `@${p.handle} is waiting for an answer inside WarRoom (thread ${p.threadId ?? "none"}); open the thread to respond, then click Reset. Not sent.`;
  }

  private async probePendingQuestion(
    threadId: string | null,
  ): Promise<{ pendingQuestion: boolean; runtimeMode: string | null }> {
    if (!threadId) return { pendingQuestion: false, runtimeMode: null };
    try {
      const snap = await this.driver.readSession(threadId);
      return { pendingQuestion: snap.pendingQuestion, runtimeMode: snap.runtimeMode };
    } catch {
      return { pendingQuestion: false, runtimeMode: null };
    }
  }

  private async runTurn(input: {
    readonly roomId: number;
    readonly handle: string;
    readonly triggerSeq: number;
    readonly hopIndex: number;
    readonly phase: string;
    readonly instruction?: string | null;
    readonly roundLabel?: string | null;
    readonly commit: boolean;
  }): Promise<TurnOutcome | null> {
    const initialRoom = this.db.getRoom(input.roomId);
    if (!initialRoom || initialRoom.status === "stopped") return null;

    return this.lockFor(input.roomId, input.handle).run(async () => {
      const room = this.db.getRoom(input.roomId);
      if (!room || room.status === "stopped") return null;
      const participant = this.db.getParticipant(input.roomId, input.handle);
      if (!participant || !participant.enabled) return null;

      if (participant.state === "waiting_user") {
        this.post({
          roomId: input.roomId,
          authorType: "system",
          authorHandle: "system",
          body: this.waitingNotice(participant),
        });
        return null;
      }

      const participants = this.db.listParticipants(input.roomId);
      const knownHandles = participants.map((p) => p.handle);
      const peers = participants
        .filter((p) => p.enabled && p.handle !== input.handle)
        .map((p) => ({
          handle: p.handle,
          displayName: p.displayName,
          roleSummary: p.roleSummary,
        }));

      const cursorTarget = this.db.latestSeq(input.roomId);
      const delta = this.db.messagesAfter(input.roomId, participant.lastSeenSeq, input.handle);
      const isWriter = room.mode === "implement" && room.writerHandle === input.handle;

      const prompt = buildTurnPrompt({
        bootstrap:
          participant.threadId === null
            ? bootstrapPrompt({
                handle: input.handle,
                peers,
                projectPath: room.projectPath,
                isWriter,
              })
            : null,
        modeLineText: modeLine(room, input.handle),
        projectMemories: this.db.listProjectMemories(room.projectId),
        scratchpad: room.scratchpad,
        pinnedDecisions: this.db.listDecisions(input.roomId),
        deltaMessages: delta,
        instruction: input.instruction ?? null,
      });

      this.updateParticipant(input.roomId, input.handle, { state: "working", lastError: null });
      const runId = this.db.createRun({
        roomId: input.roomId,
        triggerSeq: input.triggerSeq,
        participantHandle: input.handle,
        phase: input.phase,
        hopIndex: input.hopIndex,
      });

      const onProgress = (update: {
        readonly text: string;
        readonly activeTool?: string | null;
      }) => {
        this.emitLive(input.roomId, "stream", {
          handle: input.handle,
          phase: input.phase,
          text: update.text.slice(-2_400),
          activeTool: update.activeTool ?? null,
        });
      };

      const ac = this.trackController(input.roomId);
      let result: DriverTurnResult;
      try {
        if (participant.threadId === null) {
          result = await this.driver.startSession({
            projectId: room.projectId,
            projectPath: room.projectPath,
            title: `[War Room: ${room.name}] @${input.handle}`,
            providerInstanceId: participant.providerInstanceId,
            model: participant.model,
            runtimeMode: isWriter ? "auto-accept-edits" : "approval-required",
            interactionMode: isWriter ? "default" : "plan",
            worktreeBaseRef: participant.worktree,
            initialPrompt: prompt,
            timeoutMs: this.turnTimeoutMs,
            signal: ac.signal,
            onThreadStarted: ({ threadId }) => {
              this.updateParticipant(input.roomId, input.handle, { threadId });
            },
            onProgress,
          });
        } else {
          result = await this.driver.sendAndWait({
            projectId: room.projectId,
            threadId: participant.threadId,
            prompt,
            modelSelection: {
              providerInstanceId: participant.providerInstanceId,
              model: participant.model,
            },
            timeoutMs: this.turnTimeoutMs,
            signal: ac.signal,
            onProgress,
          });
        }
      } catch (err) {
        this.untrackController(input.roomId, ac);
        const aborted = ac.signal.aborted || this.db.getRoom(input.roomId)?.status === "stopped";
        const msg = err instanceof Error ? err.message : String(err);
        if (aborted) {
          this.db.finishRun(runId, "cancelled", "stopped");
          this.updateParticipant(input.roomId, input.handle, { state: "idle" });
          return null;
        }
        this.db.finishRun(runId, "failed", msg);
        this.updateParticipant(input.roomId, input.handle, { state: "error", lastError: msg });
        this.post({
          roomId: input.roomId,
          authorType: "system",
          authorHandle: "system",
          body: `@${input.handle} turn failed: ${msg}`,
        });
        return null;
      } finally {
        this.untrackController(input.roomId, ac);
      }

      const persistFields: Parameters<WarRoomDB["updateParticipant"]>[2] = {};
      if (result.threadId) persistFields.threadId = result.threadId;
      if (result.runtimeMode !== null) persistFields.runtimeMode = result.runtimeMode;

      if (result.status === "cancelled" || this.db.getRoom(input.roomId)?.status === "stopped") {
        this.db.finishRun(runId, "cancelled", result.errorText ?? "stopped");
        this.updateParticipant(input.roomId, input.handle, { ...persistFields, state: "idle" });
        return null;
      }

      if (result.status === "completed") {
        this.updateParticipant(input.roomId, input.handle, {
          ...persistFields,
          state: "idle",
          lastError: null,
        });
        this.db.finishRun(runId, "completed", null);
        const mentions = parseMentions(result.replyText, knownHandles);
        const outcome: TurnOutcome = {
          handle: input.handle,
          replyText: result.replyText,
          cursorTarget,
          runId: result.runId,
          mentions,
        };
        if (input.commit) {
          this.post({
            roomId: input.roomId,
            authorType: "agent",
            authorHandle: input.handle,
            body: outcome.replyText,
            mentions: outcome.mentions,
            roundLabel: input.roundLabel ?? null,
            t3RunId: outcome.runId,
          });
          const advanced = this.db.advanceCursor(input.roomId, input.handle, outcome.cursorTarget);
          this.emit(input.roomId, "participant", advanced as unknown as Record<string, unknown>);
        }
        return outcome;
      }

      if (result.status === "waiting_user") {
        const updated = this.updateParticipant(input.roomId, input.handle, {
          ...persistFields,
          state: "waiting_user",
          lastError: result.errorText,
        });
        this.db.finishRun(runId, "waiting_user", result.errorText);
        this.post({
          roomId: input.roomId,
          authorType: "system",
          authorHandle: "system",
          body: this.waitingNotice(updated),
        });
        return null;
      }

      if (result.status === "timed_out") {
        const probe = await this.probePendingQuestion(result.threadId || participant.threadId);
        if (probe.pendingQuestion) {
          if (probe.runtimeMode !== null) persistFields.runtimeMode = probe.runtimeMode;
          const updated = this.updateParticipant(input.roomId, input.handle, {
            ...persistFields,
            state: "waiting_user",
            lastError: result.errorText ?? "Waiting for user answer in WarRoom",
          });
          this.db.finishRun(runId, "waiting_user", updated.lastError);
          this.post({
            roomId: input.roomId,
            authorType: "system",
            authorHandle: "system",
            body: this.waitingNotice(updated),
          });
          return null;
        }
      }

      const errText = result.errorText ?? `turn ended with status ${result.status}`;
      this.updateParticipant(input.roomId, input.handle, {
        ...persistFields,
        state: "error",
        lastError: errText,
      });
      this.db.finishRun(runId, result.status, errText);
      this.post({
        roomId: input.roomId,
        authorType: "system",
        authorHandle: "system",
        body: `@${input.handle} turn ${result.status}: ${errText}`,
      });
      return null;
    });
  }

  private async runWave(
    roomId: number,
    triggerSeq: number,
    handles: ReadonlyArray<string>,
    hopIndex: number,
  ): Promise<void> {
    const outcomes = (
      await Promise.all(
        handles.map((handle) =>
          this.runTurn({
            roomId,
            handle,
            triggerSeq,
            hopIndex,
            phase: "chat",
            commit: true,
          }),
        ),
      )
    ).filter((o): o is TurnOutcome => o !== null);

    const room = this.db.getRoom(roomId);
    if (!room || room.status === "stopped") return;

    const participants = this.db.listParticipants(roomId);
    const byHandle = new Map(participants.map((p) => [p.handle, p]));
    const enabledOrder = participants.filter((p) => p.enabled).map((p) => p.handle);
    const enabledSet = new Set(enabledOrder);

    const followups: string[] = [];
    const seen = new Set<string>();
    for (const outcome of outcomes) {
      const targets = outcome.mentions.includes("all")
        ? enabledOrder.filter((h) => h !== outcome.handle)
        : outcome.mentions.filter((m) => enabledSet.has(m) && m !== outcome.handle);
      for (const target of targets) {
        if (seen.has(target)) continue;
        seen.add(target);
        const p = byHandle.get(target);
        if (p && p.state === "waiting_user") {
          this.post({
            roomId,
            authorType: "system",
            authorHandle: "system",
            body: this.waitingNotice(p),
          });
          continue;
        }
        followups.push(target);
      }
    }

    if (followups.length === 0) return;
    if (hopIndex < room.maxHops) {
      await this.runWave(roomId, triggerSeq, followups, hopIndex + 1);
    } else {
      this.post({
        roomId,
        authorType: "system",
        authorHandle: "system",
        body: `Hop budget (${room.maxHops}) reached — control returned to @user.`,
      });
    }
  }

  startDebate(
    roomId: number,
    prompt: string,
    synthesis = true,
    options?: { readonly fastConsensus?: boolean },
  ): WarRoomMessage {
    const room = this.requireRoom(roomId);
    if (this.hasActiveTasks(roomId)) {
      throw new RoomBusyError(`War room ${roomId} is currently busy`);
    }
    if (room.status === "stopped") {
      this.setRoomStatus(roomId, "idle");
    }
    const fastConsensus = options?.fastConsensus === true;
    const msg = this.post({
      roomId,
      authorType: "user",
      authorHandle: "user",
      body: prompt,
      roundLabel: fastConsensus ? "fast-debate" : "debate",
    });
    this.spawn(roomId, () => this.executeDebate(roomId, msg.seq, synthesis, fastConsensus));
    return msg;
  }

  async runDebate(
    roomId: number,
    prompt: string,
    synthesis = true,
    options?: { readonly fastConsensus?: boolean },
  ): Promise<WarRoomMessage> {
    const msg = this.startDebate(roomId, prompt, synthesis, options);
    await this.waitIdle(roomId);
    return msg;
  }

  private async executeDebate(
    roomId: number,
    triggerSeq: number,
    synthesis: boolean,
    fastConsensus = false,
  ): Promise<void> {
    const room = this.db.getRoom(roomId);
    if (!room || room.status === "stopped") return;

    const order = this.db
      .listParticipants(roomId, true)
      .filter((p) => p.state !== "waiting_user")
      .map((p) => p.handle);
    if (order.length === 0) {
      this.post({
        roomId,
        authorType: "system",
        authorHandle: "system",
        body: "Debate skipped: no eligible enabled participants.",
      });
      return;
    }

    // Round 1: blind parallel critique (commit only after all settle).
    const r1Raw = await Promise.all(
      order.map((handle) =>
        this.runTurn({
          roomId,
          handle,
          triggerSeq,
          hopIndex: 0,
          phase: "round1",
          instruction: ROUND1_INSTRUCTION,
          roundLabel: "round1",
          commit: false,
        }),
      ),
    );
    const r1Map = new Map(
      r1Raw.filter((o): o is TurnOutcome => o !== null).map((o) => [o.handle, o]),
    );
    const r1Succeeded: string[] = [];
    for (const handle of order) {
      const outcome = r1Map.get(handle);
      if (!outcome) continue;
      this.post({
        roomId,
        authorType: "agent",
        authorHandle: handle,
        body: outcome.replyText,
        mentions: outcome.mentions,
        roundLabel: "round1",
        t3RunId: outcome.runId,
      });
      const updated = this.db.advanceCursor(roomId, handle, outcome.cursorTarget);
      this.emit(roomId, "participant", updated as unknown as Record<string, unknown>);
      r1Succeeded.push(handle);
    }

    if (this.db.getRoom(roomId)?.status === "stopped") return;

    // Round 2: simultaneous rebuttal using peer Round 1 deltas (skipped in fastConsensus mode).
    if (fastConsensus) {
      this.post({
        roomId,
        authorType: "system",
        authorHandle: "system",
        body: "Fast Debate mode: skipping Round 2 rebuttal and proceeding directly to Chairman Synthesis.",
      });
    } else if (r1Succeeded.length >= 2) {
      const r2Raw = await Promise.all(
        r1Succeeded.map((handle) =>
          this.runTurn({
            roomId,
            handle,
            triggerSeq,
            hopIndex: 0,
            phase: "round2",
            instruction: ROUND2_INSTRUCTION,
            roundLabel: "round2",
            commit: false,
          }),
        ),
      );
      const r2Map = new Map(
        r2Raw.filter((o): o is TurnOutcome => o !== null).map((o) => [o.handle, o]),
      );
      for (const handle of r1Succeeded) {
        const outcome = r2Map.get(handle);
        if (!outcome) continue;
        this.post({
          roomId,
          authorType: "agent",
          authorHandle: handle,
          body: outcome.replyText,
          mentions: outcome.mentions,
          roundLabel: "round2",
          t3RunId: outcome.runId,
        });
        const updated = this.db.advanceCursor(roomId, handle, outcome.cursorTarget);
        this.emit(roomId, "participant", updated as unknown as Record<string, unknown>);
      }
    } else {
      this.post({
        roomId,
        authorType: "system",
        authorHandle: "system",
        body: `Round 2 skipped: fewer than 2 participants succeeded in Round 1 (${r1Succeeded.length} succeeded).`,
      });
    }

    const refreshed = this.db.getRoom(roomId);
    if (!refreshed || refreshed.status === "stopped") return;

    if (synthesis) {
      const lead = this.db.getParticipant(roomId, refreshed.leadHandle);
      if (lead && lead.enabled && lead.state !== "waiting_user") {
        const synthOutcome = await this.runTurn({
          roomId,
          handle: lead.handle,
          triggerSeq,
          hopIndex: 0,
          phase: "synthesis",
          instruction: SYNTHESIS_INSTRUCTION,
          roundLabel: "synthesis",
          commit: true,
        });
        if (synthOutcome?.replyText) {
          this.updateRoomScratchpad(roomId, synthOutcome.replyText.slice(0, 1_400));
        }
      } else {
        this.post({
          roomId,
          authorType: "system",
          authorHandle: "system",
          body: `Synthesis skipped: lead @${refreshed.leadHandle} is unavailable.`,
        });
      }
    }

    if (this.db.getRoom(roomId)?.status !== "stopped") {
      this.post({
        roomId,
        authorType: "system",
        authorHandle: "system",
        body: "Debate complete — control returned to @user.",
      });
    }
  }

  setWriter(roomId: number, handle: string | null): WarRoom {
    const room = this.requireRoom(roomId);
    if (handle === null) {
      const prevWriter = room.writerHandle;
      const updated = this.db.updateRoom(roomId, { mode: "discuss", writerHandle: null });
      // Reset the former writer's thread so its next DISCUSS turn starts fresh in read-only plan mode.
      if (prevWriter) {
        const prev = this.db.getParticipant(roomId, prevWriter);
        if (prev?.threadId && prev.runtimeMode !== "approval-required") {
          this.updateParticipant(roomId, prevWriter, {
            threadId: null,
            runtimeMode: "approval-required",
          });
        }
      }
      this.emit(roomId, "room", updated as unknown as Record<string, unknown>);
      this.post({
        roomId,
        authorType: "system",
        authorHandle: "system",
        body: "Writer cleared — DISCUSS mode (read-only plan mode).",
      });
      return updated;
    }

    const participant = this.db.getParticipant(roomId, handle);
    if (!participant || !participant.enabled) {
      throw new Error(`Writer @${handle} must be an enabled participant in room ${roomId}`);
    }

    const targetPath = normProjectPath(room.projectPath);
    for (const other of this.db.listRooms()) {
      if (other.id === roomId || !other.writerHandle) continue;
      if (normProjectPath(other.projectPath) !== targetPath) continue;
      const otherWriter = this.db.getParticipant(other.id, other.writerHandle);
      const wtA = (participant.worktree ?? "").trim();
      const wtB = (otherWriter?.worktree ?? "").trim();
      if (!(wtA && wtB && wtA !== wtB)) {
        throw new WriterConflictError(
          `Project ${room.projectPath} already has writer @${other.writerHandle} in room "${other.name}" without distinct worktrees.`,
        );
      }
    }

    const prevWriter = room.writerHandle;
    const updated = this.db.updateRoom(roomId, { mode: "implement", writerHandle: handle });
    // Cycle threads whose provider permission mode no longer matches their new writer/reviewer role.
    if (prevWriter && prevWriter !== handle) {
      const demoted = this.db.getParticipant(roomId, prevWriter);
      if (demoted?.threadId && demoted.runtimeMode !== "approval-required") {
        this.updateParticipant(roomId, prevWriter, {
          threadId: null,
          runtimeMode: "approval-required",
        });
      }
    }
    if (participant.threadId && participant.runtimeMode !== "auto-accept-edits") {
      this.updateParticipant(roomId, handle, {
        threadId: null,
        runtimeMode: "auto-accept-edits",
      });
    }
    this.emit(roomId, "room", updated as unknown as Record<string, unknown>);
    this.post({
      roomId,
      authorType: "system",
      authorHandle: "system",
      body: `Writer set to @${handle} — IMPLEMENT mode.`,
    });
    return updated;
  }

  resetParticipant(roomId: number, handle: string): WarRoomParticipant {
    this.requireRoom(roomId);
    const updated = this.updateParticipant(roomId, handle, { state: "idle", lastError: null });
    this.post({
      roomId,
      authorType: "system",
      authorHandle: "system",
      body: `@${handle} state reset to idle.`,
    });
    return updated;
  }

  retryParticipant(roomId: number, handle: string): WarRoomParticipant {
    const room = this.requireRoom(roomId);
    const p = this.db.getParticipant(roomId, handle);
    if (!p) throw new Error(`Participant @${handle} not found`);
    if (!p.enabled) throw new Error(`Participant @${handle} is muted`);
    const messages = this.db.listMessages(roomId);
    const triggerMsg =
      [...messages].reverse().find((m) => m.authorType === "user") ??
      [...messages].reverse().find((m) => m.authorType !== "system") ??
      null;
    const updated = this.updateParticipant(roomId, handle, { state: "idle", lastError: null });
    if (room.status === "stopped") {
      this.setRoomStatus(roomId, "idle");
    }
    const triggerSeq = triggerMsg?.seq ?? this.db.latestSeq(roomId);
    this.post({
      roomId,
      authorType: "system",
      authorHandle: "system",
      body: `Retrying @${handle}${triggerMsg ? ` on #${triggerMsg.seq}` : ""}...`,
    });
    void this.spawn(roomId, async () => {
      await this.runTurn({
        roomId,
        handle,
        triggerSeq,
        hopIndex: 0,
        phase: "retry",
        roundLabel: "retry",
        instruction: triggerMsg
          ? `Retry responding to message #${triggerMsg.seq}.`
          : "Respond concisely to the current room context.",
        commit: true,
      });
    });
    return updated;
  }

  async refreshParticipant(roomId: number, handle: string): Promise<WarRoomParticipant> {
    this.requireRoom(roomId);
    const p = this.db.getParticipant(roomId, handle);
    if (!p) throw new Error(`Participant @${handle} not found`);
    if (!p.threadId) return p;
    const snap = await this.driver.readSession(p.threadId);
    const fields: Parameters<WarRoomDB["updateParticipant"]>[2] = {};
    if (snap.runtimeMode !== null) fields.runtimeMode = snap.runtimeMode;
    if (snap.pendingQuestion) fields.state = "waiting_user";
    return Object.keys(fields).length > 0 ? this.updateParticipant(roomId, handle, fields) : p;
  }

  // --- Shared Task Board + Parallel Git Worktree Delegation + Diff Review ---

  // Pinned Decisions (Shared Room Memory / ADRs)

  pinDecision(
    roomId: number,
    input: {
      readonly title: string;
      readonly body: string;
      readonly sourceSeq?: number | null;
      readonly pinnedBy?: string;
    },
  ): WarRoomDecision {
    this.requireRoom(roomId);
    if (!input.title.trim() || !input.body.trim()) {
      throw new Error("Decision title and body are required");
    }
    const decision = this.db.createDecision({
      roomId,
      sourceSeq: input.sourceSeq ?? null,
      title: input.title,
      body: input.body,
      pinnedBy: input.pinnedBy ?? "user",
    });
    this.emit(roomId, "decision", decision as unknown as Record<string, unknown>);
    this.post({
      roomId,
      authorType: "system",
      authorHandle: "system",
      body: `Pinned ADR #${decision.id}: "${decision.title}" (injected into future turns & tasks).`,
    });
    return decision;
  }

  deleteDecision(roomId: number, decisionId: number): void {
    this.requireRoom(roomId);
    this.db.deleteDecision(roomId, decisionId);
    this.emit(roomId, "decision", { id: decisionId, roomId, removed: true });
  }

  createTask(
    roomId: number,
    input: {
      readonly title: string;
      readonly description: string;
      readonly ownerHandle: string;
      readonly reviewerHandle?: string | null;
      readonly baseRef?: string | null;
      readonly branch?: string | null;
      readonly ownedPaths?: ReadonlyArray<string>;
    },
  ): WarRoomTask {
    this.requireRoom(roomId);
    const owner = this.db.getParticipant(roomId, input.ownerHandle);
    if (!owner || !owner.enabled) {
      throw new Error(`Task owner @${input.ownerHandle} must be an enabled participant`);
    }
    if (input.reviewerHandle) {
      const reviewer = this.db.getParticipant(roomId, input.reviewerHandle);
      if (!reviewer || !reviewer.enabled) {
        throw new Error(`Task reviewer @${input.reviewerHandle} must be an enabled participant`);
      }
    }
    // Deduplicate worktree branch name if another task already owns it.
    let desiredBranch = input.branch?.trim() || null;
    if (desiredBranch) {
      const taken = new Set(
        this.db
          .listTasks(roomId)
          .map((t) => t.branch)
          .filter((b): b is string => Boolean(b)),
      );
      if (taken.has(desiredBranch)) {
        let suffix = 2;
        while (taken.has(`${desiredBranch}-${suffix}`)) suffix += 1;
        desiredBranch = `${desiredBranch}-${suffix}`;
      }
    }
    const task = this.db.createTask({
      roomId,
      title: input.title.trim(),
      description: input.description.trim(),
      ownerHandle: input.ownerHandle,
      reviewerHandle: input.reviewerHandle ?? null,
      baseRef: input.baseRef?.trim() || null,
      branch: desiredBranch,
      ownedPaths: input.ownedPaths ?? [],
    });
    this.emit(roomId, "task", task as unknown as Record<string, unknown>);
    const wtNote = task.branch ? ` (worktree branch: ${task.branch})` : "";
    this.post({
      roomId,
      authorType: "system",
      authorHandle: "system",
      body: `Task #${task.id} created: "${task.title}" → @${task.ownerHandle}${wtNote}.`,
    });
    return task;
  }

  updateTaskStatus(roomId: number, taskId: number, status: TaskStatus): WarRoomTask {
    this.requireRoom(roomId);
    const task = this.db.getTask(taskId);
    if (!task || task.roomId !== roomId)
      throw new Error(`Task #${taskId} not found in room ${roomId}`);
    return this.updateTask(roomId, taskId, { status });
  }

  startTask(roomId: number, taskId: number): WarRoomTask {
    let room = this.requireRoom(roomId);
    if (room.status === "stopped") {
      room = this.setRoomStatus(roomId, "idle");
    }
    const task = this.db.getTask(taskId);
    if (!task || task.roomId !== roomId) {
      throw new Error(`Task #${taskId} not found in room ${roomId}`);
    }
    const owner = this.db.getParticipant(roomId, task.ownerHandle);
    if (!owner || !owner.enabled) {
      throw new Error(`Task owner @${task.ownerHandle} is disabled`);
    }
    // Single-writer guard when NOT using a dedicated worktree branch.
    if (!task.baseRef) {
      const activeNonWorktree = this.db
        .listTasks(roomId)
        .find((t) => t.id !== taskId && t.status === "in_progress" && !t.baseRef);
      if (activeNonWorktree) {
        throw new WriterConflictError(
          `Task #${activeNonWorktree.id} (@${activeNonWorktree.ownerHandle}) is already running on the main checkout. Assign a worktree baseRef/branch to run tasks in parallel.`,
        );
      }
    }

    const updated = this.updateTask(roomId, taskId, { status: "in_progress" });
    this.spawn(roomId, async () => {
      await this.executeTask(roomId, taskId);
    });
    return updated;
  }

  async runTask(roomId: number, taskId: number): Promise<WarRoomTask> {
    this.startTask(roomId, taskId);
    await this.waitIdle(roomId);
    return this.db.getTask(taskId)!;
  }

  private async executeTask(
    roomId: number,
    taskId: number,
    options?: {
      readonly fixFeedback?: string | null;
      readonly conflictFiles?: ReadonlyArray<string> | null;
    },
  ): Promise<boolean> {
    const room = this.db.getRoom(roomId);
    const task = this.db.getTask(taskId);
    if (!room || !task || room.status === "stopped") return false;
    const owner = this.db.getParticipant(roomId, task.ownerHandle);
    if (!owner) return false;

    const recent = this.db.listMessages(roomId).slice(-12);
    const prompt = buildTaskPrompt({
      room,
      task,
      recentMessages: recent,
      projectMemories: this.db.listProjectMemories(room.projectId),
      pinnedDecisions: this.db.listDecisions(roomId),
      fixFeedback: options?.fixFeedback ?? null,
      verifyOutput: task.verifyStatus === "failed" ? task.verifyOutput : null,
      conflictFiles: options?.conflictFiles ?? null,
    });

    const runId = this.db.createRun({
      roomId,
      triggerSeq: this.db.latestSeq(roomId),
      participantHandle: owner.handle,
      phase: options?.fixFeedback ? `task-fix:${taskId}` : `task:${taskId}`,
      hopIndex: 0,
    });
    const onProgress = (update: { readonly text: string; readonly activeTool?: string | null }) => {
      this.emitLive(roomId, "stream", {
        handle: owner.handle,
        phase: `task:${taskId}`,
        taskId,
        text: update.text.slice(-2_400),
        activeTool: update.activeTool ?? null,
      });
    };
    const ac = this.trackController(roomId);

    try {
      const result = task.threadId
        ? await this.driver.sendAndWait({
            projectId: room.projectId,
            threadId: task.threadId,
            prompt,
            modelSelection: {
              providerInstanceId: owner.providerInstanceId,
              model: owner.model,
            },
            timeoutMs: this.turnTimeoutMs,
            signal: ac.signal,
            onProgress,
          })
        : await this.driver.startSession({
            projectId: room.projectId,
            projectPath: room.projectPath,
            title: `[Task #${task.id}] ${task.title}`,
            providerInstanceId: owner.providerInstanceId,
            model: owner.model,
            runtimeMode: "auto-accept-edits",
            interactionMode: "default",
            worktreeBaseRef: task.baseRef,
            worktreeBranch: task.branch ?? (task.baseRef ? `war-room/task-${task.id}` : null),
            initialPrompt: prompt,
            timeoutMs: this.turnTimeoutMs,
            signal: ac.signal,
            onThreadStarted: ({ threadId, worktreePath }) => {
              this.updateTask(roomId, taskId, {
                threadId,
                ...(worktreePath ? { worktreePath } : {}),
              });
            },
            onProgress,
          });

      if (result.status === "completed") {
        this.db.finishRun(runId, "completed", null);
        this.updateTask(roomId, taskId, {
          threadId: result.threadId || task.threadId,
          worktreePath: result.worktreePath ?? task.worktreePath,
          status: "in_review",
          summary: result.replyText,
        });
        this.post({
          roomId,
          authorType: "agent",
          authorHandle: owner.handle,
          roundLabel: options?.fixFeedback ? `task-${taskId}-fix` : `task-${taskId}`,
          body: result.replyText,
          t3RunId: result.runId,
        });

        // Check file-ownership lane boundaries if configured.
        const workDir = result.worktreePath ?? task.worktreePath ?? room.projectPath;
        if (task.ownedPaths.length > 0 && this.driver.readWorktreeChangedFiles) {
          const changed = await this.driver
            .readWorktreeChangedFiles(workDir, task.baseRef)
            .catch(() => [] as ReadonlyArray<string>);
          const outOfLane = findOutOfLaneFiles(changed, task.ownedPaths);
          this.updateTask(roomId, taskId, { outOfLaneFiles: outOfLane });
          if (outOfLane.length > 0) {
            this.post({
              roomId,
              authorType: "system",
              authorHandle: "system",
              roundLabel: `lane-warning-${taskId}`,
              body: `Lane boundary warning on Task #${taskId} (@${owner.handle}): modified ${outOfLane.length} file(s) outside [${task.ownedPaths.join(", ")}]: ${outOfLane.slice(0, 8).join(", ")}`,
            });
          }
        }

        // Automatically run the room's Verification Gate if configured.
        const latestRoom = this.db.getRoom(roomId);
        if (latestRoom?.verifyCommand && this.driver.runVerifyCommand) {
          await this.runTaskVerification(roomId, taskId);
        }
        return true;
      }
      this.db.finishRun(runId, result.status, result.errorText);
      this.updateTask(roomId, taskId, {
        threadId: result.threadId || task.threadId,
        worktreePath: result.worktreePath ?? task.worktreePath,
        status: "open",
      });
      this.post({
        roomId,
        authorType: "system",
        authorHandle: "system",
        body: `Task #${taskId} (@${owner.handle}) ended with status ${result.status}: ${result.errorText ?? "no details"}`,
      });
      return false;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.db.finishRun(runId, ac.signal.aborted ? "cancelled" : "failed", msg);
      this.updateTask(roomId, taskId, { status: "open" });
      this.post({
        roomId,
        authorType: "system",
        authorHandle: "system",
        body: `Task #${taskId} (@${owner.handle}) failed: ${msg}`,
      });
      return false;
    } finally {
      this.untrackController(roomId, ac);
    }
  }

  private async runTaskVerification(
    roomId: number,
    taskId: number,
    overrideCommand?: string | null,
  ): Promise<DriverVerifyResult | null> {
    const room = this.db.getRoom(roomId);
    const task = this.db.getTask(taskId);
    const command = overrideCommand?.trim() || room?.verifyCommand?.trim();
    if (!room || !task || !command || !this.driver.runVerifyCommand) return null;

    const cwd = task.worktreePath ?? room.projectPath;
    const res = await this.driver.runVerifyCommand(cwd, command);
    this.updateTask(roomId, taskId, {
      verifyStatus: res.passed ? "passed" : "failed",
      verifyOutput: res.output,
    });
    const secs = (res.durationMs / 1000).toFixed(1);
    const snippet = res.passed
      ? `Verification PASSED for Task #${taskId} (\`${command}\`, ${secs}s).`
      : `Verification FAILED (exit ${res.exitCode}) for Task #${taskId} (\`${command}\`, ${secs}s):\n\`\`\`\n${res.output.slice(0, 1_500)}\n\`\`\``;
    this.post({
      roomId,
      authorType: "system",
      authorHandle: "system",
      roundLabel: `verify-${taskId}`,
      body: snippet,
    });
    return res;
  }

  async verifyTask(
    roomId: number,
    taskId: number,
    overrideCommand?: string | null,
  ): Promise<{ readonly task: WarRoomTask; readonly result: DriverVerifyResult }> {
    const room = this.requireRoom(roomId);
    const task = this.db.getTask(taskId);
    if (!task || task.roomId !== roomId) {
      throw new Error(`Task #${taskId} not found in room ${roomId}`);
    }
    const command = overrideCommand?.trim() || room.verifyCommand?.trim();
    if (!command) {
      throw new Error("No verification command configured for this room");
    }
    if (!this.driver.runVerifyCommand) {
      throw new Error("Active driver does not support verification commands");
    }
    const result = await this.runTaskVerification(roomId, taskId, command);
    return { task: this.db.getTask(taskId)!, result: result! };
  }

  async getTaskDiff(
    roomId: number,
    taskId: number,
  ): Promise<{
    readonly taskId: number;
    readonly branch: string | null;
    readonly baseRef: string | null;
    readonly worktreePath: string | null;
    readonly stat: string;
    readonly diff: string;
  }> {
    const room = this.requireRoom(roomId);
    const task = this.db.getTask(taskId);
    if (!task || task.roomId !== roomId) {
      throw new Error(`Task #${taskId} not found in room ${roomId}`);
    }
    const cwd = task.worktreePath ?? room.projectPath;
    const [diff, stat] = await Promise.all([
      this.driver.readWorktreeDiff
        ? this.driver.readWorktreeDiff(cwd, task.baseRef).catch(() => "")
        : Promise.resolve(""),
      this.driver.readWorktreeDiffStat
        ? this.driver.readWorktreeDiffStat(cwd, task.baseRef).catch(() => "")
        : Promise.resolve(""),
    ]);
    return {
      taskId: task.id,
      branch: task.branch,
      baseRef: task.baseRef,
      worktreePath: task.worktreePath,
      stat,
      diff,
    };
  }

  async mergeTask(
    roomId: number,
    taskId: number,
    options?: { readonly strategy?: "merge" | "squash" },
  ): Promise<{ readonly task: WarRoomTask; readonly result: DriverMergeResult }> {
    const room = this.requireRoom(roomId);
    const task = this.db.getTask(taskId);
    if (!task || task.roomId !== roomId) {
      throw new Error(`Task #${taskId} not found in room ${roomId}`);
    }
    if (!task.branch) {
      throw new Error(`Task #${taskId} does not have a dedicated Git worktree branch to merge`);
    }
    if (!this.driver.mergeWorktreeBranch) {
      throw new Error("Active driver does not support Git branch merging");
    }
    const result = await this.driver.mergeWorktreeBranch({
      repoPath: room.projectPath,
      worktreePath: task.worktreePath,
      branch: task.branch,
      baseRef: task.baseRef,
      strategy: options?.strategy ?? "merge",
      commitMessage: `Task #${task.id}: ${task.title} (@${task.ownerHandle})`,
    });
    if (result.merged) {
      this.updateTask(roomId, taskId, {
        status: "done",
        mergedAt: new Date().toISOString(),
        mergeCommitHash: result.commitHash,
      });
      this.post({
        roomId,
        authorType: "system",
        authorHandle: "system",
        roundLabel: `merge-${taskId}`,
        body: `Task #${taskId} merged: ${result.message}`,
      });
    } else {
      const conflicts = result.conflictFiles?.length
        ? `\nConflicting files: ${result.conflictFiles.join(", ")}`
        : "";
      this.post({
        roomId,
        authorType: "system",
        authorHandle: "system",
        roundLabel: `merge-${taskId}`,
        body: `Task #${taskId} merge failed: ${result.message}${conflicts}`,
      });
    }
    return { task: this.db.getTask(taskId)!, result };
  }

  async undoMergeTask(
    roomId: number,
    taskId: number,
  ): Promise<{ readonly task: WarRoomTask; readonly result: DriverUndoMergeResult }> {
    const room = this.requireRoom(roomId);
    const task = this.db.getTask(taskId);
    if (!task || task.roomId !== roomId) {
      throw new Error(`Task #${taskId} not found in room ${roomId}`);
    }
    if (!task.mergeCommitHash) {
      throw new Error(`Task #${taskId} has no recorded merge commit hash to undo`);
    }
    if (!this.driver.undoWorktreeMerge) {
      throw new Error("Active driver does not support undoing merges");
    }
    const result = await this.driver.undoWorktreeMerge({
      repoPath: room.projectPath,
      commitHash: task.mergeCommitHash,
      baseRef: task.baseRef,
    });
    if (result.reverted) {
      this.updateTask(roomId, taskId, {
        status: "in_review",
        mergedAt: null,
        mergeCommitHash: null,
      });
      this.post({
        roomId,
        authorType: "system",
        authorHandle: "system",
        roundLabel: `undo-merge-${taskId}`,
        body: `Task #${taskId} merge undone: ${result.message}`,
      });
    } else {
      this.post({
        roomId,
        authorType: "system",
        authorHandle: "system",
        roundLabel: `undo-merge-${taskId}`,
        body: `Task #${taskId} undo-merge failed: ${result.message}`,
      });
    }
    return { task: this.db.getTask(taskId)!, result };
  }

  async openTaskPr(
    roomId: number,
    taskId: number,
  ): Promise<{ readonly task: WarRoomTask; readonly result: DriverOpenPrResult }> {
    const room = this.requireRoom(roomId);
    const task = this.db.getTask(taskId);
    if (!task || task.roomId !== roomId) {
      throw new Error(`Task #${taskId} not found in room ${roomId}`);
    }
    if (!task.branch) {
      throw new Error(`Task #${taskId} has no dedicated Git branch for a Pull Request`);
    }
    if (!this.driver.openWorktreePr) {
      throw new Error("Active driver does not support opening Pull Requests");
    }
    const decisions = this.db.listDecisions(roomId);
    const bodyParts: string[] = [
      `## WarRoom Task #${task.id}: ${task.title}`,
      `- **Owner:** @${task.ownerHandle}`,
      ...(task.reviewerHandle ? [`- **Reviewer:** @${task.reviewerHandle}`] : []),
      ...(task.reviewVerdict ? [`- **Review Verdict:** ${task.reviewVerdict}`] : []),
      ...(task.verifyStatus ? [`- **Verification Gate:** ${task.verifyStatus.toUpperCase()}`] : []),
      "",
      "### Specification",
      task.description,
    ];
    if (task.summary) {
      bodyParts.push("", "### Implementation Summary", task.summary.slice(0, 3_000));
    }
    if (decisions.length > 0) {
      bodyParts.push(
        "",
        "### Linked WarRoom Decisions (ADRs)",
        ...decisions.slice(-5).map((d) => `- **ADR #${d.id}: ${d.title}**`),
      );
    }
    const result = await this.driver.openWorktreePr({
      repoPath: room.projectPath,
      worktreePath: task.worktreePath,
      branch: task.branch,
      baseRef: task.baseRef,
      title: `Task #${task.id}: ${task.title}`,
      body: bodyParts.join("\n"),
    });
    if (result.url) {
      this.updateTask(roomId, taskId, { prUrl: result.url });
    }
    this.post({
      roomId,
      authorType: "system",
      authorHandle: "system",
      roundLabel: `pr-${taskId}`,
      body: result.message,
    });
    return { task: this.db.getTask(taskId)!, result };
  }

  async checkTaskMergeReadiness(roomId: number, taskId: number): Promise<DriverMergeReadiness> {
    const room = this.requireRoom(roomId);
    const task = this.db.getTask(taskId);
    if (!task || task.roomId !== roomId) {
      throw new Error(`Task #${taskId} not found in room ${roomId}`);
    }
    if (!task.branch) {
      return {
        status: "unknown",
        conflictFiles: [],
        message: "Task has no dedicated Git branch",
      };
    }
    if (!this.driver.checkWorktreeMergeReadiness) {
      return {
        status: "unknown",
        conflictFiles: [],
        message: "Active driver does not support merge dry-run checks",
      };
    }
    return this.driver.checkWorktreeMergeReadiness({
      repoPath: room.projectPath,
      worktreePath: task.worktreePath,
      branch: task.branch,
      baseRef: task.baseRef,
    });
  }

  startResolveTaskConflicts(
    roomId: number,
    taskId: number,
    conflictFiles?: ReadonlyArray<string>,
  ): WarRoomTask {
    let room = this.requireRoom(roomId);
    if (room.status === "stopped") {
      room = this.setRoomStatus(roomId, "idle");
    }
    const task = this.db.getTask(taskId);
    if (!task || task.roomId !== roomId) {
      throw new Error(`Task #${taskId} not found in room ${roomId}`);
    }
    const updated = this.updateTask(roomId, taskId, { status: "in_progress" });
    this.spawn(roomId, async () => {
      let files = conflictFiles ?? [];
      if (files.length === 0) {
        const readiness = await this.checkTaskMergeReadiness(roomId, taskId);
        files = readiness.conflictFiles;
      }
      await this.executeTask(roomId, taskId, {
        conflictFiles: files.length > 0 ? files : ["(see git merge-tree output)"],
      });
    });
    return updated;
  }

  async resolveTaskConflicts(
    roomId: number,
    taskId: number,
    conflictFiles?: ReadonlyArray<string>,
  ): Promise<WarRoomTask> {
    this.startResolveTaskConflicts(roomId, taskId, conflictFiles);
    await this.waitIdle(roomId);
    return this.db.getTask(taskId)!;
  }

  /** Multi-Lens Council Review: runs all idle peer models in parallel with specialized review lenses. */
  startCouncilReview(roomId: number, taskId: number): WarRoomTask {
    let room = this.requireRoom(roomId);
    if (room.status === "stopped") {
      room = this.setRoomStatus(roomId, "idle");
    }
    const task = this.db.getTask(taskId);
    if (!task || task.roomId !== roomId) {
      throw new Error(`Task #${taskId} not found in room ${roomId}`);
    }
    const peers = this.db
      .listParticipants(roomId, true)
      .filter((p) => p.handle !== task.ownerHandle && p.state !== "waiting_user");
    const reviewers = peers.length > 0 ? peers : this.db.listParticipants(roomId, true);
    if (reviewers.length === 0) {
      throw new Error("No enabled reviewers available for Council Review");
    }
    const updated = this.updateTask(roomId, taskId, { status: "in_review" });
    this.spawn(roomId, () =>
      this.executeCouncilReview(
        roomId,
        taskId,
        reviewers.map((r) => r.handle),
      ),
    );
    return updated;
  }

  async councilReviewTask(roomId: number, taskId: number): Promise<WarRoomTask> {
    this.startCouncilReview(roomId, taskId);
    await this.waitIdle(roomId);
    return this.db.getTask(taskId)!;
  }

  private async executeCouncilReview(
    roomId: number,
    taskId: number,
    reviewerHandles: ReadonlyArray<string>,
  ): Promise<void> {
    const room = this.db.getRoom(roomId);
    const task = this.db.getTask(taskId);
    if (!room || !task || room.status === "stopped") return;

    const diffDir = task.worktreePath ?? room.projectPath;
    const diffText = this.driver.readWorktreeDiff
      ? await this.driver.readWorktreeDiff(diffDir, task.baseRef).catch(() => "")
      : "";

    const assignments = reviewerHandles.map((handle, idx) => ({
      handle,
      lens: COUNCIL_REVIEW_LENSES[idx % COUNCIL_REVIEW_LENSES.length]!,
    }));

    this.post({
      roomId,
      authorType: "system",
      authorHandle: "system",
      roundLabel: `council-${taskId}`,
      body: `Starting Multi-Lens Council Review for Task #${taskId}: ${assignments
        .map((a) => `@${a.handle} (${a.lens.label})`)
        .join(", ")}.`,
    });

    const results = await Promise.all(
      assignments.map(async ({ handle, lens }) => {
        const instruction = buildDiffReviewPrompt({
          task,
          diffText,
          verifyStatus: task.verifyStatus,
          verifyOutput: task.verifyOutput,
          lens,
        });
        const outcome = await this.runTurn({
          roomId,
          handle,
          triggerSeq: this.db.latestSeq(roomId),
          hopIndex: 0,
          phase: `council:${taskId}:${lens.id}`,
          instruction,
          roundLabel: `council-${taskId}`,
          commit: true,
        });
        return { handle, lens, outcome };
      }),
    );

    const completed = results.filter((r) => r.outcome !== null);
    if (completed.length === 0) return;

    const verdicts = completed.map((r) => ({
      handle: r.handle,
      lens: r.lens.label,
      verdict: parseReviewVerdict(r.outcome!.replyText),
      blockers: (r.outcome!.replyText.match(/\[BLOCKER\]/gi) ?? []).length,
      warnings: (r.outcome!.replyText.match(/\[WARNING\]/gi) ?? []).length,
    }));
    const allApproved = verdicts.every((v) => v.verdict === "APPROVE");
    const finalVerdict = allApproved ? "APPROVE" : "CHANGES_REQUESTED";

    this.updateTask(roomId, taskId, {
      reviewVerdict: finalVerdict,
      reviewRound: task.reviewRound + 1,
      status: allApproved ? "done" : "in_review",
    });

    const summaryLines = verdicts.map(
      (v) =>
        `- **@${v.handle}** (${v.lens}): \`${v.verdict}\` (${v.blockers} blockers, ${v.warnings} warnings)`,
    );
    this.post({
      roomId,
      authorType: "system",
      authorHandle: "system",
      roundLabel: `council-${taskId}-summary`,
      body: `Council Review for Task #${taskId}: **${finalVerdict}**\n${summaryLines.join("\n")}`,
    });
  }

  startTaskReview(
    roomId: number,
    taskId: number,
    reviewerHandle?: string,
    options?: { readonly autoFixLoop?: boolean; readonly maxRounds?: number },
  ): WarRoomTask {
    let room = this.requireRoom(roomId);
    if (room.status === "stopped") {
      room = this.setRoomStatus(roomId, "idle");
    }
    const task = this.db.getTask(taskId);
    if (!task || task.roomId !== roomId) {
      throw new Error(`Task #${taskId} not found in room ${roomId}`);
    }
    const targetReviewer =
      reviewerHandle ??
      task.reviewerHandle ??
      this.db.listParticipants(roomId, true).find((p) => p.handle !== task.ownerHandle)?.handle;
    if (!targetReviewer) {
      throw new Error("No enabled peer reviewer available for this task");
    }
    const updated = this.updateTask(roomId, taskId, {
      reviewerHandle: targetReviewer,
      status: "in_review",
    });
    const autoFixLoop = options?.autoFixLoop ?? false;
    const maxRounds = Math.max(1, Math.min(4, options?.maxRounds ?? 2));
    this.spawn(roomId, () =>
      this.executeTaskReview(roomId, taskId, targetReviewer, { autoFixLoop, maxRounds }),
    );
    return updated;
  }

  async reviewTask(
    roomId: number,
    taskId: number,
    reviewerHandle?: string,
    options?: { readonly autoFixLoop?: boolean; readonly maxRounds?: number },
  ): Promise<WarRoomTask> {
    this.startTaskReview(roomId, taskId, reviewerHandle, options);
    await this.waitIdle(roomId);
    return this.db.getTask(taskId)!;
  }

  private async executeTaskReview(
    roomId: number,
    taskId: number,
    reviewerHandle: string,
    options?: { readonly autoFixLoop: boolean; readonly maxRounds: number },
  ): Promise<void> {
    const autoFixLoop = options?.autoFixLoop ?? false;
    const maxRounds = options?.maxRounds ?? 2;

    for (let attempt = 0; attempt <= (autoFixLoop ? maxRounds : 0); attempt++) {
      const room = this.db.getRoom(roomId);
      const task = this.db.getTask(taskId);
      if (!room || !task || room.status === "stopped") return;

      const diffDir = task.worktreePath ?? room.projectPath;
      const diffText = this.driver.readWorktreeDiff
        ? await this.driver.readWorktreeDiff(diffDir, task.baseRef).catch(() => "")
        : "";
      const instruction = buildDiffReviewPrompt({
        task,
        diffText,
        verifyStatus: task.verifyStatus,
        verifyOutput: task.verifyOutput,
      });

      const outcome = await this.runTurn({
        roomId,
        handle: reviewerHandle,
        triggerSeq: this.db.latestSeq(roomId),
        hopIndex: 0,
        phase: `review:${taskId}`,
        instruction,
        roundLabel: `review-${taskId}`,
        commit: true,
      });
      if (!outcome) return;

      const verdict = parseReviewVerdict(outcome.replyText);
      const approved = verdict === "APPROVE";
      this.updateTask(roomId, taskId, {
        reviewVerdict: verdict,
        reviewRound: task.reviewRound + 1,
        status: approved ? "done" : "in_review",
      });

      if (approved || !autoFixLoop || attempt >= maxRounds) {
        if (!approved && autoFixLoop && attempt >= maxRounds) {
          this.post({
            roomId,
            authorType: "system",
            authorHandle: "system",
            body: `Task #${taskId} auto-fix loop reached max rounds (${maxRounds}). Control returned to @user.`,
          });
        }
        return;
      }

      // Auto-fix round: send review feedback back to the owner's worktree thread.
      const refreshedRoom = this.db.getRoom(roomId);
      if (!refreshedRoom || refreshedRoom.status === "stopped") return;
      this.post({
        roomId,
        authorType: "system",
        authorHandle: "system",
        body: `Review requested changes on Task #${taskId} — starting auto-fix round ${attempt + 1}/${maxRounds} with @${task.ownerHandle}.`,
      });
      this.updateTask(roomId, taskId, { status: "in_progress" });
      const fixed = await this.executeTask(roomId, taskId, { fixFeedback: outcome.replyText });
      if (!fixed) return;
    }
  }

  startAutoSplitTasks(roomId: number, goal: string, baseRef = "main"): WarRoomMessage {
    const room = this.requireRoom(roomId);
    if (this.hasActiveTasks(roomId)) {
      throw new RoomBusyError(`War room ${roomId} is currently busy`);
    }
    if (room.status === "stopped") {
      this.setRoomStatus(roomId, "idle");
    }
    const msg = this.post({
      roomId,
      authorType: "user",
      authorHandle: "user",
      roundLabel: "auto-split",
      body: `Auto-split goal into parallel tasks: ${goal}`,
    });
    this.spawn(roomId, () => this.executeAutoSplit(roomId, msg.seq, goal, baseRef));
    return msg;
  }

  async autoSplitTasks(
    roomId: number,
    goal: string,
    baseRef = "main",
  ): Promise<ReadonlyArray<WarRoomTask>> {
    this.startAutoSplitTasks(roomId, goal, baseRef);
    await this.waitIdle(roomId);
    return this.db.listTasks(roomId);
  }

  private async executeAutoSplit(
    roomId: number,
    triggerSeq: number,
    goal: string,
    baseRef: string,
  ): Promise<void> {
    const room = this.db.getRoom(roomId);
    if (!room || room.status === "stopped") return;
    const enabled = this.db.listParticipants(roomId, true);
    const handles = enabled.map((p) => p.handle);
    const lead = enabled.find((p) => p.handle === room.leadHandle) ?? enabled[0];
    if (!lead) return;

    const instruction = buildAutoSplitPrompt({ goal, handles, baseRef });
    const outcome = await this.runTurn({
      roomId,
      handle: lead.handle,
      triggerSeq,
      hopIndex: 0,
      phase: "auto-split",
      instruction,
      roundLabel: "auto-split",
      commit: true,
    });
    if (!outcome) return;

    const parsed = parseAutoSplitTasks(outcome.replyText, handles, baseRef);
    if (parsed.length === 0) {
      this.post({
        roomId,
        authorType: "system",
        authorHandle: "system",
        body: "Auto-split did not return a parseable task JSON array. Create tasks manually or re-run.",
      });
      return;
    }
    for (const item of parsed) {
      this.createTask(roomId, item);
    }
  }

  exportMarkdown(roomId: number): string {
    const room = this.requireRoom(roomId, { allowArchived: true });
    const participants = this.db.listParticipants(roomId);
    const messages = this.db.listMessages(roomId);
    const tasks = this.db.listTasks(roomId);
    const decisions = this.db.listDecisions(roomId);

    const lines: string[] = [
      `# WarRoom: ${room.name}`,
      "",
      `- **Project:** \`${room.projectPath}\``,
      `- **Mode:** \`${room.mode}\`${room.writerHandle ? ` (writer: @${room.writerHandle})` : ""}`,
      `- **Lead:** @${room.leadHandle} | **Max Hops:** ${room.maxHops}`,
      `- **Participants:** ${participants.map((p) => `@${p.handle} (${p.providerInstanceId}/${p.model})`).join(", ")}`,
      "",
    ];

    if (decisions.length > 0) {
      lines.push("## Architecture Decisions (ADRs)", "");
      for (const d of decisions) {
        lines.push(`### ADR #${d.id}: ${d.title}`, "", d.body, "");
      }
    }

    if (tasks.length > 0) {
      lines.push("## Delegated Tasks", "");
      for (const t of tasks) {
        const verdict = t.reviewVerdict ? ` [${t.reviewVerdict}]` : "";
        const branch = t.branch ? ` (\`${t.branch}\`)` : "";
        lines.push(
          `- **#${t.id} ${t.title}** — \`${t.status}\`${verdict} · owner: @${t.ownerHandle}${branch}`,
        );
      }
      lines.push("");
    }

    lines.push("## Transcript", "");
    for (const m of messages) {
      const round = m.roundLabel ? ` [${m.roundLabel}]` : "";
      lines.push(`### #${m.seq} @${m.authorHandle}${round} (${m.createdAt})`, "", m.body, "");
    }
    return lines.join("\n");
  }

  // --- 2-Tier Shared Project Memory, Scratchpad, Local Diff Review, Wave Winner, Mission Report ---

  listProjectMemories(projectId: string): ReadonlyArray<ProjectMemoryItem> {
    return this.db.listProjectMemories(projectId);
  }

  saveProjectMemory(input: {
    readonly projectId: string;
    readonly projectPath: string;
    readonly category?: ProjectMemoryCategory;
    readonly title: string;
    readonly body: string;
    readonly pinnedBy?: string;
    readonly notifyRoomId?: number | null;
  }): ProjectMemoryItem {
    if (!input.title.trim() || !input.body.trim()) {
      throw new Error("Memory title and body are required");
    }
    const item = this.db.createProjectMemory(input);
    if (input.notifyRoomId) {
      this.emit(input.notifyRoomId, "project_memory", item as unknown as Record<string, unknown>);
    }
    return item;
  }

  deleteProjectMemory(projectId: string, memoryId: number, notifyRoomId?: number | null): void {
    this.db.deleteProjectMemory(projectId, memoryId);
    if (notifyRoomId) {
      this.emit(notifyRoomId, "project_memory", { id: memoryId, removed: true });
    }
  }

  searchMemory(projectId: string, query: string, limit = 15): ReadonlyArray<MemorySearchHit> {
    return this.db.searchMemory(projectId, query, limit);
  }

  formatProjectMemoryMarkdown(projectId: string, projectName = "Project"): string {
    const items = this.db.listProjectMemories(projectId);
    const lines: string[] = [
      `# ${projectName} — WarRoom Shared Memory`,
      "",
      "_Auto-synced from WarRoom Project Memory Vault. Injected into every WarRoom on this repo._",
      "",
    ];
    for (const item of items) {
      lines.push(
        `## [${item.category.toUpperCase()}] ${item.title}`,
        "",
        item.body,
        "",
        `_Pinned by @${item.pinnedBy} on ${item.createdAt}_`,
        "",
      );
    }
    return lines.join("\n");
  }

  updateRoomScratchpad(roomId: number, scratchpad: string): WarRoom {
    this.requireRoom(roomId);
    const updated = this.db.updateRoom(roomId, { scratchpad: scratchpad.trim().slice(0, 4_000) });
    this.emit(roomId, "room", updated as unknown as Record<string, unknown>);
    return updated;
  }

  async reviewLocalDiff(roomId: number): Promise<WarRoomMessage> {
    const room = this.requireRoom(roomId);
    const enabled = this.db.listParticipants(roomId).filter((p) => p.enabled);
    if (enabled.length === 0) throw new Error("No enabled participants in room");
    if (!this.driver.readLocalWorkingDiff) {
      throw new Error("Driver does not support reading local working diff");
    }
    const { status, stat, diff } = await this.driver.readLocalWorkingDiff(room.projectPath);
    if (!status && !diff.trim()) {
      throw new Error("No uncommitted local changes detected in this repository.");
    }
    const body = [
      "@all LOCAL DIFF RED-TEAM REVIEW: Review my uncommitted local changes below before I commit.",
      "Identify concrete bugs, regressions, security flaws, or missing tests. Tag findings [BLOCKER], [WARNING], or [NIT].",
      "",
      status ? `Git status:\n\`\`\`\n${status}\n\`\`\`` : "",
      stat ? `Diff stat:\n\`\`\`\n${stat}\n\`\`\`` : "",
      diff.trim() ? `Unified diff:\n\`\`\`diff\n${diff}\n\`\`\`` : "",
    ]
      .filter(Boolean)
      .join("\n\n");
    const res = this.postUserMessage(roomId, body);
    return res.message;
  }

  synthesizeWave(
    roomId: number,
    seqs: ReadonlyArray<number>,
    judgeHandle?: string | null,
  ): { readonly judgeHandle: string } {
    const room = this.requireRoom(roomId);
    const allMsgs = this.db.listMessages(roomId);
    const candidates = allMsgs.filter((m) => seqs.includes(m.seq));
    if (candidates.length < 2) {
      throw new Error("Select at least 2 model replies to synthesize a winner.");
    }
    const preferred =
      judgeHandle?.trim() ||
      this.db
        .listParticipants(roomId)
        .find((p) => p.enabled && !candidates.some((c) => c.authorHandle === p.handle))?.handle ||
      room.leadHandle;
    const judge = this.db.getParticipant(roomId, preferred);
    if (!judge || !judge.enabled) {
      throw new Error(`Judge @${preferred} is not available in room ${roomId}`);
    }
    const triggerSeq = candidates.at(-1)!.seq;
    const candidateSummary = candidates
      .map((c) => `--- Option from @${c.authorHandle} (#${c.seq}) ---\n${c.body.slice(0, 3_000)}`)
      .join("\n\n");
    const instruction = [
      `CHAIRMAN'S VERDICT (Wave Judge): Compare the ${candidates.length} candidate answers below, pick the strongest recommendation (or best hybrid), and structure your verdict as:`,
      "### Winning Recommendation",
      "(Clear, concrete decision citing which model(s) got it right and why.)",
      "### Key Trade-offs & Minority Warnings",
      "(Capture valid edge cases or warnings from the other answers so nothing valuable is lost.)",
      "Do NOT edit files or @mention peers.",
      "",
      candidateSummary,
    ].join("\n\n");
    if (room.status === "stopped") this.setRoomStatus(roomId, "idle");
    this.post({
      roomId,
      authorType: "system",
      authorHandle: "system",
      body: `Asking @${judge.handle} to synthesize and pick the winner from ${candidates.map((c) => `@${c.authorHandle} #${c.seq}`).join(" vs ")}...`,
    });
    void this.spawn(roomId, async () => {
      const outcome = await this.runTurn({
        roomId,
        handle: judge.handle,
        triggerSeq,
        hopIndex: 0,
        phase: "wave-winner",
        roundLabel: "wave-winner",
        instruction,
        commit: true,
      });
      if (outcome?.replyText) {
        this.updateRoomScratchpad(roomId, outcome.replyText.slice(0, 1_400));
      }
    });
    return { judgeHandle: judge.handle };
  }

  exportMissionReport(roomId: number): string {
    const room = this.requireRoom(roomId, { allowArchived: true });
    const participants = this.db.listParticipants(roomId);
    const messages = this.db.listMessages(roomId);
    const tasks = this.db.listTasks(roomId);
    const decisions = this.db.listDecisions(roomId);
    const projectMemories = this.db.listProjectMemories(room.projectId);
    const syntheses = messages.filter(
      (m) => m.roundLabel === "synthesis" || m.roundLabel === "wave-winner",
    );

    const lines: string[] = [
      `# Mission Report: ${room.name}`,
      "",
      `- **Project:** \`${room.projectPath}\``,
      `- **Squad:** ${participants.map((p) => `@${p.handle} (${p.model})`).join(" · ")}`,
      `- **Generated:** ${new Date().toISOString()}`,
      "",
    ];
    if (room.scratchpad.trim()) {
      lines.push("## Current State (Working Scratchpad)", "", room.scratchpad.trim(), "");
    }
    if (projectMemories.length > 0) {
      lines.push("## Project Memory Vault", "");
      for (const m of projectMemories) {
        lines.push(`- **[${m.category.toUpperCase()}] ${m.title}:** ${m.body}`);
      }
      lines.push("");
    }
    if (decisions.length > 0) {
      lines.push("## Room Architecture Decisions (ADRs)", "");
      for (const d of decisions) {
        lines.push(`### ADR #${d.id}: ${d.title}`, "", d.body, "");
      }
    }
    if (syntheses.length > 0) {
      lines.push("## Chairman's Verdicts & Debate Syntheses", "");
      for (const s of syntheses) {
        lines.push(`### #${s.seq} by @${s.authorHandle} (${s.roundLabel})`, "", s.body, "");
      }
    }
    if (tasks.length > 0) {
      lines.push("## Executed Tasks & Shipped Artifacts", "");
      for (const t of tasks) {
        const badges = [
          `status: ${t.status}`,
          t.verifyStatus ? `verify: ${t.verifyStatus}` : null,
          t.reviewVerdict ? `review: ${t.reviewVerdict}` : null,
          t.mergedAt ? `merged (${t.mergeCommitHash ?? "ok"})` : null,
          t.prUrl ? `[PR](${t.prUrl})` : null,
        ]
          .filter(Boolean)
          .join(" · ");
        lines.push(`- **#${t.id} ${t.title}** (@${t.ownerHandle}) — ${badges}`);
      }
      lines.push("");
    }
    return lines.join("\n");
  }

  postExternalMessage(roomId: number, sourceLabel: string, body: string): WarRoomMessage {
    this.requireRoom(roomId);
    const trimmedBody = body.trim();
    if (!trimmedBody) {
      throw new Error("External reply body is required");
    }
    const normalizedHandle =
      sourceLabel
        .trim()
        .toLowerCase()
        .replace(/^@+/, "")
        .replace(/[^a-z0-9_-]/g, "-")
        .replace(/-+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 32) || "external-ai";
    return this.post({
      roomId,
      authorType: "agent",
      authorHandle: normalizedHandle,
      roundLabel: "external",
      body: trimmedBody,
    });
  }

  async stopRoom(roomId: number): Promise<WarRoom> {
    const room = this.requireRoom(roomId);
    const stoppedRoom = this.setRoomStatus(roomId, "stopped");

    const controllers = [...(this.abortControllers.get(roomId) ?? [])];
    for (const ac of controllers) {
      ac.abort();
    }

    const working = this.db.listParticipants(roomId).filter((p) => p.state === "working");
    for (const p of working) {
      if (p.threadId) {
        await this.driver.stopSession(room.projectId, p.threadId).catch(() => undefined);
      }
    }
    const activeWorktreeTasks = this.db
      .listTasks(roomId)
      .filter((t) => t.status === "in_progress" && t.threadId);
    for (const t of activeWorktreeTasks) {
      await this.driver.stopSession(room.projectId, t.threadId!).catch(() => undefined);
      this.updateTask(roomId, t.id, { status: "open" });
    }

    const pending = [...(this.activeTasks.get(roomId) ?? [])];
    if (pending.length > 0) {
      await Promise.race([
        Promise.allSettled(pending),
        new Promise<void>((resolve) => setTimeout(resolve, 5_000)),
      ]);
    }

    for (const p of this.db.listParticipants(roomId)) {
      if (p.state === "working") {
        this.updateParticipant(roomId, p.handle, { state: "idle" });
      }
    }

    this.post({
      roomId,
      authorType: "system",
      authorHandle: "system",
      body: "Room stopped. Active provider turns were interrupted and queued hops were cancelled.",
    });
    return stoppedRoom;
  }
}
