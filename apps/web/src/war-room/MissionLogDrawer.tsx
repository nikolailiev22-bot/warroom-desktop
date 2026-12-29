/* oxlint-disable t3code/no-untranslated-copy, shadcn/no-raw-colors, shadcn/no-arbitrary-values -- Isolated WarRoom Mission Log audit drawer */
/** Collapsible chronological Mission Log drawer showing runs, reviews, verifications, tasks, and ADRs at a glance. */

import { ActivityIcon, CheckCircle2Icon, ClockIcon, XCircleIcon, XIcon } from "lucide-react";

import type { WarRoomDecision, WarRoomMessage, WarRoomRun, WarRoomTask } from "./api";

interface TimelineEntry {
  readonly id: string;
  readonly time: string;
  readonly kind: "run" | "task" | "adr" | "system";
  readonly title: string;
  readonly detail?: string;
  readonly tone: "ok" | "warn" | "err" | "info";
}

export function MissionLogDrawer({
  runs,
  tasks,
  decisions,
  messages,
  onClose,
}: {
  readonly runs: ReadonlyArray<WarRoomRun>;
  readonly tasks: ReadonlyArray<WarRoomTask>;
  readonly decisions: ReadonlyArray<WarRoomDecision>;
  readonly messages: ReadonlyArray<WarRoomMessage>;
  readonly onClose: () => void;
}) {
  const entries: TimelineEntry[] = [
    ...runs.map((r) => {
      const sec =
        r.endedAt && Number.isFinite(Date.parse(r.endedAt) - Date.parse(r.startedAt))
          ? `${Math.max(0, Math.round((Date.parse(r.endedAt) - Date.parse(r.startedAt)) / 1000))}s`
          : "running";
      return {
        id: `run-${r.id}-${r.startedAt}`,
        time: r.startedAt,
        kind: "run" as const,
        title: `@${r.participantHandle} · ${r.phase}`,
        detail: r.errorText ? `${r.status}: ${r.errorText.slice(0, 80)}` : `${r.status} (${sec})`,
        tone:
          r.status === "failed"
            ? ("err" as const)
            : r.status === "completed"
              ? ("ok" as const)
              : ("info" as const),
      };
    }),
    ...tasks.map((t) => ({
      id: `task-${t.id}`,
      time: t.updatedAt,
      kind: "task" as const,
      title: `Task #${t.id}: ${t.title}`,
      detail: [
        t.status,
        t.verifyStatus ? `verify:${t.verifyStatus}` : null,
        t.reviewVerdict ?? null,
        t.mergedAt ? "merged" : null,
      ]
        .filter(Boolean)
        .join(" · "),
      tone:
        t.verifyStatus === "failed"
          ? ("err" as const)
          : t.mergedAt || t.status === "done"
            ? ("ok" as const)
            : ("warn" as const),
    })),
    ...decisions.map((d) => ({
      id: `adr-${d.id}`,
      time: d.createdAt,
      kind: "adr" as const,
      title: `Pinned ADR #${d.id}: ${d.title}`,
      detail: `by @${d.pinnedBy}`,
      tone: "ok" as const,
    })),
    ...messages
      .filter((m) => m.authorType === "system")
      .slice(-20)
      .map((m) => ({
        id: `sys-${m.seq}`,
        time: m.createdAt,
        kind: "system" as const,
        title: m.body.slice(0, 96),
        tone: "info" as const,
      })),
  ]
    .sort((a, b) => b.time.localeCompare(a.time))
    .slice(0, 50);

  return (
    <aside className="flex w-72 shrink-0 flex-col border-l border-white/[0.08] bg-[#0b0f19] text-xs">
      <div className="flex items-center justify-between border-b border-white/[0.08] px-3.5 py-2.5">
        <div className="flex items-center gap-1.5 font-semibold text-white">
          <ActivityIcon className="size-3.5 text-sky-400" />
          Mission Log
          <span className="rounded-md border border-white/15 bg-white/[0.04] px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-slate-300">
            {entries.length}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close Mission Log"
          className="rounded p-1 text-slate-400 hover:bg-white/[0.06] hover:text-white"
        >
          <XIcon className="size-3.5" />
        </button>
      </div>

      <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto p-3">
        {entries.length === 0 ? (
          <div className="py-10 text-center text-[11px] text-slate-500">
            Activity timeline appears here as models debate, verify, and ship tasks.
          </div>
        ) : (
          entries.map((entry) => (
            <div
              key={entry.id}
              className="rounded-xl border border-white/[0.06] bg-white/[0.02] px-2.5 py-2"
            >
              <div className="flex items-center gap-1.5">
                {entry.tone === "ok" ? (
                  <CheckCircle2Icon className="size-3 shrink-0 text-emerald-400" />
                ) : entry.tone === "err" ? (
                  <XCircleIcon className="size-3 shrink-0 text-rose-400" />
                ) : (
                  <ClockIcon className="size-3 shrink-0 text-sky-400" />
                )}
                <span className="min-w-0 flex-1 truncate font-medium text-slate-100">
                  {entry.title}
                </span>
                <span className="shrink-0 font-mono text-[10px] tabular-nums text-slate-500">
                  {entry.time.slice(11, 19)}
                </span>
              </div>
              {entry.detail ? (
                <div className="mt-0.5 truncate pl-4.5 font-mono text-[10px] text-slate-400">
                  {entry.detail}
                </div>
              ) : null}
            </div>
          ))
        )}
      </div>
    </aside>
  );
}
