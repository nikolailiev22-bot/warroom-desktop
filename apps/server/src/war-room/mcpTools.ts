/** Built-in WarRoom MCP toolkit enabling agents to coordinate, pin ADRs, and delegate work mid-turn. */

import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as WarRoomService from "./service.ts";
import type { WarRoomEngine } from "./engine.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    WarRoomService.WarRoomService,
  ],
};

const WarRoomListRoomsTool = Tool.make("warroom_list_rooms", {
  ...shared,
  description:
    "List active WarRooms on this machine with their id, project path, mode, writer, and participants.",
  success: Schema.Struct({
    rooms: Schema.Array(
      Schema.Struct({
        id: Schema.Number,
        name: Schema.String,
        projectPath: Schema.String,
        mode: Schema.String,
        writerHandle: Schema.NullOr(Schema.String),
        leadHandle: Schema.String,
        status: Schema.String,
        participants: Schema.Array(
          Schema.Struct({
            handle: Schema.String,
            providerInstanceId: Schema.String,
            model: Schema.String,
            state: Schema.String,
            enabled: Schema.Boolean,
          }),
        ),
      }),
    ),
  }),
})
  .annotate(Tool.Title, "List WarRooms")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const WarRoomReadFeedTool = Tool.make("warroom_read_feed", {
  ...shared,
  description:
    "Read recent messages, delegated tasks, and pinned decisions from a WarRoom. Omit roomId to auto-detect the WarRoom associated with the current thread.",
  parameters: Schema.Struct({
    roomId: Schema.optionalKey(Schema.Number.annotate({ description: "Target WarRoom ID." })),
    afterSeq: Schema.optionalKey(
      Schema.Number.annotate({ description: "Only return messages with seq > afterSeq." }),
    ),
    limit: Schema.optionalKey(
      Schema.Number.annotate({
        description: "Max recent messages to return (default 20, max 50).",
      }),
    ),
  }),
  success: Schema.Struct({
    roomId: Schema.Number,
    roomName: Schema.String,
    mode: Schema.String,
    writerHandle: Schema.NullOr(Schema.String),
    messages: Schema.Array(
      Schema.Struct({
        seq: Schema.Number,
        authorHandle: Schema.String,
        authorType: Schema.String,
        roundLabel: Schema.NullOr(Schema.String),
        body: Schema.String,
        createdAt: Schema.String,
      }),
    ),
    tasks: Schema.Array(
      Schema.Struct({
        id: Schema.Number,
        title: Schema.String,
        ownerHandle: Schema.String,
        reviewerHandle: Schema.NullOr(Schema.String),
        branch: Schema.NullOr(Schema.String),
        status: Schema.String,
        reviewVerdict: Schema.NullOr(Schema.String),
        verifyStatus: Schema.NullOr(Schema.String),
      }),
    ),
    decisions: Schema.Array(
      Schema.Struct({
        id: Schema.Number,
        title: Schema.String,
        body: Schema.String,
      }),
    ),
  }),
})
  .annotate(Tool.Title, "Read WarRoom feed & tasks")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const WarRoomPostMessageTool = Tool.make("warroom_post_message", {
  ...shared,
  description:
    "Post an update, finding, or @mention question into a WarRoom feed mid-turn. Mentioning a peer handle (e.g. @codex) wakes that peer subject to the room's hop cap.",
  parameters: Schema.Struct({
    roomId: Schema.optionalKey(Schema.Number.annotate({ description: "Target WarRoom ID." })),
    body: Schema.String.annotate({ description: "Message text (may include @handle mentions)." }),
  }),
  success: Schema.Struct({
    roomId: Schema.Number,
    seq: Schema.Number,
    woken: Schema.Array(Schema.String),
  }),
})
  .annotate(Tool.Title, "Post to WarRoom")
  .annotate(Tool.Destructive, false);

