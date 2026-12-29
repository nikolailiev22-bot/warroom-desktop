/** LocalStorage-backed WarRoom preferences: Saved Squad Profiles, Custom Playbooks, Guardrails, and Alerts. */

import { useSyncExternalStore } from "react";
import { mSource, msg } from "gt-react";

export interface SavedSquadProfile {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly handles: ReadonlyArray<string>;
}

export interface CustomPlaybook {
  readonly id: string;
  readonly title: string;
  readonly mode: "chat" | "debate" | "split";
  readonly prompt: string;
  readonly accent: "sky" | "violet" | "emerald" | "amber" | "rose";
}

export interface WarRoomPreferences {
  readonly defaultMaxHops: number;
  readonly defaultFastDebate: boolean;
  readonly defaultBranchPrefix: string;
  readonly desktopNotifications: boolean;
  readonly soundChime: boolean;
  readonly savedSquads: ReadonlyArray<SavedSquadProfile>;
  readonly customPlaybooks: ReadonlyArray<CustomPlaybook>;
}

const STORAGE_KEY = "warroom:preferences:v1";

export const DEFAULT_WARROOM_PREFERENCES: WarRoomPreferences = {
  defaultMaxHops: 3,
  defaultFastDebate: false,
  defaultBranchPrefix: "war-room/",
  desktopNotifications: true,
  soundChime: false,
  savedSquads: [
    {
      id: "full-trio",
      name: "Full Trio",
      description: mSource(msg("Claude + Codex + Gemini for architecture, code & review")),
      handles: ["claude", "codex", "gemini"],
    },
    {
      id: "fast-duo",
      name: "Fast Duo",
      description: mSource(msg("Claude + Codex for quick implementation & adversarial critique")),
      handles: ["claude", "codex"],
    },
    {
      id: "security-council",
      name: "Security Council",
      description: mSource(msg("All available models auditing in parallel")),
      handles: ["claude", "codex", "gemini", "copilot"],
    },
  ],
  customPlaybooks: [
    {
      id: "perf-profile",
      title: mSource(msg("Performance Bottleneck Hunt")),
      mode: "debate",
      prompt:
        "Inspect this codebase for the top 3 CPU, memory, I/O, or database latency bottlenecks. Cite exact files and propose measurable fixes.",
      accent: "amber",
    },
  ],
};

const listeners = new Set<() => void>();
let cachedRaw: string | null = null;
let cachedValue: WarRoomPreferences = DEFAULT_WARROOM_PREFERENCES;

function readPreferences(): WarRoomPreferences {
  if (typeof window === "undefined") return DEFAULT_WARROOM_PREFERENCES;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === cachedRaw) return cachedValue;
    cachedRaw = raw;
    if (!raw) {
      cachedValue = DEFAULT_WARROOM_PREFERENCES;
      return cachedValue;
    }
    const parsed = JSON.parse(raw) as Partial<WarRoomPreferences>;
    cachedValue = {
      defaultMaxHops:
        typeof parsed.defaultMaxHops === "number" && parsed.defaultMaxHops >= 0
          ? Math.min(20, Math.floor(parsed.defaultMaxHops))
          : DEFAULT_WARROOM_PREFERENCES.defaultMaxHops,
      defaultFastDebate:
        typeof parsed.defaultFastDebate === "boolean"
          ? parsed.defaultFastDebate
          : DEFAULT_WARROOM_PREFERENCES.defaultFastDebate,
      defaultBranchPrefix:
        typeof parsed.defaultBranchPrefix === "string" && parsed.defaultBranchPrefix.trim()
          ? parsed.defaultBranchPrefix.trim()
          : DEFAULT_WARROOM_PREFERENCES.defaultBranchPrefix,
      desktopNotifications:
        typeof parsed.desktopNotifications === "boolean"
          ? parsed.desktopNotifications
          : DEFAULT_WARROOM_PREFERENCES.desktopNotifications,
      soundChime:
        typeof parsed.soundChime === "boolean"
          ? parsed.soundChime
          : DEFAULT_WARROOM_PREFERENCES.soundChime,
      savedSquads: Array.isArray(parsed.savedSquads)
        ? parsed.savedSquads
        : DEFAULT_WARROOM_PREFERENCES.savedSquads,
      customPlaybooks: Array.isArray(parsed.customPlaybooks)
        ? parsed.customPlaybooks
        : DEFAULT_WARROOM_PREFERENCES.customPlaybooks,
    };
    return cachedValue;
  } catch {
    return DEFAULT_WARROOM_PREFERENCES;
  }
}

export function updateWarRoomPreferences(
  updater: (prev: WarRoomPreferences) => WarRoomPreferences,
): WarRoomPreferences {
  const next = updater(readPreferences());
  if (typeof window !== "undefined") {
    try {
      const serialized = JSON.stringify(next);
      window.localStorage.setItem(STORAGE_KEY, serialized);
      cachedRaw = serialized;
      cachedValue = next;
    } catch {
      cachedValue = next;
    }
  } else {
    cachedValue = next;
  }
  for (const listener of listeners) listener();
  return next;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (ev: StorageEvent) => {
    if (ev.key === STORAGE_KEY) listener();
  };
  if (typeof window !== "undefined") {
    window.addEventListener("storage", onStorage);
  }
  return () => {
    listeners.delete(listener);
    if (typeof window !== "undefined") {
      window.removeEventListener("storage", onStorage);
    }
  };
}

export function useWarRoomPreferences(): WarRoomPreferences {
  return useSyncExternalStore(subscribe, readPreferences, () => DEFAULT_WARROOM_PREFERENCES);
}

/** Plays a subtle 180ms two-note harmonic chime using Web Audio API (no external audio assets). */
export function playWarRoomChime(): void {
  if (typeof window === "undefined") return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const notes = [587.33, 880];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + idx * 0.08);
      gain.gain.setValueAtTime(0.001, now + idx * 0.08);
      gain.gain.exponentialRampToValueAtTime(0.06, now + idx * 0.08 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.08 + 0.16);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.08);
      osc.stop(now + idx * 0.08 + 0.18);
    });
    window.setTimeout(() => void ctx.close().catch(() => undefined), 400);
  } catch {
    // Audio playback may be blocked until user interaction.
  }
}

export function notifyWarRoomEvent(title: string, body: string): void {
  const prefs = readPreferences();
  if (prefs.soundChime) playWarRoomChime();
  if (!prefs.desktopNotifications || typeof window === "undefined") return;
  if (typeof Notification === "undefined" || !document.hidden) return;
  if (Notification.permission === "granted") {
    try {
      const notification = new Notification(title, { body });
      void notification;
    } catch {
      // Ignore notification errors in restricted contexts.
    }
  } else if (Notification.permission === "default") {
    void Notification.requestPermission().then((perm) => {
      if (perm === "granted") {
        try {
          const notification = new Notification(title, { body });
          void notification;
        } catch {
          // Ignore.
        }
      }
    });
  }
}
