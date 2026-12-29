/* oxlint-disable t3code/no-untranslated-copy, shadcn/no-raw-colors, shadcn/no-arbitrary-values, shadcn/no-restyle -- Isolated WarRoom 2-tier shared memory & scratchpad panel */
/** 2-Tier Shared Memory Panel: Live Working Scratchpad, SQLite FTS5 Cross-Room Recall, Project Memory Vault, and Room ADRs. */

import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import {
  ArrowUpRightIcon,
  BookmarkPlusIcon,
  DatabaseIcon,
  DownloadIcon,
  FolderSyncIcon,
  NotebookPenIcon,
  SearchIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import {
  warRoomRequest,
  type MemorySearchHit,
  type ProjectMemoryCategory,
  type ProjectMemoryItem,
  type WarRoom,
  type WarRoomDecision,
} from "./api";
import { RichMarkdown } from "./RichMarkdown";

const CATEGORY_STYLES: Record<ProjectMemoryCategory, string> = {
  convention: "border-sky-400/40 bg-sky-500/15 text-sky-200",
  architecture: "border-violet-400/40 bg-violet-500/15 text-violet-200",
  gotcha: "border-amber-400/40 bg-amber-500/15 text-amber-200",
  contract: "border-emerald-400/40 bg-emerald-500/15 text-emerald-200",
};

export function WarRoomMemoryTab({
  connection,
  room,
  decisions,
  projectMemories,
  onProjectMemoriesChange,
  onRoomUpdated,
  loadImageUrl,
  flashToast,
  setErrorBanner,
}: {
  readonly connection: PreparedConnection | null;
  readonly room: WarRoom;
  readonly decisions: ReadonlyArray<WarRoomDecision>;
  readonly projectMemories: ReadonlyArray<ProjectMemoryItem>;
  readonly onProjectMemoriesChange: (
    updater: (prev: ReadonlyArray<ProjectMemoryItem>) => ReadonlyArray<ProjectMemoryItem>,
  ) => void;
  readonly onRoomUpdated: (room: WarRoom) => void;
  readonly loadImageUrl: (route: string) => Promise<string>;
  readonly flashToast: (msg: string) => void;
  readonly setErrorBanner: (msg: string | null) => void;
}) {
  const [subTab, setSubTab] = useState<"vault" | "adrs" | "search">("vault");
  const [scratchpadDraft, setScratchpadDraft] = useState(room.scratchpad);
  const [savingScratchpad, setSavingScratchpad] = useState(false);

  const [memCategory, setMemCategory] = useState<ProjectMemoryCategory>("convention");
  const [memTitle, setMemTitle] = useState("");
  const [memBody, setMemBody] = useState("");
  const [syncingFile, setSyncingFile] = useState(false);

  const [decisionTitle, setDecisionTitle] = useState("");
  const [decisionBody, setDecisionBody] = useState("");

  const [searchQuery, setSearchQuery] = useState("");
  const [searchHits, setSearchHits] = useState<ReadonlyArray<MemorySearchHit>>([]);
  const [searching, setSearching] = useState(false);

  const handleSaveScratchpad = async () => {
    setSavingScratchpad(true);
    try {
      const res = await warRoomRequest<{ room: WarRoom }>(
        connection,
        `/api/war-room/rooms/${room.id}/scratchpad`,
        { method: "POST", body: { scratchpad: scratchpadDraft } },
      );
      onRoomUpdated(res.room);
      flashToast("Working scratchpad updated");
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingScratchpad(false);
    }
  };

  const handleSaveProjectMemory = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!memTitle.trim() || !memBody.trim()) return;
    try {
      const res = await warRoomRequest<{ memory: ProjectMemoryItem }>(
        connection,
        `/api/war-room/projects/${encodeURIComponent(room.projectId)}/memory`,
        {
          method: "POST",
          body: {
            projectPath: room.projectPath,
            category: memCategory,
            title: memTitle.trim(),
            body: memBody.trim(),
            roomId: room.id,
          },
        },
      );
      onProjectMemoriesChange((prev) =>
        prev.some((m) => m.id === res.memory.id) ? prev : [res.memory, ...prev],
      );
      setMemTitle("");
      setMemBody("");
      flashToast("Saved to Project Memory Vault");
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteProjectMemory = async (memoryId: number) => {
    try {
      await warRoomRequest(
        connection,
        `/api/war-room/projects/${encodeURIComponent(room.projectId)}/memory/${memoryId}/delete`,
        { method: "POST", body: { roomId: room.id } },
      );
      onProjectMemoriesChange((prev) => prev.filter((m) => m.id !== memoryId));
      flashToast("Removed project memory item");
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSyncMemoryFile = async () => {
    setSyncingFile(true);
    try {
      const res = await warRoomRequest<{ filePath: string }>(
        connection,
        `/api/war-room/projects/${encodeURIComponent(room.projectId)}/memory/sync-file`,
        {
          method: "POST",
          body: {
            projectPath: room.projectPath,
            projectName: room.projectPath.split(/[\\/]/).at(-1) ?? room.name,
          },
        },
      );
      flashToast(`Synced to ${res.filePath.split(/[\\/]/).slice(-2).join("/")}`);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setSyncingFile(false);
    }
  };

  const handleCreateDecision = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!decisionTitle.trim() || !decisionBody.trim()) return;
    try {
      await warRoomRequest(connection, `/api/war-room/rooms/${room.id}/decisions`, {
        method: "POST",
        body: { title: decisionTitle.trim(), body: decisionBody.trim(), pinnedBy: "user" },
      });
      setDecisionTitle("");
      setDecisionBody("");
      flashToast("Pinned decision to room memory");
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  const handlePromoteAdrToVault = async (d: WarRoomDecision) => {
    try {
      const res = await warRoomRequest<{ memory: ProjectMemoryItem }>(
        connection,
        `/api/war-room/projects/${encodeURIComponent(room.projectId)}/memory`,
        {
          method: "POST",
          body: {
            projectPath: room.projectPath,
            category: "architecture",
            title: d.title,
            body: d.body,
            pinnedBy: d.pinnedBy,
            roomId: room.id,
          },
        },
      );
      onProjectMemoriesChange((prev) =>
        prev.some((m) => m.id === res.memory.id) ? prev : [res.memory, ...prev],
      );
      flashToast(`Promoted ADR #${d.id} to Project Memory Vault`);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSearchMemory = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!searchQuery.trim()) return;
    setSearching(true);
    try {
      const res = await warRoomRequest<{ hits: MemorySearchHit[] }>(
        connection,
        `/api/war-room/projects/${encodeURIComponent(room.projectId)}/memory/search?q=${encodeURIComponent(searchQuery.trim())}`,
      );
      setSearchHits(res.hits);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setSearching(false);
    }
  };

  return (
    <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto px-4 py-5">
      <div className="mx-auto max-w-4xl space-y-5">
        {/* Live Working Scratchpad */}
        <section className="rounded-2xl border border-sky-400/25 bg-gradient-to-br from-[#0e1626] to-[#0b101b] p-4 text-xs">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <NotebookPenIcon className="size-4 text-sky-300" />
              <span className="font-semibold text-white">Live Room Working Scratchpad</span>
              <span className="text-[11px] text-slate-400">
                Auto-updated after debate syntheses & injected into every turn
              </span>
            </div>
            <Button
              type="button"
              size="xs"
              disabled={savingScratchpad || scratchpadDraft === room.scratchpad}
              onClick={() => void handleSaveScratchpad()}
            >
              {savingScratchpad ? "Saving..." : "Save Scratchpad"}
            </Button>
          </div>
          <textarea
            rows={3}
            className="w-full rounded-xl border border-white/10 bg-[#080c14] p-2.5 text-xs leading-relaxed text-slate-100 placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
            placeholder="Summarize current architecture state, open questions, or constraints so newly added models sync instantly..."
            value={scratchpadDraft}
            onChange={(e) => setScratchpadDraft(e.target.value)}
          />
        </section>

        {/* 2-Tier Memory Navigation */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center rounded-xl border border-white/10 bg-[#0c111d] p-1 text-xs">
            <button
              type="button"
              onClick={() => setSubTab("vault")}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium transition ${
                subTab === "vault"
                  ? "bg-sky-500/20 text-sky-200"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              <DatabaseIcon className="size-3.5" />
              Project Memory Vault
              <span className="font-mono text-[10px] tabular-nums opacity-80">
                {projectMemories.length}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setSubTab("adrs")}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium transition ${
                subTab === "adrs"
                  ? "bg-emerald-500/20 text-emerald-200"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              Room ADRs
              <span className="font-mono text-[10px] tabular-nums opacity-80">
                {decisions.length}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setSubTab("search")}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium transition ${
                subTab === "search"
                  ? "bg-violet-500/20 text-violet-200"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              <SearchIcon className="size-3.5" />
              Cross-Room Recall
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            {subTab === "vault" ? (
              <Button
                size="xs"
                variant="outline"
                disabled={syncingFile || projectMemories.length === 0}
                onClick={() => void handleSyncMemoryFile()}
              >
                <FolderSyncIcon className="mr-1 size-3 text-sky-300" />
                {syncingFile ? "Syncing..." : "Sync .warroom/memory.md"}
              </Button>
            ) : subTab === "adrs" && decisions.length > 0 ? (
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  const md = decisions
                    .map((d) => `## ADR #${d.id}: ${d.title}\n\n${d.body}`)
                    .join("\n\n---\n\n");
                  void navigator.clipboard?.writeText(`# ${room.name} Decisions\n\n${md}`);
                  flashToast("Copied all ADRs as Markdown");
                }}
              >
                <DownloadIcon className="mr-1 size-3" />
                Copy ADR.md
              </Button>
            ) : null}
          </div>
        </div>

        {subTab === "vault" ? (
          <div className="space-y-4">
            <form
              onSubmit={(e) => void handleSaveProjectMemory(e)}
              className="space-y-2.5 rounded-2xl border border-sky-400/25 bg-[#101826] p-4 text-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-sky-300">
                  Save Shared Project Memory (inherited by every WarRoom on this repo)
                </span>
                <select
                  className="h-7 rounded-md border border-white/10 bg-[#090c14] px-2 font-mono text-[11px] text-slate-200"
                  value={memCategory}
                  onChange={(e) => setMemCategory(e.target.value as ProjectMemoryCategory)}
                >
                  <option value="convention">Convention</option>
                  <option value="architecture">Architecture</option>
                  <option value="gotcha">Gotcha / Pitfall</option>
                  <option value="contract">API / Schema Contract</option>
                </select>
              </div>
              <input
                className="h-8 w-full rounded-lg border border-white/10 bg-[#090c14] px-3 text-xs text-white focus:border-sky-400 focus:outline-none"
                placeholder="Rule title (e.g. Never mutate statev2.sqlite; always use isolated war-room.sqlite)"
                value={memTitle}
                onChange={(e) => setMemTitle(e.target.value)}
                required
              />
              <textarea
                className="min-h-[64px] w-full rounded-lg border border-white/10 bg-[#090c14] p-2.5 text-xs text-white focus:border-sky-400 focus:outline-none"
                placeholder="Concrete convention, file paths, or constraint every model should remember..."
                value={memBody}
                onChange={(e) => setMemBody(e.target.value)}
                required
              />
              <div className="flex justify-end">
                <Button type="submit" size="sm">
                  <DatabaseIcon className="mr-1 size-3.5" />
                  Save to Project Vault
                </Button>
              </div>
            </form>

            {projectMemories.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-white/10 py-12 text-center text-xs text-slate-400">
                No project-wide memories saved yet. Add enduring conventions or promote a Room ADR
                so every future WarRoom on this repository starts smarter.
              </div>
            ) : (
              <div className="space-y-2.5">
                {projectMemories.map((m) => (
                  <article
                    key={m.id}
                    className="rounded-2xl border border-white/10 bg-[#111726] p-4 text-xs"
                  >
                    <div className="mb-2 flex items-center gap-2">
                      <span
                        className={`inline-flex items-center rounded-md border px-1.5 py-0.5 font-mono text-[10px] ${CATEGORY_STYLES[m.category]}`}
                      >
                        {m.category}
                      </span>
                      <span className="text-sm font-semibold text-white">{m.title}</span>
                      <span className="font-mono text-[10px] text-slate-500">by @{m.pinnedBy}</span>
                      <button
                        type="button"
                        onClick={() => void handleDeleteProjectMemory(m.id)}
                        className="ml-auto p-1 text-slate-400 hover:text-rose-300"
                        aria-label={`Remove memory ${m.title}`}
                      >
                        <Trash2Icon className="size-3.5" />
                      </button>
                    </div>
                    <RichMarkdown body={m.body} loadImageUrl={loadImageUrl} />
                  </article>
                ))}
              </div>
            )}
          </div>
        ) : subTab === "adrs" ? (
          <div className="space-y-4">
            <form
              onSubmit={(e) => void handleCreateDecision(e)}
              className="space-y-2.5 rounded-2xl border border-emerald-400/25 bg-[#101826] p-4 text-xs"
            >
              <div className="font-semibold text-emerald-300">Pin a Room Architecture Decision</div>
              <input
                className="h-8 w-full rounded-lg border border-white/10 bg-[#090c14] px-3 text-xs text-white focus:border-emerald-400 focus:outline-none"
                placeholder="Decision title (e.g. Use SQLite WAL for local room state)"
                value={decisionTitle}
                onChange={(e) => setDecisionTitle(e.target.value)}
                required
              />
              <textarea
                className="min-h-[64px] w-full rounded-lg border border-white/10 bg-[#090c14] p-2.5 text-xs text-white focus:border-emerald-400 focus:outline-none"
                placeholder="Rationale, constraints, and rules every model in this room should follow..."
                value={decisionBody}
                onChange={(e) => setDecisionBody(e.target.value)}
                required
              />
              <div className="flex justify-end">
                <Button type="submit" size="sm">
                  <BookmarkPlusIcon className="mr-1 size-3.5" />
                  Pin ADR
                </Button>
              </div>
            </form>

            {decisions.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-white/10 py-12 text-center text-xs text-slate-400">
                No room ADRs pinned yet. Click <strong>Pin</strong> on any model reply or debate
                verdict in Chat, or add one above.
              </div>
            ) : (
              <div className="space-y-3">
                {decisions.map((d) => (
                  <article
                    key={d.id}
                    className="rounded-2xl border border-emerald-400/25 bg-[#111726] p-4 text-xs"
                  >
                    <div className="mb-2 flex flex-wrap items-center gap-2">
                      <Badge
                        variant="outline"
                        className="border-emerald-400/40 bg-emerald-500/15 font-mono text-[10px] text-emerald-200"
                      >
                        ADR #{d.id}
                      </Badge>
                      <span className="text-sm font-semibold text-white">{d.title}</span>
                      {d.sourceSeq ? (
                        <span className="font-mono text-[10px] text-slate-500">
                          from #{d.sourceSeq}
                        </span>
                      ) : null}
                      <div className="ml-auto flex items-center gap-1.5">
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          onClick={() => void handlePromoteAdrToVault(d)}
                        >
                          <ArrowUpRightIcon className="mr-1 size-3 text-sky-300" />
                          Promote to Vault
                        </Button>
                        <button
                          type="button"
                          onClick={() =>
                            void warRoomRequest(
                              connection,
                              `/api/war-room/rooms/${d.roomId}/decisions/${d.id}/delete`,
                              { method: "POST" },
                            ).then(() => flashToast(`Removed ADR #${d.id}`))
                          }
                          className="p-1 text-slate-400 hover:text-rose-300"
                          aria-label={`Remove ADR #${d.id}`}
                        >
                          <Trash2Icon className="size-3.5" />
                        </button>
                      </div>
                    </div>
                    <RichMarkdown body={d.body} loadImageUrl={loadImageUrl} />
                  </article>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            <form
              onSubmit={(e) => void handleSearchMemory(e)}
              className="flex items-center gap-2 rounded-2xl border border-violet-400/30 bg-[#111626] p-3 text-xs"
            >
              <SearchIcon className="size-4 shrink-0 text-violet-300" />
              <input
                className="h-8 flex-1 rounded-lg border border-white/10 bg-[#090c14] px-3 text-xs text-white focus:border-violet-400 focus:outline-none"
                placeholder="Search local FTS5 memory across all rooms on this repo (ADRs, syntheses, project vault, tasks)..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
              {searchQuery ? (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery("");
                    setSearchHits([]);
                  }}
                  className="p-1 text-slate-400 hover:text-white"
                >
                  <XIcon className="size-3.5" />
                </button>
              ) : null}
              <Button type="submit" size="sm" disabled={searching || !searchQuery.trim()}>
                {searching ? "Searching..." : "Search"}
              </Button>
            </form>

            {searchHits.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-white/10 py-12 text-center text-xs text-slate-400">
                Enter keywords to recall decisions, debate verdicts, task summaries, and project
                rules across all past rooms (100% local SQLite FTS5, zero cloud cost).
              </div>
            ) : (
              <div className="space-y-2.5">
                {searchHits.map((hit) => (
                  <article
                    key={`${hit.source}-${hit.id}`}
                    className="rounded-xl border border-white/10 bg-[#111726] p-3.5 text-xs"
                  >
                    <div className="mb-1 flex flex-wrap items-center gap-2">
                      <Badge variant="outline" className="font-mono text-[10px] text-violet-200">
                        {hit.source}
                      </Badge>
                      <span className="font-semibold text-white">{hit.title}</span>
                      {hit.roomName ? (
                        <span className="font-mono text-[10px] text-slate-400">
                          in {hit.roomName}
                        </span>
                      ) : null}
                    </div>
                    <p className="whitespace-pre-wrap text-slate-300">{hit.snippet}</p>
                  </article>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