const WarRoomCreateTaskTool = Tool.make("warroom_create_task", {
  ...shared,
  description:
    "Create a delegated task in a WarRoom assigned to a peer model, optionally on an isolated Git worktree branch with file-ownership lanes and launched immediately.",
  parameters: Schema.Struct({
    roomId: Schema.optionalKey(Schema.Number.annotate({ description: "Target WarRoom ID." })),
    title: Schema.String.annotate({ description: "Short imperative task title." }),
    description: Schema.String.annotate({
      description: "Exact files, scope, and acceptance criteria.",
    }),
    ownerHandle: Schema.String.annotate({ description: "Enabled participant handle to own task." }),
    reviewerHandle: Schema.optionalKey(Schema.String),
    baseRef: Schema.optionalKey(
      Schema.String.annotate({ description: "Git base ref for isolated worktree (e.g. main)." }),
    ),
    branch: Schema.optionalKey(
      Schema.String.annotate({ description: "Git branch name (e.g. war-room/feature)." }),
    ),
    ownedPaths: Schema.optionalKey(Schema.Array(Schema.String)),
    startImmediately: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "If true, immediately launch the task in background.",
      }),
    ),
  }),
  success: Schema.Struct({
    taskId: Schema.Number,
    title: Schema.String,
    ownerHandle: Schema.String,
    branch: Schema.NullOr(Schema.String),
    status: Schema.String,
  }),
})
  .annotate(Tool.Title, "Delegate WarRoom task")
  .annotate(Tool.Destructive, false);

const WarRoomRequestReviewTool = Tool.make("warroom_request_review", {
  ...shared,
  description:
    "Trigger a peer git-diff review on a WarRoom task, optionally with an automatic fix-loop if changes are requested.",
  parameters: Schema.Struct({
    roomId: Schema.optionalKey(Schema.Number),
    taskId: Schema.Number.annotate({ description: "Task ID to review." }),
    reviewerHandle: Schema.optionalKey(Schema.String),
    autoFixLoop: Schema.optionalKey(Schema.Boolean),
  }),
  success: Schema.Struct({
    taskId: Schema.Number,
    reviewerHandle: Schema.NullOr(Schema.String),
    status: Schema.String,
  }),
})
  .annotate(Tool.Title, "Request WarRoom diff review")
  .annotate(Tool.Destructive, false);

const WarRoomPinDecisionTool = Tool.make("warroom_pin_decision", {
  ...shared,
  description:
    "Pin an agreed architectural decision (ADR) to a WarRoom's shared memory so every future turn and worktree task follows it.",
  parameters: Schema.Struct({
    roomId: Schema.optionalKey(Schema.Number),
    title: Schema.String.annotate({ description: "Short ADR title." }),
    body: Schema.String.annotate({ description: "Decision rationale and constraints." }),
  }),
  success: Schema.Struct({
    decisionId: Schema.Number,
    title: Schema.String,
  }),
})
  .annotate(Tool.Title, "Pin WarRoom decision")
  .annotate(Tool.Destructive, false);

const WarRoomSearchMemoryTool = Tool.make("warroom_search_memory", {
  ...shared,
  description:
    "Search WarRoom's local shared memory (Project Memory Vault, past room ADRs, debate syntheses, and task summaries) across all rooms on this repository.",
  parameters: Schema.Struct({
    roomId: Schema.optionalKey(Schema.Number),
    query: Schema.String.annotate({ description: "Search keywords (e.g. auth, sqlite, caching)." }),
    limit: Schema.optionalKey(Schema.Number.annotate({ description: "Max hits (default 10)." })),
  }),
  success: Schema.Struct({
    hits: Schema.Array(
      Schema.Struct({
        source: Schema.String,
        id: Schema.Number,
        roomId: Schema.NullOr(Schema.Number),
        roomName: Schema.NullOr(Schema.String),
        title: Schema.String,
        snippet: Schema.String,
      }),
    ),
  }),
})
  .annotate(Tool.Title, "Search WarRoom shared memory")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const WarRoomSaveProjectMemoryTool = Tool.make("warroom_save_project_memory", {
  ...shared,
  description:
    "Save an enduring project-wide convention, architecture constraint, API contract, or gotcha into the Project Memory Vault shared across ALL WarRooms on this repository.",
  parameters: Schema.Struct({
    roomId: Schema.optionalKey(Schema.Number),
    category: Schema.optionalKey(
      Schema.Literals(["convention", "architecture", "gotcha", "contract"]).annotate({
        description: "Memory category.",
      }),
    ),
    title: Schema.String.annotate({ description: "Short memorable title." }),
    body: Schema.String.annotate({ description: "Concrete rule or fact to remember." }),
  }),
  success: Schema.Struct({
    memoryId: Schema.Number,
    category: Schema.String,
    title: Schema.String,
  }),
})
  .annotate(Tool.Title, "Save to Project Memory Vault")
  .annotate(Tool.Destructive, false);

export const WarRoomToolkit = Toolkit.make(
  WarRoomListRoomsTool,
  WarRoomReadFeedTool,
  WarRoomPostMessageTool,
  WarRoomCreateTaskTool,
  WarRoomRequestReviewTool,
  WarRoomPinDecisionTool,
  WarRoomSearchMemoryTool,
  WarRoomSaveProjectMemoryTool,
);

