/* oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- Isolated WarRoom SQLite store uses node:sqlite and node:fs */
/** Isolated WAL-mode SQLite store for War Room state (`userdata/war-room.sqlite`). */

import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import type {
  AuthorType,
  MemorySearchHit,
  ParticipantState,
  ProjectMemoryCategory,
  ProjectMemoryItem,
  RunStatus,
  TaskStatus,
  WarRoom,
  WarRoomDecision,
  WarRoomEvent,
  WarRoomMessage,
  WarRoomMode,
  WarRoomParticipant,
  WarRoomParticipantInput,
  WarRoomRun,
  WarRoomStatus,
  WarRoomTask,
} from "./types.ts";

const SCHEMA_VERSION = 5;

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS rooms (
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

CREATE TABLE IF NOT EXISTS participants (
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
  PRIMARY KEY (room_id, handle),
  FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS messages (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id INTEGER NOT NULL,
  author_type TEXT NOT NULL,
  author_handle TEXT NOT NULL,
  round_label TEXT,
  mentions_json TEXT NOT NULL,
  body TEXT NOT NULL,
  t3_run_id TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_messages_room_seq ON messages(room_id, seq);

CREATE TRIGGER IF NOT EXISTS messages_no_update
BEFORE UPDATE ON messages
BEGIN
  SELECT RAISE(ABORT, 'messages are append-only');
END;

CREATE TRIGGER IF NOT EXISTS messages_no_delete
BEFORE DELETE ON messages
BEGIN
  SELECT RAISE(ABORT, 'messages are append-only');
END;

CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id INTEGER NOT NULL,
  trigger_seq INTEGER NOT NULL,
  participant_handle TEXT NOT NULL,
  phase TEXT NOT NULL,
  status TEXT NOT NULL,
  hop_index INTEGER NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  error_text TEXT,
  FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS tasks (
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
  updated_at TEXT NOT NULL,
  FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS room_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_room_events_room_seq ON room_events(room_id, seq);
`;

function utcNow(): string {
  return new Date().toISOString();
}

function rowToRoom(row: Record<string, unknown>): WarRoom {
  return {
    id: Number(row.id),
    name: String(row.name),
    projectId: String(row.project_id),
    projectPath: String(row.project_path),
    mode: String(row.mode) as WarRoomMode,
    writerHandle: row.writer_handle == null ? null : String(row.writer_handle),
    leadHandle: String(row.lead_handle),
    maxHops: Number(row.max_hops),
    verifyCommand: row.verify_command == null ? null : String(row.verify_command),
    scratchpad: row.scratchpad == null ? "" : String(row.scratchpad),
    archived: Boolean(row.archived),
    status: String(row.status) as WarRoomStatus,
    createdAt: String(row.created_at),
  };
}

function rowToProjectMemory(row: Record<string, unknown>): ProjectMemoryItem {
  return {
    id: Number(row.id),
    projectId: String(row.project_id),
    projectPath: String(row.project_path),
    category: String(row.category) as ProjectMemoryCategory,
    title: String(row.title),
    body: String(row.body),
    pinnedBy: String(row.pinned_by),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function rowToParticipant(row: Record<string, unknown>): WarRoomParticipant {
  return {
    roomId: Number(row.room_id),
    handle: String(row.handle),
    displayName: String(row.display_name),
    providerInstanceId: String(row.provider_instance_id),
    model: String(row.model),
    roleSummary: String(row.role_summary ?? ""),
    worktree: row.worktree == null ? null : String(row.worktree),
    threadId: row.thread_id == null ? null : String(row.thread_id),
    runtimeMode: row.runtime_mode == null ? null : String(row.runtime_mode),
    lastSeenSeq: Number(row.last_seen_seq),
    enabled: Boolean(row.enabled),
    state: String(row.state) as ParticipantState,
    lastError: row.last_error == null ? null : String(row.last_error),
  };
}

function rowToMessage(row: Record<string, unknown>): WarRoomMessage {
  const rawMentions = typeof row.mentions_json === "string" ? row.mentions_json : "[]";
  let mentions: string[] = [];
  try {
    const parsed: unknown = JSON.parse(rawMentions);
    if (Array.isArray(parsed)) {
      mentions = parsed.filter((m): m is string => typeof m === "string");
    }
  } catch {
    mentions = [];
  }
  return {
    seq: Number(row.seq),
    roomId: Number(row.room_id),
    authorType: String(row.author_type) as AuthorType,
    authorHandle: String(row.author_handle),
    roundLabel: row.round_label == null ? null : String(row.round_label),
    mentions,
    body: String(row.body),
    t3RunId: row.t3_run_id == null ? null : String(row.t3_run_id),
    createdAt: String(row.created_at),
  };
}

function rowToRun(row: Record<string, unknown>): WarRoomRun {
  return {
    id: Number(row.id),
    roomId: Number(row.room_id),
    triggerSeq: Number(row.trigger_seq),
    participantHandle: String(row.participant_handle),
    phase: String(row.phase),
    status: String(row.status) as RunStatus,
    hopIndex: Number(row.hop_index),
    startedAt: String(row.started_at),
    endedAt: row.ended_at == null ? null : String(row.ended_at),
    errorText: row.error_text == null ? null : String(row.error_text),
  };
}

function parseStringArray(raw: unknown): string[] {
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

function rowToDecision(row: Record<string, unknown>): WarRoomDecision {
  return {
    id: Number(row.id),
    roomId: Number(row.room_id),
    sourceSeq: row.source_seq == null ? null : Number(row.source_seq),
    title: String(row.title),
    body: String(row.body),
    pinnedBy: String(row.pinned_by),
    createdAt: String(row.created_at),
  };
}

function rowToTask(row: Record<string, unknown>): WarRoomTask {
  const rawVerify = row.verify_status == null ? null : String(row.verify_status);
  const verifyStatus = rawVerify === "passed" || rawVerify === "failed" ? rawVerify : null;
  return {
    id: Number(row.id),
    roomId: Number(row.room_id),
    title: String(row.title),
    description: String(row.description),
    ownerHandle: String(row.owner_handle),
    reviewerHandle: row.reviewer_handle == null ? null : String(row.reviewer_handle),
    baseRef: row.base_ref == null ? null : String(row.base_ref),
    branch: row.branch == null ? null : String(row.branch),
    worktreePath: row.worktree_path == null ? null : String(row.worktree_path),
    threadId: row.thread_id == null ? null : String(row.thread_id),
    status: String(row.status) as TaskStatus,
    summary: row.summary == null ? null : String(row.summary),
    reviewVerdict: row.review_verdict == null ? null : String(row.review_verdict),
    reviewRound: Number(row.review_round ?? 0),
    verifyStatus,
    verifyOutput: row.verify_output == null ? null : String(row.verify_output),
    ownedPaths: parseStringArray(row.owned_paths_json),
    outOfLaneFiles: parseStringArray(row.out_of_lane_json),
    mergedAt: row.merged_at == null ? null : String(row.merged_at),
    mergeCommitHash: row.merge_commit_hash == null ? null : String(row.merge_commit_hash),
    prUrl: row.pr_url == null ? null : String(row.pr_url),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export class WarRoomDB {
  readonly dbPath: string;
  readonly conn: NodeSqlite.DatabaseSync;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    if (dbPath !== ":memory:") {
      NodeFS.mkdirSync(NodePath.dirname(dbPath), { recursive: true });
    }
    this.conn = new NodeSqlite.DatabaseSync(dbPath);
    if (dbPath !== ":memory:") {
      this.conn.exec("PRAGMA journal_mode=WAL");
    }
    this.conn.exec("PRAGMA foreign_keys=ON");
    this.migrate();
  }

  private ensureColumn(table: string, column: string, definition: string): void {
    const rows = this.conn.prepare(`PRAGMA table_info(${table})`).all() as Record<
      string,
      unknown
    >[];
    if (rows.some((r) => String(r.name) === column)) return;
    this.conn.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }

  private migrate(): void {
    const row = this.conn.prepare("PRAGMA user_version").get() as
      | Record<string, unknown>
      | undefined;
    const version = Number(row?.user_version ?? 0);
    if (version < 1) {
      this.conn.exec(SCHEMA_SQL);
    }
    if (version < 2) {
      this.ensureColumn("rooms", "verify_command", "TEXT");
      this.ensureColumn("rooms", "archived", "INTEGER NOT NULL DEFAULT 0");
      this.ensureColumn("tasks", "review_round", "INTEGER NOT NULL DEFAULT 0");
      this.ensureColumn("tasks", "verify_status", "TEXT");
      this.ensureColumn("tasks", "verify_output", "TEXT");
      this.ensureColumn("tasks", "merged_at", "TEXT");
    }
    if (version < 3) {
      this.ensureColumn("tasks", "owned_paths_json", "TEXT NOT NULL DEFAULT '[]'");
      this.ensureColumn("tasks", "out_of_lane_json", "TEXT NOT NULL DEFAULT '[]'");
      this.conn.exec(`
        CREATE TABLE IF NOT EXISTS decisions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          room_id INTEGER NOT NULL,
          source_seq INTEGER,
          title TEXT NOT NULL,
          body TEXT NOT NULL,
          pinned_by TEXT NOT NULL,
          created_at TEXT NOT NULL,
          FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_decisions_room ON decisions(room_id, id);
      `);
    }
    if (version < 4) {
      this.ensureColumn("tasks", "merge_commit_hash", "TEXT");
      this.ensureColumn("tasks", "pr_url", "TEXT");
    }
    if (version < 5) {
      this.ensureColumn("rooms", "scratchpad", "TEXT NOT NULL DEFAULT ''");
      this.conn.exec(`
        CREATE TABLE IF NOT EXISTS project_memories (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          project_id TEXT NOT NULL,
          project_path TEXT NOT NULL,
          category TEXT NOT NULL DEFAULT 'convention',
          title TEXT NOT NULL,
          body TEXT NOT NULL,
          pinned_by TEXT NOT NULL DEFAULT 'user',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_project_memories_project ON project_memories(project_id, id);
      `);
      try {
        this.conn.exec(`
          CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
            source,
            item_id UNINDEXED,
            room_id UNINDEXED,
            project_id UNINDEXED,
            title,
            body
          );
        `);
      } catch {
        // Fallback LIKE search is used transparently if FTS5 is unavailable.
      }
      this.conn.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    }
  }

  close(): void {
    this.conn.close();
  }

  createRoom(input: {
    readonly name: string;
    readonly projectId: string;
    readonly projectPath: string;
    readonly mode?: WarRoomMode;
    readonly maxHops?: number;
    readonly verifyCommand?: string | null;
    readonly leadHandle: string;
    readonly participants: ReadonlyArray<WarRoomParticipantInput>;
  }): WarRoom {
    const now = utcNow();
    const res = this.conn
      .prepare(
        `INSERT INTO rooms (name, project_id, project_path, mode, writer_handle, lead_handle, max_hops, verify_command, archived, status, created_at)
         VALUES (?, ?, ?, ?, NULL, ?, ?, ?, 0, 'idle', ?)`,
      )
      .run(
        input.name,
        input.projectId,
        input.projectPath,
        input.mode ?? "discuss",
        input.leadHandle,
        input.maxHops ?? 3,
        input.verifyCommand?.trim() || null,
        now,
      );
    const roomId = Number(res.lastInsertRowid);
    const insertP = this.conn.prepare(
      `INSERT INTO participants (
         room_id, handle, display_name, provider_instance_id, model, role_summary,
         worktree, thread_id, runtime_mode, last_seen_seq, enabled, state, last_error, ord
       ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, 0, ?, 'idle', NULL, ?)`,
    );
    input.participants.forEach((p, idx) => {
      insertP.run(
        roomId,
        p.handle,
        p.displayName,
        p.providerInstanceId,
        p.model,
        p.roleSummary ?? "",
        p.worktree ?? null,
        p.enabled === false ? 0 : 1,
        idx,
      );
    });
    return this.getRoom(roomId)!;
  }

  getRoom(roomId: number): WarRoom | null {
    const row = this.conn.prepare("SELECT * FROM rooms WHERE id = ?").get(roomId) as
      | Record<string, unknown>
      | undefined;
    return row ? rowToRoom(row) : null;
  }

  listRooms(includeArchived = false): ReadonlyArray<WarRoom> {
    const sql = includeArchived
      ? "SELECT * FROM rooms ORDER BY id DESC"
      : "SELECT * FROM rooms WHERE archived = 0 ORDER BY id DESC";
    const rows = this.conn.prepare(sql).all() as Record<string, unknown>[];
    return rows.map(rowToRoom);
  }

  updateRoom(
    roomId: number,
    fields: Partial<{
      name: string;
      mode: WarRoomMode;
      writerHandle: string | null;
      leadHandle: string;
      maxHops: number;
      verifyCommand: string | null;
      scratchpad: string;
      archived: boolean;
      status: WarRoomStatus;
    }>,
  ): WarRoom {
    const sets: string[] = [];
    const params: Array<string | number | null> = [];
    if (fields.name !== undefined) {
      sets.push("name = ?");
      params.push(fields.name);
    }
    if (fields.mode !== undefined) {
      sets.push("mode = ?");
      params.push(fields.mode);
    }
    if (fields.writerHandle !== undefined) {
      sets.push("writer_handle = ?");
      params.push(fields.writerHandle);
    }
    if (fields.leadHandle !== undefined) {
      sets.push("lead_handle = ?");
      params.push(fields.leadHandle);
    }
    if (fields.maxHops !== undefined) {
      sets.push("max_hops = ?");
      params.push(fields.maxHops);
    }
    if (fields.verifyCommand !== undefined) {
      sets.push("verify_command = ?");
      params.push(fields.verifyCommand);
    }
    if (fields.scratchpad !== undefined) {
      sets.push("scratchpad = ?");
      params.push(fields.scratchpad);
    }
    if (fields.archived !== undefined) {
      sets.push("archived = ?");
      params.push(fields.archived ? 1 : 0);
    }
    if (fields.status !== undefined) {
      sets.push("status = ?");
      params.push(fields.status);
    }
    if (sets.length > 0) {
      params.push(roomId);
      this.conn.prepare(`UPDATE rooms SET ${sets.join(", ")} WHERE id = ?`).run(...params);
    }
    const updated = this.getRoom(roomId);
    if (!updated) throw new Error(`War room ${roomId} not found`);
    return updated;
  }

  addParticipant(roomId: number, p: WarRoomParticipantInput): WarRoomParticipant {
    const maxRow = this.conn
      .prepare("SELECT COALESCE(MAX(ord), -1) AS max_ord FROM participants WHERE room_id = ?")
      .get(roomId) as Record<string, unknown> | undefined;
    const nextOrd = Number(maxRow?.max_ord ?? -1) + 1;
    this.conn
      .prepare(
        `INSERT INTO participants (
           room_id, handle, display_name, provider_instance_id, model, role_summary,
           worktree, thread_id, runtime_mode, last_seen_seq, enabled, state, last_error, ord
         ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, 0, ?, 'idle', NULL, ?)`,
      )
      .run(
        roomId,
        p.handle,
        p.displayName,
        p.providerInstanceId,
        p.model,
        p.roleSummary ?? "",
        p.worktree ?? null,
        p.enabled === false ? 0 : 1,
        nextOrd,
      );
    return this.getParticipant(roomId, p.handle)!;
  }

  removeParticipant(roomId: number, handle: string): void {
    this.conn
      .prepare("DELETE FROM participants WHERE room_id = ? AND handle = ?")
      .run(roomId, handle);
  }

  listParticipants(roomId: number, enabledOnly = false): ReadonlyArray<WarRoomParticipant> {
    const sql = enabledOnly
      ? "SELECT * FROM participants WHERE room_id = ? AND enabled = 1 ORDER BY ord ASC, handle ASC"
      : "SELECT * FROM participants WHERE room_id = ? ORDER BY ord ASC, handle ASC";
    const rows = this.conn.prepare(sql).all(roomId) as Record<string, unknown>[];
    return rows.map(rowToParticipant);
  }

  getParticipant(roomId: number, handle: string): WarRoomParticipant | null {
    const row = this.conn
      .prepare("SELECT * FROM participants WHERE room_id = ? AND handle = ?")
      .get(roomId, handle) as Record<string, unknown> | undefined;
    return row ? rowToParticipant(row) : null;
  }

  updateParticipant(
    roomId: number,
    handle: string,
    fields: Partial<{
      displayName: string;
      providerInstanceId: string;
      model: string;
      roleSummary: string;
      threadId: string | null;
      runtimeMode: string | null;
      state: ParticipantState;
      enabled: boolean;
      worktree: string | null;
      lastError: string | null;
    }>,
  ): WarRoomParticipant {
    const sets: string[] = [];
    const params: Array<string | number | null> = [];
    if (fields.displayName !== undefined) {
      sets.push("display_name = ?");
      params.push(fields.displayName);
    }
    if (fields.providerInstanceId !== undefined) {
      sets.push("provider_instance_id = ?");
      params.push(fields.providerInstanceId);
    }
    if (fields.model !== undefined) {
      sets.push("model = ?");
      params.push(fields.model);
    }
    if (fields.roleSummary !== undefined) {
      sets.push("role_summary = ?");
      params.push(fields.roleSummary);
    }
    if (fields.threadId !== undefined) {
      sets.push("thread_id = ?");
      params.push(fields.threadId);
    }
    if (fields.runtimeMode !== undefined) {
      sets.push("runtime_mode = ?");
      params.push(fields.runtimeMode);
    }
    if (fields.state !== undefined) {
      sets.push("state = ?");
      params.push(fields.state);
    }
    if (fields.enabled !== undefined) {
      sets.push("enabled = ?");
      params.push(fields.enabled ? 1 : 0);
    }
    if (fields.worktree !== undefined) {
      sets.push("worktree = ?");
      params.push(fields.worktree);
    }
    if (fields.lastError !== undefined) {
      sets.push("last_error = ?");
      params.push(fields.lastError);
    }
    if (sets.length > 0) {
      params.push(roomId, handle);
      this.conn
        .prepare(`UPDATE participants SET ${sets.join(", ")} WHERE room_id = ? AND handle = ?`)
        .run(...params);
    }
    const updated = this.getParticipant(roomId, handle);
    if (!updated) throw new Error(`Participant @${handle} not found in room ${roomId}`);
    return updated;
  }

  advanceCursor(roomId: number, handle: string, seq: number): WarRoomParticipant {
    this.conn
      .prepare(
        `UPDATE participants SET last_seen_seq = MAX(last_seen_seq, ?) WHERE room_id = ? AND handle = ?`,
      )
      .run(seq, roomId, handle);
    const updated = this.getParticipant(roomId, handle);
    if (!updated) throw new Error(`Participant @${handle} not found in room ${roomId}`);
    return updated;
  }

  appendMessage(input: {
    readonly roomId: number;
    readonly authorType: AuthorType;
    readonly authorHandle: string;
    readonly body: string;
    readonly mentions?: ReadonlyArray<string>;
    readonly roundLabel?: string | null;
    readonly t3RunId?: string | null;
  }): WarRoomMessage {
    const now = utcNow();
    const res = this.conn
      .prepare(
        `INSERT INTO messages (room_id, author_type, author_handle, round_label, mentions_json, body, t3_run_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.roomId,
        input.authorType,
        input.authorHandle,
        input.roundLabel ?? null,
        JSON.stringify(input.mentions ?? []),
        input.body,
        input.t3RunId ?? null,
        now,
      );
    const seq = Number(res.lastInsertRowid);
    const row = this.conn.prepare("SELECT * FROM messages WHERE seq = ?").get(seq) as Record<
      string,
      unknown
    >;
    return rowToMessage(row);
  }

  messagesAfter(
    roomId: number,
    afterSeq: number,
    excludeAuthor?: string,
  ): ReadonlyArray<WarRoomMessage> {
    const rows = (
      excludeAuthor !== undefined
        ? this.conn
            .prepare(
              `SELECT * FROM messages WHERE room_id = ? AND seq > ? AND author_handle != ? ORDER BY seq ASC`,
            )
            .all(roomId, afterSeq, excludeAuthor)
        : this.conn
            .prepare(`SELECT * FROM messages WHERE room_id = ? AND seq > ? ORDER BY seq ASC`)
            .all(roomId, afterSeq)
    ) as Record<string, unknown>[];
    return rows.map(rowToMessage);
  }

  listMessages(roomId: number, afterSeq = 0): ReadonlyArray<WarRoomMessage> {
    return this.messagesAfter(roomId, afterSeq);
  }

  latestSeq(roomId: number): number {
    const row = this.conn
      .prepare("SELECT COALESCE(MAX(seq), 0) AS latest FROM messages WHERE room_id = ?")
      .get(roomId) as Record<string, unknown> | undefined;
    return Number(row?.latest ?? 0);
  }

  createRun(input: {
    readonly roomId: number;
    readonly triggerSeq: number;
    readonly participantHandle: string;
    readonly phase: string;
    readonly hopIndex: number;
  }): number {
    const res = this.conn
      .prepare(
        `INSERT INTO runs (room_id, trigger_seq, participant_handle, phase, status, hop_index, started_at)
         VALUES (?, ?, ?, ?, 'running', ?, ?)`,
      )
      .run(
        input.roomId,
        input.triggerSeq,
        input.participantHandle,
        input.phase,
        input.hopIndex,
        utcNow(),
      );
    return Number(res.lastInsertRowid);
  }

  finishRun(runId: number, status: RunStatus, errorText?: string | null): void {
    this.conn
      .prepare(`UPDATE runs SET status = ?, ended_at = ?, error_text = ? WHERE id = ?`)
      .run(status, utcNow(), errorText ?? null, runId);
  }

  listRuns(roomId: number): ReadonlyArray<WarRoomRun> {
    const rows = this.conn
      .prepare("SELECT * FROM runs WHERE room_id = ? ORDER BY id ASC")
      .all(roomId) as Record<string, unknown>[];
    return rows.map(rowToRun);
  }

  createTask(input: {
    readonly roomId: number;
    readonly title: string;
    readonly description: string;
    readonly ownerHandle: string;
    readonly reviewerHandle?: string | null;
    readonly baseRef?: string | null;
    readonly branch?: string | null;
    readonly ownedPaths?: ReadonlyArray<string>;
  }): WarRoomTask {
    const now = utcNow();
    const res = this.conn
      .prepare(
        `INSERT INTO tasks (
           room_id, title, description, owner_handle, reviewer_handle,
           base_ref, branch, worktree_path, thread_id, status, summary, review_verdict,
           owned_paths_json, out_of_lane_json, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, 'open', NULL, NULL, ?, '[]', ?, ?)`,
      )
      .run(
        input.roomId,
        input.title,
        input.description,
        input.ownerHandle,
        input.reviewerHandle ?? null,
        input.baseRef ?? null,
        input.branch ?? null,
        JSON.stringify(input.ownedPaths ?? []),
        now,
        now,
      );
    return this.getTask(Number(res.lastInsertRowid))!;
  }

  getTask(taskId: number): WarRoomTask | null {
    const row = this.conn.prepare("SELECT * FROM tasks WHERE id = ?").get(taskId) as
      | Record<string, unknown>
      | undefined;
    return row ? rowToTask(row) : null;
  }

  listTasks(roomId: number): ReadonlyArray<WarRoomTask> {
    const rows = this.conn
      .prepare("SELECT * FROM tasks WHERE room_id = ? ORDER BY id ASC")
      .all(roomId) as Record<string, unknown>[];
    return rows.map(rowToTask);
  }

  updateTask(
    taskId: number,
    fields: Partial<{
      ownerHandle: string;
      reviewerHandle: string | null;
      baseRef: string | null;
      branch: string | null;
      worktreePath: string | null;
      threadId: string | null;
      status: TaskStatus;
      summary: string | null;
      reviewVerdict: string | null;
      reviewRound: number;
      verifyStatus: "passed" | "failed" | null;
      verifyOutput: string | null;
      ownedPaths: ReadonlyArray<string>;
      outOfLaneFiles: ReadonlyArray<string>;
      mergedAt: string | null;
      mergeCommitHash: string | null;
      prUrl: string | null;
    }>,
  ): WarRoomTask {
    const sets: string[] = ["updated_at = ?"];
    const params: Array<string | number | null> = [utcNow()];
    if (fields.ownerHandle !== undefined) {
      sets.push("owner_handle = ?");
      params.push(fields.ownerHandle);
    }
    if (fields.reviewerHandle !== undefined) {
      sets.push("reviewer_handle = ?");
      params.push(fields.reviewerHandle);
    }
    if (fields.baseRef !== undefined) {
      sets.push("base_ref = ?");
      params.push(fields.baseRef);
    }
    if (fields.branch !== undefined) {
      sets.push("branch = ?");
      params.push(fields.branch);
    }
    if (fields.worktreePath !== undefined) {
      sets.push("worktree_path = ?");
      params.push(fields.worktreePath);
    }
    if (fields.threadId !== undefined) {
      sets.push("thread_id = ?");
      params.push(fields.threadId);
    }
    if (fields.status !== undefined) {
      sets.push("status = ?");
      params.push(fields.status);
    }
    if (fields.summary !== undefined) {
      sets.push("summary = ?");
      params.push(fields.summary);
    }
    if (fields.reviewVerdict !== undefined) {
      sets.push("review_verdict = ?");
      params.push(fields.reviewVerdict);
    }
    if (fields.reviewRound !== undefined) {
      sets.push("review_round = ?");
      params.push(fields.reviewRound);
    }
    if (fields.verifyStatus !== undefined) {
      sets.push("verify_status = ?");
      params.push(fields.verifyStatus);
    }
    if (fields.verifyOutput !== undefined) {
      sets.push("verify_output = ?");
      params.push(fields.verifyOutput);
    }
    if (fields.ownedPaths !== undefined) {
      sets.push("owned_paths_json = ?");
      params.push(JSON.stringify(fields.ownedPaths));
    }
    if (fields.outOfLaneFiles !== undefined) {
      sets.push("out_of_lane_json = ?");
      params.push(JSON.stringify(fields.outOfLaneFiles));
    }
    if (fields.mergedAt !== undefined) {
      sets.push("merged_at = ?");
      params.push(fields.mergedAt);
    }
    if (fields.mergeCommitHash !== undefined) {
      sets.push("merge_commit_hash = ?");
      params.push(fields.mergeCommitHash);
    }
    if (fields.prUrl !== undefined) {
      sets.push("pr_url = ?");
      params.push(fields.prUrl);
    }
    params.push(taskId);
    this.conn.prepare(`UPDATE tasks SET ${sets.join(", ")} WHERE id = ?`).run(...params);
    const updated = this.getTask(taskId);
    if (!updated) throw new Error(`Task ${taskId} not found`);
    return updated;
  }

  private indexFts(input: {
    readonly source: MemorySearchHit["source"];
    readonly itemId: number;
    readonly roomId: number | null;
    readonly projectId: string;
    readonly title: string;
    readonly body: string;
  }): void {
    try {
      this.conn
        .prepare("DELETE FROM memory_fts WHERE source = ? AND item_id = ?")
        .run(input.source, input.itemId);
      this.conn
        .prepare(
          "INSERT INTO memory_fts (source, item_id, room_id, project_id, title, body) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .run(
          input.source,
          input.itemId,
          input.roomId ?? 0,
          input.projectId,
          input.title,
          input.body,
        );
    } catch {
      // FTS5 is optional; searchMemory falls back cleanly to SQL LIKE.
    }
  }

  private removeFts(source: MemorySearchHit["source"], itemId: number): void {
    try {
      this.conn
        .prepare("DELETE FROM memory_fts WHERE source = ? AND item_id = ?")
        .run(source, itemId);
    } catch {
      // Ignore if FTS5 table is absent.
    }
  }

  createProjectMemory(input: {
    readonly projectId: string;
    readonly projectPath: string;
    readonly category?: ProjectMemoryCategory;
    readonly title: string;
    readonly body: string;
    readonly pinnedBy?: string;
  }): ProjectMemoryItem {
    const now = utcNow();
    const category = input.category ?? "convention";
    const title = input.title.trim();
    const body = input.body.trim();
    const res = this.conn
      .prepare(
        `INSERT INTO project_memories (project_id, project_path, category, title, body, pinned_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.projectId,
        input.projectPath,
        category,
        title,
        body,
        input.pinnedBy ?? "user",
        now,
        now,
      );
    const id = Number(res.lastInsertRowid);
    this.indexFts({
      source: "project_memory",
      itemId: id,
      roomId: null,
      projectId: input.projectId,
      title,
      body,
    });
    return this.getProjectMemory(id)!;
  }

  getProjectMemory(memoryId: number): ProjectMemoryItem | null {
    const row = this.conn.prepare("SELECT * FROM project_memories WHERE id = ?").get(memoryId) as
      | Record<string, unknown>
      | undefined;
    return row ? rowToProjectMemory(row) : null;
  }

  listProjectMemories(projectId: string): ReadonlyArray<ProjectMemoryItem> {
    const rows = this.conn
      .prepare("SELECT * FROM project_memories WHERE project_id = ? ORDER BY id DESC")
      .all(projectId) as Record<string, unknown>[];
    return rows.map(rowToProjectMemory);
  }

  deleteProjectMemory(projectId: string, memoryId: number): void {
    this.conn
      .prepare("DELETE FROM project_memories WHERE project_id = ? AND id = ?")
      .run(projectId, memoryId);
    this.removeFts("project_memory", memoryId);
  }

  searchMemory(projectId: string, query: string, limit = 15): ReadonlyArray<MemorySearchHit> {
    const cleaned = query.trim();
    if (!cleaned) return [];
    const safeLimit = Math.max(1, Math.min(40, Math.floor(limit)));
    const likePattern = `%${cleaned.toLowerCase()}%`;
    const hits: MemorySearchHit[] = [];
    const seen = new Set<string>();
    const pushHit = (hit: MemorySearchHit) => {
      const key = `${hit.source}:${hit.id}`;
      if (seen.has(key) || hits.length >= safeLimit) return;
      seen.add(key);
      hits.push(hit);
    };

    // 1. Fast FTS5 match across indexed memories/decisions first.
    const ftsTokens = cleaned
      .replace(/["'()*^:]/g, " ")
      .split(/\s+/)
      .filter((t) => t.length >= 2)
      .slice(0, 6);
    if (ftsTokens.length > 0) {
      const ftsQuery = ftsTokens.map((t) => `"${t}"*`).join(" ");
      try {
        const ftsRows = this.conn
          .prepare(
            `SELECT source, item_id, room_id, title, substr(body, 1, 260) AS snippet
             FROM memory_fts
             WHERE project_id = ? AND memory_fts MATCH ?
             ORDER BY bm25(memory_fts)
             LIMIT ?`,
          )
          .all(projectId, ftsQuery, safeLimit) as Record<string, unknown>[];
        for (const r of ftsRows) {
          const roomId = Number(r.room_id) > 0 ? Number(r.room_id) : null;
          const room = roomId ? this.getRoom(roomId) : null;
          pushHit({
            source: String(r.source) as MemorySearchHit["source"],
            id: Number(r.item_id),
            roomId,
            roomName: room?.name ?? null,
            title: String(r.title),
            snippet: String(r.snippet),
            createdAt: room?.createdAt ?? utcNow(),
          });
        }
      } catch {
        // Fall through to deterministic LIKE queries.
      }
    }

    // 2. Deterministic cross-room recall across project_memories, decisions, debate syntheses, and tasks.
    const pmRows = this.conn
      .prepare(
        `SELECT id, title, substr(body, 1, 260) AS snippet, created_at
         FROM project_memories
         WHERE project_id = ? AND (lower(title) LIKE ? OR lower(body) LIKE ?)
         ORDER BY id DESC LIMIT ?`,
      )
      .all(projectId, likePattern, likePattern, safeLimit) as Record<string, unknown>[];
    for (const r of pmRows) {
      pushHit({
        source: "project_memory",
        id: Number(r.id),
        roomId: null,
        roomName: null,
        title: String(r.title),
        snippet: String(r.snippet),
        createdAt: String(r.created_at),
      });
    }

    const decRows = this.conn
      .prepare(
        `SELECT d.id, d.room_id, r.name AS room_name, d.title, substr(d.body, 1, 260) AS snippet, d.created_at
         FROM decisions d
         JOIN rooms r ON r.id = d.room_id
         WHERE r.project_id = ? AND (lower(d.title) LIKE ? OR lower(d.body) LIKE ?)
         ORDER BY d.id DESC LIMIT ?`,
      )
      .all(projectId, likePattern, likePattern, safeLimit) as Record<string, unknown>[];
    for (const r of decRows) {
      pushHit({
        source: "decision",
        id: Number(r.id),
        roomId: Number(r.room_id),
        roomName: String(r.room_name),
        title: String(r.title),
        snippet: String(r.snippet),
        createdAt: String(r.created_at),
      });
    }

    const synthRows = this.conn
      .prepare(
        `SELECT m.seq AS id, m.room_id, r.name AS room_name, m.round_label, substr(m.body, 1, 260) AS snippet, m.created_at
         FROM messages m
         JOIN rooms r ON r.id = m.room_id
         WHERE r.project_id = ? AND m.round_label IN ('synthesis', 'wave-winner') AND lower(m.body) LIKE ?
         ORDER BY m.seq DESC LIMIT ?`,
      )
      .all(projectId, likePattern, safeLimit) as Record<string, unknown>[];
    for (const r of synthRows) {
      pushHit({
        source: "synthesis",
        id: Number(r.id),
        roomId: Number(r.room_id),
        roomName: String(r.room_name),
        title: `${String(r.room_name)} (${String(r.round_label)})`,
        snippet: String(r.snippet),
        createdAt: String(r.created_at),
      });
    }

    const taskRows = this.conn
      .prepare(
        `SELECT t.id, t.room_id, r.name AS room_name, t.title, substr(COALESCE(t.summary, t.description), 1, 260) AS snippet, t.updated_at
         FROM tasks t
         JOIN rooms r ON r.id = t.room_id
         WHERE r.project_id = ? AND (lower(t.title) LIKE ? OR lower(COALESCE(t.summary, t.description)) LIKE ?)
         ORDER BY t.id DESC LIMIT ?`,
      )
      .all(projectId, likePattern, likePattern, safeLimit) as Record<string, unknown>[];
    for (const r of taskRows) {
      pushHit({
        source: "task",
        id: Number(r.id),
        roomId: Number(r.room_id),
        roomName: String(r.room_name),
        title: String(r.title),
        snippet: String(r.snippet),
        createdAt: String(r.updated_at),
      });
    }

    return hits.slice(0, safeLimit);
  }

  createDecision(input: {
    readonly roomId: number;
    readonly sourceSeq?: number | null;
    readonly title: string;
    readonly body: string;
    readonly pinnedBy?: string;
  }): WarRoomDecision {
    const now = utcNow();
    const res = this.conn
      .prepare(
        `INSERT INTO decisions (room_id, source_seq, title, body, pinned_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.roomId,
        input.sourceSeq ?? null,
        input.title.trim(),
        input.body.trim(),
        input.pinnedBy ?? "user",
        now,
      );
    const id = Number(res.lastInsertRowid);
    const room = this.getRoom(input.roomId);
    if (room) {
      this.indexFts({
        source: "decision",
        itemId: id,
        roomId: input.roomId,
        projectId: room.projectId,
        title: input.title.trim(),
        body: input.body.trim(),
      });
    }
    return this.getDecision(id)!;
  }

  getDecision(decisionId: number): WarRoomDecision | null {
    const row = this.conn.prepare("SELECT * FROM decisions WHERE id = ?").get(decisionId) as
      | Record<string, unknown>
      | undefined;
    return row ? rowToDecision(row) : null;
  }

  listDecisions(roomId: number): ReadonlyArray<WarRoomDecision> {
    const rows = this.conn
      .prepare("SELECT * FROM decisions WHERE room_id = ? ORDER BY id ASC")
      .all(roomId) as Record<string, unknown>[];
    return rows.map(rowToDecision);
  }

  deleteDecision(roomId: number, decisionId: number): void {
    this.conn.prepare("DELETE FROM decisions WHERE room_id = ? AND id = ?").run(roomId, decisionId);
    this.removeFts("decision", decisionId);
  }

  appendEvent(
    roomId: number,
    kind: WarRoomEvent["kind"],
    payload: Record<string, unknown>,
  ): WarRoomEvent {
    const now = utcNow();
    const res = this.conn
      .prepare(
        `INSERT INTO room_events (room_id, kind, payload_json, created_at) VALUES (?, ?, ?, ?)`,
      )
      .run(roomId, kind, JSON.stringify(payload), now);
    return {
      seq: Number(res.lastInsertRowid),
      kind,
      payload,
      createdAt: now,
    };
  }

  eventsAfter(roomId: number, afterSeq: number): ReadonlyArray<WarRoomEvent> {
    const rows = this.conn
      .prepare(
        `SELECT seq, kind, payload_json, created_at FROM room_events WHERE room_id = ? AND seq > ? ORDER BY seq ASC`,
      )
      .all(roomId, afterSeq) as Record<string, unknown>[];
    return rows.map((r) => ({
      seq: Number(r.seq),
      kind: String(r.kind) as WarRoomEvent["kind"],
      payload: JSON.parse(String(r.payload_json)) as Record<string, unknown>,
      createdAt: String(r.created_at),
    }));
  }
}
