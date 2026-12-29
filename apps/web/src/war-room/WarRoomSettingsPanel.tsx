/* oxlint-disable t3code/no-untranslated-copy, shadcn/no-raw-colors, shadcn/no-arbitrary-values, shadcn/no-restyle -- Isolated WarRoom Control Center settings panel */
/** Dedicated WarRoom settings page inside Control Center: Saved Squad Profiles, Custom Playbooks, Guardrails, and Notifications. */

import {
  BellIcon,
  DownloadIcon,
  PlusIcon,
  RotateCcwIcon,
  Trash2Icon,
  UploadIcon,
  UsersIcon,
  Volume2Icon,
  Wand2Icon,
} from "lucide-react";
import { useRef, useState } from "react";

import { SettingsPageContainer } from "../components/settings/settingsLayout";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import {
  DEFAULT_WARROOM_PREFERENCES,
  playWarRoomChime,
  updateWarRoomPreferences,
  useWarRoomPreferences,
  type CustomPlaybook,
} from "./preferences";

export function WarRoomSettingsPanel() {
  const prefs = useWarRoomPreferences();

  const [squadName, setSquadName] = useState("");
  const [squadDesc, setSquadDesc] = useState("");
  const [squadHandles, setSquadHandles] = useState("claude, codex, gemini");

  const [pbTitle, setPbTitle] = useState("");
  const [pbMode, setPbMode] = useState<CustomPlaybook["mode"]>("debate");
  const [pbAccent, setPbAccent] = useState<CustomPlaybook["accent"]>("sky");
  const [pbPrompt, setPbPrompt] = useState("");
  const [configNotice, setConfigNotice] = useState<string | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const handleExportConfig = () => {
    const payload = JSON.stringify(
      {
        version: 1,
        exportedAt: new Date().toISOString(),
        preferences: prefs,
      },
      null,
      2,
    );
    const blob = new Blob([payload], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "warroom-config.json";
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    setConfigNotice("Exported warroom-config.json");
  };

  const handleImportConfig = async (file: File | null) => {
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as { preferences?: Partial<typeof prefs> } & Partial<
        typeof prefs
      >;
      const source = parsed.preferences ?? parsed;
      const importedSquads = Array.isArray(source.savedSquads)
        ? source.savedSquads.filter(
            (sq) =>
              sq &&
              typeof sq.id === "string" &&
              typeof sq.name === "string" &&
              Array.isArray(sq.handles),
          )
        : [];
      const importedPlaybooks = Array.isArray(source.customPlaybooks)
        ? source.customPlaybooks.filter(
            (pb) =>
              pb &&
              typeof pb.id === "string" &&
              typeof pb.title === "string" &&
              typeof pb.prompt === "string",
          )
        : [];
      updateWarRoomPreferences((prev) => ({
        ...prev,
        ...(typeof source.defaultMaxHops === "number"
          ? { defaultMaxHops: Math.max(0, Math.min(20, Math.floor(source.defaultMaxHops))) }
          : {}),
        ...(typeof source.defaultFastDebate === "boolean"
          ? { defaultFastDebate: source.defaultFastDebate }
          : {}),
        ...(typeof source.defaultBranchPrefix === "string" && source.defaultBranchPrefix.trim()
          ? { defaultBranchPrefix: source.defaultBranchPrefix.trim() }
          : {}),
        ...(typeof source.desktopNotifications === "boolean"
          ? { desktopNotifications: source.desktopNotifications }
          : {}),
        ...(typeof source.soundChime === "boolean" ? { soundChime: source.soundChime } : {}),
        ...(importedSquads.length > 0 ? { savedSquads: importedSquads } : {}),
        ...(importedPlaybooks.length > 0 ? { customPlaybooks: importedPlaybooks } : {}),
      }));
      setConfigNotice(
        `Imported ${importedSquads.length} squads and ${importedPlaybooks.length} playbooks`,
      );
    } catch {
      setConfigNotice("Could not parse WarRoom config JSON");
    }
  };

  const handleAddSquad = (ev: React.FormEvent) => {
    ev.preventDefault();
    const handles = squadHandles
      .split(",")
      .map((s) => s.trim().replace(/^@/, "").toLowerCase())
      .filter(Boolean);
    if (!squadName.trim() || handles.length === 0) return;
    updateWarRoomPreferences((prev) => ({
      ...prev,
      savedSquads: [
        ...prev.savedSquads,
        {
          id: `squad-${Date.now()}`,
          name: squadName.trim(),
          description: squadDesc.trim() || handles.map((h) => `@${h}`).join(" + "),
          handles,
        },
      ],
    }));
    setSquadName("");
    setSquadDesc("");
  };

  const handleAddPlaybook = (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!pbTitle.trim() || !pbPrompt.trim()) return;
    updateWarRoomPreferences((prev) => ({
      ...prev,
      customPlaybooks: [
        ...prev.customPlaybooks,
        {
          id: `pb-${Date.now()}`,
          title: pbTitle.trim(),
          mode: pbMode,
          prompt: pbPrompt.trim(),
          accent: pbAccent,
        },
      ],
    }));
    setPbTitle("");
    setPbPrompt("");
  };

  return (
    <SettingsPageContainer>
      <div className="space-y-6 pb-8 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-sky-400/30 bg-gradient-to-r from-[#0e1829] via-[#10182b] to-[#15142b] p-5">
          <div>
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <UsersIcon className="size-4 text-sky-400" />
              WarRoom Orchestration Defaults
            </div>
            <p className="mt-1 text-xs text-slate-400">
              Configure your reusable squads, custom 1-click Mission Playbooks, debate guardrails,
              and completion alerts.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <input
              ref={importInputRef}
              type="file"
              accept="application/json,.json"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0] ?? null;
                void handleImportConfig(file);
                e.target.value = "";
              }}
            />
            <Button type="button" size="xs" variant="outline" onClick={handleExportConfig}>
              <DownloadIcon className="mr-1 size-3" />
              Export JSON
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => importInputRef.current?.click()}
            >
              <UploadIcon className="mr-1 size-3" />
              Import JSON
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => {
                updateWarRoomPreferences(() => DEFAULT_WARROOM_PREFERENCES);
                setConfigNotice("Reset WarRoom preferences to defaults");
              }}
            >
              <RotateCcwIcon className="mr-1 size-3" />
              Reset Defaults
            </Button>
          </div>
        </div>
        {configNotice ? (
          <div className="rounded-xl border border-sky-400/30 bg-sky-500/10 px-3.5 py-2 text-xs text-sky-200">
            {configNotice}
          </div>
        ) : null}

        {/* Guardrails & Notifications */}
        <section className="space-y-4 rounded-2xl border border-white/10 bg-[#0d1220] p-5">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-sky-300">
            Debate Guardrails & Alerts
          </h3>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="space-y-1.5">
              <span className="text-slate-300">Default max agent-to-agent hops</span>
              <input
                type="number"
                min={0}
                max={20}
                className="h-9 w-full rounded-lg border border-white/10 bg-[#090c14] px-3 font-mono text-xs text-white"
                value={prefs.defaultMaxHops}
                onChange={(e) =>
                  updateWarRoomPreferences((prev) => ({
                    ...prev,
                    defaultMaxHops: Math.max(0, Math.min(20, Number(e.target.value) || 0)),
                  }))
                }
              />
            </label>
            <label className="space-y-1.5">
              <span className="text-slate-300">Default worktree branch prefix</span>
              <input
                className="h-9 w-full rounded-lg border border-white/10 bg-[#090c14] px-3 font-mono text-xs text-white"
                value={prefs.defaultBranchPrefix}
                onChange={(e) =>
                  updateWarRoomPreferences((prev) => ({
                    ...prev,
                    defaultBranchPrefix: e.target.value || "war-room/",
                  }))
                }
              />
            </label>
          </div>

          <div className="grid gap-3 pt-1 xl:grid-cols-3">
            <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-white/10 bg-white/[0.02] p-3">
              <input
                type="checkbox"
                className="size-4 accent-amber-400"
                checked={prefs.defaultFastDebate}
                onChange={(e) =>
                  updateWarRoomPreferences((prev) => ({
                    ...prev,
                    defaultFastDebate: e.target.checked,
                  }))
                }
              />
              <div>
                <div className="font-medium text-white">Default Fast Debate</div>
                <div className="text-[11px] text-slate-400">Skip R2 rebuttal by default</div>
              </div>
            </label>

            <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-white/10 bg-white/[0.02] p-3">
              <input
                type="checkbox"
                className="size-4 accent-sky-400"
                checked={prefs.desktopNotifications}
                onChange={(e) => {
                  const enabled = e.target.checked;
                  updateWarRoomPreferences((prev) => ({
                    ...prev,
                    desktopNotifications: enabled,
                  }));
                  if (
                    enabled &&
                    typeof Notification !== "undefined" &&
                    Notification.permission === "default"
                  ) {
                    void Notification.requestPermission();
                  }
                }}
              />
              <div>
                <div className="flex items-center gap-1 font-medium text-white">
                  <BellIcon className="size-3 text-sky-300" />
                  Desktop Alerts
                </div>
                <div className="text-[11px] text-slate-400">Notify when squad finishes</div>
              </div>
            </label>

            <div className="flex items-center justify-between gap-2 rounded-xl border border-white/10 bg-white/[0.02] p-3">
              <label className="flex cursor-pointer items-center gap-2.5">
                <input
                  type="checkbox"
                  className="size-4 accent-emerald-400"
                  checked={prefs.soundChime}
                  onChange={(e) =>
                    updateWarRoomPreferences((prev) => ({
                      ...prev,
                      soundChime: e.target.checked,
                    }))
                  }
                />
                <div>
                  <div className="flex items-center gap-1 font-medium text-white">
                    <Volume2Icon className="size-3 text-emerald-300" />
                    Subtle Chime
                  </div>
                  <div className="text-[11px] text-slate-400">Soft tone on completion</div>
                </div>
              </label>
              <Button type="button" size="xs" variant="ghost" onClick={() => playWarRoomChime()}>
                Test
              </Button>
            </div>
          </div>
        </section>

        {/* Saved Squad Profiles */}
        <section className="space-y-4 rounded-2xl border border-white/10 bg-[#0d1220] p-5">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-sky-300">
                Saved Squad Profiles
              </h3>
              <p className="mt-0.5 text-[11px] text-slate-400">
                Appear as 1-click preset pills on the WarRoom Quick Start screen.
              </p>
            </div>
            <Badge variant="outline">{prefs.savedSquads.length} saved</Badge>
          </div>

          <div className="grid gap-2.5 sm:grid-cols-2">
            {prefs.savedSquads.map((sq) => (
              <div
                key={sq.id}
                className="flex items-start justify-between gap-2 rounded-xl border border-white/10 bg-[#090d16] p-3"
              >
                <div className="min-w-0">
                  <div className="font-semibold text-white">{sq.name}</div>
                  <div className="mt-0.5 text-[11px] text-slate-400">{sq.description}</div>
                  <div className="mt-1.5 flex flex-wrap gap-1 font-mono text-[10px] text-sky-300">
                    {sq.handles.map((h) => (
                      <span
                        key={h}
                        className="rounded-md border border-sky-400/25 bg-sky-500/10 px-1.5 py-0.5"
                      >
                        @{h}
                      </span>
                    ))}
                  </div>
                </div>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() =>
                    updateWarRoomPreferences((prev) => ({
                      ...prev,
                      savedSquads: prev.savedSquads.filter((item) => item.id !== sq.id),
                    }))
                  }
                >
                  <Trash2Icon className="size-3.5 text-rose-300" />
                </Button>
              </div>
            ))}
          </div>

          <form onSubmit={handleAddSquad} className="space-y-2 pt-1">
            <div className="grid gap-2 sm:grid-cols-2">
              <input
                className="h-8 min-w-0 rounded-lg border border-white/10 bg-[#090c14] px-2.5 text-xs text-white"
                placeholder="Profile name (e.g. Fast Review)"
                value={squadName}
                onChange={(e) => setSquadName(e.target.value)}
                required
              />
              <input
                className="h-8 min-w-0 rounded-lg border border-white/10 bg-[#090c14] px-2.5 font-mono text-xs text-white"
                placeholder="Handles (claude, codex, gemini)"
                value={squadHandles}
                onChange={(e) => setSquadHandles(e.target.value)}
                required
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                className="h-8 min-w-[160px] flex-1 rounded-lg border border-white/10 bg-[#090c14] px-2.5 text-xs text-white"
                placeholder="Short description"
                value={squadDesc}
                onChange={(e) => setSquadDesc(e.target.value)}
              />
              <Button type="submit" size="sm" className="shrink-0">
                <PlusIcon className="mr-1 size-3.5" />
                Add
              </Button>
            </div>
          </form>
        </section>

        {/* Custom Mission Playbooks */}
        <section className="space-y-4 rounded-2xl border border-white/10 bg-[#0d1220] p-5">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-violet-300">
                <Wand2Icon className="size-3.5" />
                Custom Mission Playbooks
              </h3>
              <p className="mt-0.5 text-[11px] text-slate-400">
                Reusable 1-click prompt templates shown in every WarRoom welcome view.
              </p>
            </div>
            <Badge variant="outline">{prefs.customPlaybooks.length} custom</Badge>
          </div>

          <div className="space-y-2">
            {prefs.customPlaybooks.map((pb) => (
              <div
                key={pb.id}
                className="flex items-start justify-between gap-3 rounded-xl border border-white/10 bg-[#090d16] p-3"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-white">{pb.title}</span>
                    <Badge variant="outline" className="font-mono text-[10px]">
                      {pb.mode}
                    </Badge>
                  </div>
                  <p className="mt-1 text-[11px] leading-relaxed text-slate-400">{pb.prompt}</p>
                </div>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() =>
                    updateWarRoomPreferences((prev) => ({
                      ...prev,
                      customPlaybooks: prev.customPlaybooks.filter((item) => item.id !== pb.id),
                    }))
                  }
                >
                  <Trash2Icon className="size-3.5 text-rose-300" />
                </Button>
              </div>
            ))}
          </div>

          <form onSubmit={handleAddPlaybook} className="space-y-2 pt-1">
            <div className="grid gap-2 md:grid-cols-3">
              <input
                className="h-8 min-w-0 rounded-lg border border-white/10 bg-[#090c14] px-2.5 text-xs text-white"
                placeholder="Playbook title (e.g. API Contract Check)"
                value={pbTitle}
                onChange={(e) => setPbTitle(e.target.value)}
                required
              />
              <select
                className="h-8 min-w-0 rounded-lg border border-white/10 bg-[#090c14] px-2.5 text-xs text-white"
                value={pbMode}
                onChange={(e) => setPbMode(e.target.value as CustomPlaybook["mode"])}
              >
                <option value="debate">Mode: Blind Debate</option>
                <option value="chat">Mode: Parallel Chat</option>
                <option value="split">Mode: Split & Delegate</option>
              </select>
              <select
                className="h-8 min-w-0 rounded-lg border border-white/10 bg-[#090c14] px-2.5 text-xs text-white"
                value={pbAccent}
                onChange={(e) => setPbAccent(e.target.value as CustomPlaybook["accent"])}
              >
                <option value="sky">Accent: Cyan</option>
                <option value="violet">Accent: Violet</option>
                <option value="emerald">Accent: Emerald</option>
                <option value="amber">Accent: Amber</option>
                <option value="rose">Accent: Rose</option>
              </select>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                className="h-8 min-w-[180px] flex-1 rounded-lg border border-white/10 bg-[#090c14] px-2.5 text-xs text-white"
                placeholder="Prompt template sent to your squad when clicked..."
                value={pbPrompt}
                onChange={(e) => setPbPrompt(e.target.value)}
                required
              />
              <Button type="submit" size="sm" className="shrink-0">
                <PlusIcon className="mr-1 size-3.5" />
                Save Playbook
              </Button>
            </div>
          </form>
        </section>
      </div>
    </SettingsPageContainer>
  );
}