function resolveAuthorHandleForThread(
  engine: WarRoomEngine,
  roomId: number,
  threadId: string | undefined,
): string {
  if (threadId) {
    const participant = engine.db.listParticipants(roomId).find((p) => p.threadId === threadId);
    if (participant) return participant.handle;
    const task = engine.db.listTasks(roomId).find((t) => t.threadId === threadId);
    if (task) return task.ownerHandle;
  }
  return "agent";
}

function resolveRoomIdForThread(
  engine: WarRoomEngine,
  explicitRoomId: number | undefined,
  threadId: string | undefined,
): number {
  if (explicitRoomId !== undefined) {
    if (!engine.db.getRoom(explicitRoomId)) {
      throw new Error(`WarRoom ${explicitRoomId} not found`);
    }
    return explicitRoomId;
  }
  const rooms = engine.db.listRooms();
  if (threadId) {
    for (const r of rooms) {
      const matchP = engine.db.listParticipants(r.id).find((p) => p.threadId === threadId);
      if (matchP) return r.id;
      const matchT = engine.db.listTasks(r.id).find((t) => t.threadId === threadId);
      if (matchT) return r.id;
    }
  }
  if (rooms.length === 1) return rooms[0]!.id;
  throw new Error(
    "Could not auto-detect WarRoom for this thread. Call warroom_list_rooms and pass roomId.",
  );
}

const toFailure = (err: unknown) =>
  new OrchestratorMcpFailure({
    code: "invalid_request",
    message: err instanceof Error ? err.message : String(err),
  });

const linkedCallers = { refused: "coordinate WarRooms from a linked caller" } as const;

