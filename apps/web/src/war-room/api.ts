/** Typed HTTP + SSE client for WarRoom's native API (`/api/war-room/*`). */

import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { ManagedRelay } from "@t3tools/client-runtime/relay";
import * as Effect from "effect/Effect";

import { runtime } from "../lib/runtime";

export interface CatalogProject {
  readonly id: string;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly defaultBranch?: string;
  readonly suggestedVerifyCommand?: string | null;
  readonly isGitRepo?: boolean;
  readonly hasCommits?: boolean;
}

export interface WarRoomUploadedAttachment {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly filePath: string;
  readonly url: string;
}

export interface WarRoomUndoMergeResult {
  readonly reverted: boolean;
  readonly commitHash: string | null;
  readonly message: string;
}

export interface WarRoomOpenPrResult {
  readonly created: boolean;
  readonly pushed: boolean;
  readonly url: string | null;
  readonly message: string;
}

export interface CatalogModel {
  readonly slug: string;
  readonly name: string;
}

export interface CatalogProvider {
  readonly instanceId: string;
  readonly driver: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly status: string;
  readonly models: ReadonlyArray<CatalogModel>;
}

export interface WarRoomCatalog {
  readonly projects: ReadonlyArray<CatalogProject>;
  readonly providers: ReadonlyArray<CatalogProvider>;
}

export interface WarRoom {
  readonly id: number;
  readonly name: string;
  readonly projectId: string;
  readonly projectPath: string;
  readonly mode: "discuss" | "implement";
  readonly writerHandle: string | null;
  readonly leadHandle: string;
  readonly maxHops: number;
  readonly verifyCommand: string | null;
  readonly scratchpad: string;
  readonly archived: boolean;
  readonly status: "idle" | "running" | "stopped";
  readonly createdAt: string;
}

export interface WarRoomParticipant {
  readonly roomId: number;
  readonly handle: string;
  readonly displayName: string;
  readonly providerInstanceId: string;
  readonly model: string;
  readonly roleSummary: string;
  readonly worktree: string | null;
  readonly threadId: string | null;
  readonly runtimeMode: string | null;
  readonly lastSeenSeq: number;
  readonly enabled: boolean;
  readonly state: "idle" | "working" | "waiting_user" | "error";
  readonly lastError: string | null;
}

export interface WarRoomMessage {
  readonly seq: number;
  readonly roomId: number;
  readonly authorType: "user" | "agent" | "system";
  readonly authorHandle: string;
  readonly roundLabel: string | null;
  readonly mentions: ReadonlyArray<string>;
  readonly body: string;
  readonly t3RunId: string | null;
  readonly createdAt: string;
}

export interface WarRoomRun {
  readonly id: number;
  readonly roomId: number;
  readonly triggerSeq: number;
  readonly participantHandle: string;
  readonly phase: string;
  readonly status: string;
  readonly hopIndex: number;
  readonly startedAt: string;
  readonly endedAt: string | null;
  readonly errorText: string | null;
}

export type ProjectMemoryCategory = "convention" | "architecture" | "gotcha" | "contract";

