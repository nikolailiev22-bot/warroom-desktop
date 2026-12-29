/* oxlint-disable t3code/no-untranslated-copy, t3code/no-manual-memo, t3code/no-unreasoned-state-sync, t3code/require-centered-scroll-gutter, shadcn/no-raw-colors, shadcn/no-arbitrary-values, shadcn/no-restyle, shadcn/require-static-classes, shadcn/no-unknown-classes, react/no-array-index-key, react/set-state-in-effect, react/exhaustive-effect-dependencies, eslint/no-restricted-imports -- Isolated WarRoom command center uses a custom dark tactical palette */
/** WarRoom Command Center: chat-first multi-model workspace with 1-click quick start, blind debate, parallel worktree tasks, and inline diff review. */

import * as Option from "effect/Option";
import { useNavigate } from "@tanstack/react-router";
import {
  ActivityIcon,
  AlertTriangleIcon,
  ArchiveIcon,
  AwardIcon,
  BookmarkPlusIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronRightIcon,
  Columns2Icon,
  CopyIcon,
  DatabaseIcon,
  DownloadIcon,
  ExternalLinkIcon,
  FileCode2Icon,
  FileDiffIcon,
  FlaskConicalIcon,
  FolderPlusIcon,
  GitBranchIcon,
  GitMergeIcon,
  GitPullRequestIcon,
  ImagePlusIcon,
  ListIcon,
  ListTodoIcon,
  MessageSquareIcon,
  PlayIcon,
  PlusIcon,
  RadarIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  ScaleIcon,
  SearchIcon,
  SendIcon,
  Settings2Icon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  SquareIcon,
  Trash2Icon,
  Undo2Icon,
  UsersIcon,
  Wand2Icon,
  WrenchIcon,
  XIcon,
  ZapIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { openCommandPalette } from "../commandPaletteBus";
import { isElectron } from "~/env";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { SidebarInset } from "../components/ui/sidebar";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { useProjects } from "../state/entities";
import { usePrimaryEnvironmentId } from "../state/environments";
import { usePreparedConnection } from "../state/session";
import {
  fetchWarRoomBlobUrl,
  subscribeWarRoomEvents,
  warRoomRequest,
  type ProjectMemoryItem,
  type WarRoom,
  type WarRoomCatalog,
  type WarRoomDecision,
  type WarRoomDetail,
  type WarRoomMergeReadiness,
  type WarRoomMergeResult,
  type WarRoomMessage,
  type WarRoomOpenPrResult,
  type WarRoomParticipant,
  type WarRoomRun,
  type WarRoomTask,
  type WarRoomTaskDiff,
  type WarRoomUndoMergeResult,
  type WarRoomUploadedAttachment,
} from "./api";
import { MissionLogDrawer } from "./MissionLogDrawer";
import { notifyWarRoomEvent, useWarRoomPreferences, type SavedSquadProfile } from "./preferences";
import { RichMarkdown } from "./RichMarkdown";
import {
  dispatchWarRoomRoomsChanged,
  dispatchWarRoomSelect,
  WARROOM_NEW_EVENT,
  WARROOM_SELECT_EVENT,
} from "./SidebarWarRoomsWidget";
import { WarRoomMemoryTab } from "./WarRoomMemoryTab";

interface DraftParticipant {
  readonly handle: string;
  readonly displayName: string;
  readonly providerInstanceId: string;
  readonly model: string;
  readonly roleSummary: string;
  readonly selected: boolean;
}

interface LiveStreamState {
  readonly handle: string;
  readonly text: string;
  readonly activeTool: string | null;
  readonly taskId?: number | null;
}

/** Visual 5-stage pipeline bar showing real-time progress across Queued -> Coding -> Verify -> Review -> Land. */
function TaskPipelineBar({
  task,
  liveActivity,
}: {
  readonly task: WarRoomTask;
  readonly liveActivity: string | null;
}) {
  const codingDone = Boolean(task.summary) || task.status === "in_review" || task.status === "done";
  const codingActive = task.status === "in_progress";
  const verifyState: "done" | "failed" | "idle" =
    task.verifyStatus === "passed" ? "done" : task.verifyStatus === "failed" ? "failed" : "idle";
  const reviewState: "done" | "warn" | "active" | "idle" =
    task.reviewVerdict === "APPROVE"
      ? "done"
      : task.reviewVerdict === "CHANGES_REQUESTED"
        ? "warn"
        : task.status === "in_review"
          ? "active"
          : "idle";
  const landed = Boolean(task.mergedAt || task.prUrl || task.status === "done");

  const stages: Array<{
    readonly label: string;
    readonly tone: "done" | "active" | "failed" | "warn" | "idle";
  }> = [
    { label: "Queued", tone: "done" },
    { label: "Coding", tone: codingActive ? "active" : codingDone ? "done" : "idle" },
    { label: "Verify", tone: verifyState },
    { label: "Review", tone: reviewState },
    {
      label: task.mergedAt ? "Merged" : task.prUrl ? "PR Open" : "Land",
      tone: landed ? "done" : "idle",
    },
  ];

  const pillCls = (tone: "done" | "active" | "failed" | "warn" | "idle") => {
    if (tone === "done") return "border-emerald-400/45 bg-emerald-500/15 text-emerald-200";
    if (tone === "active") return "border-sky-400/60 bg-sky-500/20 text-sky-200";
    if (tone === "failed") return "border-rose-400/55 bg-rose-500/15 text-rose-200";
    if (tone === "warn") return "border-amber-400/55 bg-amber-500/15 text-amber-200";
    return "border-white/10 bg-white/[0.03] text-slate-500";
  };

  return (
    <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
      {stages.map((stage, idx) => (
        <div key={stage.label} className="flex items-center gap-1.5">
          <span
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px] ${pillCls(stage.tone)}`}
          >
            {stage.tone === "active" ? (
              <span className="size-1.5 rounded-full bg-sky-400 animate-pulse" />
            ) : null}
            {stage.label}
          </span>
          {idx < stages.length - 1 ? <span className="text-slate-600">→</span> : null}
        </div>
      ))}
      {liveActivity ? (
        <span className="ml-auto inline-flex items-center gap-1.5 rounded-full border border-sky-400/35 bg-sky-500/10 px-2.5 py-0.5 font-mono text-[10px] text-sky-200">
          <span className="size-1.5 rounded-full bg-sky-400 animate-pulse" />
          {liveActivity}
        </span>
      ) : null}
    </div>
  );
}

type ComposerMode = "chat" | "debate" | "split";

function defaultRoomNameForProject(title: string): string {
  const clean = title.trim();
  if (!clean) return "WarRoom Squad";
  return /war\s*room/i.test(clean) ? `${clean} Squad` : `${clean} WarRoom`;
}

function defaultHandleForProvider(driver: string, instanceId: string): string {
  if (driver === "claudeAgent") return "claude";
  if (driver === "codex") return "codex";
  if (driver === "antigravity") return "antigravity";
  if (driver === "githubCopilot") return "copilot";
  if (driver === "acpRegistry" && instanceId.toLowerCase().includes("gemini")) return "gemini";
  return instanceId
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "")
    .replace(/^[^a-z]+/, "agent");
}

function defaultRoleForHandle(handle: string): string {
  if (handle === "claude") return "Architecture & implementation";
  if (handle === "codex") return "Adversarial review & tests";
  if (handle === "antigravity") return "Systems design & reasoning";
  if (handle === "gemini") return "Codebase exploration & critique";
  if (handle === "copilot") return "Fast peer review";
  return "Engineering peer";
}

function modelTheme(handle: string): {
  readonly pill: string;
  readonly avatar: string;
  readonly border: string;
  readonly topBar: string;
  readonly initial: string;
} {
  if (handle === "claude") {
    return {
      pill: "border-amber-400/35 bg-amber-500/12 text-amber-200",
      avatar: "bg-amber-500/20 text-amber-300 border-amber-400/40",
      border: "border-amber-500/25",
      topBar: "border-t-2 border-t-amber-400/80",
      initial: "C",
    };
  }
  if (handle === "codex") {
    return {
      pill: "border-emerald-400/35 bg-emerald-500/12 text-emerald-200",
      avatar: "bg-emerald-500/20 text-emerald-300 border-emerald-400/40",
      border: "border-emerald-500/25",
      topBar: "border-t-2 border-t-emerald-400/80",
      initial: "X",
    };
  }
  if (handle === "antigravity") {
    return {
      pill: "border-indigo-400/35 bg-indigo-500/12 text-indigo-200",
      avatar: "bg-indigo-500/20 text-indigo-300 border-indigo-400/40",
      border: "border-indigo-500/25",
      topBar: "border-t-2 border-t-indigo-400/80",
      initial: "A",
    };
  }
  if (handle === "gemini" || handle.startsWith("gemini-")) {
    return {
      pill: "border-sky-400/35 bg-sky-500/12 text-sky-200",
      avatar: "bg-sky-500/20 text-sky-300 border-sky-400/40",
      border: "border-sky-500/25",
      topBar: "border-t-2 border-t-sky-400/80",
      initial: "G",
    };
  }
  if (handle === "copilot") {
    return {
      pill: "border-violet-400/35 bg-violet-500/12 text-violet-200",
      avatar: "bg-violet-500/20 text-violet-300 border-violet-400/40",
      border: "border-violet-500/25",
      topBar: "border-t-2 border-t-violet-400/80",
      initial: "P",
    };
  }
  if (handle === "user") {
    return {
      pill: "border-cyan-400/40 bg-cyan-500/15 text-cyan-100",
      avatar: "bg-cyan-500/20 text-cyan-200 border-cyan-400/40",
      border: "border-cyan-500/30",
      topBar: "border-t-2 border-t-cyan-400/80",
      initial: "U",
    };
  }
  return {
    pill: "border-white/15 bg-white/[0.05] text-slate-300",
    avatar: "bg-slate-700/40 text-slate-300 border-white/15",
    border: "border-white/10",
    topBar: "border-t-2 border-t-slate-400/60",
    initial: handle.slice(0, 1).toUpperCase() || "A",
  };
}

function stateDotClass(state: WarRoomParticipant["state"]): string {
  if (state === "working") return "bg-sky-400 animate-pulse";
  if (state === "waiting_user") return "bg-amber-400 animate-pulse";
  if (state === "error") return "bg-rose-400";
  return "bg-emerald-400";
}

function taskStatusClass(status: WarRoomTask["status"]): string {
  if (status === "in_progress") return "border-sky-400/50 bg-sky-500/15 text-sky-200";
  if (status === "in_review") return "border-violet-400/50 bg-violet-500/15 text-violet-200";
  if (status === "done") return "border-emerald-400/50 bg-emerald-500/15 text-emerald-200";
  return "border-white/15 bg-white/[0.04] text-slate-300";
}

function UnifiedDiffView({ diff, stat }: { readonly diff: string; readonly stat: string }) {
  const lines = diff ? diff.split(/\r?\n/) : [];
  return (
    <div className="mt-3 overflow-hidden rounded-xl border border-white/10 bg-[#070a10] font-mono text-[11px]">
      {stat ? (
        <div className="border-b border-white/[0.08] bg-white/[0.03] px-3 py-1.5 text-[10px] text-slate-300 whitespace-pre-wrap">
          {stat}
        </div>
      ) : null}
      {lines.length === 0 ? (
        <div className="p-3 text-slate-400">(No git diff detected in worktree yet)</div>
      ) : (
        <div className="max-h-80 overflow-auto p-2 leading-relaxed">
          {lines.slice(0, 600).map((line, i) => {
            let cls = "text-slate-300";
            if (line.startsWith("+") && !line.startsWith("+++")) {
              cls = "bg-emerald-500/10 text-emerald-300";
            } else if (line.startsWith("-") && !line.startsWith("---")) {
              cls = "bg-rose-500/10 text-rose-300";
            } else if (line.startsWith("@@") || line.startsWith("diff --git")) {
              cls = "bg-sky-500/10 text-sky-300 font-semibold";
            }
            return (
              <div key={i} className={`whitespace-pre px-1.5 ${cls}`}>
                {line || " "}
              </div>
            );
          })}
          {lines.length > 600 ? (
            <div className="px-1.5 pt-2 text-slate-400">
              ... truncated ({lines.length - 600} more lines)
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}

type FeedBlock =
  | { readonly kind: "single"; readonly message: WarRoomMessage }
  | {
      readonly kind: "parallel";
      readonly key: string;
      readonly roundLabel: string;
      readonly messages: ReadonlyArray<WarRoomMessage>;
    };

function groupFeedBlocks(messages: ReadonlyArray<WarRoomMessage>): FeedBlock[] {
  const blocks: FeedBlock[] = [];
  let i = 0;
  while (i < messages.length) {
    const cur = messages[i]!;
    if (cur.authorType === "agent") {
      const batch: WarRoomMessage[] = [cur];
      const seenAuthors = new Set<string>([cur.authorHandle]);
      let j = i + 1;
      while (j < messages.length) {
        const next = messages[j]!;
        if (
          next.authorType === "agent" &&
          next.roundLabel === cur.roundLabel &&
          !seenAuthors.has(next.authorHandle) &&
          cur.roundLabel !== "synthesis"
        ) {
          batch.push(next);
          seenAuthors.add(next.authorHandle);
          j += 1;
        } else {
          break;
        }
      }
      if (batch.length >= 2) {
        blocks.push({
          kind: "parallel",
          key: `wave-${batch[0]!.seq}-${batch.at(-1)!.seq}`,
          roundLabel: cur.roundLabel ?? "parallel-wave",
          messages: batch,
        });
        i = j;
        continue;
      }
    }
    blocks.push({ kind: "single", message: cur });
    i += 1;
  }
  return blocks;
}

interface AttachedImageDraft extends WarRoomUploadedAttachment {
  readonly previewDataUrl: string;
}

function MessageBody({
  body,
  loadImageUrl,
}: {
  readonly body: string;
  readonly loadImageUrl?: (route: string) => Promise<string>;
}) {
  return <RichMarkdown body={body} loadImageUrl={loadImageUrl} />;
}

export function WarRoomPage() {
  const navigate = useNavigate();
  const environmentId = usePrimaryEnvironmentId();
  const preparedOption = usePreparedConnection(environmentId);
  const connection = Option.getOrNull(preparedOption);
  const reactiveProjects = useProjects();
  const waitingForConnection = isElectron && connection === null;
  const prefs = useWarRoomPreferences();

  const [catalog, setCatalog] = useState<WarRoomCatalog | null>(null);
  const [rooms, setRooms] = useState<ReadonlyArray<WarRoom>>([]);
  const [activeRoomId, setActiveRoomId] = useState<number | null>(null);
  const [room, setRoom] = useState<WarRoom | null>(null);
  const [participants, setParticipants] = useState<ReadonlyArray<WarRoomParticipant>>([]);
  const [messages, setMessages] = useState<ReadonlyArray<WarRoomMessage>>([]);
  const [tasks, setTasks] = useState<ReadonlyArray<WarRoomTask>>([]);
  const [decisions, setDecisions] = useState<ReadonlyArray<WarRoomDecision>>([]);
  const [projectMemories, setProjectMemories] = useState<ReadonlyArray<ProjectMemoryItem>>([]);
  const [runs, setRuns] = useState<ReadonlyArray<WarRoomRun>>([]);
  const [liveStreams, setLiveStreams] = useState<Record<string, LiveStreamState>>({});
  const [activeTab, setActiveTab] = useState<"feed" | "tasks" | "decisions">("feed");
  const [showMissionLog, setShowMissionLog] = useState(false);
  const [reviewingDiff, setReviewingDiff] = useState(false);
  const [judgingWaveKey, setJudgingWaveKey] = useState<string | null>(null);
  const [feedLayout, setFeedLayout] = useState<"columns" | "feed">("columns");
  const [collapsedWaves, setCollapsedWaves] = useState<Record<string, boolean>>({});
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [statusToast, setStatusToast] = useState<string | null>(null);
  const [elapsedSec, setElapsedSec] = useState(0);

  // Quick-Start / New Room View
  const [showNewRoom, setShowNewRoom] = useState(false);
  const [newRoomName, setNewRoomName] = useState("");
  const [newRoomProjectId, setNewRoomProjectId] = useState("");
  const [newRoomMaxHops, setNewRoomMaxHops] = useState(prefs.defaultMaxHops);
  const [newRoomVerifyCmd, setNewRoomVerifyCmd] = useState("");
  const [draftParticipants, setDraftParticipants] = useState<DraftParticipant[]>([]);
  const [showAdvancedCreate, setShowAdvancedCreate] = useState(false);

  // Settings Drawer & Squad Editor
  const [showSettings, setShowSettings] = useState(false);
  const [editRoomName, setEditRoomName] = useState("");
  const [editVerifyCmd, setEditVerifyCmd] = useState("");
  const [editMaxHops, setEditMaxHops] = useState(3);
  const [selectedSquadHandle, setSelectedSquadHandle] = useState<string | null>(null);
  const [showAddAgent, setShowAddAgent] = useState(false);
  const [addProviderId, setAddProviderId] = useState("");
  const [addModel, setAddModel] = useState("");
  const [addHandle, setAddHandle] = useState("");

  // In-Chat Search & Round/Model Filter
  const [feedSearch, setFeedSearch] = useState("");
  const [feedFilter, setFeedFilter] = useState<string>("all");
  const [initializingGit, setInitializingGit] = useState(false);

  // Chat-First Composer State & Context Attachments
  const [composerMode, setComposerMode] = useState<ComposerMode>("chat");
  const [fastDebate, setFastDebate] = useState(prefs.defaultFastDebate);
  const [targetRecipient, setTargetRecipient] = useState<string>("all");
  const [composerText, setComposerText] = useState("");
  const [attachedFiles, setAttachedFiles] = useState<string[]>([]);
  const [attachedImages, setAttachedImages] = useState<AttachedImageDraft[]>([]);
  const [showFilePicker, setShowFilePicker] = useState(false);
  const [fileQuery, setFileQuery] = useState("");
  const [fileResults, setFileResults] = useState<string[]>([]);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [showExternalBridge, setShowExternalBridge] = useState(false);
  const [externalSource, setExternalSource] = useState("gemini-app");
  const [externalBody, setExternalBody] = useState("");
  const [postingExternal, setPostingExternal] = useState(false);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const prevWorkingRef = useRef(false);

  // Task Board State
  const [autoGoal, setAutoGoal] = useState("");
  const [autoBaseRef, setAutoBaseRef] = useState("main");
  const [showManualTask, setShowManualTask] = useState(false);
  const [taskTitle, setTaskTitle] = useState("");
  const [taskDesc, setTaskDesc] = useState("");
  const [taskOwner, setTaskOwner] = useState("");
  const [taskReviewer, setTaskReviewer] = useState("");
  const [taskBaseRef, setTaskBaseRef] = useState("main");
  const [taskBranch, setTaskBranch] = useState("");
  const [taskOwnedPaths, setTaskOwnedPaths] = useState("");
  const [taskDiffs, setTaskDiffs] = useState<Record<number, WarRoomTaskDiff>>({});
  const [openDiffTaskIds, setOpenDiffTaskIds] = useState<Record<number, boolean>>({});
  const [mergeChecks, setMergeChecks] = useState<Record<number, WarRoomMergeReadiness>>({});
  const [busyTaskAction, setBusyTaskAction] = useState<string | null>(null);

  const feedEndRef = useRef<HTMLDivElement | null>(null);
  const unsubRef = useRef<(() => void) | null>(null);

  const isWorking = room?.status === "running" || participants.some((p) => p.state === "working");
  const enabledParticipants = useMemo(() => participants.filter((p) => p.enabled), [participants]);

  useEffect(() => {
    if (prevWorkingRef.current && !isWorking && room) {
      notifyWarRoomEvent(`WarRoom: ${room.name}`, "Your squad finished its turn.");
      dispatchWarRoomRoomsChanged();
    }
    prevWorkingRef.current = isWorking;
  }, [isWorking, room]);

  useEffect(() => {
    const onSelect = (ev: Event) => {
      const id = (ev as CustomEvent<{ roomId?: number }>).detail?.roomId;
      if (typeof id === "number") {
        setShowNewRoom(false);
        setActiveRoomId(id);
      }
    };
    const onNew = () => setShowNewRoom(true);
    const onKeyDown = (ev: KeyboardEvent) => {
      if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && !ev.shiftKey) {
        if (ev.key === "1") {
          ev.preventDefault();
          setActiveTab("feed");
        } else if (ev.key === "2") {
          ev.preventDefault();
          setActiveTab("tasks");
        } else if (ev.key === "3") {
          ev.preventDefault();
          setActiveTab("decisions");
        }
      } else if ((ev.ctrlKey || ev.metaKey) && ev.shiftKey && ev.key.toLowerCase() === "d") {
        ev.preventDefault();
        setActiveTab("feed");
        setComposerMode((m) => (m === "debate" ? "chat" : "debate"));
      } else if (ev.key === "Escape") {
        setShowFilePicker(false);
        setShowExternalBridge(false);
        setShowSettings(false);
        setSelectedSquadHandle(null);
      }
    };
    window.addEventListener(WARROOM_SELECT_EVENT, onSelect);
    window.addEventListener(WARROOM_NEW_EVENT, onNew);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener(WARROOM_SELECT_EVENT, onSelect);
      window.removeEventListener(WARROOM_NEW_EVENT, onNew);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  useEffect(() => {
    if (activeRoomId !== null) dispatchWarRoomSelect(activeRoomId);
  }, [activeRoomId]);

  useEffect(() => {
    if (!isWorking) {
      setElapsedSec(0);
      return;
    }
    const started = Date.now();
    const timer = window.setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - started) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isWorking]);

  const flashToast = (text: string) => {
    setStatusToast(text);
    window.setTimeout(() => setStatusToast((cur) => (cur === text ? null : cur)), 3200);
  };

  const loadCatalogAndRooms = useCallback(async () => {
    if (isElectron && connection === null) return;
    try {
      const [cat, roomsRes] = await Promise.all([
        warRoomRequest<WarRoomCatalog>(connection, "/api/war-room/catalog"),
        warRoomRequest<{ rooms: WarRoom[] }>(connection, "/api/war-room/rooms"),
      ]);
      setCatalog(cat);
      setRooms(roomsRes.rooms);
      if (cat.projects[0]) {
        const firstProj = cat.projects[0];
        setNewRoomProjectId((prev) => {
          if (prev) return prev;
          setNewRoomName((prevName) => prevName || defaultRoomNameForProject(firstProj.title));
          if (firstProj.suggestedVerifyCommand) {
            setNewRoomVerifyCmd((prevCmd) => prevCmd || firstProj.suggestedVerifyCommand || "");
          }
          if (firstProj.defaultBranch) {
            setAutoBaseRef(firstProj.defaultBranch);
            setTaskBaseRef(firstProj.defaultBranch);
          }
          return firstProj.id;
        });
      }
      if (cat.providers.length > 0) {
        setDraftParticipants((prev) => {
          if (prev.length > 0) return prev;
          const seen = new Set<string>();
          const initial: DraftParticipant[] = [];
          for (const prov of cat.providers) {
            if (prov.models.length === 0) continue;
            let handle = defaultHandleForProvider(prov.driver, prov.instanceId);
            while (seen.has(handle)) handle = `${handle}2`;
            seen.add(handle);
            initial.push({
              handle,
              displayName: prov.name,
              providerInstanceId: prov.instanceId,
              model: prov.models[0]!.slug,
              roleSummary: defaultRoleForHandle(handle),
              selected: prov.enabled && prov.status !== "error" && initial.length < 3,
            });
          }
          return initial;
        });
      }
      if (roomsRes.rooms[0]) {
        const firstRoomId = roomsRes.rooms[0].id;
        setActiveRoomId((prev) => (prev === null ? firstRoomId : prev));
      }
      setErrorBanner(null);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  }, [connection]);

  useEffect(() => {
    void loadCatalogAndRooms();
  }, [loadCatalogAndRooms, reactiveProjects.length]);

  useEffect(() => {
    if (activeRoomId === null || (isElectron && connection === null)) return;
    let cancelled = false;
    unsubRef.current?.();
    unsubRef.current = null;

    const loadRoom = async () => {
      try {
        const detail = await warRoomRequest<WarRoomDetail>(
          connection,
          `/api/war-room/rooms/${activeRoomId}`,
        );
        if (cancelled) return;
        setRoom(detail.room);
        setEditRoomName(detail.room.name);
        setEditVerifyCmd(detail.room.verifyCommand ?? "");
        setEditMaxHops(detail.room.maxHops);
        setParticipants(detail.participants);
        setMessages(detail.messages);
        setTasks(detail.tasks);
        setDecisions(detail.decisions ?? []);
        setProjectMemories(detail.projectMemories ?? []);
        setRuns(detail.runs ?? []);
        setLiveStreams({});
        setMergeChecks({});
        setTaskDiffs({});
        setOpenDiffTaskIds({});
        setCollapsedWaves({});
        setAttachedFiles([]);
        setAttachedImages([]);
        setShowFilePicker(false);
        setFileQuery("");
        setFeedSearch("");
        setFeedFilter("all");
        setSelectedSquadHandle(null);
        const matchingProject = catalog?.projects.find((p) => p.id === detail.room.projectId);
        if (matchingProject?.defaultBranch) {
          setAutoBaseRef(matchingProject.defaultBranch);
          setTaskBaseRef(matchingProject.defaultBranch);
        }
        const enabled = detail.participants.filter((p) => p.enabled);
        const enabledHandles = new Set(enabled.map((p) => p.handle));
        setTargetRecipient((prev) => (prev === "all" || enabledHandles.has(prev) ? prev : "all"));
        setTaskOwner((prev) =>
          prev && enabledHandles.has(prev) ? prev : (enabled[0]?.handle ?? ""),
        );
        setTaskReviewer((prev) =>
          prev && enabledHandles.has(prev) ? prev : (enabled[1]?.handle ?? ""),
        );

        unsubRef.current = subscribeWarRoomEvents(
          connection,
          activeRoomId,
          detail.lastEventSeq,
          (ev) => {
            if (ev.kind === "stream") {
              const handle = String(ev.payload.handle ?? "");
              if (!handle) return;
              const text = String(ev.payload.text ?? "");
              const activeTool =
                typeof ev.payload.activeTool === "string" ? ev.payload.activeTool : null;
              const taskId = typeof ev.payload.taskId === "number" ? ev.payload.taskId : null;
              setLiveStreams((prev) => {
                if (!text && !activeTool) {
                  if (!(handle in prev)) return prev;
                  const next = { ...prev };
                  delete next[handle];
                  return next;
                }
                return { ...prev, [handle]: { handle, text, activeTool, taskId } };
              });
            } else if (ev.kind === "message") {
              const msg = ev.payload as unknown as WarRoomMessage;
              setMessages((prev) => (prev.some((m) => m.seq === msg.seq) ? prev : [...prev, msg]));
            } else if (ev.kind === "participant") {
              if (ev.payload.removed === true) {
                const removedHandle = String(ev.payload.handle ?? "");
                setParticipants((prev) => prev.filter((x) => x.handle !== removedHandle));
                return;
              }
              const p = ev.payload as unknown as WarRoomParticipant;
              setParticipants((prev) => {
                const idx = prev.findIndex((x) => x.handle === p.handle);
                const prevState = idx >= 0 ? prev[idx]!.state : null;
                if (prevState === "working" && p.state !== "working") {
                  const nowIso = new Date().toISOString();
                  setRuns((oldRuns) => [
                    ...oldRuns,
                    {
                      id: oldRuns.length + 1,
                      roomId: p.roomId,
                      triggerSeq: 0,
                      participantHandle: p.handle,
                      phase: "live",
                      status: p.state === "error" ? "failed" : "completed",
                      hopIndex: 0,
                      startedAt: nowIso,
                      endedAt: nowIso,
                      errorText: p.lastError,
                    },
                  ]);
                }
                if (idx < 0) return [...prev, p];
                const next = [...prev];
                next[idx] = p;
                return next;
              });
            } else if (ev.kind === "room") {
              const r = ev.payload as unknown as WarRoom;
              setRoom(r);
              if (r.status !== "running") setLiveStreams({});
              setRooms((prev) =>
                r.archived
                  ? prev.filter((x) => x.id !== r.id)
                  : prev.map((x) => (x.id === r.id ? r : x)),
              );
            } else if (ev.kind === "task") {
              const t = ev.payload as unknown as WarRoomTask;
              setTasks((prev) => {
                const idx = prev.findIndex((x) => x.id === t.id);
                if (idx < 0) return [...prev, t];
                const next = [...prev];
                next[idx] = t;
                return next;
              });
            } else if (ev.kind === "decision") {
              if (ev.payload.removed === true) {
                const removedId = Number(ev.payload.id);
                setDecisions((prev) => prev.filter((d) => d.id !== removedId));
                return;
              }
              const dec = ev.payload as unknown as WarRoomDecision;
              setDecisions((prev) => (prev.some((d) => d.id === dec.id) ? prev : [...prev, dec]));
            } else if (ev.kind === "project_memory") {
              if (ev.payload.removed === true) {
                const removedId = Number(ev.payload.id);
                setProjectMemories((prev) => prev.filter((m) => m.id !== removedId));
                return;
              }
              const mem = ev.payload as unknown as ProjectMemoryItem;
              setProjectMemories((prev) =>
                prev.some((m) => m.id === mem.id) ? prev : [mem, ...prev],
              );
            }
          },
        );
      } catch (err) {
        if (!cancelled) setErrorBanner(err instanceof Error ? err.message : String(err));
      }
    };

    void loadRoom();
    return () => {
      cancelled = true;
      unsubRef.current?.();
      unsubRef.current = null;
    };
  }, [activeRoomId, connection]);

  useEffect(() => {
    feedEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length, Object.keys(liveStreams).length]);

  const waitingParticipants = useMemo(
    () => participants.filter((p) => p.state === "waiting_user"),
    [participants],
  );

  const openWorktreeTasks = useMemo(
    () => tasks.filter((t) => t.status === "open" && Boolean(t.baseRef)),
    [tasks],
  );

  const participantStats = useMemo(() => {
    const map: Record<string, { count: number; avgSec: number | null }> = {};
    for (const r of runs) {
      const entry = (map[r.participantHandle] ??= { count: 0, avgSec: null });
      entry.count += 1;
      if (r.endedAt) {
        const ms = Date.parse(r.endedAt) - Date.parse(r.startedAt);
        if (Number.isFinite(ms) && ms >= 0) {
          entry.avgSec = entry.avgSec === null ? ms / 1000 : (entry.avgSec + ms / 1000) / 2;
        }
      }
    }
    return map;
  }, [runs]);

  const mentionMatch = useMemo(() => {
    const m = /(?:^|\s)@([a-z0-9_-]*)$/i.exec(composerText);
    if (!m) return null;
    const prefix = m[1]!.toLowerCase();
    const candidates = ["all", ...enabledParticipants.map((p) => p.handle)].filter((h) =>
      h.startsWith(prefix),
    );
    return candidates.length > 0 ? { prefix, candidates } : null;
  }, [composerText, enabledParticipants]);

  const applyMentionCompletion = (handle: string) => {
    setComposerText((prev) => prev.replace(/@[a-z0-9_-]*$/i, `@${handle} `));
  };

  const openThreadInApp = (threadId: string) => {
    if (!environmentId) return;
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId, threadId },
    });
  };

  const applySavedSquad = (profile: SavedSquadProfile) => {
    const wanted = new Set(profile.handles.map((h) => h.toLowerCase()));
    setDraftParticipants((prev) =>
      prev.map((dp) => {
        const prov = catalog?.providers.find((p) => p.instanceId === dp.providerInstanceId);
        const ready = prov ? prov.enabled && prov.status !== "error" : true;
        return { ...dp, selected: ready && wanted.has(dp.handle.toLowerCase()) };
      }),
    );
  };

  const applyPreset = (preset: "duo" | "trio" | "all") => {
    setDraftParticipants((prev) => {
      let picked = 0;
      return prev.map((dp) => {
        const prov = catalog?.providers.find((p) => p.instanceId === dp.providerInstanceId);
        const ready = prov ? prov.enabled && prov.status !== "error" : true;
        if (!ready) return { ...dp, selected: false };
        if (preset === "duo") {
          const select = picked < 2;
          if (select) picked += 1;
          return { ...dp, selected: select };
        }
        if (preset === "trio") {
          const select = picked < 3;
          if (select) picked += 1;
          return { ...dp, selected: select };
        }
        picked += 1;
        return { ...dp, selected: true };
      });
    });
  };

  const handleCreateRoom = async (ev: React.FormEvent) => {
    ev.preventDefault();
    const chosen = draftParticipants.filter((p) => p.selected);
    const project = catalog?.projects.find((p) => p.id === newRoomProjectId);
    const finalName = newRoomName.trim() || defaultRoomNameForProject(project?.title ?? "Project");
    if (!newRoomProjectId || chosen.length === 0) {
      setErrorBanner("Select a project and at least one model to launch your WarRoom.");
      return;
    }
    try {
      const res = await warRoomRequest<{ room: WarRoom }>(connection, "/api/war-room/rooms", {
        method: "POST",
        body: {
          name: finalName,
          projectId: newRoomProjectId,
          projectPath: project?.workspaceRoot ?? "",
          maxHops: newRoomMaxHops,
          verifyCommand: newRoomVerifyCmd.trim() || null,
          leadHandle: chosen[0]!.handle,
          participants: chosen.map((p) => ({
            handle: p.handle,
            displayName: p.displayName,
            providerInstanceId: p.providerInstanceId,
            model: p.model,
            roleSummary: p.roleSummary,
            enabled: true,
          })),
        },
      });
      setShowNewRoom(false);
      setRooms((prev) => [res.room, ...prev]);
      setActiveRoomId(res.room.id);
      setActiveTab("feed");
      setErrorBanner(null);
      dispatchWarRoomRoomsChanged();
      flashToast(`WarRoom "${res.room.name}" ready`);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    if (!showFilePicker || activeRoomId === null || (isElectron && connection === null)) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void warRoomRequest<{ files: string[] }>(
        connection,
        `/api/war-room/rooms/${activeRoomId}/files?q=${encodeURIComponent(fileQuery)}`,
      )
        .then((res) => {
          if (!cancelled) setFileResults(res.files);
        })
        .catch(() => {
          if (!cancelled) setFileResults([]);
        });
    }, 120);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [showFilePicker, fileQuery, activeRoomId, connection]);

  const uploadImageFile = async (file: File) => {
    if (activeRoomId === null) return;
    if (!file.type.startsWith("image/")) {
      setErrorBanner("Only PNG, JPEG, WebP, or GIF images can be attached.");
      return;
    }
    setUploadingImage(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ""));
        reader.onerror = () => reject(new Error("Could not read image file"));
        reader.readAsDataURL(file);
      });
      const uploaded = await warRoomRequest<WarRoomUploadedAttachment>(
        connection,
        `/api/war-room/rooms/${activeRoomId}/attachments`,
        {
          method: "POST",
          body: { name: file.name || "screenshot.png", dataUrl },
        },
      );
      setAttachedImages((prev) => [...prev, { ...uploaded, previewDataUrl: dataUrl }]);
      flashToast(`Attached ${uploaded.name}`);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setUploadingImage(false);
    }
  };

  const loadAttachmentImageUrl = useCallback(
    (route: string) => fetchWarRoomBlobUrl(connection, route),
    [connection],
  );

  const dispatchPrompt = async (rawText: string, modeOverride?: ComposerMode) => {
    const trimmed = rawText.trim();
    if (!trimmed && attachedFiles.length === 0 && attachedImages.length === 0) return;
    if (activeRoomId === null) return;
    const mode = modeOverride ?? composerMode;

    const attachmentBlocks: string[] = [];
    if (attachedFiles.length > 0) {
      attachmentBlocks.push(`Context files:\n${attachedFiles.map((f) => `- \`${f}\``).join("\n")}`);
    }
    if (attachedImages.length > 0) {
      attachmentBlocks.push(
        ...attachedImages.map(
          (img) => `[Attached image: ${img.name} | path: ${img.filePath} | preview: ${img.url}]`,
        ),
      );
    }
    const text = [trimmed, ...attachmentBlocks].filter(Boolean).join("\n\n");

    // Power-user slash commands
    if (trimmed.startsWith("/debate ")) {
      await dispatchPrompt(trimmed.slice("/debate ".length), "debate");
      return;
    }
    if (trimmed.startsWith("/split ")) {
      await dispatchPrompt(trimmed.slice("/split ".length), "split");
      return;
    }
    if (trimmed.startsWith("/writer")) {
      const arg = trimmed.slice("/writer".length).trim().replace(/^@/, "");
      setComposerText("");
      await handleSetWriter(arg === "none" || arg === "off" ? "" : arg);
      return;
    }
    if (trimmed === "/stop") {
      setComposerText("");
      await handleStop();
      return;
    }

    setComposerText("");
    setAttachedFiles([]);
    setAttachedImages([]);
    setShowFilePicker(false);
    setSubmitting(true);
    try {
      if (mode === "debate") {
        await warRoomRequest(connection, `/api/war-room/rooms/${activeRoomId}/debate`, {
          method: "POST",
          body: { prompt: text, synthesis: true, fastConsensus: fastDebate },
        });
        flashToast(
          fastDebate
            ? "Fast debate started: Blind R1 → Synthesis + Minority Warnings"
            : "Blind debate started: R1 → Rebuttal → Synthesis",
        );
      } else if (mode === "split") {
        const effectiveBaseRef = isGitReady ? autoBaseRef.trim() || "main" : null;
        await warRoomRequest(connection, `/api/war-room/rooms/${activeRoomId}/tasks/auto-split`, {
          method: "POST",
          body: { goal: text, baseRef: effectiveBaseRef },
        });
        setActiveTab("tasks");
        flashToast(
          isGitReady
            ? "Lead is splitting your goal into parallel worktree tasks..."
            : "Lead is splitting your goal into tasks (initialize Git for worktree isolation)...",
        );
      } else {
        // Auto-prepend selected target recipient unless the user already typed an @mention.
        const hasExplicitMention = /(?:^|\s)@[a-z][a-z0-9_-]{0,31}\b/i.test(trimmed);
        const body = hasExplicitMention
          ? text
          : targetRecipient === "all"
            ? `@all ${text}`
            : `@${targetRecipient} ${text}`;
        await warRoomRequest(connection, `/api/war-room/rooms/${activeRoomId}/messages`, {
          method: "POST",
          body: { body },
        });
      }
      setErrorBanner(null);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleSetWriter = async (handle: string) => {
    if (activeRoomId === null) return;
    try {
      await warRoomRequest(connection, `/api/war-room/rooms/${activeRoomId}/writer`, {
        method: "POST",
        body: { handle: handle || null },
      });
      flashToast(handle ? `Writer set to @${handle}` : "Switched to Read-Only Discuss mode");
      setErrorBanner(null);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  const handleStop = async () => {
    if (activeRoomId === null) return;
    setLiveStreams({});
    try {
      await warRoomRequest(connection, `/api/war-room/rooms/${activeRoomId}/stop`, {
        method: "POST",
      });
      flashToast("Stopped all active turns");
      setErrorBanner(null);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  const handleExport = async () => {
    if (activeRoomId === null) return;
    try {
      const res = await warRoomRequest<{ markdown: string }>(
        connection,
        `/api/war-room/rooms/${activeRoomId}/export`,
      );
      await navigator.clipboard?.writeText(res.markdown);
      flashToast("Transcript copied as Markdown");
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSaveRoomSettings = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (activeRoomId === null) return;
    try {
      const res = await warRoomRequest<{ room: WarRoom }>(
        connection,
        `/api/war-room/rooms/${activeRoomId}/settings`,
        {
          method: "POST",
          body: {
            ...(editRoomName.trim() ? { name: editRoomName.trim() } : {}),
            verifyCommand: editVerifyCmd.trim() || null,
            maxHops: editMaxHops,
          },
        },
      );
      setRoom(res.room);
      setRooms((prev) => prev.map((r) => (r.id === res.room.id ? res.room : r)));
      setShowSettings(false);
      dispatchWarRoomRoomsChanged();
      flashToast("Room settings saved");
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  const handleInitGitRepo = async () => {
    if (activeRoomId === null || !room) return;
    setInitializingGit(true);
    try {
      const res = await warRoomRequest<{
        defaults: {
          defaultBranch: string;
          suggestedVerifyCommand: string | null;
          isGitRepo: boolean;
          hasCommits: boolean;
        };
      }>(connection, `/api/war-room/rooms/${activeRoomId}/git-init`, { method: "POST" });
      setCatalog((prev) =>
        prev
          ? {
              ...prev,
              projects: prev.projects.map((p) =>
                p.id === room.projectId ? { ...p, ...res.defaults } : p,
              ),
            }
          : prev,
      );
      if (res.defaults.defaultBranch) {
        setAutoBaseRef(res.defaults.defaultBranch);
        setTaskBaseRef(res.defaults.defaultBranch);
      }
      flashToast(`Git repository initialized on branch ${res.defaults.defaultBranch}`);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setInitializingGit(false);
    }
  };

  const handleRetryParticipant = async (handle: string) => {
    if (activeRoomId === null) return;
    try {
      await warRoomRequest(
        connection,
        `/api/war-room/rooms/${activeRoomId}/participants/${handle}/retry`,
        { method: "POST" },
      );
      flashToast(`Retrying @${handle}...`);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCopyMessage = async (msg: WarRoomMessage) => {
    try {
      await navigator.clipboard?.writeText(msg.body);
      flashToast(`Copied #${msg.seq} from @${msg.authorHandle}`);
    } catch {
      setErrorBanner("Could not copy to clipboard");
    }
  };

  const handleArchiveRoom = async () => {
    if (activeRoomId === null || !room) return;
    try {
      await warRoomRequest(connection, `/api/war-room/rooms/${activeRoomId}/archive`, {
        method: "POST",
      });
      const remaining = rooms.filter((r) => r.id !== activeRoomId);
      setRooms(remaining);
      setActiveRoomId(remaining[0]?.id ?? null);
      if (remaining.length === 0) {
        setRoom(null);
        setParticipants([]);
        setMessages([]);
        setTasks([]);
      }
      setShowSettings(false);
      dispatchWarRoomRoomsChanged();
      flashToast(`Archived "${room.name}"`);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  const handleAddParticipant = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (activeRoomId === null || !addProviderId || !addModel) return;
    const prov = catalog?.providers.find((p) => p.instanceId === addProviderId);
    const handle = (addHandle.trim() || defaultHandleForProvider(prov?.driver ?? "", addProviderId))
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, "");
    try {
      await warRoomRequest(connection, `/api/war-room/rooms/${activeRoomId}/participants`, {
        method: "POST",
        body: {
          handle,
          displayName: prov?.name ?? handle,
          providerInstanceId: addProviderId,
          model: addModel,
          roleSummary: defaultRoleForHandle(handle),
        },
      });
      setShowAddAgent(false);
      setAddHandle("");
      flashToast(`Added @${handle} to squad`);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  const handleAutoSplit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (activeRoomId === null || !autoGoal.trim()) return;
    await dispatchPrompt(autoGoal, "split");
    setAutoGoal("");
  };

  const handleCreateTask = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (activeRoomId === null || !taskTitle.trim() || !taskDesc.trim() || !taskOwner) return;
    try {
      await warRoomRequest(connection, `/api/war-room/rooms/${activeRoomId}/tasks`, {
        method: "POST",
        body: {
          title: taskTitle.trim(),
          description: taskDesc.trim(),
          ownerHandle: taskOwner,
          reviewerHandle: taskReviewer || null,
          baseRef: isGitReady ? taskBaseRef.trim() || null : null,
          branch: isGitReady ? taskBranch.trim() || null : null,
          ownedPaths: taskOwnedPaths
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
        },
      });
      setTaskTitle("");
      setTaskDesc("");
      setTaskBranch("");
      setTaskOwnedPaths("");
      setShowManualTask(false);
      setErrorBanner(null);
      flashToast("Task added");
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRunAllOpenWorktreeTasks = async () => {
    if (activeRoomId === null) return;
    for (const t of openWorktreeTasks) {
      try {
        await warRoomRequest(connection, `/api/war-room/rooms/${activeRoomId}/tasks/${t.id}/run`, {
          method: "POST",
        });
      } catch (err) {
        setErrorBanner(err instanceof Error ? err.message : String(err));
      }
    }
    flashToast(`Launched ${openWorktreeTasks.length} parallel worktree task(s)`);
  };

  const handleToggleDiff = async (task: WarRoomTask) => {
    if (openDiffTaskIds[task.id]) {
      setOpenDiffTaskIds((prev) => ({ ...prev, [task.id]: false }));
      return;
    }
    setBusyTaskAction(`diff:${task.id}`);
    try {
      const data = await warRoomRequest<WarRoomTaskDiff>(
        connection,
        `/api/war-room/rooms/${task.roomId}/tasks/${task.id}/diff`,
      );
      setTaskDiffs((prev) => ({ ...prev, [task.id]: data }));
      setOpenDiffTaskIds((prev) => ({ ...prev, [task.id]: true }));
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyTaskAction(null);
    }
  };

  const handleVerifyTask = async (task: WarRoomTask) => {
    setBusyTaskAction(`verify:${task.id}`);
    try {
      const res = await warRoomRequest<{
        task: WarRoomTask;
        result: { passed: boolean; exitCode: number };
      }>(connection, `/api/war-room/rooms/${task.roomId}/tasks/${task.id}/verify`, {
        method: "POST",
      });
      flashToast(
        res.result.passed
          ? `Task #${task.id} verification passed`
          : `Task #${task.id} verification failed (exit ${res.result.exitCode})`,
      );
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyTaskAction(null);
    }
  };

  const handleMergeTask = async (task: WarRoomTask, strategy: "merge" | "squash") => {
    setBusyTaskAction(`merge:${task.id}`);
    try {
      const res = await warRoomRequest<{ task: WarRoomTask; result: WarRoomMergeResult }>(
        connection,
        `/api/war-room/rooms/${task.roomId}/tasks/${task.id}/merge`,
        { method: "POST", body: { strategy } },
      );
      if (res.result.merged) {
        flashToast(res.result.message);
      } else {
        setErrorBanner(res.result.message);
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyTaskAction(null);
    }
  };

  const handleUndoMerge = async (task: WarRoomTask) => {
    setBusyTaskAction(`undo:${task.id}`);
    try {
      const res = await warRoomRequest<{ task: WarRoomTask; result: WarRoomUndoMergeResult }>(
        connection,
        `/api/war-room/rooms/${task.roomId}/tasks/${task.id}/undo-merge`,
        { method: "POST" },
      );
      if (res.result.reverted) {
        flashToast(res.result.message);
      } else {
        setErrorBanner(res.result.message);
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyTaskAction(null);
    }
  };

  const handleOpenPr = async (task: WarRoomTask) => {
    setBusyTaskAction(`pr:${task.id}`);
    try {
      const res = await warRoomRequest<{ task: WarRoomTask; result: WarRoomOpenPrResult }>(
        connection,
        `/api/war-room/rooms/${task.roomId}/tasks/${task.id}/open-pr`,
        { method: "POST" },
      );
      if (res.result.url) {
        window.open(res.result.url, "_blank", "noopener,noreferrer");
        flashToast(res.result.created ? "Pull Request created" : "Branch pushed: PR link opened");
      } else if (res.result.pushed) {
        flashToast(res.result.message);
      } else {
        setErrorBanner(res.result.message);
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyTaskAction(null);
    }
  };

  const handleExportMissionReport = async () => {
    if (activeRoomId === null) return;
    try {
      const res = await warRoomRequest<{ markdown: string }>(
        connection,
        `/api/war-room/rooms/${activeRoomId}/mission-report`,
      );
      await navigator.clipboard?.writeText(res.markdown);
      flashToast("Mission Report copied as Markdown");
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  const handleReviewLocalDiff = async () => {
    if (activeRoomId === null) return;
    setReviewingDiff(true);
    try {
      await warRoomRequest(connection, `/api/war-room/rooms/${activeRoomId}/review-local-diff`, {
        method: "POST",
      });
      flashToast("Squad is red-teaming your uncommitted local diff...");
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setReviewingDiff(false);
    }
  };

  const handleSynthesizeWave = async (waveKey: string, seqs: ReadonlyArray<number>) => {
    if (activeRoomId === null) return;
    setJudgingWaveKey(waveKey);
    try {
      const res = await warRoomRequest<{ judgeHandle: string }>(
        connection,
        `/api/war-room/rooms/${activeRoomId}/synthesize-wave`,
        { method: "POST", body: { seqs } },
      );
      flashToast(`@${res.judgeHandle} is judging and synthesizing the winner...`);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setJudgingWaveKey(null);
    }
  };

  const handlePinToProjectVault = async (msg: WarRoomMessage) => {
    if (!room) return;
    const firstLine = msg.body
      .split(/\r?\n/)
      .map((l) => l.replace(/^[#*\s-]+/, "").trim())
      .find(Boolean);
    try {
      const res = await warRoomRequest<{ memory: ProjectMemoryItem }>(
        connection,
        `/api/war-room/projects/${encodeURIComponent(room.projectId)}/memory`,
        {
          method: "POST",
          body: {
            projectPath: room.projectPath,
            category: "architecture",
            title: (firstLine ?? `Insight from #${msg.seq}`).slice(0, 80),
            body: msg.body.slice(0, 2_000),
            pinnedBy: msg.authorHandle,
            roomId: room.id,
          },
        },
      );
      setProjectMemories((prev) =>
        prev.some((m) => m.id === res.memory.id) ? prev : [res.memory, ...prev],
      );
      flashToast("Saved to Project Memory Vault (shared across rooms)");
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  const handlePinMessageDecision = async (msg: WarRoomMessage) => {
    if (activeRoomId === null) return;
    const firstLine = msg.body
      .split(/\r?\n/)
      .map((l) => l.replace(/^[#*\s-]+/, "").trim())
      .find(Boolean);
    try {
      await warRoomRequest(connection, `/api/war-room/rooms/${activeRoomId}/decisions`, {
        method: "POST",
        body: {
          title: (firstLine ?? `Decision from #${msg.seq}`).slice(0, 80),
          body: msg.body.slice(0, 2_000),
          sourceSeq: msg.seq,
          pinnedBy: msg.authorHandle,
        },
      });
      flashToast(`Pinned #${msg.seq} to Shared Decisions (ADR)`);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCheckMerge = async (task: WarRoomTask) => {
    setBusyTaskAction(`check:${task.id}`);
    try {
      const readiness = await warRoomRequest<WarRoomMergeReadiness>(
        connection,
        `/api/war-room/rooms/${task.roomId}/tasks/${task.id}/merge-check`,
      );
      setMergeChecks((prev) => ({ ...prev, [task.id]: readiness }));
      flashToast(readiness.message);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyTaskAction(null);
    }
  };

  const handleResolveConflicts = async (task: WarRoomTask) => {
    const conflicts = mergeChecks[task.id]?.conflictFiles ?? [];
    setBusyTaskAction(`resolve:${task.id}`);
    try {
      await warRoomRequest(
        connection,
        `/api/war-room/rooms/${task.roomId}/tasks/${task.id}/resolve-conflicts`,
        { method: "POST", body: { conflictFiles: conflicts } },
      );
      flashToast(`Sent conflict resolution request to @${task.ownerHandle}`);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyTaskAction(null);
    }
  };

  const handleCopyRoomContext = () => {
    if (!room) return;
    const recent = messages
      .filter((m) => m.authorType !== "system")
      .slice(-6)
      .map((m) => `@${m.authorHandle} (#${m.seq}):\n${m.body.slice(0, 900)}`)
      .join("\n\n---\n\n");
    const memLines = projectMemories
      .slice(0, 8)
      .map((m) => `- [${m.category}] ${m.title}: ${m.body.slice(0, 220)}`)
      .join("\n");
    const packet = [
      `# WarRoom Context: ${room.name}`,
      room.scratchpad.trim() ? `## Live Working Scratchpad\n${room.scratchpad.trim()}` : "",
      memLines ? `## Project Memory Vault\n${memLines}` : "",
      recent ? `## Recent Room Exchange\n${recent}` : "",
      composerText.trim() ? `## Current Question\n${composerText.trim()}` : "",
    ]
      .filter(Boolean)
      .join("\n\n");
    void navigator.clipboard?.writeText(packet);
    flashToast("Copied room context pack: paste into any external AI chat");
  };

  const handlePostExternalReply = async () => {
    if (!room || !externalBody.trim() || postingExternal) return;
    setPostingExternal(true);
    try {
      await warRoomRequest(connection, `/api/war-room/rooms/${room.id}/external-reply`, {
        method: "POST",
        body: { sourceLabel: externalSource.trim() || "external-ai", body: externalBody.trim() },
      });
      setExternalBody("");
      setShowExternalBridge(false);
      flashToast(`Posted @${externalSource.trim() || "external-ai"} reply to room`);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setPostingExternal(false);
    }
  };

  const handleCouncilReview = async (task: WarRoomTask) => {
    setBusyTaskAction(`council:${task.id}`);
    try {
      await warRoomRequest(
        connection,
        `/api/war-room/rooms/${task.roomId}/tasks/${task.id}/council-review`,
        { method: "POST" },
      );
      flashToast(`Started Multi-Lens Council Review for Task #${task.id}`);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyTaskAction(null);
    }
  };

  const activeProject = useMemo(
    () => (room ? (catalog?.projects.find((p) => p.id === room.projectId) ?? null) : null),
    [catalog, room],
  );
  const isGitReady = activeProject
    ? Boolean(activeProject.isGitRepo !== false && activeProject.hasCommits !== false)
    : true;

  const hasConversationMessages = useMemo(
    () => messages.some((m) => m.authorType !== "system"),
    [messages],
  );

  const filteredMessages = useMemo(() => {
    const q = feedSearch.trim().toLowerCase();
    return messages.filter((m) => {
      if (feedFilter === "debates") {
        if (
          m.roundLabel !== "round1" &&
          m.roundLabel !== "round2" &&
          m.roundLabel !== "synthesis"
        ) {
          return false;
        }
      } else if (feedFilter === "tasks") {
        if (!m.roundLabel?.startsWith("task-") && !m.roundLabel?.startsWith("review-")) {
          return false;
        }
      } else if (feedFilter !== "all" && m.authorHandle !== feedFilter) {
        return false;
      }
      if (!q) return true;
      return (
        m.body.toLowerCase().includes(q) ||
        m.authorHandle.toLowerCase().includes(q) ||
        (m.roundLabel?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [messages, feedSearch, feedFilter]);

  const feedBlocks = useMemo(() => groupFeedBlocks(filteredMessages), [filteredMessages]);

  const promoteMessageToTask = (msg: WarRoomMessage) => {
    const firstLine = msg.body
      .split(/\r?\n/)
      .map((l) => l.replace(/^[#*\s-]+/, "").trim())
      .find(Boolean);
    setTaskTitle((firstLine ?? `Follow-up from #${msg.seq}`).slice(0, 72));
    setTaskDesc(`Promoted from @${msg.authorHandle} (#${msg.seq}):\n\n${msg.body.slice(0, 1_500)}`);
    setShowManualTask(true);
    setActiveTab("tasks");
    flashToast(`Drafted task from #${msg.seq}`);
  };

  const askPeerToCritique = (msg: WarRoomMessage) => {
    const peer = enabledParticipants.find((p) => p.handle !== msg.authorHandle)?.handle ?? "all";
    setComposerMode("chat");
    setTargetRecipient(peer);
    setComposerText(
      `Critique #${msg.seq} from @${msg.authorHandle}. Focus on concrete bugs, edge cases, and blind spots.`,
    );
  };

  const selectedParticipant = useMemo(
    () => participants.find((p) => p.handle === selectedSquadHandle) ?? null,
    [participants, selectedSquadHandle],
  );

  const showingQuickStart = showNewRoom || !room;

  return (
    <SidebarInset className="flex h-full min-h-0 flex-col bg-[#090c12] text-slate-100">
      {/* Clean Top Bar */}
      <WorkspacePageHeader
        electron={isElectron}
        className="justify-between border-b border-white/[0.08] bg-gradient-to-r from-[#0c111d] via-[#101627] to-[#131226]"
      >
        <div className="no-drag flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
          <div className="flex min-w-0 items-center gap-2">
            <span className="flex size-7 shrink-0 items-center justify-center rounded-lg border border-sky-400/40 bg-sky-500/15 text-sky-300 shadow-[0_0_16px_rgba(56,189,248,0.18)]">
              <UsersIcon className="size-3.5" />
            </span>
            {rooms.length > 0 ? (
              <div className="relative flex min-w-0 flex-1 items-center">
                <select
                  aria-label="Active WarRoom"
                  className="h-8 w-full min-w-0 max-w-[180px] truncate rounded-lg border border-white/10 bg-[#0d1320] px-2.5 py-1 text-xs font-semibold text-white hover:border-sky-400/40 focus:border-sky-400 focus:outline-none lg:min-w-[116px]"
                  value={showNewRoom ? "__new__" : String(activeRoomId ?? "")}
                  onChange={(e) => {
                    if (e.target.value === "__new__") {
                      setShowNewRoom(true);
                    } else {
                      setShowNewRoom(false);
                      setActiveRoomId(Number(e.target.value));
                    }
                  }}
                >
                  {rooms.map((r) => (
                    <option key={r.id} value={String(r.id)}>
                      {r.name}
                    </option>
                  ))}
                  <option value="__new__">+ New WarRoom...</option>
                </select>
              </div>
            ) : (
              <span className="whitespace-nowrap text-sm font-semibold tracking-tight text-white">
                WarRoom
              </span>
            )}
          </div>

          {!showingQuickStart && room ? (
            <div className="flex shrink-0 items-center rounded-lg border border-white/[0.08] bg-[#0b101b] p-0.5">
              <button
                type="button"
                onClick={() => setActiveTab("feed")}
                className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-1 text-xs font-medium transition ${
                  activeTab === "feed"
                    ? "bg-sky-500/20 text-sky-200 shadow-xs"
                    : "text-slate-400 hover:text-white"
                }`}
              >
                <MessageSquareIcon className="size-3.5 shrink-0" />
                Chat
                <span className="font-mono text-[10px] opacity-75">{messages.length}</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("tasks")}
                className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-1 text-xs font-medium transition ${
                  activeTab === "tasks"
                    ? "bg-violet-500/20 text-violet-200 shadow-xs"
                    : "text-slate-400 hover:text-white"
                }`}
              >
                <ListTodoIcon className="size-3.5 shrink-0" />
                Tasks
                <span className="font-mono text-[10px] opacity-75">{tasks.length}</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("decisions")}
                className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-1 text-xs font-medium transition ${
                  activeTab === "decisions"
                    ? "bg-emerald-500/20 text-emerald-200 shadow-xs"
                    : "text-slate-400 hover:text-white"
                }`}
              >
                <DatabaseIcon className="size-3.5 shrink-0" />
                Memory
                <span className="font-mono text-[10px] tabular-nums opacity-75">
                  {decisions.length + projectMemories.length}
                </span>
              </button>
            </div>
          ) : null}

          {isWorking ? (
            <Badge
              variant="outline"
              className="shrink-0 whitespace-nowrap border-sky-400/50 bg-sky-500/15 font-mono text-[11px] tabular-nums text-sky-200"
            >
              <span className="mr-1.5 inline-block size-1.5 rounded-full bg-sky-400 animate-pulse" />
              {elapsedSec}s
            </Badge>
          ) : null}
        </div>

        <div className="no-drag flex shrink-0 items-center gap-1.5">
          {!showingQuickStart && room ? (
            <>
              <Button
                size="sm"
                variant={showMissionLog ? "default" : "outline"}
                onClick={() => setShowMissionLog((v) => !v)}
                className="shrink-0 whitespace-nowrap border-white/10 bg-white/[0.03] text-xs hover:bg-white/[0.08]"
              >
                <ActivityIcon className="mr-1 size-3.5" />
                Log
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setShowNewRoom(true)}
                className="shrink-0 whitespace-nowrap border-white/10 bg-white/[0.03] text-xs hover:bg-white/[0.08]"
              >
                <PlusIcon className="mr-1 size-3.5" />
                New
              </Button>
              <Button
                size="sm"
                variant={showSettings ? "default" : "outline"}
                onClick={() => setShowSettings((v) => !v)}
                className="shrink-0 whitespace-nowrap border-white/10 bg-white/[0.03] text-xs hover:bg-white/[0.08]"
              >
                <Settings2Icon className="mr-1 size-3.5" />
                Settings
              </Button>
              {isWorking ? (
                <Button
                  size="sm"
                  variant="destructive"
                  className="shrink-0 whitespace-nowrap"
                  onClick={() => void handleStop()}
                >
                  <SquareIcon className="mr-1 size-3.5" />
                  Stop
                </Button>
              ) : null}
            </>
          ) : room ? (
            <Button
              size="sm"
              variant="ghost"
              className="shrink-0 whitespace-nowrap"
              onClick={() => setShowNewRoom(false)}
            >
              <XIcon className="mr-1 size-3.5" />
              Back to {room.name}
            </Button>
          ) : null}
        </div>
      </WorkspacePageHeader>

      {/* Floating Bottom-Right Toast (never overlaps header controls) */}
      {statusToast ? (
        <div
          role="status"
          className="pointer-events-none fixed right-5 bottom-5 z-50 flex items-center gap-2 rounded-xl border border-emerald-400/45 bg-[#0c1a24]/95 px-3.5 py-2 text-xs font-medium text-emerald-200 shadow-2xl backdrop-blur-md"
        >
          <span className="size-1.5 rounded-full bg-emerald-400" />
          {statusToast}
        </div>
      ) : null}

      {/* Error & Waiting Banners */}
      {errorBanner ? (
        <div className="flex items-center justify-between border-b border-rose-500/40 bg-rose-950/60 px-4 py-2 text-xs text-rose-100">
          <span>{errorBanner}</span>
          <button type="button" className="ml-4 underline" onClick={() => setErrorBanner(null)}>
            Dismiss
          </button>
        </div>
      ) : null}

      {waitingParticipants.length > 0 && !showingQuickStart ? (
        <div className="flex flex-wrap items-center gap-2 border-b border-amber-500/40 bg-amber-950/40 px-4 py-2 text-xs text-amber-100">
          <AlertTriangleIcon className="size-4 shrink-0 text-amber-400" />
          <span>
            Approval needed: {waitingParticipants.map((p) => `@${p.handle}`).join(", ")} paused for
            your input.
          </span>
          {waitingParticipants.map((p) =>
            p.threadId ? (
              <Button
                key={p.handle}
                size="xs"
                variant="outline"
                onClick={() => openThreadInApp(p.threadId!)}
              >
                Open @{p.handle} Thread
              </Button>
            ) : null,
          )}
        </div>
      ) : null}

      {/* Slide-down Settings Drawer */}
      {showSettings && room && !showingQuickStart ? (
        <div className="border-b border-white/[0.08] bg-[#0e1422] px-5 py-3.5">
          <div className="mx-auto flex max-w-4xl flex-wrap items-center gap-4 text-xs">
            <label className="flex items-center gap-2">
              <span className="text-slate-400">Write Mode:</span>
              <select
                aria-label="Designated writer"
                className="h-7 rounded-md border border-white/10 bg-[#090d16] px-2 text-xs text-white"
                value={room.writerHandle ?? ""}
                onChange={(e) => void handleSetWriter(e.target.value)}
              >
                <option value="">Read-Only (DISCUSS)</option>
                {enabledParticipants.map((p) => (
                  <option key={p.handle} value={p.handle}>
                    Writer: @{p.handle} (IMPLEMENT)
                  </option>
                ))}
              </select>
            </label>

            <form
              onSubmit={(e) => void handleSaveRoomSettings(e)}
              className="flex flex-wrap items-center gap-2.5"
            >
              <label className="flex items-center gap-1.5">
                <span className="text-slate-400">Name:</span>
                <input
                  className="h-7 w-44 rounded-md border border-white/10 bg-[#090d16] px-2 text-xs text-white"
                  placeholder="Room name"
                  value={editRoomName}
                  onChange={(e) => setEditRoomName(e.target.value)}
                />
              </label>
              <label className="flex items-center gap-1.5">
                <span className="text-slate-400">Verify cmd:</span>
                <input
                  className="h-7 w-48 rounded-md border border-white/10 bg-[#090d16] px-2 font-mono text-xs text-white"
                  placeholder="pnpm test or pytest"
                  value={editVerifyCmd}
                  onChange={(e) => setEditVerifyCmd(e.target.value)}
                />
              </label>
              <label className="flex items-center gap-1.5">
                <span className="text-slate-400">Max hops:</span>
                <input
                  type="number"
                  min={0}
                  max={20}
                  className="h-7 w-14 rounded-md border border-white/10 bg-[#090d16] px-2 font-mono text-xs text-white"
                  value={editMaxHops}
                  onChange={(e) => setEditMaxHops(Number(e.target.value))}
                />
              </label>
              <Button type="submit" size="xs">
                Save
              </Button>
            </form>

            <div className="ml-auto flex flex-wrap items-center gap-1.5">
              <Button size="xs" variant="outline" onClick={() => void handleExportMissionReport()}>
                <AwardIcon className="mr-1 size-3 text-amber-300" />
                Mission Brief
              </Button>
              <Button size="xs" variant="outline" onClick={() => void handleExport()}>
                <DownloadIcon className="mr-1 size-3" />
                Transcript
              </Button>
              <Button
                size="xs"
                variant="outline"
                onClick={() => void navigate({ to: "/settings/warroom" })}
              >
                <Settings2Icon className="mr-1 size-3 text-sky-300" />
                Defaults
              </Button>
              <Button size="xs" variant="ghost" onClick={() => void handleArchiveRoom()}>
                <ArchiveIcon className="mr-1 size-3 text-rose-300" />
                Archive
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Main Workspace Area */}
      {waitingForConnection ? (
        <div className="flex min-h-0 flex-1 items-center justify-center p-6">
          <div className="flex items-center gap-3 rounded-xl border border-white/10 bg-[#111726] px-5 py-3.5 text-xs text-slate-300">
            <span className="size-2 rounded-full bg-sky-400 animate-pulse" />
            Connecting to local WarRoom engine...
          </div>
        </div>
      ) : showingQuickStart ? (
        /* 1-Click Quick-Start & Assemble Squad View */
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto p-6">
          <div className="w-full max-w-2xl rounded-2xl border border-white/10 bg-gradient-to-b from-[#111727] to-[#0d121e] p-6 shadow-2xl">
            <div className="flex items-start justify-between gap-4">
              <div>
                <div className="inline-flex items-center gap-1.5 rounded-full border border-sky-400/30 bg-sky-500/10 px-2.5 py-0.5 text-[11px] font-medium text-sky-300">
                  <UsersIcon className="size-3" />
                  Multi-Agent Command Center
                </div>
                <h1 className="mt-2 text-xl font-semibold tracking-tight text-white">
                  Assemble Your AI Squad
                </h1>
                <p className="mt-1 text-xs text-slate-400">
                  Pick a project and choose which models collaborate together in one shared chat.
                </p>
              </div>
              <div className="flex flex-wrap justify-end gap-1">
                {prefs.savedSquads.map((sq) => (
                  <button
                    key={sq.id}
                    type="button"
                    onClick={() => applySavedSquad(sq)}
                    className="rounded-md border border-sky-400/25 bg-sky-500/10 px-2.5 py-1 text-[11px] font-medium text-sky-200 hover:border-sky-400/60 hover:text-white"
                  >
                    {sq.name}
                  </button>
                ))}
                {(["duo", "trio", "all"] as const).map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => applyPreset(preset)}
                    className="rounded-md border border-white/10 bg-white/[0.04] px-2 py-1 text-[11px] font-medium capitalize text-slate-300 hover:border-sky-400/50 hover:text-white"
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>

            <form onSubmit={(e) => void handleCreateRoom(e)} className="mt-5 space-y-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-slate-300">Project</span>
                    <button
                      type="button"
                      onClick={() => openCommandPalette({ open: "add-project" })}
                      className="inline-flex items-center gap-1 text-[11px] text-sky-300 hover:underline"
                    >
                      <FolderPlusIcon className="size-3" />
                      Add Folder
                    </button>
                  </div>
                  <select
                    className="h-9 w-full rounded-lg border border-white/10 bg-[#090c14] px-3 text-xs text-white focus:border-sky-400 focus:outline-none"
                    value={newRoomProjectId}
                    onChange={(e) => {
                      const id = e.target.value;
                      setNewRoomProjectId(id);
                      const proj = catalog?.projects.find((p) => p.id === id);
                      if (proj) {
                        setNewRoomName(defaultRoomNameForProject(proj.title));
                        setNewRoomVerifyCmd(proj.suggestedVerifyCommand ?? "");
                        if (proj.defaultBranch) {
                          setAutoBaseRef(proj.defaultBranch);
                          setTaskBaseRef(proj.defaultBranch);
                        }
                      }
                    }}
                    required
                  >
                    <option value="">Choose a project...</option>
                    {(catalog?.projects ?? []).map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.title}
                      </option>
                    ))}
                  </select>
                </div>
                <label className="space-y-1.5 text-xs">
                  <span className="font-medium text-slate-300">Room Name</span>
                  <input
                    className="h-9 w-full rounded-lg border border-white/10 bg-[#090c14] px-3 text-xs text-white focus:border-sky-400 focus:outline-none"
                    placeholder="e.g. Auth Refactor Squad"
                    value={newRoomName}
                    onChange={(e) => setNewRoomName(e.target.value)}
                  />
                </label>
              </div>

              {catalog && catalog.projects.length === 0 ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-950/25 p-3 text-xs text-amber-200">
                  <span>No projects registered yet. Pick a local folder to get started.</span>
                  <div className="flex gap-1.5">
                    <Button
                      type="button"
                      size="xs"
                      onClick={() => openCommandPalette({ open: "add-project" })}
                    >
                      <FolderPlusIcon className="mr-1 size-3" />
                      Add Project Folder
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => void loadCatalogAndRooms()}
                    >
                      <RefreshCwIcon className="mr-1 size-3" />
                      Refresh
                    </Button>
                  </div>
                </div>
              ) : null}

              <div>
                <div className="mb-2 flex items-center justify-between text-xs">
                  <span className="font-medium text-slate-300">
                    Models in this WarRoom ({draftParticipants.filter((d) => d.selected).length}{" "}
                    selected)
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowAdvancedCreate((v) => !v)}
                    className="text-[11px] text-sky-300 hover:underline"
                  >
                    {showAdvancedCreate ? "Hide advanced options" : "Advanced options"}
                  </button>
                </div>
                <div className="grid gap-2.5 sm:grid-cols-2">
                  {draftParticipants.map((dp, idx) => {
                    const prov = catalog?.providers.find(
                      (p) => p.instanceId === dp.providerInstanceId,
                    );
                    const theme = modelTheme(dp.handle);
                    return (
                      <div
                        key={dp.providerInstanceId}
                        className={`rounded-xl border p-3 transition ${
                          dp.selected
                            ? `${theme.border} bg-white/[0.04]`
                            : "border-white/[0.06] bg-[#0a0e17] opacity-60"
                        }`}
                      >
                        <label className="flex cursor-pointer items-center gap-2.5">
                          <input
                            type="checkbox"
                            className="size-4 accent-sky-400"
                            checked={dp.selected}
                            onChange={(e) =>
                              setDraftParticipants((prev) =>
                                prev.map((item, i) =>
                                  i === idx ? { ...item, selected: e.target.checked } : item,
                                ),
                              )
                            }
                          />
                          <span
                            className={`flex size-6 items-center justify-center rounded-md border text-[11px] font-bold ${theme.avatar}`}
                          >
                            {theme.initial}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                              <span className="truncate">
                                @{dp.handle}{" "}
                                <span className="font-normal text-slate-400">
                                  ({dp.displayName})
                                </span>
                              </span>
                              {prov && !prov.enabled ? (
                                <span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                                  Disabled
                                </span>
                              ) : null}
                            </div>
                            <div className="truncate text-[10px] text-slate-400">
                              {dp.roleSummary}
                            </div>
                          </div>
                        </label>
                        {dp.selected && prov ? (
                          <select
                            className="mt-2.5 h-7 w-full rounded-md border border-white/10 bg-[#090c14] px-2 font-mono text-[11px] text-slate-200"
                            value={dp.model}
                            onChange={(e) =>
                              setDraftParticipants((prev) =>
                                prev.map((item, i) =>
                                  i === idx ? { ...item, model: e.target.value } : item,
                                ),
                              )
                            }
                          >
                            {prov.models.map((m) => (
                              <option key={m.slug} value={m.slug}>
                                {m.name} ({m.slug})
                              </option>
                            ))}
                          </select>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </div>

              {showAdvancedCreate ? (
                <div className="grid gap-3 rounded-xl border border-white/[0.08] bg-[#0a0e17] p-3 text-xs sm:grid-cols-2">
                  <label className="space-y-1">
                    <span className="text-slate-400">Optional test/verify command</span>
                    <input
                      className="h-8 w-full rounded-md border border-white/10 bg-[#090c14] px-2.5 font-mono text-xs text-white"
                      placeholder="e.g. pnpm test or pytest"
                      value={newRoomVerifyCmd}
                      onChange={(e) => setNewRoomVerifyCmd(e.target.value)}
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-slate-400">Max agent-to-agent hops</span>
                    <input
                      type="number"
                      min={0}
                      max={10}
                      className="h-8 w-full rounded-md border border-white/10 bg-[#090c14] px-2.5 font-mono text-xs text-white"
                      value={newRoomMaxHops}
                      onChange={(e) => setNewRoomMaxHops(Number(e.target.value))}
                    />
                  </label>
                </div>
              ) : null}

              <Button
                type="submit"
                size="lg"
                className="w-full bg-gradient-to-r from-sky-500 to-indigo-500 font-semibold text-white hover:from-sky-400 hover:to-indigo-400"
                disabled={!newRoomProjectId || draftParticipants.every((d) => !d.selected)}
              >
                <ZapIcon className="mr-1.5 size-4" />
                Launch WarRoom
              </Button>
            </form>
          </div>
        </div>
      ) : (
        /* Active WarRoom Workspace */
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {/* Sleek Active Squad Strip (Full-Width, Zero Clutter) */}
          <div className="border-b border-white/[0.06] bg-[#0c101a] px-4 py-2">
            <div className="mx-auto flex max-w-4xl flex-wrap items-center gap-2">
              <span className="mr-1 text-[11px] font-medium text-slate-400">Squad:</span>
              {participants.map((p) => {
                const theme = modelTheme(p.handle);
                const selected = selectedSquadHandle === p.handle;
                const stats = participantStats[p.handle];
                return (
                  <button
                    key={p.handle}
                    type="button"
                    onClick={() =>
                      setSelectedSquadHandle((cur) => (cur === p.handle ? null : p.handle))
                    }
                    className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition ${
                      selected
                        ? "border-sky-400 bg-sky-500/20 text-white"
                        : `${theme.pill} hover:brightness-125`
                    } ${p.enabled ? "" : "opacity-45 line-through"}`}
                  >
                    <span className={`size-1.5 rounded-full ${stateDotClass(p.state)}`} />
                    <span className="font-semibold">@{p.handle}</span>
                    <span className="hidden font-mono text-[10px] opacity-75 sm:inline">
                      {p.model}
                    </span>
                    {stats && stats.count > 0 ? (
                      <span className="hidden rounded bg-black/25 px-1 font-mono text-[9px] tabular-nums opacity-80 lg:inline">
                        {stats.count}t
                        {stats.avgSec !== null ? ` · ${stats.avgSec.toFixed(0)}s` : ""}
                      </span>
                    ) : null}
                  </button>
                );
              })}

              <button
                type="button"
                onClick={() => {
                  setShowAddAgent((v) => !v);
                  setSelectedSquadHandle(null);
                  if (!addProviderId && catalog?.providers[0]) {
                    const firstProv = catalog.providers.find((p) => p.models.length > 0);
                    if (firstProv) {
                      setAddProviderId(firstProv.instanceId);
                      setAddModel(firstProv.models[0]!.slug);
                    }
                  }
                }}
                className="inline-flex items-center gap-1 rounded-full border border-dashed border-white/20 px-2.5 py-1 text-[11px] text-slate-300 hover:border-sky-400/60 hover:text-white"
              >
                <PlusIcon className="size-3" />
                Add Model
              </button>

              <div className="ml-auto flex items-center gap-2">
                {activeTab === "feed" ? (
                  <div className="flex items-center rounded-md border border-white/10 bg-[#090d16] p-0.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setFeedLayout("columns")}
                      className={`inline-flex items-center gap-1 rounded px-2 py-0.5 transition ${
                        feedLayout === "columns"
                          ? "bg-sky-500/20 text-sky-200"
                          : "text-slate-400 hover:text-white"
                      }`}
                    >
                      <Columns2Icon className="size-3" />
                      Compare
                    </button>
                    <button
                      type="button"
                      onClick={() => setFeedLayout("feed")}
                      className={`inline-flex items-center gap-1 rounded px-2 py-0.5 transition ${
                        feedLayout === "feed"
                          ? "bg-sky-500/20 text-sky-200"
                          : "text-slate-400 hover:text-white"
                      }`}
                    >
                      <ListIcon className="size-3" />
                      Linear
                    </button>
                  </div>
                ) : null}
                <span className="hidden truncate font-mono text-[11px] text-slate-500 md:inline">
                  {room.mode === "implement" && room.writerHandle
                    ? `Writer: @${room.writerHandle}`
                    : "Read-only Discuss"}
                  {" · "}
                  {room.projectPath.split(/[\\/]/).at(-1)}
                </span>
              </div>
            </div>

            {/* Inline Popover: Selected Model Quick Controls */}
            {selectedParticipant ? (
              <div className="mx-auto mt-2 flex max-w-4xl flex-wrap items-center gap-2 rounded-xl border border-white/10 bg-[#111726] px-3 py-2 text-xs">
                <span className="font-semibold text-white">@{selectedParticipant.handle}</span>
                {(() => {
                  const prov = catalog?.providers.find(
                    (pr) => pr.instanceId === selectedParticipant.providerInstanceId,
                  );
                  const stats = participantStats[selectedParticipant.handle];
                  return (
                    <>
                      {prov && prov.models.length > 1 ? (
                        <select
                          aria-label={`Model for @${selectedParticipant.handle}`}
                          className="h-7 rounded-md border border-white/10 bg-[#090c14] px-2 font-mono text-[11px] text-slate-200"
                          value={selectedParticipant.model}
                          onChange={(e) =>
                            void warRoomRequest(
                              connection,
                              `/api/war-room/rooms/${selectedParticipant.roomId}/participants/${selectedParticipant.handle}/update`,
                              { method: "POST", body: { model: e.target.value } },
                            ).then(() =>
                              flashToast(
                                `@${selectedParticipant.handle} switched to ${e.target.value}`,
                              ),
                            )
                          }
                        >
                          {prov.models.map((m) => (
                            <option key={m.slug} value={m.slug}>
                              {m.slug}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span className="font-mono text-[11px] text-slate-400">
                          {selectedParticipant.model}
                        </span>
                      )}
                      {stats ? (
                        <span className="font-mono text-[10px] text-slate-400">
                          {stats.count} turn(s)
                          {stats.avgSec !== null ? ` · avg ${stats.avgSec.toFixed(0)}s` : ""}
                        </span>
                      ) : null}
                    </>
                  );
                })()}
                <div className="ml-auto flex items-center gap-1.5">
                  {selectedParticipant.threadId ? (
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => openThreadInApp(selectedParticipant.threadId!)}
                    >
                      <ExternalLinkIcon className="mr-1 size-3" />
                      Open Thread
                    </Button>
                  ) : null}
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() =>
                      void warRoomRequest(
                        connection,
                        `/api/war-room/rooms/${selectedParticipant.roomId}/participants/${selectedParticipant.handle}/update`,
                        { method: "POST", body: { enabled: !selectedParticipant.enabled } },
                      )
                    }
                  >
                    {selectedParticipant.enabled ? "Mute" : "Enable"}
                  </Button>
                  {selectedParticipant.state === "waiting_user" ||
                  selectedParticipant.state === "error" ? (
                    <>
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => void handleRetryParticipant(selectedParticipant.handle)}
                      >
                        <RefreshCwIcon className="mr-1 size-3 text-sky-300" />
                        Retry
                      </Button>
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() =>
                          void warRoomRequest(
                            connection,
                            `/api/war-room/rooms/${selectedParticipant.roomId}/participants/${selectedParticipant.handle}/reset`,
                            { method: "POST" },
                          )
                        }
                      >
                        <RotateCcwIcon className="mr-1 size-3" />
                        Reset
                      </Button>
                    </>
                  ) : null}
                  {participants.length > 1 ? (
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => {
                        void warRoomRequest(
                          connection,
                          `/api/war-room/rooms/${selectedParticipant.roomId}/participants/${selectedParticipant.handle}/remove`,
                          { method: "POST" },
                        )
                          .then(() => setSelectedSquadHandle(null))
                          .catch((err) => setErrorBanner(String(err)));
                      }}
                    >
                      <Trash2Icon className="size-3 text-rose-300" />
                    </Button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => setSelectedSquadHandle(null)}
                    className="p-1 text-slate-400 hover:text-white"
                  >
                    <XIcon className="size-3.5" />
                  </button>
                </div>
              </div>
            ) : null}

            {/* Inline Popover: Add Model to Active Squad */}
            {showAddAgent ? (
              <form
                onSubmit={(e) => void handleAddParticipant(e)}
                className="mx-auto mt-2 flex max-w-4xl flex-wrap items-center gap-2 rounded-xl border border-sky-400/30 bg-[#111726] px-3 py-2 text-xs"
              >
                <span className="font-semibold text-sky-300">Add Model:</span>
                <select
                  className="h-7 rounded-md border border-white/10 bg-[#090c14] px-2 text-xs text-white"
                  value={addProviderId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setAddProviderId(id);
                    const prov = catalog?.providers.find((p) => p.instanceId === id);
                    setAddModel(prov?.models[0]?.slug ?? "");
                  }}
                  required
                >
                  <option value="">Provider...</option>
                  {(catalog?.providers ?? [])
                    .filter((p) => p.models.length > 0)
                    .map((p) => (
                      <option key={p.instanceId} value={p.instanceId}>
                        {p.name}
                      </option>
                    ))}
                </select>
                <select
                  className="h-7 rounded-md border border-white/10 bg-[#090c14] px-2 font-mono text-[11px] text-white"
                  value={addModel}
                  onChange={(e) => setAddModel(e.target.value)}
                  required
                >
                  {(
                    catalog?.providers.find((p) => p.instanceId === addProviderId)?.models ?? []
                  ).map((m) => (
                    <option key={m.slug} value={m.slug}>
                      {m.slug}
                    </option>
                  ))}
                </select>
                <input
                  className="h-7 w-28 rounded-md border border-white/10 bg-[#090c14] px-2 font-mono text-xs text-white"
                  placeholder="handle (e.g. copilot)"
                  value={addHandle}
                  onChange={(e) => setAddHandle(e.target.value)}
                />
                <Button type="submit" size="xs">
                  Add
                </Button>
                <button
                  type="button"
                  onClick={() => setShowAddAgent(false)}
                  className="ml-auto p-1 text-slate-400 hover:text-white"
                >
                  <XIcon className="size-3.5" />
                </button>
              </form>
            ) : null}
          </div>

          {/* Live Mission Control Activity Strip (visible while any agent is working) */}
          {isWorking ? (
            <div className="border-b border-sky-400/20 bg-gradient-to-r from-[#0b1628] via-[#0e1a30] to-[#11152a] px-4 py-1.5">
              <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-2 text-[11px]">
                <span className="inline-flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-sky-300">
                  <span className="size-1.5 rounded-full bg-sky-400 animate-pulse" />
                  Live Mission
                </span>
                {participants
                  .filter((p) => p.state === "working" || Boolean(liveStreams[p.handle]))
                  .map((p) => {
                    const stream = liveStreams[p.handle];
                    return (
                      <span
                        key={p.handle}
                        className="inline-flex items-center gap-1.5 rounded-full border border-sky-400/30 bg-sky-500/10 px-2.5 py-0.5 font-mono text-[10px] text-sky-100"
                      >
                        <span className="font-semibold">@{p.handle}</span>
                        <span className="max-w-[200px] truncate text-sky-200/85">
                          {stream?.activeTool ?? "Thinking..."}
                        </span>
                      </span>
                    );
                  })}
                <span className="ml-auto font-mono text-[10px] tabular-nums text-slate-400">
                  {elapsedSec}s elapsed
                </span>
              </div>
            </div>
          ) : null}

          <div className="flex min-h-0 flex-1 overflow-hidden">
            <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
              {activeTab === "feed" ? (
                /* Combined Multi-Agent Chat View with Side-by-Side Comparison & Collapsible Rounds */
                <>
                  <div className="min-h-0 flex-1 overflow-y-auto px-4 py-5">
                    <div
                      className={`mx-auto space-y-4 ${feedLayout === "columns" ? "max-w-6xl" : "max-w-4xl"}`}
                    >
                      {hasConversationMessages ? (
                        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-white/[0.08] bg-[#0e1320] px-3 py-2 text-xs">
                          <div className="relative flex min-w-[180px] flex-1 items-center">
                            <SearchIcon className="pointer-events-none absolute left-2.5 size-3.5 text-slate-400" />
                            <input
                              className="h-7 w-full rounded-lg border border-white/10 bg-[#090c14] pr-7 pl-8 text-xs text-white placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
                              placeholder="Search messages..."
                              value={feedSearch}
                              onChange={(e) => setFeedSearch(e.target.value)}
                            />
                            {feedSearch ? (
                              <button
                                type="button"
                                onClick={() => setFeedSearch("")}
                                className="absolute right-2 text-slate-400 hover:text-white"
                              >
                                <XIcon className="size-3" />
                              </button>
                            ) : null}
                          </div>
                          <div className="flex flex-wrap items-center gap-1">
                            {[
                              { id: "all", label: "All" },
                              { id: "debates", label: "Debates" },
                              { id: "tasks", label: "Tasks" },
                              ...participants.map((p) => ({ id: p.handle, label: `@${p.handle}` })),
                            ].map((opt) => (
                              <button
                                key={opt.id}
                                type="button"
                                onClick={() => setFeedFilter(opt.id)}
                                className={`rounded-full border px-2 py-0.5 font-mono text-[10px] transition ${
                                  feedFilter === opt.id
                                    ? "border-sky-400/55 bg-sky-500/20 text-sky-200"
                                    : "border-white/10 bg-white/[0.03] text-slate-400 hover:text-white"
                                }`}
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                          {feedSearch || feedFilter !== "all" ? (
                            <span className="font-mono text-[10px] text-slate-400">
                              {filteredMessages.length}/{messages.length}
                            </span>
                          ) : null}
                        </div>
                      ) : null}

                      {!hasConversationMessages ? (
                        <div className="mx-auto mt-10 max-w-3xl text-center">
                          <div className="mx-auto mb-3 flex size-12 items-center justify-center rounded-2xl border border-sky-400/35 bg-gradient-to-br from-sky-500/20 to-violet-500/20 text-sky-300 shadow-[0_0_30px_rgba(56,189,248,0.18)]">
                            <UsersIcon className="size-6" />
                          </div>
                          <h2 className="text-lg font-semibold text-white">
                            {enabledParticipants.map((p) => `@${p.handle}`).join(" + ")} are ready
                          </h2>
                          <p className="mt-1 text-xs text-slate-400">
                            Pick a 1-click Mission Playbook below, or type directly to chat with
                            every model at once.
                          </p>
                          <div className="mt-6 grid gap-3 text-left sm:grid-cols-3">
                            <button
                              type="button"
                              onClick={() =>
                                void dispatchPrompt(
                                  "Architecture Council: Inspect this repository and propose the highest-leverage architectural improvements, security fixes, and trade-offs.",
                                  "debate",
                                )
                              }
                              className="rounded-xl border border-sky-400/25 bg-[#111726] p-4 transition hover:border-sky-400/60 hover:bg-[#151e33]"
                            >
                              <div className="flex items-center gap-1.5 text-xs font-semibold text-sky-300">
                                <ScaleIcon className="size-3.5" />
                                Architecture Council
                              </div>
                              <p className="mt-1.5 text-[11px] leading-relaxed text-slate-400">
                                Blind Round 1 → Rebuttal → Synthesis + Minority Warnings. Pin the
                                result as a room ADR.
                              </p>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setComposerMode("split");
                                setComposerText("Build ");
                              }}
                              className="rounded-xl border border-violet-400/25 bg-[#111726] p-4 transition hover:border-violet-400/60 hover:bg-[#151e33]"
                            >
                              <div className="flex items-center gap-1.5 text-xs font-semibold text-violet-300">
                                <Wand2Icon className="size-3.5" />
                                Feature Factory
                              </div>
                              <p className="mt-1.5 text-[11px] leading-relaxed text-slate-400">
                                Auto-Split into disjoint file-ownership lanes, run parallel
                                worktrees, verify, council-review, and merge.
                              </p>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                void dispatchPrompt(
                                  "Red-Team Audit: Independently inspect this repo for security vulnerabilities, race conditions, error-handling bugs, and missing tests. Tag findings [BLOCKER], [WARNING], or [NIT].",
                                  "chat",
                                )
                              }
                              className="rounded-xl border border-rose-400/25 bg-[#111726] p-4 transition hover:border-rose-400/60 hover:bg-[#151e33]"
                            >
                              <div className="flex items-center gap-1.5 text-xs font-semibold text-rose-300">
                                <ShieldAlertIcon className="size-3.5" />
                                Red-Team Audit
                              </div>
                              <p className="mt-1.5 text-[11px] leading-relaxed text-slate-400">
                                All models audit the repo read-only in parallel and compare
                                severity-tagged findings side-by-side.
                              </p>
                            </button>
                            {prefs.customPlaybooks.map((pb) => (
                              <button
                                key={pb.id}
                                type="button"
                                onClick={() => void dispatchPrompt(pb.prompt, pb.mode)}
                                className="rounded-xl border border-amber-400/25 bg-[#111726] p-4 transition hover:border-amber-400/60 hover:bg-[#151e33]"
                              >
                                <div className="flex items-center justify-between gap-1.5 text-xs font-semibold text-amber-300">
                                  <span className="flex items-center gap-1.5 truncate">
                                    <ZapIcon className="size-3.5 shrink-0" />
                                    <span className="truncate">{pb.title}</span>
                                  </span>
                                  <span className="shrink-0 font-mono text-[9px] uppercase opacity-75">
                                    {pb.mode}
                                  </span>
                                </div>
                                <p className="mt-1.5 line-clamp-2 text-[11px] leading-relaxed text-slate-400">
                                  {pb.prompt}
                                </p>
                              </button>
                            ))}
                          </div>
                        </div>
                      ) : (
                        feedBlocks.map((block) => {
                          if (block.kind === "parallel" && feedLayout === "columns") {
                            const isCollapsed = Boolean(collapsedWaves[block.key]);
                            const colClass =
                              block.messages.length === 2
                                ? "grid-cols-1 md:grid-cols-2"
                                : "grid-cols-1 md:grid-cols-2 xl:grid-cols-3";
                            return (
                              <div
                                key={block.key}
                                className="rounded-2xl border border-white/[0.08] bg-[#0d1220] p-3"
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2 px-1 py-0.5 text-xs">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setCollapsedWaves((prev) => ({
                                        ...prev,
                                        [block.key]: !prev[block.key],
                                      }))
                                    }
                                    className="flex items-center gap-2 text-left font-semibold text-sky-200"
                                  >
                                    {isCollapsed ? (
                                      <ChevronRightIcon className="size-3.5" />
                                    ) : (
                                      <ChevronDownIcon className="size-3.5" />
                                    )}
                                    <span className="uppercase tracking-wide text-[11px]">
                                      {block.roundLabel}
                                    </span>
                                    <Badge
                                      variant="outline"
                                      className="border-white/15 bg-white/[0.04] font-mono text-[10px] tabular-nums text-slate-300"
                                    >
                                      {block.messages.length} models side-by-side
                                    </Badge>
                                  </button>
                                  <div className="flex items-center gap-2">
                                    <span className="hidden font-mono text-[10px] text-slate-400 sm:inline">
                                      {block.messages.map((m) => `@${m.authorHandle}`).join(" · ")}
                                    </span>
                                    <button
                                      type="button"
                                      disabled={judgingWaveKey === block.key}
                                      onClick={() =>
                                        void handleSynthesizeWave(
                                          block.key,
                                          block.messages.map((m) => m.seq),
                                        )
                                      }
                                      className="inline-flex items-center gap-1 rounded-md border border-amber-400/35 bg-amber-500/12 px-2 py-0.5 text-[10px] font-medium text-amber-200 transition hover:border-amber-400/70 hover:bg-amber-500/20 disabled:opacity-50"
                                    >
                                      <AwardIcon className="size-3" />
                                      {judgingWaveKey === block.key
                                        ? "Judging..."
                                        : "Synthesize Winner"}
                                    </button>
                                  </div>
                                </div>
                                {!isCollapsed ? (
                                  <div className={`mt-3 grid gap-3 ${colClass}`}>
                                    {block.messages.map((m) => {
                                      const theme = modelTheme(m.authorHandle);
                                      return (
                                        <article
                                          key={m.seq}
                                          className={`group flex min-w-0 flex-col overflow-hidden rounded-xl border bg-[#111726] p-3.5 ${theme.border} ${theme.topBar}`}
                                        >
                                          <div className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1.5 text-xs">
                                            <span
                                              className={`flex size-6 shrink-0 items-center justify-center rounded-lg border text-[11px] font-bold ${theme.avatar}`}
                                            >
                                              {theme.initial}
                                            </span>
                                            <span className="font-semibold text-white">
                                              @{m.authorHandle}
                                            </span>
                                            <span className="font-mono text-[10px] text-slate-500">
                                              #{m.seq}
                                            </span>
                                            <div className="ml-auto flex flex-wrap items-center gap-1 opacity-80 group-hover:opacity-100">
                                              <button
                                                type="button"
                                                onClick={() => void handleCopyMessage(m)}
                                                className="inline-flex items-center gap-0.5 rounded border border-white/10 bg-white/[0.03] px-1.5 py-0.5 text-[10px] text-slate-300 hover:border-white/30 hover:text-white"
                                              >
                                                <CopyIcon className="size-2.5" />
                                                Copy
                                              </button>
                                              <button
                                                type="button"
                                                onClick={() =>
                                                  void handleRetryParticipant(m.authorHandle)
                                                }
                                                className="rounded border border-white/10 bg-white/[0.03] px-1.5 py-0.5 text-[10px] text-slate-300 hover:border-amber-400/50 hover:text-amber-200"
                                              >
                                                Retry
                                              </button>
                                              <button
                                                type="button"
                                                onClick={() => void handlePinMessageDecision(m)}
                                                className="rounded border border-white/10 bg-white/[0.03] px-1.5 py-0.5 text-[10px] text-slate-300 hover:border-emerald-400/50 hover:text-emerald-200"
                                              >
                                                Pin
                                              </button>
                                              <button
                                                type="button"
                                                onClick={() => askPeerToCritique(m)}
                                                className="rounded border border-white/10 bg-white/[0.03] px-1.5 py-0.5 text-[10px] text-slate-300 hover:border-sky-400/50 hover:text-sky-200"
                                              >
                                                Critique
                                              </button>
                                              <button
                                                type="button"
                                                onClick={() => promoteMessageToTask(m)}
                                                className="rounded border border-white/10 bg-white/[0.03] px-1.5 py-0.5 text-[10px] text-slate-300 hover:border-violet-400/50 hover:text-violet-200"
                                              >
                                                → Task
                                              </button>
                                            </div>
                                          </div>
                                          <div className="max-h-[420px] overflow-y-auto pr-1">
                                            <MessageBody
                                              body={m.body}
                                              loadImageUrl={loadAttachmentImageUrl}
                                            />
                                          </div>
                                        </article>
                                      );
                                    })}
                                  </div>
                                ) : null}
                              </div>
                            );
                          }

                          const msgs = block.kind === "parallel" ? block.messages : [block.message];
                          return msgs.map((m) => {
                            const theme = modelTheme(m.authorHandle);
                            if (m.authorType === "system") {
                              return (
                                <div
                                  key={m.seq}
                                  className="flex items-start gap-2 rounded-xl border border-white/[0.06] bg-white/[0.025] px-3.5 py-2 text-xs text-slate-300"
                                >
                                  <span className="font-mono text-[10px] text-slate-500">
                                    #{m.seq}
                                  </span>
                                  <div className="min-w-0 flex-1">
                                    <MessageBody
                                      body={m.body}
                                      loadImageUrl={loadAttachmentImageUrl}
                                    />
                                  </div>
                                </div>
                              );
                            }
                            const isUser = m.authorType === "user";
                            const isSynthesis =
                              m.roundLabel === "synthesis" || m.roundLabel === "wave-winner";
                            return (
                              <article
                                key={m.seq}
                                className={`group rounded-2xl border p-4 transition ${
                                  isUser
                                    ? "ml-auto max-w-[88%] border-sky-400/30 bg-gradient-to-br from-[#10203a] to-[#0e192e]"
                                    : isSynthesis
                                      ? "border-amber-400/45 border-t-2 border-t-amber-400 bg-gradient-to-br from-[#191820] via-[#101c24] to-[#0e1722] shadow-[0_0_24px_rgba(251,191,36,0.08)]"
                                      : `border-white/[0.08] bg-[#111623] ${theme.border} ${theme.topBar}`
                                }`}
                              >
                                <div className="mb-2.5 flex flex-wrap items-center gap-2 text-xs">
                                  <span
                                    className={`flex size-6 items-center justify-center rounded-lg border text-[11px] font-bold ${theme.avatar}`}
                                  >
                                    {theme.initial}
                                  </span>
                                  <span className="font-semibold text-white">
                                    {isUser ? "You" : `@${m.authorHandle}`}
                                  </span>
                                  {isSynthesis ? (
                                    <Badge
                                      variant="outline"
                                      className="border-amber-400/50 bg-amber-500/15 text-[10px] font-semibold text-amber-200"
                                    >
                                      <AwardIcon className="mr-1 size-3" />
                                      Chairman&apos;s Verdict
                                    </Badge>
                                  ) : m.roundLabel ? (
                                    <Badge
                                      variant="outline"
                                      className="border-violet-400/40 bg-violet-500/12 text-[10px] text-violet-200"
                                    >
                                      {m.roundLabel}
                                    </Badge>
                                  ) : null}
                                  <span className="font-mono text-[10px] tabular-nums text-slate-500">
                                    #{m.seq}
                                  </span>
                                  <span className="ml-auto font-mono text-[10px] tabular-nums text-slate-500">
                                    {m.createdAt.slice(11, 19)}
                                  </span>
                                  {!isUser ? (
                                    <div className="flex flex-wrap items-center gap-1 opacity-75 transition group-hover:opacity-100">
                                      <button
                                        type="button"
                                        onClick={() => void handleCopyMessage(m)}
                                        className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-white/[0.03] px-2 py-0.5 text-[10px] text-slate-300 hover:border-white/30 hover:text-white"
                                      >
                                        <CopyIcon className="size-2.5" />
                                        Copy
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => void handleRetryParticipant(m.authorHandle)}
                                        className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-white/[0.03] px-2 py-0.5 text-[10px] text-slate-300 hover:border-amber-400/50 hover:text-amber-200"
                                      >
                                        <RefreshCwIcon className="size-2.5" />
                                        Retry
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => void handlePinMessageDecision(m)}
                                        className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-white/[0.03] px-2 py-0.5 text-[10px] text-slate-300 hover:border-emerald-400/50 hover:text-emerald-200"
                                      >
                                        <BookmarkPlusIcon className="size-2.5" />
                                        Pin ADR
                                      </button>
                                      {isSynthesis ? (
                                        <button
                                          type="button"
                                          onClick={() => void handlePinToProjectVault(m)}
                                          className="inline-flex items-center gap-1 rounded-md border border-sky-400/35 bg-sky-500/12 px-2 py-0.5 text-[10px] text-sky-200 hover:border-sky-400/70"
                                        >
                                          <DatabaseIcon className="size-2.5" />
                                          Save to Vault
                                        </button>
                                      ) : null}
                                      <button
                                        type="button"
                                        onClick={() => askPeerToCritique(m)}
                                        className="rounded-md border border-white/10 bg-white/[0.03] px-2 py-0.5 text-[10px] text-slate-300 hover:border-sky-400/50 hover:text-sky-200"
                                      >
                                        Critique
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => promoteMessageToTask(m)}
                                        className="rounded-md border border-white/10 bg-white/[0.03] px-2 py-0.5 text-[10px] text-slate-300 hover:border-violet-400/50 hover:text-violet-200"
                                      >
                                        → Task
                                      </button>
                                    </div>
                                  ) : null}
                                </div>
                                <MessageBody body={m.body} loadImageUrl={loadAttachmentImageUrl} />
                              </article>
                            );
                          });
                        })
                      )}

                      {/* Live Streaming Previews */}
                      {Object.values(liveStreams).map((stream) => {
                        const theme = modelTheme(stream.handle);
                        return (
                          <article
                            key={`stream-${stream.handle}`}
                            className="rounded-2xl border border-sky-400/35 bg-[#10182b] p-4"
                          >
                            <div className="mb-2 flex items-center gap-2 text-xs">
                              <span
                                className={`flex size-6 items-center justify-center rounded-lg border text-[11px] font-bold ${theme.avatar}`}
                              >
                                {theme.initial}
                              </span>
                              <span className="font-semibold text-white">@{stream.handle}</span>
                              <span className="inline-flex items-center gap-1.5 font-mono text-[10px] text-sky-300">
                                <span className="size-1.5 rounded-full bg-sky-400 animate-pulse" />
                                {stream.activeTool ?? "Typing..."}
                              </span>
                            </div>
                            {stream.text ? (
                              <div className="whitespace-pre-wrap text-[13px] leading-relaxed text-slate-300">
                                {stream.text}
                              </div>
                            ) : null}
                          </article>
                        );
                      })}
                      <div ref={feedEndRef} />
                    </div>
                  </div>

                  {/* Chat-First 3-Mode Composer */}
                  <div className="border-t border-white/[0.08] bg-[#0c101a] px-4 py-3">
                    <div className="relative mx-auto max-w-4xl">
                      {mentionMatch ? (
                        <div className="absolute bottom-full left-0 mb-2 flex flex-wrap gap-1 rounded-xl border border-sky-400/40 bg-[#121a2d] p-1.5 shadow-xl">
                          {mentionMatch.candidates.map((cand) => (
                            <button
                              key={cand}
                              type="button"
                              onClick={() => applyMentionCompletion(cand)}
                              className="rounded-lg bg-sky-500/18 px-2.5 py-1 font-mono text-xs text-sky-200 hover:bg-sky-500/35"
                            >
                              @{cand}
                            </button>
                          ))}
                        </div>
                      ) : null}

                      {/* Mode + Recipient Bar */}
                      <div className="mb-2 flex flex-wrap items-center gap-2">
                        <div className="flex items-center rounded-lg border border-white/10 bg-[#090d16] p-0.5 text-[11px]">
                          <button
                            type="button"
                            onClick={() => setComposerMode("chat")}
                            className={`rounded-md px-2.5 py-1 font-medium transition ${
                              composerMode === "chat"
                                ? "bg-sky-500/20 text-sky-200"
                                : "text-slate-400 hover:text-white"
                            }`}
                          >
                            Chat
                          </button>
                          <button
                            type="button"
                            onClick={() => setComposerMode("debate")}
                            className={`rounded-md px-2.5 py-1 font-medium transition ${
                              composerMode === "debate"
                                ? "bg-amber-500/20 text-amber-200"
                                : "text-slate-400 hover:text-white"
                            }`}
                          >
                            Blind Debate
                          </button>
                          <button
                            type="button"
                            onClick={() => setComposerMode("split")}
                            className={`rounded-md px-2.5 py-1 font-medium transition ${
                              composerMode === "split"
                                ? "bg-violet-500/20 text-violet-200"
                                : "text-slate-400 hover:text-white"
                            }`}
                          >
                            Split & Delegate
                          </button>
                        </div>

                        <button
                          type="button"
                          disabled={reviewingDiff || submitting}
                          onClick={() => void handleReviewLocalDiff()}
                          className="inline-flex items-center gap-1 rounded-lg border border-emerald-400/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-200 transition hover:border-emerald-400/65 hover:bg-emerald-500/20 disabled:opacity-50"
                        >
                          <FileDiffIcon className="size-3" />
                          {reviewingDiff ? "Reading diff..." : "Review Local Diff"}
                        </button>

                        <button
                          type="button"
                          onClick={() => setShowExternalBridge((v) => !v)}
                          className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                            showExternalBridge
                              ? "border-sky-400/60 bg-sky-500/20 text-sky-100"
                              : "border-white/15 bg-white/[0.03] text-slate-300 hover:border-sky-400/45 hover:text-white"
                          }`}
                          aria-label="Open External Model Reply Bridge"
                        >
                          <ExternalLinkIcon className="size-3 text-sky-300" />
                          External Reply
                        </button>

                        {composerMode === "chat" ? (
                          <div className="flex flex-wrap items-center gap-1">
                            <span className="text-[11px] text-slate-500">To:</span>
                            <button
                              type="button"
                              onClick={() => setTargetRecipient("all")}
                              className={`rounded-full border px-2.5 py-0.5 font-mono text-[11px] transition ${
                                targetRecipient === "all"
                                  ? "border-sky-400/60 bg-sky-500/20 text-sky-200"
                                  : "border-white/10 bg-white/[0.03] text-slate-400 hover:text-white"
                              }`}
                            >
                              Everyone
                            </button>
                            {enabledParticipants.map((p) => (
                              <button
                                key={p.handle}
                                type="button"
                                onClick={() => setTargetRecipient(p.handle)}
                                className={`rounded-full border px-2.5 py-0.5 font-mono text-[11px] transition ${
                                  targetRecipient === p.handle
                                    ? modelTheme(p.handle).pill
                                    : "border-white/10 bg-white/[0.03] text-slate-400 hover:text-white"
                                }`}
                              >
                                @{p.handle}
                              </button>
                            ))}
                          </div>
                        ) : composerMode === "debate" ? (
                          <div className="flex flex-wrap items-center gap-2.5">
                            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-amber-200">
                              <input
                                type="checkbox"
                                className="size-3.5 accent-amber-400"
                                checked={fastDebate}
                                onChange={(e) => setFastDebate(e.target.checked)}
                              />
                              Fast Debate (skip R2 rebuttal)
                            </label>
                            <span className="text-[11px] text-slate-400">
                              {fastDebate
                                ? "Blind R1 → Chairman Synthesis + Minority Warnings"
                                : "Blind R1 → Peer Rebuttal R2 → Chairman Synthesis + Minority Warnings"}
                            </span>
                          </div>
                        ) : (
                          <span className="text-[11px] text-slate-400">
                            {`@${room.leadHandle} splits your goal into disjoint file-ownership lanes & parallel Git worktrees`}
                          </span>
                        )}
                      </div>

                      {/* External Model Reply Bridge */}
                      {showExternalBridge ? (
                        <div className="mb-2 rounded-xl border border-sky-400/35 bg-[#0e1525] p-3 text-xs shadow-xl">
                          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <ExternalLinkIcon className="size-3.5 text-sky-300" />
                              <span className="font-semibold text-white">
                                External Model Reply Bridge
                              </span>
                              <span className="text-[11px] text-slate-400">
                                Bring insights from Gemini App, ChatGPT, or Claude web into this
                                room
                              </span>
                            </div>
                            <div className="flex items-center gap-1.5">
                              <Button
                                type="button"
                                size="xs"
                                variant="outline"
                                onClick={handleCopyRoomContext}
                              >
                                <CopyIcon className="mr-1 size-3" />
                                Copy Room Context
                              </Button>
                              <button
                                type="button"
                                onClick={() => setShowExternalBridge(false)}
                                className="p-1 text-slate-400 hover:text-white"
                                aria-label="Close External Reply Bridge"
                              >
                                <XIcon className="size-3.5" />
                              </button>
                            </div>
                          </div>
                          <div className="mb-2 flex flex-wrap items-center gap-1.5">
                            <span className="text-[11px] text-slate-400">Source handle:</span>
                            {["gemini-app", "chatgpt-web", "claude-web"].map((preset) => (
                              <button
                                key={preset}
                                type="button"
                                onClick={() => setExternalSource(preset)}
                                className={`rounded-md border px-2 py-0.5 font-mono text-[10px] ${
                                  externalSource === preset
                                    ? "border-sky-400/60 bg-sky-500/20 text-sky-200"
                                    : "border-white/10 bg-white/[0.03] text-slate-400 hover:text-white"
                                }`}
                              >
                                @{preset}
                              </button>
                            ))}
                            <input
                              className="h-6 w-36 rounded-md border border-white/10 bg-[#090c14] px-2 font-mono text-[11px] text-white focus:border-sky-400 focus:outline-none"
                              value={externalSource}
                              onChange={(e) => setExternalSource(e.target.value)}
                              placeholder="custom-handle"
                            />
                          </div>
                          <textarea
                            rows={3}
                            className="w-full rounded-lg border border-white/10 bg-[#090c14] p-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
                            placeholder="Paste the external model's answer here to add it as an attributed card your squad can critique or pin to Memory..."
                            value={externalBody}
                            onChange={(e) => setExternalBody(e.target.value)}
                          />
                          <div className="mt-2 flex justify-end">
                            <Button
                              type="button"
                              size="xs"
                              disabled={postingExternal || !externalBody.trim()}
                              onClick={() => void handlePostExternalReply()}
                            >
                              <SendIcon className="mr-1 size-3" />
                              {postingExternal
                                ? "Posting..."
                                : `Post as @${externalSource || "external-ai"}`}
                            </Button>
                          </div>
                        </div>
                      ) : null}

                      {/* File Context Picker Popover */}
                      {showFilePicker ? (
                        <div className="absolute bottom-full left-0 mb-2 w-full max-w-md rounded-xl border border-sky-400/40 bg-[#111829] p-2.5 shadow-2xl">
                          <div className="mb-2 flex items-center gap-2">
                            <FileCode2Icon className="size-3.5 text-sky-300" />
                            <input
                              autoFocus
                              className="h-7 flex-1 rounded-md border border-white/10 bg-[#090c14] px-2 font-mono text-xs text-white focus:border-sky-400 focus:outline-none"
                              placeholder="Filter repo files (e.g. engine.ts)..."
                              value={fileQuery}
                              onChange={(e) => setFileQuery(e.target.value)}
                            />
                            <button
                              type="button"
                              onClick={() => setShowFilePicker(false)}
                              className="p-1 text-slate-400 hover:text-white"
                            >
                              <XIcon className="size-3.5" />
                            </button>
                          </div>
                          <div className="max-h-44 space-y-0.5 overflow-y-auto">
                            {fileResults.length === 0 ? (
                              <div className="px-2 py-2 text-xs text-slate-400">
                                No matching files
                              </div>
                            ) : (
                              fileResults.map((filePath) => (
                                <button
                                  key={filePath}
                                  type="button"
                                  onClick={() => {
                                    setAttachedFiles((prev) =>
                                      prev.includes(filePath) ? prev : [...prev, filePath],
                                    );
                                    setShowFilePicker(false);
                                    setFileQuery("");
                                  }}
                                  className="block w-full truncate rounded-md px-2 py-1 text-left font-mono text-[11px] text-slate-200 hover:bg-sky-500/20 hover:text-white"
                                >
                                  {filePath}
                                </button>
                              ))
                            )}
                          </div>
                        </div>
                      ) : null}

                      {/* Attached Context Chips (@file + Screenshots) */}
                      {attachedFiles.length > 0 || attachedImages.length > 0 ? (
                        <div className="mb-2 flex flex-wrap items-center gap-1.5">
                          {attachedFiles.map((f) => (
                            <span
                              key={f}
                              className="inline-flex items-center gap-1 rounded-lg border border-sky-400/35 bg-sky-500/12 px-2 py-0.5 font-mono text-[11px] text-sky-200"
                            >
                              <FileCode2Icon className="size-3" />
                              {f}
                              <button
                                type="button"
                                onClick={() =>
                                  setAttachedFiles((prev) => prev.filter((item) => item !== f))
                                }
                                className="ml-0.5 hover:text-white"
                              >
                                <XIcon className="size-3" />
                              </button>
                            </span>
                          ))}
                          {attachedImages.map((img) => (
                            <span
                              key={img.id}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-violet-400/35 bg-violet-500/12 py-0.5 pr-2 pl-1 text-[11px] text-violet-200"
                            >
                              <img
                                src={img.previewDataUrl}
                                alt={img.name}
                                className="size-5 rounded object-cover"
                              />
                              <span className="max-w-[140px] truncate font-mono">{img.name}</span>
                              <button
                                type="button"
                                onClick={() =>
                                  setAttachedImages((prev) =>
                                    prev.filter((item) => item.id !== img.id),
                                  )
                                }
                                className="hover:text-white"
                              >
                                <XIcon className="size-3" />
                              </button>
                            </span>
                          ))}
                        </div>
                      ) : null}

                      {/* Input Box (supports paste/drop screenshots + @file attachment) */}
                      <div
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={(e) => {
                          e.preventDefault();
                          const imgFile = [...e.dataTransfer.files].find((f) =>
                            f.type.startsWith("image/"),
                          );
                          if (imgFile) void uploadImageFile(imgFile);
                        }}
                        className="flex items-end gap-2 rounded-2xl border border-white/12 bg-[#090c14] p-2 focus-within:border-sky-400/60"
                      >
                        <input
                          ref={imageInputRef}
                          type="file"
                          accept="image/png,image/jpeg,image/webp,image/gif"
                          className="hidden"
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            if (file) void uploadImageFile(file);
                            e.target.value = "";
                          }}
                        />
                        <div className="flex items-center gap-1 pb-1">
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            onClick={() => setShowFilePicker((v) => !v)}
                            aria-label="Attach repository file"
                          >
                            <FileCode2Icon className="size-3.5 text-slate-300" />
                          </Button>
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            disabled={uploadingImage}
                            onClick={() => imageInputRef.current?.click()}
                            aria-label="Attach screenshot or image"
                          >
                            <ImagePlusIcon className="size-3.5 text-slate-300" />
                          </Button>
                        </div>
                        <textarea
                          rows={2}
                          className="max-h-40 min-h-[48px] flex-1 resize-none bg-transparent px-1 py-1.5 text-sm text-white placeholder:text-slate-500 focus:outline-none"
                          placeholder={
                            composerMode === "debate"
                              ? "Ask a tough design question for a blind debate (paste screenshots or attach files)..."
                              : composerMode === "split"
                                ? "Describe a feature to split into parallel worktree tasks..."
                                : targetRecipient === "all"
                                  ? "Ask all models together... (Enter to send · Paste screenshots · Attach @files)"
                                  : `Message @${targetRecipient}... (Enter to send · Shift+Enter for new line)`
                          }
                          disabled={submitting}
                          value={composerText}
                          onChange={(e) => setComposerText(e.target.value)}
                          onPaste={(e) => {
                            const imgItem = [...(e.clipboardData?.items ?? [])].find((item) =>
                              item.type.startsWith("image/"),
                            );
                            if (imgItem) {
                              const file = imgItem.getAsFile();
                              if (file) {
                                e.preventDefault();
                                void uploadImageFile(file);
                              }
                            }
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Tab" && mentionMatch && mentionMatch.candidates[0]) {
                              e.preventDefault();
                              applyMentionCompletion(mentionMatch.candidates[0]);
                              return;
                            }
                            if (e.key === "Enter" && !e.shiftKey) {
                              e.preventDefault();
                              void dispatchPrompt(composerText);
                            }
                          }}
                        />
                        <Button
                          size="sm"
                          disabled={
                            submitting ||
                            (!composerText.trim() &&
                              attachedFiles.length === 0 &&
                              attachedImages.length === 0)
                          }
                          onClick={() => void dispatchPrompt(composerText)}
                          className={
                            composerMode === "debate"
                              ? "bg-amber-500 text-slate-950 hover:bg-amber-400"
                              : composerMode === "split"
                                ? "bg-violet-500 text-white hover:bg-violet-400"
                                : "bg-sky-500 text-slate-950 hover:bg-sky-400"
                          }
                        >
                          {composerMode === "debate" ? (
                            <>
                              <ZapIcon className="mr-1 size-3.5" />
                              Debate
                            </>
                          ) : composerMode === "split" ? (
                            <>
                              <Wand2Icon className="mr-1 size-3.5" />
                              Split
                            </>
                          ) : (
                            <>
                              <SendIcon className="mr-1 size-3.5" />
                              Send
                            </>
                          )}
                        </Button>
                      </div>
                    </div>
                  </div>
                </>
              ) : activeTab === "tasks" ? (
                /* Clean Full-Width Task Board with Lanes, Council Review & Merge Conflict Radar */
                <div className="min-h-0 flex-1 overflow-y-auto px-4 py-5">
                  <div className="mx-auto max-w-5xl space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h2 className="text-sm font-semibold text-white">
                          Parallel Worktree Task Board
                        </h2>
                        <p className="text-xs text-slate-400">
                          Split work across models on isolated Git branches, auto-verify,
                          peer-review, and merge.
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        {openWorktreeTasks.length > 1 ? (
                          <Button size="sm" onClick={() => void handleRunAllOpenWorktreeTasks()}>
                            <PlayIcon className="mr-1 size-3.5" />
                            Launch All ({openWorktreeTasks.length})
                          </Button>
                        ) : null}
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setShowManualTask((v) => !v)}
                        >
                          <PlusIcon className="mr-1 size-3.5" />
                          {showManualTask ? "Hide Form" : "Add Task"}
                        </Button>
                      </div>
                    </div>

                    {!isGitReady ? (
                      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-400/35 bg-amber-950/30 px-4 py-3 text-xs text-amber-100">
                        <div className="flex items-start gap-2.5">
                          <AlertTriangleIcon className="mt-0.5 size-4 shrink-0 text-amber-400" />
                          <div>
                            <div className="font-semibold text-amber-200">
                              Git is not initialized in this folder yet
                            </div>
                            <div className="mt-0.5 text-[11px] text-amber-200/80">
                              Tasks will run in the root folder until you initialize Git. Click
                              below to create a `main` branch with an initial commit and unlock
                              isolated parallel worktrees, diff review, merge radar, and GitHub PRs.
                            </div>
                          </div>
                        </div>
                        <Button
                          size="sm"
                          disabled={initializingGit}
                          onClick={() => void handleInitGitRepo()}
                          className="shrink-0 bg-amber-400 text-slate-950 hover:bg-amber-300"
                        >
                          <GitBranchIcon className="mr-1.5 size-3.5" />
                          {initializingGit ? "Initializing..." : "Initialize Git Repo"}
                        </Button>
                      </div>
                    ) : null}

                    {/* Compact Auto-Split Bar */}
                    <form
                      onSubmit={(e) => void handleAutoSplit(e)}
                      className="flex flex-wrap items-center gap-2 rounded-2xl border border-violet-500/35 bg-gradient-to-r from-[#141328] to-[#101626] p-3 text-xs"
                    >
                      <Wand2Icon className="size-4 shrink-0 text-violet-300" />
                      <input
                        className="h-8 min-w-[220px] flex-1 rounded-lg border border-white/10 bg-[#090c14] px-3 text-xs text-white focus:border-violet-400 focus:outline-none"
                        placeholder={`Ask @${room.leadHandle} to split a goal into parallel worktree tasks...`}
                        value={autoGoal}
                        onChange={(e) => setAutoGoal(e.target.value)}
                        required
                      />
                      <input
                        className="h-8 w-24 rounded-lg border border-white/10 bg-[#090c14] px-2.5 font-mono text-xs text-slate-200"
                        placeholder="main"
                        value={autoBaseRef}
                        onChange={(e) => setAutoBaseRef(e.target.value)}
                        aria-label="Git base branch"
                      />
                      <Button type="submit" size="sm">
                        Auto-Split
                      </Button>
                    </form>

                    {showManualTask ? (
                      <form
                        onSubmit={(e) => void handleCreateTask(e)}
                        className="grid gap-2.5 rounded-2xl border border-white/10 bg-[#111623] p-4 text-xs md:grid-cols-2"
                      >
                        <input
                          className="h-8 rounded-lg border border-white/10 bg-[#090c14] px-3 text-xs text-white md:col-span-2"
                          placeholder="Task title (e.g. Add rate-limiter middleware)"
                          value={taskTitle}
                          onChange={(e) => setTaskTitle(e.target.value)}
                          required
                        />
                        <textarea
                          className="min-h-[68px] rounded-lg border border-white/10 bg-[#090c14] p-2.5 text-xs text-white md:col-span-2"
                          placeholder="Exact scope, target files, and acceptance criteria..."
                          value={taskDesc}
                          onChange={(e) => setTaskDesc(e.target.value)}
                          required
                        />
                        <select
                          className="h-8 rounded-lg border border-white/10 bg-[#090c14] px-2.5 text-xs text-white"
                          value={taskOwner}
                          onChange={(e) => setTaskOwner(e.target.value)}
                          required
                        >
                          <option value="">Owner (@handle)...</option>
                          {enabledParticipants.map((p) => (
                            <option key={p.handle} value={p.handle}>
                              Owner: @{p.handle}
                            </option>
                          ))}
                        </select>
                        <select
                          className="h-8 rounded-lg border border-white/10 bg-[#090c14] px-2.5 text-xs text-white"
                          value={taskReviewer}
                          onChange={(e) => setTaskReviewer(e.target.value)}
                        >
                          <option value="">Reviewer (auto peer)</option>
                          {enabledParticipants.map((p) => (
                            <option key={p.handle} value={p.handle}>
                              Reviewer: @{p.handle}
                            </option>
                          ))}
                        </select>
                        <input
                          className="h-8 rounded-lg border border-white/10 bg-[#090c14] px-2.5 font-mono text-xs text-white"
                          placeholder="Worktree base (main)"
                          value={taskBaseRef}
                          onChange={(e) => setTaskBaseRef(e.target.value)}
                        />
                        <input
                          className="h-8 rounded-lg border border-white/10 bg-[#090c14] px-2.5 font-mono text-xs text-white"
                          placeholder="Branch (war-room/slug)"
                          value={taskBranch}
                          onChange={(e) => setTaskBranch(e.target.value)}
                        />
                        <input
                          className="h-8 rounded-lg border border-white/10 bg-[#090c14] px-2.5 font-mono text-xs text-white md:col-span-2"
                          placeholder="Owned file lane globs (comma-separated, e.g. apps/server/**, packages/shared/**)"
                          value={taskOwnedPaths}
                          onChange={(e) => setTaskOwnedPaths(e.target.value)}
                        />
                        <div className="flex justify-end gap-2 md:col-span-2">
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => setShowManualTask(false)}
                          >
                            Cancel
                          </Button>
                          <Button type="submit" size="sm">
                            Create Task
                          </Button>
                        </div>
                      </form>
                    ) : null}

                    <div className="space-y-3">
                      {tasks.length === 0 ? (
                        <div className="rounded-2xl border border-dashed border-white/10 py-14 text-center text-xs text-slate-400">
                          No tasks yet. Describe a goal in the bar above to auto-split across your
                          squad, or click <strong>Add Task</strong>.
                        </div>
                      ) : (
                        tasks.map((t) => (
                          <div
                            key={t.id}
                            className="rounded-2xl border border-white/[0.08] bg-[#111623] p-4 text-xs"
                          >
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono text-slate-500">#{t.id}</span>
                              <span className="text-sm font-semibold text-white">{t.title}</span>
                              <Badge variant="outline" className={taskStatusClass(t.status)}>
                                {t.status}
                              </Badge>
                              {t.reviewVerdict ? (
                                <Badge
                                  variant="outline"
                                  className={
                                    t.reviewVerdict === "APPROVE"
                                      ? "border-emerald-400/50 bg-emerald-500/15 text-emerald-200"
                                      : "border-amber-400/50 bg-amber-500/15 text-amber-200"
                                  }
                                >
                                  {t.reviewVerdict}
                                  {t.reviewRound > 0 ? ` · R${t.reviewRound}` : ""}
                                </Badge>
                              ) : null}
                              {t.verifyStatus ? (
                                <Badge
                                  variant="outline"
                                  className={
                                    t.verifyStatus === "passed"
                                      ? "border-emerald-400/50 bg-emerald-500/15 text-emerald-200"
                                      : "border-rose-400/50 bg-rose-500/15 text-rose-200"
                                  }
                                >
                                  verify: {t.verifyStatus}
                                </Badge>
                              ) : null}
                              {t.mergedAt ? (
                                <Badge
                                  variant="outline"
                                  className="border-sky-400/50 bg-sky-500/15 text-sky-200"
                                >
                                  merged
                                </Badge>
                              ) : null}
                              {mergeChecks[t.id] ? (
                                <Badge
                                  variant="outline"
                                  className={
                                    mergeChecks[t.id]!.status === "clean"
                                      ? "border-emerald-400/50 bg-emerald-500/15 text-emerald-200"
                                      : mergeChecks[t.id]!.status === "conflict"
                                        ? "border-rose-400/50 bg-rose-500/15 text-rose-200"
                                        : "border-white/15 bg-white/[0.04] text-slate-300"
                                  }
                                >
                                  {mergeChecks[t.id]!.status === "clean"
                                    ? "Clean merge"
                                    : mergeChecks[t.id]!.status === "conflict"
                                      ? `Conflict (${mergeChecks[t.id]!.conflictFiles.length})`
                                      : "Merge unknown"}
                                </Badge>
                              ) : null}
                            </div>

                            <div className="mt-1.5 flex flex-wrap gap-3 font-mono text-[11px] text-slate-400">
                              <span>owner: @{t.ownerHandle}</span>
                              {t.reviewerHandle ? <span>reviewer: @{t.reviewerHandle}</span> : null}
                              {t.branch ? (
                                <span className="inline-flex items-center gap-1 text-sky-300">
                                  <GitBranchIcon className="size-3" />
                                  {t.branch}
                                </span>
                              ) : null}
                              {t.ownedPaths.length > 0 ? (
                                <span className="text-violet-300">
                                  lane: {t.ownedPaths.join(", ")}
                                </span>
                              ) : null}
                            </div>

                            <TaskPipelineBar
                              task={t}
                              liveActivity={
                                Object.values(liveStreams).find((s) => s.taskId === t.id)
                                  ?.activeTool ?? null
                              }
                            />

                            {t.outOfLaneFiles.length > 0 ? (
                              <div className="mt-2 flex items-center gap-2 rounded-lg border border-amber-400/35 bg-amber-950/30 px-2.5 py-1.5 text-[11px] text-amber-200">
                                <AlertTriangleIcon className="size-3.5 shrink-0 text-amber-400" />
                                <span>
                                  Out-of-lane edits detected: {t.outOfLaneFiles.join(", ")}
                                </span>
                              </div>
                            ) : null}

                            <p className="mt-2 whitespace-pre-wrap text-slate-200">
                              {t.description}
                            </p>

                            {t.summary ? (
                              <div className="mt-3 rounded-xl border border-white/[0.08] bg-[#0a0e17] p-3">
                                <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                                  Latest Output
                                </div>
                                <MessageBody
                                  body={t.summary}
                                  loadImageUrl={loadAttachmentImageUrl}
                                />
                              </div>
                            ) : null}

                            {openDiffTaskIds[t.id] && taskDiffs[t.id] ? (
                              <UnifiedDiffView
                                diff={taskDiffs[t.id]!.diff}
                                stat={taskDiffs[t.id]!.stat}
                              />
                            ) : null}

                            <div className="mt-3.5 flex flex-wrap gap-2">
                              <Button
                                size="xs"
                                disabled={t.status === "in_progress"}
                                onClick={() =>
                                  void warRoomRequest(
                                    connection,
                                    `/api/war-room/rooms/${t.roomId}/tasks/${t.id}/run`,
                                    { method: "POST" },
                                  ).catch((e) => setErrorBanner(String(e)))
                                }
                              >
                                <PlayIcon className="mr-1 size-3" />
                                Run Task
                              </Button>
                              <Button
                                size="xs"
                                variant="outline"
                                onClick={() =>
                                  void warRoomRequest(
                                    connection,
                                    `/api/war-room/rooms/${t.roomId}/tasks/${t.id}/review`,
                                    { method: "POST", body: { autoFixLoop: true, maxRounds: 2 } },
                                  )
                                    .then(() =>
                                      flashToast(`Started Review + Auto-Fix loop for #${t.id}`),
                                    )
                                    .catch((e) => setErrorBanner(String(e)))
                                }
                              >
                                <ShieldCheckIcon className="mr-1 size-3 text-violet-300" />
                                Review + Auto-Fix
                              </Button>
                              <Button
                                size="xs"
                                variant="outline"
                                disabled={busyTaskAction === `council:${t.id}`}
                                onClick={() => void handleCouncilReview(t)}
                              >
                                <ScaleIcon className="mr-1 size-3 text-sky-300" />
                                Council Review
                              </Button>
                              <Button
                                size="xs"
                                variant="outline"
                                disabled={busyTaskAction === `diff:${t.id}`}
                                onClick={() => void handleToggleDiff(t)}
                              >
                                <FileDiffIcon className="mr-1 size-3" />
                                {openDiffTaskIds[t.id] ? "Hide Diff" : "View Diff"}
                              </Button>
                              {t.branch && !t.mergedAt ? (
                                <Button
                                  size="xs"
                                  variant="outline"
                                  disabled={busyTaskAction === `check:${t.id}`}
                                  onClick={() => void handleCheckMerge(t)}
                                >
                                  <RadarIcon className="mr-1 size-3 text-cyan-300" />
                                  Check Merge
                                </Button>
                              ) : null}
                              {mergeChecks[t.id]?.status === "conflict" ? (
                                <Button
                                  size="xs"
                                  variant="outline"
                                  disabled={busyTaskAction === `resolve:${t.id}`}
                                  onClick={() => void handleResolveConflicts(t)}
                                >
                                  <WrenchIcon className="mr-1 size-3 text-amber-300" />
                                  Resolve Conflicts
                                </Button>
                              ) : null}
                              {room.verifyCommand ? (
                                <Button
                                  size="xs"
                                  variant="outline"
                                  disabled={busyTaskAction === `verify:${t.id}`}
                                  onClick={() => void handleVerifyTask(t)}
                                >
                                  <FlaskConicalIcon className="mr-1 size-3" />
                                  Verify
                                </Button>
                              ) : null}
                              {t.branch && !t.mergedAt ? (
                                <>
                                  <Button
                                    size="xs"
                                    variant="outline"
                                    disabled={busyTaskAction === `merge:${t.id}`}
                                    onClick={() => void handleMergeTask(t, "merge")}
                                  >
                                    <GitMergeIcon className="mr-1 size-3 text-emerald-300" />
                                    Merge Branch
                                  </Button>
                                  <Button
                                    size="xs"
                                    variant="outline"
                                    disabled={busyTaskAction === `pr:${t.id}`}
                                    onClick={() => void handleOpenPr(t)}
                                  >
                                    <GitPullRequestIcon className="mr-1 size-3 text-sky-300" />
                                    {t.prUrl ? "Update PR" : "Open GitHub PR"}
                                  </Button>
                                </>
                              ) : null}
                              {t.mergedAt && t.mergeCommitHash ? (
                                <Button
                                  size="xs"
                                  variant="outline"
                                  disabled={busyTaskAction === `undo:${t.id}`}
                                  onClick={() => void handleUndoMerge(t)}
                                >
                                  <Undo2Icon className="mr-1 size-3 text-amber-300" />
                                  Undo Merge
                                </Button>
                              ) : null}
                              {t.prUrl ? (
                                <Button
                                  size="xs"
                                  variant="ghost"
                                  onClick={() =>
                                    window.open(t.prUrl!, "_blank", "noopener,noreferrer")
                                  }
                                >
                                  <ExternalLinkIcon className="mr-1 size-3 text-sky-300" />
                                  View PR
                                </Button>
                              ) : null}
                              {t.threadId ? (
                                <Button
                                  size="xs"
                                  variant="outline"
                                  onClick={() => openThreadInApp(t.threadId!)}
                                >
                                  <ExternalLinkIcon className="mr-1 size-3" />
                                  Thread
                                </Button>
                              ) : null}
                              {t.status !== "done" ? (
                                <Button
                                  size="xs"
                                  variant="ghost"
                                  onClick={() =>
                                    void warRoomRequest(
                                      connection,
                                      `/api/war-room/rooms/${t.roomId}/tasks/${t.id}/status`,
                                      { method: "POST", body: { status: "done" } },
                                    ).catch((e) => setErrorBanner(String(e)))
                                  }
                                >
                                  <CheckCircle2Icon className="mr-1 size-3" />
                                  Done
                                </Button>
                              ) : null}
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                </div>
              ) : (
                <WarRoomMemoryTab
                  connection={connection}
                  room={room}
                  decisions={decisions}
                  projectMemories={projectMemories}
                  onProjectMemoriesChange={setProjectMemories}
                  onRoomUpdated={setRoom}
                  loadImageUrl={loadAttachmentImageUrl}
                  flashToast={flashToast}
                  setErrorBanner={setErrorBanner}
                />
              )}
            </div>
            {showMissionLog ? (
              <MissionLogDrawer
                runs={runs}
                tasks={tasks}
                decisions={decisions}
                messages={messages}
                onClose={() => setShowMissionLog(false)}
              />
            ) : null}
          </div>
        </div>
      )}
    </SidebarInset>
  );
}