export const handlersLayer = McpToolAccess.toLayer(WarRoomToolkit, {
  warroom_list_rooms: McpToolAccess.reads(() =>
    Effect.gen(function* () {
      const { engine } = yield* WarRoomService.WarRoomService;
      const rooms = engine.db.listRooms().map((r) => ({
        id: r.id,
        name: r.name,
        projectPath: r.projectPath,
        mode: r.mode,
        writerHandle: r.writerHandle,
        leadHandle: r.leadHandle,
        status: r.status,
        participants: engine.db.listParticipants(r.id).map((p) => ({
          handle: p.handle,
          providerInstanceId: p.providerInstanceId,
          model: p.model,
          state: p.state,
          enabled: p.enabled,
        })),
      }));
      return { rooms };
    }),
  ),
  warroom_read_feed: McpToolAccess.reads(({ roomId, afterSeq, limit }) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const { engine } = yield* WarRoomService.WarRoomService;
      const resolvedId = yield* Effect.try({
        try: () => resolveRoomIdForThread(engine, roomId, scope.thread?.threadId),
        catch: toFailure,
      });
      const room = engine.db.getRoom(resolvedId)!;
      const maxCount = Math.max(1, Math.min(50, Math.floor(limit ?? 20)));
      const allMsgs = engine.db.listMessages(resolvedId, afterSeq ?? 0);
      const msgs = allMsgs.slice(-maxCount).map((m) => ({
        seq: m.seq,
        authorHandle: m.authorHandle,
        authorType: m.authorType,
        roundLabel: m.roundLabel,
        body: m.body,
        createdAt: m.createdAt,
      }));
      const tasks = engine.db.listTasks(resolvedId).map((t) => ({
        id: t.id,
        title: t.title,
        ownerHandle: t.ownerHandle,
        reviewerHandle: t.reviewerHandle,
        branch: t.branch,
        status: t.status,
        reviewVerdict: t.reviewVerdict,
        verifyStatus: t.verifyStatus,
      }));
      const decisions = engine.db.listDecisions(resolvedId).map((d) => ({
        id: d.id,
        title: d.title,
        body: d.body,
      }));
      return {
        roomId: room.id,
        roomName: room.name,
        mode: room.mode,
        writerHandle: room.writerHandle,
        messages: msgs,
        tasks,
        decisions,
      };
    }),
  ),
  warroom_post_message: McpToolAccess.writes(
    ({ roomId, body }) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const { engine } = yield* WarRoomService.WarRoomService;
        return yield* Effect.try({
          try: () => {
            const resolvedId = resolveRoomIdForThread(engine, roomId, scope.thread?.threadId);
            const authorHandle = resolveAuthorHandleForThread(
              engine,
              resolvedId,
              scope.thread?.threadId,
            );
            const result = engine.postAgentMcpMessage(resolvedId, authorHandle, body.trim());
            return {
              roomId: resolvedId,
              seq: result.message.seq,
              woken: [...result.woken],
            };
          },
          catch: toFailure,
        });
      }),
    { linkedCallers },
  ),
  warroom_create_task: McpToolAccess.writes(
    ({
      roomId,
      title,
      description,
      ownerHandle,
      reviewerHandle,
      baseRef,
      branch,
      ownedPaths,
      startImmediately,
    }) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const { engine } = yield* WarRoomService.WarRoomService;
        return yield* Effect.try({
          try: () => {
            const resolvedId = resolveRoomIdForThread(engine, roomId, scope.thread?.threadId);
            let task = engine.createTask(resolvedId, {
              title,
              description,
              ownerHandle: ownerHandle.replace(/^@/, "").trim().toLowerCase(),
              reviewerHandle: reviewerHandle
                ? reviewerHandle.replace(/^@/, "").trim().toLowerCase()
                : null,
              baseRef: baseRef ?? null,
              branch: branch ?? null,
              ownedPaths: ownedPaths ?? [],
            });
            if (startImmediately) {
              task = engine.startTask(resolvedId, task.id);
            }
            return {
              taskId: task.id,
              title: task.title,
              ownerHandle: task.ownerHandle,
              branch: task.branch,
              status: task.status,
            };
          },
          catch: toFailure,
        });
      }),
    { linkedCallers },
  ),
  warroom_request_review: McpToolAccess.writes(
    ({ roomId, taskId, reviewerHandle, autoFixLoop }) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const { engine } = yield* WarRoomService.WarRoomService;
        return yield* Effect.try({
          try: () => {
            const resolvedId = resolveRoomIdForThread(engine, roomId, scope.thread?.threadId);
            const task = engine.startTaskReview(
              resolvedId,
              taskId,
              reviewerHandle ? reviewerHandle.replace(/^@/, "").trim().toLowerCase() : undefined,
              { autoFixLoop: autoFixLoop === true, maxRounds: 2 },
            );
            return {
              taskId: task.id,
              reviewerHandle: task.reviewerHandle,
              status: task.status,
            };
          },
          catch: toFailure,
        });
      }),
    { linkedCallers },
  ),
  warroom_pin_decision: McpToolAccess.writes(
    ({ roomId, title, body }) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const { engine } = yield* WarRoomService.WarRoomService;
        return yield* Effect.try({
          try: () => {
            const resolvedId = resolveRoomIdForThread(engine, roomId, scope.thread?.threadId);
            const decision = engine.pinDecision(resolvedId, {
              title,
              body,
              pinnedBy: resolveAuthorHandleForThread(engine, resolvedId, scope.thread?.threadId),
            });
            return { decisionId: decision.id, title: decision.title };
          },
          catch: toFailure,
        });
      }),
    { linkedCallers },
  ),
  warroom_search_memory: McpToolAccess.reads(({ roomId, query, limit }) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const { engine } = yield* WarRoomService.WarRoomService;
      return yield* Effect.try({
        try: () => {
          const resolvedId = resolveRoomIdForThread(engine, roomId, scope.thread?.threadId);
          const room = engine.db.getRoom(resolvedId);
          if (!room) throw new Error(`WarRoom ${resolvedId} not found`);
          const hits = engine.searchMemory(room.projectId, query, limit ?? 10).map((h) => ({
            source: h.source,
            id: h.id,
            roomId: h.roomId,
            roomName: h.roomName,
            title: h.title,
            snippet: h.snippet,
          }));
          return { hits };
        },
        catch: toFailure,
      });
    }),
  ),
  warroom_save_project_memory: McpToolAccess.writes(
    ({ roomId, category, title, body }) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const { engine } = yield* WarRoomService.WarRoomService;
        return yield* Effect.try({
          try: () => {
            const resolvedId = resolveRoomIdForThread(engine, roomId, scope.thread?.threadId);
            const room = engine.db.getRoom(resolvedId);
            if (!room) throw new Error(`WarRoom ${resolvedId} not found`);
            const item = engine.saveProjectMemory({
              projectId: room.projectId,
              projectPath: room.projectPath,
              category: category ?? "convention",
              title,
              body,
              pinnedBy: resolveAuthorHandleForThread(engine, resolvedId, scope.thread?.threadId),
              notifyRoomId: resolvedId,
            });
            return { memoryId: item.id, category: item.category, title: item.title };
          },
          catch: toFailure,
        });
      }),
    { linkedCallers },
  ),
});
