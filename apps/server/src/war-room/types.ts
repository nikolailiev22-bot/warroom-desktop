/** Domain types and swappable driver contract for T3 Code's native War Room. */

export type WarRoomMode = "discuss" | "implement";
export type WarRoomStatus = "idle" | "running" | "stopped";
export type ParticipantState = "idle" | "working" | "waiting_user" | "error";
export type AuthorType = "user" | "agent" | "system";
export type RunStatus =
  | "running"
  | "completed"
  | "failed"
  | "timed_out"
  | "cancelled"
  | "waiting_user";
export type TurnStatus = "completed" | "failed" | "waiting_user" | "timed_out" | "cancelled";
export type TaskStatus = "open" | "in_progress" | "in_review" | "done";

export interface WarRoomParticipantInput {
  readonly handle: string;
  readonly displayName: string;
  readonly providerInstanceId: string;
  readonly model: string;
  readonly roleSummary?: string;
  readonly enabled?: boolean;
  readonly worktree?: string | null;
}

export interface WarRoom {
  readonly id: number;
  readonly name: string;
  readonly projectId: string;
  readonly projectPath: string;
  readonly mode: WarRoomMode;
  readonly writerHandle: string | null;
  readonly leadHandle: string;
  readonly maxHops: number;
  readonly verifyCommand: string | null;
  readonly scratchpad: string;
  readonly archived: boolean;
  readonly status: WarRoomStatus;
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
  readonly state: ParticipantState;
  readonly lastError: string | null;
}

export interface WarRoomMessage {
  readonly seq: number;
  readonly roomId: number;
  readonly authorType: AuthorType;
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
  readonly status: RunStatus;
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
  readonly status: TaskStatus;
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

export interface RepoDefaults {
  readonly defaultBranch: string;
  readonly suggestedVerifyCommand: string | null;
  readonly isGitRepo: boolean;
  readonly hasCommits: boolean;
}

export interface DriverUndoMergeResult {
  readonly reverted: boolean;
  readonly commitHash: string | null;
  readonly message: string;
}

export interface DriverOpenPrResult {
  readonly created: boolean;
  readonly pushed: boolean;
  readonly url: string | null;
  readonly message: string;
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

export interface DriverMergeReadiness {
  readonly status: "clean" | "conflict" | "unknown";
  readonly conflictFiles: ReadonlyArray<string>;
  readonly message: string;
}

export interface DriverProgressUpdate {
  readonly text: string;
  readonly activeTool?: string | null;
}

export interface DriverVerifyResult {
  readonly passed: boolean;
  readonly exitCode: number;
  readonly output: string;
  readonly durationMs: number;
}

export interface DriverMergeResult {
  readonly merged: boolean;
  readonly strategy: "merge" | "squash";
  readonly commitHash: string | null;
  readonly message: string;
  readonly conflictFiles?: ReadonlyArray<string>;
}

export interface DriverTurnResult {
  readonly threadId: string;
  readonly status: TurnStatus;
  readonly replyText: string;
  readonly errorText: string | null;
  readonly runtimeMode: string | null;
  readonly runId: string | null;
  readonly worktreePath?: string | null;
}

export interface DriverThreadSnapshot {
  readonly threadId: string;
  readonly status: string;
  readonly runtimeMode: string | null;
  readonly worktreePath: string | null;
  readonly pendingQuestion: boolean;
}

export interface StartSessionInput {
  readonly projectId: string;
  readonly projectPath: string;
  readonly title: string;
  readonly providerInstanceId: string;
  readonly model: string;
  readonly runtimeMode: "approval-required" | "auto-accept-edits" | "full-access";
  readonly interactionMode?: "plan" | "default" | undefined;
  readonly worktreeBaseRef?: string | null | undefined;
  readonly worktreeBranch?: string | null | undefined;
  readonly initialPrompt: string;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal | undefined;
  readonly onThreadStarted?: (info: {
    readonly threadId: string;
    readonly worktreePath: string | null;
  }) => void;
  readonly onProgress?: (update: DriverProgressUpdate) => void;
}

export interface SendAndWaitInput {
  readonly projectId: string;
  readonly threadId: string;
  readonly prompt: string;
  readonly modelSelection?: {
    readonly providerInstanceId: string;
    readonly model: string;
  };
  readonly timeoutMs: number;
  readonly signal?: AbortSignal | undefined;
  readonly onProgress?: (update: DriverProgressUpdate) => void;
}

export interface WarRoomDriver {
  startSession(input: StartSessionInput): Promise<DriverTurnResult>;
  sendAndWait(input: SendAndWaitInput): Promise<DriverTurnResult>;
  readSession(threadId: string): Promise<DriverThreadSnapshot>;
  stopSession(projectId: string, threadId: string): Promise<void>;
  readWorktreeDiff?(worktreePath: string, baseRef?: string | null): Promise<string>;
  readLocalWorkingDiff?(repoPath: string): Promise<{
    readonly status: string;
    readonly stat: string;
    readonly diff: string;
  }>;
  readWorktreeDiffStat?(worktreePath: string, baseRef?: string | null): Promise<string>;
  readWorktreeChangedFiles?(
    worktreePath: string,
    baseRef?: string | null,
  ): Promise<ReadonlyArray<string>>;
  checkWorktreeMergeReadiness?(input: {
    readonly repoPath: string;
    readonly worktreePath?: string | null;
    readonly branch: string;
    readonly baseRef?: string | null;
  }): Promise<DriverMergeReadiness>;
  runVerifyCommand?(cwd: string, command: string, timeoutMs?: number): Promise<DriverVerifyResult>;
  mergeWorktreeBranch?(input: {
    readonly repoPath: string;
    readonly worktreePath?: string | null;
    readonly branch: string;
    readonly baseRef?: string | null;
    readonly strategy?: "merge" | "squash";
    readonly commitMessage?: string;
  }): Promise<DriverMergeResult>;
  undoWorktreeMerge?(input: {
    readonly repoPath: string;
    readonly commitHash: string;
    readonly baseRef?: string | null;
  }): Promise<DriverUndoMergeResult>;
  openWorktreePr?(input: {
    readonly repoPath: string;
    readonly worktreePath?: string | null;
    readonly branch: string;
    readonly baseRef?: string | null;
    readonly title: string;
    readonly body: string;
  }): Promise<DriverOpenPrResult>;
}