export interface ProjectMemoryItem {
  readonly id: number;
  readonly projectId: string;
  readonly projectPath: string;
  readonly category: ProjectMemoryCategory;
  readonly title: string;
  readonly body: string;
  readonly pinnedBy: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface MemorySearchHit {
  readonly source: "project_memory" | "decision" | "synthesis" | "task";
  readonly id: number;
  readonly roomId: number | null;
  readonly roomName: string | null;
  readonly title: string;
  readonly snippet: string;
  readonly createdAt: string;
}

export interface WarRoomDecision {
  readonly id: number;
  readonly roomId: number;
  readonly sourceSeq: number | null;
  readonly title: string;
  readonly body: string;
  readonly pinnedBy: string;
  readonly createdAt: string;
}

export interface WarRoomMergeReadiness {
  readonly status: "clean" | "conflict" | "unknown";
  readonly conflictFiles: ReadonlyArray<string>;
  readonly message: string;
}

export interface WarRoomTask {
  readonly id: number;
  readonly roomId: number;
  readonly title: string;
  readonly description: string;
  readonly ownerHandle: string;
  readonly reviewerHandle: string | null;
  readonly baseRef: string | null;
  readonly branch: string | null;
  readonly worktreePath: string | null;
  readonly threadId: string | null;
  readonly status: "open" | "in_progress" | "in_review" | "done";
  readonly summary: string | null;
  readonly reviewVerdict: string | null;
  readonly reviewRound: number;
  readonly verifyStatus: "passed" | "failed" | null;
  readonly verifyOutput: string | null;
  readonly ownedPaths: ReadonlyArray<string>;
  readonly outOfLaneFiles: ReadonlyArray<string>;
  readonly mergedAt: string | null;
  readonly mergeCommitHash: string | null;
  readonly prUrl: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface WarRoomTaskDiff {
  readonly taskId: number;
  readonly branch: string | null;
  readonly baseRef: string | null;
  readonly worktreePath: string | null;
  readonly stat: string;
  readonly diff: string;
}

export interface WarRoomMergeResult {
  readonly merged: boolean;
  readonly strategy: "merge" | "squash";
  readonly commitHash: string | null;
  readonly message: string;
  readonly conflictFiles?: ReadonlyArray<string>;
}

export interface WarRoomDetail {
  readonly room: WarRoom;
  readonly participants: ReadonlyArray<WarRoomParticipant>;
  readonly messages: ReadonlyArray<WarRoomMessage>;
  readonly tasks: ReadonlyArray<WarRoomTask>;
  readonly decisions: ReadonlyArray<WarRoomDecision>;
  readonly projectMemories?: ReadonlyArray<ProjectMemoryItem>;
  readonly runs: ReadonlyArray<WarRoomRun>;
  readonly lastEventSeq: number;
}

export interface WarRoomEvent {
  readonly seq: number;
  readonly kind:
    | "message"
    | "participant"
    | "room"
    | "task"
    | "decision"
    | "project_memory"
    | "stream";
  readonly payload: Record<string, unknown>;
  readonly createdAt: string;
}

export function buildWarRoomUrl(connection: PreparedConnection | null, route: string): string {
  const base = connection?.httpBaseUrl?.replace(/\/+$/, "") ?? "";
  return `${base}${route}`;
}

function buildUrl(connection: PreparedConnection | null, route: string): string {
  return buildWarRoomUrl(connection, route);
}

async function buildHeaders(
  connection: PreparedConnection | null,
  method: "GET" | "POST" | "DELETE" | "PATCH",
  url: string,
  extra?: Record<string, string>,
): Promise<Record<string, string>> {
  const headers: Record<string, string> = { ...extra };
  const auth = connection?.httpAuthorization;
  if (auth?._tag === "Bearer") {
    headers.authorization = `Bearer ${auth.token}`;
  } else if (auth?._tag === "Dpop") {
    const proof = await runtime.runPromise(
      Effect.gen(function* () {
        const signer = yield* ManagedRelay.ManagedRelayDpopSigner;
        return yield* signer.createProof({
          method,
          url,
          accessToken: auth.accessToken,
        });
      }),
    );
    headers.authorization = `DPoP ${auth.accessToken}`;
    headers.dpop = proof;
  }
  return headers;
}

function fetchCredentials(connection: PreparedConnection | null): RequestCredentials {
  // Packaged desktop and relay connections authenticate via Authorization headers against
  // wildcard CORS; sending credentials: "include" fails Chromium CORS preflight.
  return connection?.httpAuthorization ? "omit" : "include";
}

export async function fetchWarRoomBlobUrl(
  connection: PreparedConnection | null,
  route: string,
): Promise<string> {
  const url = buildUrl(connection, route);
  const headers = await buildHeaders(connection, "GET", url);
  const response = await fetch(url, {
    method: "GET",
    credentials: fetchCredentials(connection),
    headers,
  });
  if (!response.ok) {
    throw new Error(`Could not load attachment (HTTP ${response.status})`);
  }
  const blob = await response.blob();
  return URL.createObjectURL(blob);
}

export async function warRoomRequest<T>(
  connection: PreparedConnection | null,
  route: string,
  options?: { readonly method?: "GET" | "POST" | "DELETE" | "PATCH"; readonly body?: unknown },
): Promise<T> {
  const method = options?.method ?? "GET";
  const url = buildUrl(connection, route);
  const hasBody = options?.body !== undefined;
  const headers = await buildHeaders(
    connection,
    method,
    url,
    hasBody ? { "content-type": "application/json" } : undefined,
  );
  const response = await fetch(url, {
    method,
    credentials: fetchCredentials(connection),
    headers,
    ...(hasBody ? { body: JSON.stringify(options.body) } : {}),
  });
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    throw new Error(
      typeof data.error === "string" ? data.error : `Request failed (HTTP ${response.status})`,
    );
  }
  return data as T;
}

/** Authenticated fetch-based SSE reader supporting cookies, Bearer, and DPoP auth. */
export function subscribeWarRoomEvents(
  connection: PreparedConnection | null,
  roomId: number,
  afterSeq: number,
  onEvent: (event: WarRoomEvent) => void,
): () => void {
  const ac = new AbortController();
  let cursor = afterSeq;

  const loop = async () => {
    while (!ac.signal.aborted) {
      try {
        const url = buildUrl(
          connection,
          `/api/war-room/rooms/${roomId}/events?after_seq=${cursor}`,
        );
        const headers = await buildHeaders(connection, "GET", url, {
          accept: "text/event-stream",
        });
        const res = await fetch(url, {
          method: "GET",
          credentials: fetchCredentials(connection),
          headers,
          signal: ac.signal,
        });
        if (!res.ok || !res.body) {
          await new Promise((r) => setTimeout(r, 2_000));
          continue;
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        while (!ac.signal.aborted) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split(/\r?\n\r?\n/);
          buffer = frames.pop() ?? "";
          for (const frame of frames) {
            const dataLines = frame
              .split(/\r?\n/)
              .filter((line) => line.startsWith("data:"))
              .map((line) => line.slice(5).trimStart());
            if (dataLines.length === 0) continue;
            try {
              const ev = JSON.parse(dataLines.join("\n")) as WarRoomEvent;
              if (ev.seq === 0) {
                onEvent(ev);
              } else if (ev.seq > cursor) {
                cursor = ev.seq;
                onEvent(ev);
              }
            } catch {
              // Ignore malformed frames.
            }
          }
        }
      } catch {
        if (ac.signal.aborted) return;
        await new Promise((r) => setTimeout(r, 2_000));
      }
    }
  };

  void loop();
  return () => {
    ac.abort();
  };
}
