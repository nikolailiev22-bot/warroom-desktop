/** War Room messaging protocol: @mention parsing, unread deltas, prompts, debates, and task review. */

import type {
  ProjectMemoryItem,
  WarRoom,
  WarRoomDecision,
  WarRoomMessage,
  WarRoomTask,
} from "./types.ts";

const FENCED_CODE_RE = /```[\s\S]*?```/g;
const INLINE_CODE_RE = /`[^`\n]*`/g;
const MENTION_RE = /(?<![\w.@])@([a-z][a-z0-9_-]{0,31})\b/g;

export const ROUND1_INSTRUCTION =
  "ROUND 1 (blind independent critique): Give your independent technical position on the prompt above. " +
  "You cannot see peer Round 1 answers yet. Do NOT @mention any peers.";

export const ROUND2_INSTRUCTION =
  "ROUND 2 (rebuttal): Attack concrete weaknesses, missed edge cases, and unsupported assumptions " +
  "in the other positions above. Skip polite agreement and filler. Do NOT @mention any peers.";

export const SYNTHESIS_INSTRUCTION =
  "SYNTHESIS: Produce a concise final plan addressed to @user, structured with:\n" +
  "1. `### Decision & Action Plan` (the unified technical approach).\n" +
  "2. `### Minority Warnings & Unresolved Risks` (explicitly capture any valid dissenting points or edge cases raised by individual models so they are never averaged away).\n" +
  "Do NOT edit files or run mutating commands.";

export interface CouncilLens {
  readonly id: string;
  readonly label: string;
  readonly focus: string;
}

export const COUNCIL_REVIEW_LENSES: ReadonlyArray<CouncilLens> = [
  {
    id: "security",
    label: "Security & Correctness",
    focus:
      "Focus strictly on security vulnerabilities, auth/permission flaws, race conditions, data loss, and state corruption.",
  },
  {
    id: "architecture",
    label: "Architecture & Simplicity",
    focus:
      "Focus strictly on design modularity, unnecessary complexity, API boundaries, maintainability, and regressions.",
  },
  {
    id: "edge-cases",
    label: "Edge Cases & Test Coverage",
    focus:
      "Focus strictly on null/empty inputs, error paths, OS/Windows quirks, boundary conditions, and missing unit tests.",
  },
  {
    id: "ergonomics",
    label: "UX & API Ergonomics",
    focus:
      "Focus strictly on developer/user ergonomics, clarity of error messages, defaults, and contract consistency.",
  },
];

export function formatPinnedDecisions(decisions: ReadonlyArray<WarRoomDecision>): string {
  if (decisions.length === 0) return "";
  const items = decisions
    .slice(-10)
    .map((d) => `- [ADR #${d.id}] ${d.title}: ${d.body.slice(0, 400)}`);
  return `Pinned Room Decisions (ADRs, respect these constraints):\n${items.join("\n")}`;
}

