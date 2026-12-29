/* oxlint-disable effecttsgo/try-catch-in-effect-gen, effecttsgo/global-error-in-effect-failure, effecttsgo/node-builtin-import -- Bridges synchronous WarRoomEngine errors and local attachment storage to HTTP responses */
/** Effect HTTP + SSE route layer for T3 Code's native War Room (`/api/war-room/*`). */

import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import { eventStreamResponse } from "../eventStreamResponse.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { RoomBusyError, WriterConflictError } from "./engine.ts";
import * as WarRoomService from "./service.ts";
import {
  detectProjectRepoDefaults,
  initializeGitRepo,
  listRepoFiles,
  writeProjectMemoryMarkdown,
} from "./t3Driver.ts";
import type {
  ProjectMemoryCategory,
  TaskStatus,
  WarRoomEvent,
  WarRoomParticipantInput,
} from "./types.ts";

const NO_STORE = { "cache-control": "no-store" } as const;

function jsonResponse(body: unknown, status = 200): HttpServerResponse.HttpServerResponse {
  return HttpServerResponse.jsonUnsafe(body, { status, headers: NO_STORE });
}

function errorResponse(err: unknown, fallbackStatus = 400): HttpServerResponse.HttpServerResponse {
  const message = err instanceof Error ? err.message : String(err);
  const status =
    err instanceof RoomBusyError || err instanceof WriterConflictError ? 409 : fallbackStatus;
  return jsonResponse({ error: message }, status);
}

const requireAuthenticated = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const session = yield* auth.getSessionState(request).pipe(Effect.option);
  if (Option.isNone(session) || !session.value.authenticated) {
    return jsonResponse({ error: "Unauthorized" }, 401);
  }
  return request;
});

function parseJsonBody(
  request: HttpServerRequest.HttpServerRequest,
): Effect.Effect<Record<string, unknown>, Error> {
  return request.json.pipe(
    Effect.map((v) => (typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {})),
    Effect.mapError((e) => new Error(`Invalid JSON body: ${String(e)}`)),
  );
}