export function matchesOwnedPath(filePath: string, pattern: string): boolean {
  const file = filePath.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
  const pat = pattern.replace(/\\/g, "/").replace(/^\.\//, "").trim().toLowerCase();
  if (!pat || pat === "*" || pat === "**") return true;
  if (pat.endsWith("/**")) {
    const prefix = pat.slice(0, -3).replace(/\/+$/, "");
    return file === prefix || file.startsWith(`${prefix}/`);
  }
  if (pat.endsWith("/*")) {
    const prefix = pat.slice(0, -2).replace(/\/+$/, "");
    return file.startsWith(`${prefix}/`) && !file.slice(prefix.length + 1).includes("/");
  }
  if (pat.endsWith("/")) {
    return file.startsWith(pat);
  }
  if (pat.includes("*")) {
    const escaped = pat
      .replace(/[.+^${}()|[\]\\]/g, "\\$&")
      .replace(/\*\*/g, ".*")
      .replace(/\*/g, "[^/]*");
    return new RegExp(`^${escaped}$`).test(file);
  }
  return file === pat || file.startsWith(`${pat}/`);
}

export function findOutOfLaneFiles(
  changedFiles: ReadonlyArray<string>,
  ownedPaths: ReadonlyArray<string>,
): string[] {
  if (ownedPaths.length === 0) return [];
  return changedFiles.filter((file) => !ownedPaths.some((pat) => matchesOwnedPath(file, pat)));
}

export function parseMentions(text: string, knownHandles: ReadonlyArray<string>): string[] {
  const cleaned = text.replace(FENCED_CODE_RE, " ").replace(INLINE_CODE_RE, " ");
  const allowed = new Set([...knownHandles, "all", "user"]);
  const seen = new Set<string>();
  const result: string[] = [];
  for (const match of cleaned.matchAll(MENTION_RE)) {
    const handle = match[1];
    if (handle && allowed.has(handle) && !seen.has(handle)) {
      seen.add(handle);
      result.push(handle);
    }
  }
  return result;
}

export function formatDelta(messages: ReadonlyArray<WarRoomMessage>): string {
  if (messages.length === 0) return "(no new entries)";
  return messages
    .map(
      (m) =>
        `[#${m.seq} | ${m.authorHandle} | ${m.authorType} | ${m.roundLabel ?? "-"}]\n${m.body}`,
    )
    .join("\n\n");
}

export function bootstrapPrompt(input: {
  readonly handle: string;
  readonly peers: ReadonlyArray<{ handle: string; displayName: string; roleSummary: string }>;
  readonly projectPath: string;
  readonly isWriter: boolean;
}): string {
  const peerList =
    input.peers.length > 0
      ? input.peers
          .map((p) =>
            p.roleSummary
              ? `@${p.handle} (${p.displayName}: ${p.roleSummary})`
              : `@${p.handle} (${p.displayName})`,
          )
          .join(", ")
      : "(none)";
  const permissionRole = input.isWriter ? "SINGLE DESIGNATED WRITER" : "READ-ONLY REVIEWER";
  return [
    "You are participating in a multi-agent engineering WarRoom.",
    `- Your handle: @${input.handle}`,
    `- Active peers: ${peerList}`,
    `- Project directory: ${input.projectPath}`,
    `- Permission role: ${permissionRole}`,
    "  - If READ-ONLY REVIEWER: do NOT edit, create, or delete project files, and do NOT run mutating commands.",
    "",
    "Room rules:",
    "1. Do NOT invoke interactive clarifying-question prompts/tools. If you need input from the human, write the question plainly in your reply addressed to @user and end your turn.",
    "2. Keep replies direct, technical, and concise. Skip polite agreement and filler.",
    "3. Only @mention a peer (e.g. @codex) when you have a specific concrete question, critique, or handoff for them. Do not echo everyone back just to acknowledge.",
    "4. For code claims, cite exact file paths, function names, or line numbers when available.",
    "5. Each follow-up message contains only new room entries since your last turn, prefixed as [#seq | author | type | round].",
    "6. Built-in WarRoom MCP tools (`warroom_read_feed`, `warroom_post_message`, `warroom_create_task`, `warroom_request_review`, `warroom_pin_decision`, `warroom_search_memory`, `warroom_save_project_memory`) are available for mid-turn peer coordination, delegating worktree tasks, and cross-room memory recall.",
  ].join("\n");
}

export function modeLine(room: WarRoom, handle: string): string {
  if (room.mode === "discuss") {
    return "Current mode: DISCUSS (READ-ONLY REVIEWER: do not edit files or run mutating commands).";
  }
  if (room.writerHandle === handle) {
    return "Current mode: IMPLEMENT (SINGLE DESIGNATED WRITER).";
  }
  if (room.writerHandle) {
    return `Current mode: IMPLEMENT (writer is @${room.writerHandle}; you are a READ-ONLY REVIEWER: do not edit files or run mutating commands).`;
  }
  return "Current mode: IMPLEMENT (no writer assigned; you are a READ-ONLY REVIEWER: do not edit files or run mutating commands).";
}

export function formatProjectMemories(memories: ReadonlyArray<ProjectMemoryItem>): string {
  if (memories.length === 0) return "";
  return [
    "PROJECT MEMORY VAULT (shared enduring rules across all rooms on this repo):",
    ...memories
      .slice(0, 15)
      .map((m) => `- [${m.category.toUpperCase()}] ${m.title}: ${m.body.slice(0, 500)}`),
  ].join("\n");
}

export function formatScratchpad(scratchpad: string): string {
  const trimmed = scratchpad.trim();
  if (!trimmed) return "";
  return `CURRENT WORKING SCRATCHPAD (live room state):\n${trimmed.slice(0, 1_500)}`;
}

export function buildTurnPrompt(input: {
  readonly bootstrap?: string | null;
  readonly modeLineText: string;
  readonly projectMemories?: ReadonlyArray<ProjectMemoryItem>;
  readonly scratchpad?: string | null;
  readonly pinnedDecisions?: ReadonlyArray<WarRoomDecision>;
  readonly deltaMessages: ReadonlyArray<WarRoomMessage>;
  readonly instruction?: string | null;
}): string {
  const parts: string[] = [];
  if (input.bootstrap) parts.push(input.bootstrap);
  parts.push(input.modeLineText);
  if (input.projectMemories && input.projectMemories.length > 0) {
    parts.push(formatProjectMemories(input.projectMemories));
  }
  if (input.scratchpad && input.scratchpad.trim()) {
    parts.push(formatScratchpad(input.scratchpad));
  }
  if (input.pinnedDecisions && input.pinnedDecisions.length > 0) {
    parts.push(formatPinnedDecisions(input.pinnedDecisions));
  }
  parts.push(`New room entries since your last turn:\n${formatDelta(input.deltaMessages)}`);
  if (input.instruction) parts.push(input.instruction);
  return parts.join("\n\n");
}

export function buildTaskPrompt(input: {
  readonly room: WarRoom;
  readonly task: WarRoomTask;
  readonly recentMessages: ReadonlyArray<WarRoomMessage>;
  readonly projectMemories?: ReadonlyArray<ProjectMemoryItem>;
  readonly pinnedDecisions?: ReadonlyArray<WarRoomDecision>;
  readonly fixFeedback?: string | null;
  readonly verifyOutput?: string | null;
  readonly conflictFiles?: ReadonlyArray<string> | null;
}): string {
  const scopeNote = input.task.branch
    ? `You are working inside an isolated Git worktree (branch: ${input.task.branch}, base: ${input.task.baseRef ?? "HEAD"}). You have full write permission inside this worktree.`
    : `You are executing delegated Task #${input.task.id} in ${input.room.projectPath}.`;
  const parts: string[] = [
    `DELEGATED WAR ROOM TASK #${input.task.id}: ${input.task.title}`,
    scopeNote,
    "",
    "Task specification:",
    input.task.description,
  ];
  if (input.task.ownedPaths.length > 0) {
    parts.push(
      "",
      `FILE-OWNERSHIP LANE (strict boundary): You ONLY own edits under: ${input.task.ownedPaths.join(", ")}.`,
      "Do NOT modify files outside your lane unless strictly required (if you must, explain why in your summary).",
    );
  }
  if (input.projectMemories && input.projectMemories.length > 0) {
    parts.push("", formatProjectMemories(input.projectMemories));
  }
  if (input.pinnedDecisions && input.pinnedDecisions.length > 0) {
    parts.push("", formatPinnedDecisions(input.pinnedDecisions));
  }
  if (input.conflictFiles && input.conflictFiles.length > 0) {
    parts.push(
      "",
      `MERGE CONFLICT RESOLUTION REQUEST: Merging your branch into \`${input.task.baseRef ?? "main"}\` currently conflicts in:`,
      input.conflictFiles.map((f) => `- ${f}`).join("\n"),
      `Rebase or merge \`${input.task.baseRef ?? "main"}\` into your branch, resolve every conflict cleanly preserving both features, and re-run tests.`,
    );
  }
  if (input.fixFeedback) {
    parts.push(
      "",
      `PEER REVIEW FEEDBACK (Auto-fix round ${input.task.reviewRound + 1}):`,
      input.fixFeedback,
      "",
      "Address every valid issue raised above in your worktree and re-verify before replying.",
    );
  }
  if (input.verifyOutput) {
    parts.push(
      "",
      "Latest verification command output:",
      "```",
      input.verifyOutput.slice(0, 6_000),
      "```",
    );
  }
  parts.push(
    "",
    "Recent room context:",
    formatDelta(input.recentMessages),
    "",
    "Rules:",
    "1. Do NOT invoke interactive clarifying-question tools. If blocked, explain plainly to @user and end your turn.",
    "2. Implement the task cleanly, run relevant tests, and report a concise summary of modified files and test results.",
  );
  return parts.join("\n");
}

export function buildDiffReviewPrompt(input: {
  readonly task: WarRoomTask;
  readonly diffText: string;
  readonly verifyStatus?: "passed" | "failed" | null;
  readonly verifyOutput?: string | null;
  readonly lens?: CouncilLens | null;
}): string {
  const truncated =
    input.diffText.length > 24_000
      ? `${input.diffText.slice(0, 24_000)}\n\n... [diff truncated at 24,000 chars]`
      : input.diffText || "(no uncommitted or branch diff detected)";
  const verifySection: string[] = [];
  if (input.verifyStatus) {
    verifySection.push(
      `Automated verification gate: ${input.verifyStatus.toUpperCase()}`,
      ...(input.verifyOutput ? ["```", input.verifyOutput.slice(0, 4_000), "```"] : []),
      "",
    );
  }
  if (input.task.outOfLaneFiles.length > 0) {
    verifySection.push(
      `OUT-OF-LANE FILE WARNING: Task owns [${input.task.ownedPaths.join(", ")}] but also modified: ${input.task.outOfLaneFiles.join(", ")}`,
      "",
    );
  }
  const header = input.lens
    ? `SPECIALIST COUNCIL REVIEW [${input.lens.label.toUpperCase()}] FOR TASK #${input.task.id}: ${input.task.title} (owner: @${input.task.ownerHandle})`
    : `PEER CODE REVIEW FOR TASK #${input.task.id}: ${input.task.title} (owner: @${input.task.ownerHandle})`;
  return [
    header,
    "You are a READ-ONLY REVIEWER: do NOT edit files or run mutating commands.",
    ...(input.lens ? [`Review lens: ${input.lens.focus}`] : []),
    "",
    `Owner summary:\n${input.task.summary ?? "(none)"}`,
    "",
    ...verifySection,
    "Git diff to review:",
    "```diff",
    truncated,
    "```",
    "",
    "Start your reply with either `VERDICT: APPROVE` or `VERDICT: CHANGES_REQUESTED`, then list concrete findings tagged `[BLOCKER]`, `[WARNING]`, or `[NIT]`. Skip filler.",
  ].join("\n");
}

export function parseReviewVerdict(text: string): "APPROVE" | "CHANGES_REQUESTED" {
  // Check JSON block if the reviewer emitted structured output.
  const jsonFence = /```(?:json)?\s*(\{[\s\S]*?\})\s*```/i.exec(text);
  if (jsonFence) {
    try {
      const parsed = JSON.parse(jsonFence[1]!) as Record<string, unknown>;
      if (typeof parsed.verdict === "string") {
        const v = parsed.verdict.trim().toUpperCase();
        if (v === "APPROVE" || v === "APPROVED") return "APPROVE";
        if (v === "CHANGES_REQUESTED") return "CHANGES_REQUESTED";
      }
    } catch {
      // Fall through to text line parsing.
    }
  }
  const lines = text.split(/\r?\n/).slice(0, 12);
  for (const raw of lines) {
    const cleaned = raw
      .replace(/^[\s#>*`_-]+/, "")
      .replace(/[*`_]+/g, "")
      .trim();
    if (/^VERDICT\s*:\s*APPROVE\b/i.test(cleaned)) return "APPROVE";
    if (/^VERDICT\s*:\s*CHANGES_REQUESTED\b/i.test(cleaned)) return "CHANGES_REQUESTED";
  }
  return "CHANGES_REQUESTED";
}

export function buildAutoSplitPrompt(input: {
  readonly goal: string;
  readonly handles: ReadonlyArray<string>;
  readonly baseRef: string;
}): string {
  return [
    "AUTO-SPLIT DELEGATION REQUEST",
    `Goal: ${input.goal}`,
    `Available enabled handles: ${input.handles.map((h) => `@${h}`).join(", ")}`,
    `Default Git worktree baseRef: ${input.baseRef}`,
    "",
    "Decompose this goal into 2 to 4 concrete, NON-OVERLAPPING implementation tasks that can run in parallel on separate Git worktree branches.",
    "Return ONLY a JSON array inside a ```json code block with this exact shape:",
    "```json",
    "[",
    "  {",
    '    "title": "Short imperative task title",',
    '    "description": "Exact files/scope and acceptance criteria",',
    `    "ownerHandle": "${input.handles[0] ?? "claude"}",`,
    `    "reviewerHandle": "${input.handles[1] ?? input.handles[0] ?? "codex"}",`,
    `    "baseRef": "${input.baseRef}",`,
    '    "branch": "war-room/task-slug",',
    '    "ownedPaths": ["src/module/**"]',
    "  }",
    "]",
    "```",
    "Assign disjoint `ownedPaths` globs/directories to each task so parallel agents never edit the same files.",
    "Do NOT edit any files during this planning step.",
  ].join("\n");
}

export interface ParsedSplitTask {
  readonly title: string;
  readonly description: string;
  readonly ownerHandle: string;
  readonly reviewerHandle: string | null;
  readonly baseRef: string | null;
  readonly branch: string | null;
  readonly ownedPaths: ReadonlyArray<string>;
}

export function parseAutoSplitTasks(
  text: string,
  enabledHandles: ReadonlyArray<string>,
  defaultBaseRef: string,
): ParsedSplitTask[] {
  const allowed = new Set(enabledHandles);
  if (allowed.size === 0) return [];
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const candidate = fence ? fence[1]!.trim() : text.trim();
  const start = candidate.indexOf("[");
  const end = candidate.lastIndexOf("]");
  if (start < 0 || end <= start) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate.slice(start, end + 1));
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  const fallbackOwner = enabledHandles[0]!;
  const tasks: ParsedSplitTask[] = [];
  for (const item of parsed) {
    if (typeof item !== "object" || item === null) continue;
    const rec = item as Record<string, unknown>;
    const title = typeof rec.title === "string" ? rec.title.trim() : "";
    const description = typeof rec.description === "string" ? rec.description.trim() : "";
    if (!title || !description) continue;
    const rawOwner =
      typeof rec.ownerHandle === "string"
        ? rec.ownerHandle.replace(/^@/, "").trim().toLowerCase()
        : "";
    const ownerHandle = allowed.has(rawOwner) ? rawOwner : fallbackOwner;
    const rawReviewer =
      typeof rec.reviewerHandle === "string"
        ? rec.reviewerHandle.replace(/^@/, "").trim().toLowerCase()
        : "";
    const reviewerHandle =
      rawReviewer && allowed.has(rawReviewer) && rawReviewer !== ownerHandle
        ? rawReviewer
        : (enabledHandles.find((h) => h !== ownerHandle) ?? null);
    const baseRef =
      typeof rec.baseRef === "string" && rec.baseRef.trim() ? rec.baseRef.trim() : defaultBaseRef;
    const slug = title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32);
    const branch =
      typeof rec.branch === "string" && rec.branch.trim()
        ? rec.branch.trim()
        : `war-room/${slug || `task-${tasks.length + 1}`}`;
    const ownedPaths = Array.isArray(rec.ownedPaths)
      ? rec.ownedPaths
          .filter((p): p is string => typeof p === "string" && p.trim().length > 0)
          .map((p) => p.trim())
      : [];
    tasks.push({ title, description, ownerHandle, reviewerHandle, baseRef, branch, ownedPaths });
  }
  return tasks;
}