function parseIntParam(raw: string | undefined): number | null {
  if (!raw || !/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const projects = yield* ProjectService.ProjectService;
    const providers = yield* ProviderRegistry.ProviderRegistry;
    const { engine } = yield* WarRoomService.WarRoomService;
    const attachmentsRoot = NodePath.join(config.stateDir, "war-room-attachments");

    const catalogRoute = HttpRouter.add(
      "GET",
      "/api/war-room/catalog",
      Effect.gen(function* () {
        const req = yield* requireAuthenticated;
        if (HttpServerResponse.isHttpServerResponse(req)) return req;

        const projectSnap = yield* projects.snapshot.pipe(
          Effect.orElseSucceed(() => ({ projects: [] as ReadonlyArray<never>, sequence: 0 })),
        );
        const providerList = yield* providers.getProviders.pipe(Effect.orElseSucceed(() => []));
        const enrichedProjects = yield* Effect.forEach(
          projectSnap.projects,
          (p) =>
            Effect.promise(async () => {
              const defaults = await detectProjectRepoDefaults(p.workspaceRoot).catch(() => ({
                defaultBranch: "main",
                suggestedVerifyCommand: null,
                isGitRepo: false,
                hasCommits: false,
              }));
              return {
                id: p.id,
                title: p.title,
                workspaceRoot: p.workspaceRoot,
                defaultBranch: defaults.defaultBranch,
                suggestedVerifyCommand: defaults.suggestedVerifyCommand,
                isGitRepo: defaults.isGitRepo,
                hasCommits: defaults.hasCommits,
              };
            }),
          { concurrency: 4 },
        );

        return jsonResponse({
          projects: enrichedProjects,
          providers: providerList.map((prov) => ({
            instanceId: prov.instanceId,
            driver: prov.driver,
            name: prov.displayName ?? prov.instanceId,
            enabled: prov.enabled,
            status: prov.status,
            models: prov.models.map((m) => ({ slug: m.slug, name: m.name })),
          })),
        });
      }),
    );

    const listRoomsRoute = HttpRouter.add(
      "GET",
      "/api/war-room/rooms",
      Effect.gen(function* () {
        const req = yield* requireAuthenticated;
        if (HttpServerResponse.isHttpServerResponse(req)) return req;
        return jsonResponse({ rooms: engine.db.listRooms() });
      }),
    );

    const createRoomRoute = HttpRouter.add(
      "POST",
      "/api/war-room/rooms",
      Effect.gen(function* () {
        const req = yield* requireAuthenticated;
        if (HttpServerResponse.isHttpServerResponse(req)) return req;
        const body = yield* parseJsonBody(req).pipe(Effect.option);
        if (Option.isNone(body)) return jsonResponse({ error: "Invalid JSON body" }, 400);

        const data = body.value;
        const name = typeof data.name === "string" ? data.name.trim() : "";
        const projectId = typeof data.projectId === "string" ? data.projectId.trim() : "";
        let projectPath = typeof data.projectPath === "string" ? data.projectPath.trim() : "";
        if (!name || !projectId) {
          return jsonResponse({ error: "name and projectId are required" }, 400);
        }
        if (!projectPath) {
          const found = yield* projects
            .getById(projectId as never)
            .pipe(Effect.orElseSucceed(() => Option.none()));
          if (Option.isNone(found)) {
            return jsonResponse({ error: `Project ${projectId} not found` }, 404);
          }
          projectPath = found.value.workspaceRoot;
        }
        const rawParticipants = Array.isArray(data.participants) ? data.participants : [];
        const participants: WarRoomParticipantInput[] = rawParticipants
          .filter(
            (item): item is Record<string, unknown> => typeof item === "object" && item !== null,
          )
          .map((item) => ({
            handle: String(item.handle ?? "")
              .trim()
              .toLowerCase(),
            displayName: String(item.displayName ?? item.handle ?? "").trim(),
            providerInstanceId: String(item.providerInstanceId ?? "").trim(),
            model: String(item.model ?? "").trim(),
            roleSummary: typeof item.roleSummary === "string" ? item.roleSummary : "",
            enabled: item.enabled !== false,
            worktree:
              typeof item.worktree === "string" && item.worktree.trim()
                ? item.worktree.trim()
                : null,
          }));

        try {
          const room = engine.createRoom({
            name,
            projectId,
            projectPath,
            leadHandle: typeof data.leadHandle === "string" ? data.leadHandle : undefined,
            maxHops: typeof data.maxHops === "number" ? data.maxHops : 3,
            verifyCommand: typeof data.verifyCommand === "string" ? data.verifyCommand : null,
            participants,
          });
          return jsonResponse(
            {
              room,
              participants: engine.db.listParticipants(room.id),
            },
            201,
          );
        } catch (err) {
          return errorResponse(err, 400);
        }
      }),
    );

    const getRoomRoute = HttpRouter.add(
      "GET",
      "/api/war-room/rooms/:roomId",
      Effect.gen(function* () {
        const req = yield* requireAuthenticated;
        if (HttpServerResponse.isHttpServerResponse(req)) return req;
        const params = yield* HttpRouter.params;
        const roomId = parseIntParam(params.roomId);
        if (roomId === null) return jsonResponse({ error: "Invalid roomId" }, 400);
        const room = engine.db.getRoom(roomId);
        if (!room) return jsonResponse({ error: `Room ${roomId} not found` }, 404);
        const events = engine.db.eventsAfter(roomId, 0);
        return jsonResponse({
          room,
          participants: engine.db.listParticipants(roomId),
          messages: engine.db.listMessages(roomId),
          tasks: engine.db.listTasks(roomId),
          decisions: engine.db.listDecisions(roomId),
          projectMemories: engine.listProjectMemories(room.projectId),
          runs: engine.db.listRuns(roomId),
          lastEventSeq: events.at(-1)?.seq ?? 0,
        });
      }),
    );

    const postMessageRoute = HttpRouter.add(
      "POST",
      "/api/war-room/rooms/:roomId/messages",
      Effect.gen(function* () {
        const req = yield* requireAuthenticated;
        if (HttpServerResponse.isHttpServerResponse(req)) return req;
        const params = yield* HttpRouter.params;
        const roomId = parseIntParam(params.roomId);
        if (roomId === null) return jsonResponse({ error: "Invalid roomId" }, 400);
        const body = yield* parseJsonBody(req).pipe(Effect.option);
        const text =
          Option.isSome(body) && typeof body.value.body === "string" ? body.value.body.trim() : "";
        if (!text) return jsonResponse({ error: "body is required" }, 400);
        try {
          const result = engine.postUserMessage(roomId, text);
          return jsonResponse(result);
        } catch (err) {
          return errorResponse(err, 404);
        }
      }),
    );

    const debateRoute = HttpRouter.add(
      "POST",
      "/api/war-room/rooms/:roomId/debate",
      Effect.gen(function* () {
        const req = yield* requireAuthenticated;
        if (HttpServerResponse.isHttpServerResponse(req)) return req;
        const params = yield* HttpRouter.params;
        const roomId = parseIntParam(params.roomId);
        if (roomId === null) return jsonResponse({ error: "Invalid roomId" }, 400);
        const body = yield* parseJsonBody(req).pipe(Effect.option);
        const prompt =
          Option.isSome(body) && typeof body.value.prompt === "string"
            ? body.value.prompt.trim()
            : "";
        const synthesis = Option.isSome(body) ? body.value.synthesis !== false : true;
        const fastConsensus = Option.isSome(body) ? body.value.fastConsensus === true : false;
        if (!prompt) return jsonResponse({ error: "prompt is required" }, 400);
        try {
          const message = engine.startDebate(roomId, prompt, synthesis, { fastConsensus });
          return jsonResponse({ message });
        } catch (err) {
          return errorResponse(err, 400);
        }
      }),
    );

    const writerRoute = HttpRouter.add(
      "POST",
      "/api/war-room/rooms/:roomId/writer",
      Effect.gen(function* () {
        const req = yield* requireAuthenticated;
        if (HttpServerResponse.isHttpServerResponse(req)) return req;
        const params = yield* HttpRouter.params;
        const roomId = parseIntParam(params.roomId);
        if (roomId === null) return jsonResponse({ error: "Invalid roomId" }, 400);
        const body = yield* parseJsonBody(req).pipe(Effect.option);
        const handle =
          Option.isSome(body) && typeof body.value.handle === "string" && body.value.handle.trim()
            ? body.value.handle.trim()
            : null;
        try {
          const room = engine.setWriter(roomId, handle);
          return jsonResponse({ room });
        } catch (err) {
          return errorResponse(err, 400);
        }
      }),
    );

    const stopRoute = HttpRouter.add(
      "POST",
      "/api/war-room/rooms/:roomId/stop",
      Effect.gen(function* () {
        const req = yield* requireAuthenticated;
        if (HttpServerResponse.isHttpServerResponse(req)) return req;
        const params = yield* HttpRouter.params;
        const roomId = parseIntParam(params.roomId);
        if (roomId === null) return jsonResponse({ error: "Invalid roomId" }, 400);
        try {
          const room = yield* Effect.promise(() => engine.stopRoom(roomId));
          return jsonResponse({ room });
        } catch (err) {
          return errorResponse(err, 404);
        }
      }),
    );

    const resetParticipantRoute = HttpRouter.add(
      "POST",
      "/api/war-room/rooms/:roomId/participants/:handle/reset",
      Effect.gen(function* () {
        const req = yield* requireAuthenticated;
        if (HttpServerResponse.isHttpServerResponse(req)) return req;
        const params = yield* HttpRouter.params;
        const roomId = parseIntParam(params.roomId);
        const handle = params.handle;
        if (roomId === null || !handle) return jsonResponse({ error: "Invalid parameters" }, 400);
        try {
          const participant = engine.resetParticipant(roomId, handle);
          return jsonResponse({ participant });
        } catch (err) {
          return errorResponse(err, 404);
        }
      }),
    );

    const refreshParticipantRoute = HttpRouter.add(
      "POST",
      "/api/war-room/rooms/:roomId/participants/:handle/refresh",
      Effect.gen(function* () {
        const req = yield* requireAuthenticated;
        if (HttpServerResponse.isHttpServerResponse(req)) return req;
        const params = yield* HttpRouter.params;
        const roomId = parseIntParam(params.roomId);
        const handle = params.handle;
        if (roomId === null || !handle) return jsonResponse({ error: "Invalid parameters" }, 400);
        try {
          const participant = yield* Effect.promise(() =>
            engine.refreshParticipant(roomId, handle),
          );
          return jsonResponse({ participant });
        } catch (err) {
          return errorResponse(err, 502);
        }
      }),
    );

    const retryParticipantRoute = HttpRouter.add(
      "POST",
      "/api/war-room/rooms/:roomId/participants/:handle/retry",
      Effect.gen(function* () {
        const req = yield* requireAuthenticated;
        if (HttpServerResponse.isHttpServerResponse(req)) return req;
        const params = yield* HttpRouter.params;
        const roomId = parseIntParam(params.roomId);
        const handle = params.handle;
        if (roomId === null || !handle) return jsonResponse({ error: "Invalid parameters" }, 400);
        try {
          const participant = engine.retryParticipant(roomId, handle);
          return jsonResponse({ participant });
        } catch (err) {
          return errorResponse(err, 400);
        }
      }),
    );

    const gitInitRoute = HttpRouter.add(
      "POST",
      "/api/war-room/rooms/:roomId/git-init",
      Effect.gen(function* () {
        const req = yield* requireAuthenticated;
        if (HttpServerResponse.isHttpServerResponse(req)) return req;
        const params = yield* HttpRouter.params;
        const roomId = parseIntParam(params.roomId);
        if (roomId === null) return jsonResponse({ error: "Invalid roomId" }, 400);
        const room = engine.db.getRoom(roomId);
        if (!room || room.archived) return jsonResponse({ error: `Room ${roomId} not found` }, 404);
        const outcome = yield* Effect.promise(() =>
          initializeGitRepo(room.projectPath)
            .then((defaults) => ({ ok: true as const, defaults }))
            .catch((err) => ({ ok: false as const, err })),
        );
        if (!outcome.ok) return errorResponse(outcome.err, 500);
        return jsonResponse({ defaults: outcome.defaults });
      }),
    );

    const createTaskRoute = HttpRouter.add(
      "POST",
      "/api/war-room/rooms/:roomId/tasks",
      Effect.gen(function* () {
        const req = yield* requireAuthenticated;
        if (HttpServerResponse.isHttpServerResponse(req)) return req;
        const params = yield* HttpRouter.params;
        const roomId = parseIntParam(params.roomId);
        if (roomId === null) return jsonResponse({ error: "Invalid roomId" }, 400);
        const body = yield* parseJsonBody(req).pipe(Effect.option);
        if (Option.isNone(body)) return jsonResponse({ error: "Invalid JSON body" }, 400);
        const data = body.value;
        const title = typeof data.title === "string" ? data.title.trim() : "";
        const description = typeof data.description === "string" ? data.description.trim() : "";
        const ownerHandle = typeof data.ownerHandle === "string" ? data.ownerHandle.trim() : "";
        if (!title || !description || !ownerHandle) {
          return jsonResponse({ error: "title, description, and ownerHandle are required" }, 400);
        }
        try {
          const ownedPaths = Array.isArray(data.ownedPaths)
            ? data.ownedPaths
                .filter((p): p is string => typeof p === "string" && p.trim().length > 0)
                .map((p) => p.trim())
            : [];
          const task = engine.createTask(roomId, {
            title,
            description,
            ownerHandle,
            reviewerHandle: typeof data.reviewerHandle === "string" ? data.reviewerHandle : null,
            baseRef: typeof data.baseRef === "string" ? data.baseRef : null,
            branch: typeof data.branch === "string" ? data.branch : null,
            ownedPaths,
          });
          return jsonResponse({ task }, 201);
        } catch (err) {
          return errorResponse(err, 400);
        }
      }),
    );

    const runTaskRoute = HttpRouter.add(
      "POST",
      "/api/war-room/rooms/:roomId/tasks/:taskId/run",
      Effect.gen(function* () {
        const req = yield* requireAuthenticated;
        if (HttpServerResponse.isHttpServerResponse(req)) return req;
        const params = yield* HttpRouter.params;
        const roomId = parseIntParam(params.roomId);
        const taskId = parseIntParam(params.taskId);
        if (roomId === null || taskId === null)
          return jsonResponse({ error: "Invalid params" }, 400);
        try {
          const task = engine.startTask(roomId, taskId);
          return jsonResponse({ task });
        } catch (err) {
          return errorResponse(err, 400);
        }
      }),
    );

    const reviewTaskRoute = HttpRouter.add(
      "POST",
      "/api/war-room/rooms/:roomId/tasks/:taskId/review",
      Effect.gen(function* () {
        const req = yield* requireAuthenticated;
        if (HttpServerResponse.isHttpServerResponse(req)) return req;
        const params = yield* HttpRouter.params;
        const roomId = parseIntParam(params.roomId);
        const taskId = parseIntParam(params.taskId);
        if (roomId === null || taskId === null)
          return jsonResponse({ error: "Invalid params" }, 400);
        const body = yield* parseJsonBody(req).pipe(Effect.option);
        const reviewerHandle =
          Option.isSome(body) &&
          typeof body.value.reviewerHandle === "string" &&
          body.value.reviewerHandle.trim()
            ? body.value.reviewerHandle.trim()
            : undefined;
        const autoFixLoop = Option.isSome(body) ? body.value.autoFixLoop === true : false;
        const maxRounds =
          Option.isSome(body) && typeof body.value.maxRounds === "number"
            ? body.value.maxRounds
            : 2;
        try {
          const task = engine.startTaskReview(roomId, taskId, reviewerHandle, {
            autoFixLoop,
            maxRounds,
          });
          return jsonResponse({ task });
        } catch (err) {
          return errorResponse(err, 400);
        }
      }),
    );

    const taskStatusRoute = HttpRouter.add(
      "POST",
      "/api/war-room/rooms/:roomId/tasks/:taskId/status",
      Effect.gen(function* () {
        const req = yield* requireAuthenticated;
        if (HttpServerResponse.isHttpServerResponse(req)) return req;
        const params = yield* HttpRouter.params;
        const roomId = parseIntParam(params.roomId);
        const taskId = parseIntParam(params.taskId);
        if (roomId === null || taskId === null)
          return jsonResponse({ error: "Invalid params" }, 400);
        const body = yield* parseJsonBody(req).pipe(Effect.option);
        const status = Option.isSome(body) ? String(body.value.status ?? "") : "";
        if (!["open", "in_progress", "in_review", "done"].includes(status)) {
          return jsonResponse({ error: "Invalid status" }, 400);
        }
        try {
          const task = engine.updateTaskStatus(roomId, taskId, status as TaskStatus);
          return jsonResponse({ task });
        } catch (err) {
          return errorResponse(err, 404);
        }
      }),
    );

    const autoSplitRoute = HttpRouter.add(
      "POST",
      "/api/war-room/rooms/:roomId/tasks/auto-split",
      Effect.gen(function* () {
        const req = yield* requireAuthenticated;
        if (HttpServerResponse.isHttpServerResponse(req)) return req;
        const params = yield* HttpRouter.params;
        const roomId = parseIntParam(params.roomId);
        if (roomId === null) return jsonResponse({ error: "Invalid roomId" }, 400);
        const body = yield* parseJsonBody(req).pipe(Effect.option);
        const goal =
          Option.isSome(body) && typeof body.value.goal === "string" ? body.value.goal.trim() : "";
        const baseRef =
          Option.isSome(body) && typeof body.value.baseRef === "string" && body.value.baseRef.trim()
            ? body.value.baseRef.trim()
            : "main";
        if (!goal) return jsonResponse({ error: "goal is required" }, 400);
        try {
          const message = engine.startAutoSplitTasks(roomId, goal, baseRef);
          return jsonResponse({ message });
        } catch (err) {
          return errorResponse(err, 400);
        }
      }),
    );

    const exportRoute = HttpRouter.add(
      "GET",
      "/api/war-room/rooms/:roomId/export",
      Effect.gen(function* () {
        const req = yield* requireAuthenticated;
        if (HttpServerResponse.isHttpServerResponse(req)) return req;
        const params = yield* HttpRouter.params;
        const roomId = parseIntParam(params.roomId);
        if (roomId === null) return jsonResponse({ error: "Invalid roomId" }, 400);
        try {
          const markdown = engine.exportMarkdown(roomId);
          return jsonResponse({ markdown });
        } catch (err) {
          return errorResponse(err, 404);
        }
      }),
    );

    const roomSettingsRoute = HttpRouter.add(
      "POST",
      "/api/war-room/rooms/:roomId/settings",
      Effect.gen(function* () {
        const req = yield* requireAuthenticated;
        if (HttpServerResponse.isHttpServerResponse(req)) return req;
        const params = yield* HttpRouter.params;
        const roomId = parseIntParam(params.roomId);
        if (roomId === null) return jsonResponse({ error: "Invalid roomId" }, 400);
        const body = yield* parseJsonBody(req).pipe(Effect.option);
        if (Option.isNone(body)) return jsonResponse({ error: "Invalid JSON body" }, 400);
        const d = body.value;
        try {
          const room = engine.updateRoomSettings(roomId, {
            ...(typeof d.name === "string" ? { name: d.name } : {}),
            ...(typeof d.leadHandle === "string" ? { leadHandle: d.leadHandle } : {}),
            ...(typeof d.maxHops === "number" ? { maxHops: d.maxHops } : {}),
            ...(d.verifyCommand === null || typeof d.verifyCommand === "string"
              ? { verifyCommand: d.verifyCommand }
              : {}),
          });
          return jsonResponse({ room });
        } catch (err) {
          return errorResponse(err, 400);
        }
      }),
    );

    const archiveRoomRoute = HttpRouter.add(
      "POST",
      "/api/war-room/rooms/:roomId/archive",
      Effect.gen(function* () {
        const req = yield* requireAuthenticated;
        if (HttpServerResponse.isHttpServerResponse(req)) return req;
        const params = yield* HttpRouter.params;
        const roomId = parseIntParam(params.roomId);
        if (roomId === null) return jsonResponse({ error: "Invalid roomId" }, 400);
        try {
          const room = yield* Effect.promise(() => engine.archiveRoom(roomId));
          return jsonResponse({ room });
        } catch (err) {
          return errorResponse(err, 404);
        }
      }),
    );

    const addParticipantRoute = HttpRouter.add(
      "POST",
      "/api/war-room/rooms/:roomId/participants",
      Effect.gen(function* () {
        const req = yield* requireAuthenticated;
        if (HttpServerResponse.isHttpServerResponse(req)) return req;
        const params = yield* HttpRouter.params;
        const roomId = parseIntParam(params.roomId);
        if (roomId === null) return jsonResponse({ error: "Invalid roomId" }, 400);
        const body = yield* parseJsonBody(req).pipe(Effect.option);
        if (Option.isNone(body)) return jsonResponse({ error: "Invalid JSON body" }, 400);
        const d = body.value;
        const handle = typeof d.handle === "string" ? d.handle.trim().toLowerCase() : "";
        const providerInstanceId =
          typeof d.providerInstanceId === "string" ? d.providerInstanceId.trim() : "";
        const model = typeof d.model === "string" ? d.model.trim() : "";
        if (!handle || !providerInstanceId || !model) {
          return jsonResponse({ error: "handle, providerInstanceId, and model are required" }, 400);
        }
        try {
          const participant = engine.addParticipant(roomId, {
            handle,
            displayName:
              typeof d.displayName === "string" && d.displayName.trim()
                ? d.displayName.trim()
                : handle,
            providerInstanceId,
            model,
            roleSummary: typeof d.roleSummary === "string" ? d.roleSummary : "",
            enabled: d.enabled !== false,
          });
          return jsonResponse({ participant }, 201);
        } catch (err) {
          return errorResponse(err, 400);
        }
      }),
    );

    const updateParticipantRoute = HttpRouter.add(
      "POST",
      "/api/war-room/rooms/:roomId/participants/:handle/update",
      Effect.gen(function* () {
        const req = yield* requireAuthenticated;
        if (HttpServerResponse.isHttpServerResponse(req)) return req;
        const params = yield* HttpRouter.params;
        const roomId = parseIntParam(params.roomId);
        const handle = params.handle;
        if (roomId === null || !handle) return jsonResponse({ error: "Invalid parameters" }, 400);
        const body = yield* parseJsonBody(req).pipe(Effect.option);
        if (Option.isNone(body)) return jsonResponse({ error: "Invalid JSON body" }, 400);
        const d = body.value;
        try {
          const participant = engine.updateParticipantConfig(roomId, handle, {
            ...(typeof d.displayName === "string" ? { displayName: d.displayName } : {}),
            ...(typeof d.providerInstanceId === "string"
              ? { providerInstanceId: d.providerInstanceId }
              : {}),
            ...(typeof d.model === "string" ? { model: d.model } : {}),
            ...(typeof d.roleSummary === "string" ? { roleSummary: d.roleSummary } : {}),
            ...(typeof d.enabled === "boolean" ? { enabled: d.enabled } : {}),
          });
          return jsonResponse({ participant });
        } catch (err) {
          return errorResponse(err, 400);
        }
      }),
    );

    const removeParticipantRoute = HttpRouter.add(
      "POST",
      "/api/war-room/rooms/:roomId/participants/:handle/remove",
      Effect.gen(function* () {
        const req = yield* requireAuthenticated;
        if (HttpServerResponse.isHttpServerResponse(req)) return req;
        const params = yield* HttpRouter.params;
        const roomId = parseIntParam(params.roomId);
        const handle = params.handle;
        if (roomId === null || !handle) return jsonResponse({ error: "Invalid parameters" }, 400);
        try {
          engine.removeParticipant(roomId, handle);
          return jsonResponse({ removed: handle });
        } catch (err) {
          return errorResponse(err, 400);
        }
      }),
    );

    const taskDiffRoute = HttpRouter.add(
      "GET",
      "/api/war-room/rooms/:roomId/tasks/:taskId/diff",
      Effect.gen(function* () {
        const req = yield* requireAuthenticated;
        if (HttpServerResponse.isHttpServerResponse(req)) return req;
        const params = yield* HttpRouter.params;
        const roomId = parseIntParam(params.roomId);
        const taskId = parseIntParam(params.taskId);
        if (roomId === null || taskId === null)
          return jsonResponse({ error: "Invalid params" }, 400);
        try {
          const diff = yield* Effect.promise(() => engine.getTaskDiff(roomId, taskId));
          return jsonResponse(diff);
        } catch (err) {
          return errorResponse(err, 404);
        }
      }),
    );

    const verifyTaskRoute = HttpRouter.add(
      "POST",
      "/api/war-room/rooms/:roomId/tasks/:taskId/verify",
      Effect.gen(function* () {
        const req = yield* requireAuthenticated;
        if (HttpServerResponse.isHttpServerResponse(req)) return req;
        const params = yield* HttpRouter.params;
        const roomId = parseIntParam(params.roomId);
        const taskId = parseIntParam(params.taskId);
        if (roomId === null || taskId === null)
          return jsonResponse({ error: "Invalid params" }, 400);
        const body = yield* parseJsonBody(req).pipe(Effect.option);
        const command =
          Option.isSome(body) && typeof body.value.command === "string"
            ? body.value.command
            : undefined;
        try {
          const outcome = yield* Effect.promise(() => engine.verifyTask(roomId, taskId, command));
          return jsonResponse(outcome);
        } catch (err) {
          return errorResponse(err, 400);
        }
      }),
    );

    const mergeTaskRoute = HttpRouter.add(
      "POST",
      "/api/war-room/rooms/:roomId/tasks/:taskId/merge",
      Effect.gen(function* () {
        const req = yield* requireAuthenticated;
        if (HttpServerResponse.isHttpServerResponse(req)) return req;
        const params = yield* HttpRouter.params;
        const roomId = parseIntParam(params.roomId);
        const taskId = parseIntParam(params.taskId);
        if (roomId === null || taskId === null)
          return jsonResponse({ error: "Invalid params" }, 400);
        const body = yield* parseJsonBody(req).pipe(Effect.option);
        const strategy =
          Option.isSome(body) && body.value.strategy === "squash" ? "squash" : "merge";
        try {
          const outcome = yield* Effect.promise(() =>
            engine.mergeTask(roomId, taskId, { strategy }),
          );
          return jsonResponse(outcome);
        } catch (err) {
          return errorResponse(err, 400);
        }
      }),
    );

    const councilReviewRoute = HttpRouter.add(
      "POST",
      "/api/war-room/rooms/:roomId/tasks/:taskId/council-review",
      Effect.gen(function* () {
        const req = yield* requireAuthenticated;
        if (HttpServerResponse.isHttpServerResponse(req)) return req;
        const params = yield* HttpRouter.params;
        const roomId = parseIntParam(params.roomId);
        const taskId = parseIntParam(params.taskId);
        if (roomId === null || taskId === null)
          return jsonResponse({ error: "Invalid params" }, 400);
        try {
          const task = engine.startCouncilReview(roomId, taskId);
          return jsonResponse({ task });
        } catch (err) {
          return errorResponse(err, 400);
        }
      }),
    );

    const mergeCheckRoute = HttpRouter.add(
      "GET",
      "/api/war-room/rooms/:roomId/tasks/:taskId/merge-check",
      Effect.gen(function* () {
        const req = yield* requireAuthenticated;
        if (HttpServerResponse.isHttpServerResponse(req)) return req;
        const params = yield* HttpRouter.params;
        const roomId = parseIntParam(params.roomId);
        const taskId = parseIntParam(params.taskId);
        if (roomId === null || taskId === null)
          return jsonResponse({ error: "Invalid params" }, 400);
        try {
          const readiness = yield* Effect.promise(() =>
            engine.checkTaskMergeReadiness(roomId, taskId),
          );
          return jsonResponse(readiness);
        } catch (err) {
          return errorResponse(err, 404);
        }
      }),
    );

    const resolveConflictsRoute = HttpRouter.add(
      "POST",
      "/api/war-room/rooms/:roomId/tasks/:taskId/resolve-conflicts",
      Effect.gen(function* () {
        const req = yield* requireAuthenticated;
        if (HttpServerResponse.isHttpServerResponse(req)) return req;
        const params = yield* HttpRouter.params;
        const roomId = parseIntParam(params.roomId);
        const taskId = parseIntParam(params.taskId);
        if (roomId === null || taskId === null)
          return jsonResponse({ error: "Invalid params" }, 400);
        const body = yield* parseJsonBody(req).pipe(Effect.option);
        const conflictFiles =
          Option.isSome(body) && Array.isArray(body.value.conflictFiles)
            ? body.value.conflictFiles.filter((f): f is string => typeof f === "string")
            : undefined;
        try {
          const task = engine.startResolveTaskConflicts(roomId, taskId, conflictFiles);
          return jsonResponse({ task });
        } catch (err) {
          return errorResponse(err, 400);
        }
      }),
    );

    const pinDecisionRoute = HttpRouter.add(
      "POST",
      "/api/war-room/rooms/:roomId/decisions",
      Effect.gen(function* () {
        const req = yield* requireAuthenticated;
        if (HttpServerResponse.isHttpServerResponse(req)) return req;
        const params = yield* HttpRouter.params;
        const roomId = parseIntParam(params.roomId);
        if (roomId === null) return jsonResponse({ error: "Invalid roomId" }, 400);
        const body = yield* parseJsonBody(req).pipe(Effect.option);
        if (Option.isNone(body)) return jsonResponse({ error: "Invalid JSON body" }, 400);
        const d = body.value;
        const title = typeof d.title === "string" ? d.title.trim() : "";
        const text = typeof d.body === "string" ? d.body.trim() : "";
        if (!title || !text) return jsonResponse({ error: "title and body are required" }, 400);
        try {
          const decision = engine.pinDecision(roomId, {
            title,
            body: text,
            sourceSeq: typeof d.sourceSeq === "number" ? d.sourceSeq : null,
            pinnedBy: typeof d.pinnedBy === "string" ? d.pinnedBy : "user",
          });
          return jsonResponse({ decision }, 201);
        } catch (err) {
          return errorResponse(err, 400);
        }
      }),
    );

    const deleteDecisionRoute = HttpRouter.add(
      "POST",
      "/api/war-room/rooms/:roomId/decisions/:decisionId/delete",
      Effect.gen(function* () {
        const req = yield* requireAuthenticated;
        if (HttpServerResponse.isHttpServerResponse(req)) return req;
        const params = yield* HttpRouter.params;
        const roomId = parseIntParam(params.roomId);
        const decisionId = parseIntParam(params.decisionId);
        if (roomId === null || decisionId === null)
          return jsonResponse({ error: "Invalid params" }, 400);
        try {
          engine.deleteDecision(roomId, decisionId);
          return jsonResponse({ removed: decisionId });
        } catch (err) {
          return errorResponse(err, 404);
        }
      }),
    );

    const listProjectMemoryRoute = HttpRouter.add(
      "GET",
      "/api/war-room/projects/:projectId/memory",
      Effect.gen(function* () {
        const req = yield* requireAuthenticated;
        if (HttpServerResponse.isHttpServerResponse(req)) return req;
        const params = yield* HttpRouter.params;
        const projectId = params.projectId ?? "";
        if (!projectId) return jsonResponse({ error: "Invalid projectId" }, 400);
        return jsonResponse({ memories: engine.listProjectMemories(projectId) });
      }),
    );

    const createProjectMemoryRoute = HttpRouter.add(
      "POST",
      "/api/war-room/projects/:projectId/memory",
      Effect.gen(function* () {
        const req = yield* requireAuthenticated;
        if (HttpServerResponse.isHttpServerResponse(req)) return req;
        const params = yield* HttpRouter.params;
        const projectId = params.projectId ?? "";
        if (!projectId) return jsonResponse({ error: "Invalid projectId" }, 400);
        const body = yield* parseJsonBody(req).pipe(Effect.option);
        if (Option.isNone(body)) return jsonResponse({ error: "Invalid JSON body" }, 400);
        const d = body.value;
        const title = typeof d.title === "string" ? d.title.trim() : "";
        const text = typeof d.body === "string" ? d.body.trim() : "";
        const projectPath = typeof d.projectPath === "string" ? d.projectPath.trim() : "";
        const rawCategory = typeof d.category === "string" ? d.category.trim() : "convention";
        const category: ProjectMemoryCategory =
          rawCategory === "architecture" || rawCategory === "gotcha" || rawCategory === "contract"
            ? rawCategory
            : "convention";
        const notifyRoomId = typeof d.roomId === "number" ? d.roomId : null;
        if (!title || !text) return jsonResponse({ error: "title and body are required" }, 400);
        try {
          const memory = engine.saveProjectMemory({
            projectId,
            projectPath,
            category,
            title,
            body: text,
            pinnedBy: typeof d.pinnedBy === "string" ? d.pinnedBy : "user",
            notifyRoomId,
          });
          return jsonResponse({ memory }, 201);
        } catch (err) {
          return errorResponse(err, 400);
        }
      }),
    );

    const deleteProjectMemoryRoute = HttpRouter.add(
      "POST",
      "/api/war-room/projects/:projectId/memory/:memoryId/delete",
      Effect.gen(function* () {
        const req = yield* requireAuthenticated;
        if (HttpServerResponse.isHttpServerResponse(req)) return req;
        const params = yield* HttpRouter.params;
        const projectId = params.projectId ?? "";
        const memoryId = parseIntParam(params.memoryId);
        if (!projectId || memoryId === null) return jsonResponse({ error: "Invalid params" }, 400);
        const body = yield* parseJsonBody(req).pipe(Effect.option);
        const notifyRoomId =
          Option.isSome(body) && typeof body.value.roomId === "number" ? body.value.roomId : null;
        engine.deleteProjectMemory(projectId, memoryId, notifyRoomId);
        return jsonResponse({ removed: memoryId });
      }),
    );

    const searchMemoryRoute = HttpRouter.add(
      "GET",
      "/api/war-room/projects/:projectId/memory/search",
      Effect.gen(function* () {
        const req = yield* requireAuthenticated;
        if (HttpServerResponse.isHttpServerResponse(req)) return req;
        const params = yield* HttpRouter.params;
        const projectId = params.projectId ?? "";
        if (!projectId) return jsonResponse({ error: "Invalid projectId" }, 400);
        const query = new URLSearchParams(req.url.split("?", 2)[1] ?? "");
        const q = query.get("q") ?? "";
        const hits = engine.searchMemory(projectId, q, 20);
        return jsonResponse({ hits });
      }),
    );

    const syncProjectMemoryRoute = HttpRouter.add(
      "POST",
      "/api/war-room/projects/:projectId/memory/sync-file",
      Effect.gen(function* () {
        const req = yield* requireAuthenticated;
        if (HttpServerResponse.isHttpServerResponse(req)) return req;
        const params = yield* HttpRouter.params;
        const projectId = params.projectId ?? "";
        const body = yield* parseJsonBody(req).pipe(Effect.option);
        const projectPath =
          Option.isSome(body) && typeof body.value.projectPath === "string"
            ? body.value.projectPath.trim()
            : "";
        const projectName =
          Option.isSome(body) && typeof body.value.projectName === "string"
            ? body.value.projectName.trim()
            : "Project";
        if (!projectId || !projectPath) {
          return jsonResponse({ error: "projectId and projectPath are required" }, 400);
        }
        try {
          const markdown = engine.formatProjectMemoryMarkdown(projectId, projectName);
          const filePath = writeProjectMemoryMarkdown(projectPath, markdown);
          return jsonResponse({ filePath, synced: true });
        } catch (err) {
          return errorResponse(err, 500);
        }
      }),
    );

    const updateScratchpadRoute = HttpRouter.add(
      "POST",
      "/api/war-room/rooms/:roomId/scratchpad",
      Effect.gen(function* () {
        const req = yield* requireAuthenticated;
        if (HttpServerResponse.isHttpServerResponse(req)) return req;
        const params = yield* HttpRouter.params;
        const roomId = parseIntParam(params.roomId);
        if (roomId === null) return jsonResponse({ error: "Invalid roomId" }, 400);
        const body = yield* parseJsonBody(req).pipe(Effect.option);
        const scratchpad =
          Option.isSome(body) && typeof body.value.scratchpad === "string"
            ? body.value.scratchpad
            : "";
        try {
          const room = engine.updateRoomScratchpad(roomId, scratchpad);
          return jsonResponse({ room });
        } catch (err) {
          return errorResponse(err, 400);
        }
      }),
    );

    const reviewLocalDiffRoute = HttpRouter.add(
      "POST",
      "/api/war-room/rooms/:roomId/review-local-diff",
      Effect.gen(function* () {
        const req = yield* requireAuthenticated;
        if (HttpServerResponse.isHttpServerResponse(req)) return req;
        const params = yield* HttpRouter.params;
        const roomId = parseIntParam(params.roomId);
        if (roomId === null) return jsonResponse({ error: "Invalid roomId" }, 400);
        const outcome = yield* Effect.promise(() =>
          engine
            .reviewLocalDiff(roomId)
            .then((message) => ({ ok: true as const, message }))
            .catch((err) => ({ ok: false as const, err })),
        );
        if (!outcome.ok) return errorResponse(outcome.err, 400);
        return jsonResponse({ message: outcome.message });
      }),
    );

    const synthesizeWaveRoute = HttpRouter.add(
      "POST",
      "/api/war-room/rooms/:roomId/synthesize-wave",
      Effect.gen(function* () {
        const req = yield* requireAuthenticated;
        if (HttpServerResponse.isHttpServerResponse(req)) return req;
        const params = yield* HttpRouter.params;
        const roomId = parseIntParam(params.roomId);
        if (roomId === null) return jsonResponse({ error: "Invalid roomId" }, 400);
        const body = yield* parseJsonBody(req).pipe(Effect.option);
        if (Option.isNone(body)) return jsonResponse({ error: "Invalid JSON body" }, 400);
        const seqs = Array.isArray(body.value.seqs)
          ? body.value.seqs.filter((n): n is number => typeof n === "number")
          : [];
        const judgeHandle =
          typeof body.value.judgeHandle === "string" ? body.value.judgeHandle : null;
        try {
          const result = engine.synthesizeWave(roomId, seqs, judgeHandle);
          return jsonResponse(result);
        } catch (err) {
          return errorResponse(err, 400);
        }
      }),
    );

    const missionReportRoute = HttpRouter.add(
      "GET",
      "/api/war-room/rooms/:roomId/mission-report",
      Effect.gen(function* () {
        const req = yield* requireAuthenticated;
        if (HttpServerResponse.isHttpServerResponse(req)) return req;
        const params = yield* HttpRouter.params;
        const roomId = parseIntParam(params.roomId);
        if (roomId === null) return jsonResponse({ error: "Invalid roomId" }, 400);
        try {
          const markdown = engine.exportMissionReport(roomId);
          return jsonResponse({ markdown });
        } catch (err) {
          return errorResponse(err, 404);
        }
      }),
    );

    const undoMergeTaskRoute = HttpRouter.add(
      "POST",
      "/api/war-room/rooms/:roomId/tasks/:taskId/undo-merge",
      Effect.gen(function* () {
        const req = yield* requireAuthenticated;
        if (HttpServerResponse.isHttpServerResponse(req)) return req;
        const params = yield* HttpRouter.params;
        const roomId = parseIntParam(params.roomId);
        const taskId = parseIntParam(params.taskId);
        if (roomId === null || taskId === null)
          return jsonResponse({ error: "Invalid params" }, 400);
        try {
          const outcome = yield* Effect.promise(() => engine.undoMergeTask(roomId, taskId));
          return jsonResponse(outcome);
        } catch (err) {
          return errorResponse(err, 400);
        }
      }),
    );

    const openPrTaskRoute = HttpRouter.add(
      "POST",
      "/api/war-room/rooms/:roomId/tasks/:taskId/open-pr",
      Effect.gen(function* () {
        const req = yield* requireAuthenticated;
        if (HttpServerResponse.isHttpServerResponse(req)) return req;
        const params = yield* HttpRouter.params;
        const roomId = parseIntParam(params.roomId);
        const taskId = parseIntParam(params.taskId);
        if (roomId === null || taskId === null)
          return jsonResponse({ error: "Invalid params" }, 400);
        try {
          const outcome = yield* Effect.promise(() => engine.openTaskPr(roomId, taskId));
          return jsonResponse(outcome);
        } catch (err) {
          return errorResponse(err, 400);
        }
      }),
    );

    const listRoomFilesRoute = HttpRouter.add(
      "GET",
      "/api/war-room/rooms/:roomId/files",
      Effect.gen(function* () {
        const req = yield* requireAuthenticated;
        if (HttpServerResponse.isHttpServerResponse(req)) return req;
        const params = yield* HttpRouter.params;
        const roomId = parseIntParam(params.roomId);
        if (roomId === null) return jsonResponse({ error: "Invalid roomId" }, 400);
        const room = engine.db.getRoom(roomId);
        if (!room || room.archived) return jsonResponse({ error: `Room ${roomId} not found` }, 404);
        const query = new URLSearchParams(req.url.split("?", 2)[1] ?? "");
        const q = query.get("q") ?? "";
        const files = yield* Effect.promise(() => listRepoFiles(room.projectPath, q, 30));
        return jsonResponse({ files });
      }),
    );

    const uploadAttachmentRoute = HttpRouter.add(
      "POST",
      "/api/war-room/rooms/:roomId/attachments",
      Effect.gen(function* () {
        const req = yield* requireAuthenticated;
        if (HttpServerResponse.isHttpServerResponse(req)) return req;
        const params = yield* HttpRouter.params;
        const roomId = parseIntParam(params.roomId);
        if (roomId === null) return jsonResponse({ error: "Invalid roomId" }, 400);
        const room = engine.db.getRoom(roomId);
        if (!room || room.archived) return jsonResponse({ error: `Room ${roomId} not found` }, 404);
        const body = yield* parseJsonBody(req).pipe(Effect.option);
        if (Option.isNone(body)) return jsonResponse({ error: "Invalid JSON body" }, 400);
        const name =
          typeof body.value.name === "string" ? body.value.name.trim() : "screenshot.png";
        const dataUrl = typeof body.value.dataUrl === "string" ? body.value.dataUrl.trim() : "";
        const match = /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=]+)$/i.exec(
          dataUrl,
        );
        if (!match) {
          return jsonResponse(
            { error: "Only PNG, JPEG, WebP, or GIF image dataUrls are supported" },
            400,
          );
        }
        const mimeType = match[1]!.toLowerCase();
        const bytes = Buffer.from(match[2]!, "base64");
        if (bytes.length === 0 || bytes.length > 8 * 1024 * 1024) {
          return jsonResponse({ error: "Image must be between 1 byte and 8 MB" }, 400);
        }
        const ext =
          mimeType === "image/jpeg" || mimeType === "image/jpg" ? "jpg" : mimeType.split("/")[1]!;
        const id = `${NodeCrypto.randomUUID().replace(/-/g, "").slice(0, 16)}.${ext}`;
        const roomDir = NodePath.join(attachmentsRoot, `room-${roomId}`);
        NodeFS.mkdirSync(roomDir, { recursive: true });
        const filePath = NodePath.join(roomDir, id);
        NodeFS.writeFileSync(filePath, bytes);
        return jsonResponse(
          {
            id,
            name,
            mimeType,
            filePath,
            url: `/api/war-room/rooms/${roomId}/attachments/${id}`,
          },
          201,
        );
      }).pipe(
        Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(12 * 1024 * 1024)),
      ),
    );

    const getAttachmentRoute = HttpRouter.add(
      "GET",
      "/api/war-room/rooms/:roomId/attachments/:attachmentId",
      Effect.gen(function* () {
        const req = yield* requireAuthenticated;
        if (HttpServerResponse.isHttpServerResponse(req)) return req;
        const params = yield* HttpRouter.params;
        const roomId = parseIntParam(params.roomId);
        const attachmentId = params.attachmentId ?? "";
        if (roomId === null || !/^[a-f0-9]{16}\.(?:png|jpg|webp|gif)$/i.test(attachmentId)) {
          return jsonResponse({ error: "Invalid attachment" }, 400);
        }
        const filePath = NodePath.join(attachmentsRoot, `room-${roomId}`, attachmentId);
        if (!NodeFS.existsSync(filePath)) {
          return jsonResponse({ error: "Attachment not found" }, 404);
        }
        const ext = NodePath.extname(attachmentId).toLowerCase();
        const contentType =
          ext === ".jpg"
            ? "image/jpeg"
            : ext === ".webp"
              ? "image/webp"
              : ext === ".gif"
                ? "image/gif"
                : "image/png";
        const bytes = NodeFS.readFileSync(filePath);
        return HttpServerResponse.uint8Array(bytes, {
          status: 200,
          contentType,
          headers: { "cache-control": "private, max-age=3600" },
        });
      }),
    );

    const eventsRoute = HttpRouter.add(
      "GET",
      "/api/war-room/rooms/:roomId/events",
      Effect.gen(function* () {
        const req = yield* requireAuthenticated;
        if (HttpServerResponse.isHttpServerResponse(req)) return req;
        const params = yield* HttpRouter.params;
        const roomId = parseIntParam(params.roomId);
        if (roomId === null) return jsonResponse({ error: "Invalid roomId" }, 400);
        const existingRoom = engine.db.getRoom(roomId);
        if (!existingRoom || existingRoom.archived)
          return jsonResponse({ error: `Room ${roomId} not found` }, 404);

        const query = new URLSearchParams(req.url.split("?", 2)[1] ?? "");
        const afterParam = Number(query.get("after_seq") ?? "0");
        const afterSeq = Number.isFinite(afterParam) && afterParam > 0 ? Math.floor(afterParam) : 0;

        const stream = Stream.callback<WarRoomEvent>((queue) =>
          Effect.gen(function* () {
            let cursor = afterSeq;
            for (const past of engine.db.eventsAfter(roomId, cursor)) {
              cursor = Math.max(cursor, past.seq);
              Queue.offerUnsafe(queue, past);
            }
            const unsubscribe = engine.subscribe(roomId, (ev) => {
              if (ev.seq === 0) {
                Queue.offerUnsafe(queue, ev);
                return;
              }
              if (ev.seq > cursor) {
                cursor = ev.seq;
                Queue.offerUnsafe(queue, ev);
              }
            });
            yield* Effect.addFinalizer(() => Effect.sync(() => unsubscribe()));
          }),
        );

        return eventStreamResponse(stream, (event) => Effect.succeed(JSON.stringify(event)));
      }),
    );

    const externalReplyRoute = HttpRouter.add(
      "POST",
      "/api/war-room/rooms/:roomId/external-reply",
      Effect.gen(function* () {
        const req = yield* requireAuthenticated;
        if (HttpServerResponse.isHttpServerResponse(req)) return req;
        const params = yield* HttpRouter.params;
        const roomId = parseIntParam(params.roomId);
        if (roomId === null) return jsonResponse({ error: "Invalid roomId" }, 400);
        const body = yield* parseJsonBody(req).pipe(Effect.option);
        const text =
          Option.isSome(body) && typeof body.value.body === "string" ? body.value.body.trim() : "";
        const sourceLabel =
          Option.isSome(body) && typeof body.value.sourceLabel === "string"
            ? body.value.sourceLabel
            : "external-ai";
        if (!text) return jsonResponse({ error: "body is required" }, 400);
        try {
          const message = engine.postExternalMessage(roomId, sourceLabel, text);
          return jsonResponse({ message });
        } catch (err) {
          return errorResponse(err, 400);
        }
      }),
    );

    return Layer.mergeAll(
      catalogRoute,
      listRoomsRoute,
      createRoomRoute,
      getRoomRoute,
      roomSettingsRoute,
      archiveRoomRoute,
      postMessageRoute,
      externalReplyRoute,
      debateRoute,
      writerRoute,
      stopRoute,
      addParticipantRoute,
      updateParticipantRoute,
      removeParticipantRoute,
      resetParticipantRoute,
      refreshParticipantRoute,
      retryParticipantRoute,
      gitInitRoute,
      createTaskRoute,
      runTaskRoute,
      reviewTaskRoute,
      councilReviewRoute,
      taskDiffRoute,
      verifyTaskRoute,
      mergeCheckRoute,
      mergeTaskRoute,
      undoMergeTaskRoute,
      openPrTaskRoute,
      resolveConflictsRoute,
      pinDecisionRoute,
      deleteDecisionRoute,
      listProjectMemoryRoute,
      createProjectMemoryRoute,
      deleteProjectMemoryRoute,
      searchMemoryRoute,
      syncProjectMemoryRoute,
      updateScratchpadRoute,
      reviewLocalDiffRoute,
      synthesizeWaveRoute,
      missionReportRoute,
      listRoomFilesRoute,
      uploadAttachmentRoute,
      getAttachmentRoute,
      taskStatusRoute,
      autoSplitRoute,
      exportRoute,
      eventsRoute,
    );
  }),
);
