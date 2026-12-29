/* oxlint-disable t3code/no-untranslated-copy, t3code/no-unreasoned-state-sync, shadcn/no-raw-colors, shadcn/no-arbitrary-values -- Live WarRoom sidebar switcher */
/** First-class live WarRooms switcher rendered directly in the left sidebar above individual threads. */

import * as Option from "effect/Option";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { PlusIcon, UsersIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { isElectron } from "~/env";
import { Badge } from "../components/ui/badge";
import { useSidebarMobile } from "../components/ui/sidebar";
import { cn } from "../lib/utils";
import { usePrimaryEnvironmentId } from "../state/environments";
import { usePreparedConnection } from "../state/session";
import { warRoomRequest, type WarRoom } from "./api";

export const WARROOM_SELECT_EVENT = "warroom:select-room";
export const WARROOM_NEW_EVENT = "warroom:new-room";
export const WARROOM_ROOMS_CHANGED_EVENT = "warroom:rooms-changed";

export function dispatchWarRoomSelect(roomId: number): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(WARROOM_SELECT_EVENT, { detail: { roomId } }));
  }
}

export function dispatchWarRoomNew(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(WARROOM_NEW_EVENT));
  }
}

export function dispatchWarRoomRoomsChanged(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(WARROOM_ROOMS_CHANGED_EVENT));
  }
}

export function SidebarWarRoomsWidget() {
  const navigate = useNavigate();
  const environmentId = usePrimaryEnvironmentId();
  const preparedOption = usePreparedConnection(environmentId);
  const connection = Option.getOrNull(preparedOption);
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const isWarRoomActive = useLocation({
    select: (location) => location.pathname === "/" || location.pathname === "/war-room",
  });

  const [rooms, setRooms] = useState<ReadonlyArray<WarRoom>>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);

  useEffect(() => {
    if (isElectron && connection === null) return;
    let cancelled = false;
    const refresh = () => {
      void warRoomRequest<{ rooms: WarRoom[] }>(connection, "/api/war-room/rooms")
        .then((res) => {
          if (!cancelled) {
            setRooms(res.rooms);
            setSelectedId((prev) => prev ?? res.rooms[0]?.id ?? null);
          }
        })
        .catch(() => undefined);
    };
    refresh();
    const timer = window.setInterval(refresh, 15_000);
    window.addEventListener(WARROOM_ROOMS_CHANGED_EVENT, refresh);
    const onSelect = (ev: Event) => {
      const id = (ev as CustomEvent<{ roomId?: number }>).detail?.roomId;
      if (typeof id === "number") setSelectedId(id);
    };
    window.addEventListener(WARROOM_SELECT_EVENT, onSelect);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener(WARROOM_ROOMS_CHANGED_EVENT, refresh);
      window.removeEventListener(WARROOM_SELECT_EVENT, onSelect);
    };
  }, [connection]);

  const openRoom = (roomId: number) => {
    setSelectedId(roomId);
    if (isMobile) setOpenMobile(false);
    void navigate({ to: "/war-room" }).then(() => {
      dispatchWarRoomSelect(roomId);
    });
  };

  const openNewRoom = () => {
    if (isMobile) setOpenMobile(false);
    void navigate({ to: "/war-room" }).then(() => {
      dispatchWarRoomNew();
    });
  };

  return (
    <div className="px-2.5 pb-2">
      <div
        className={cn(
          "rounded-xl border p-2 transition",
          isWarRoomActive
            ? "border-primary/40 bg-primary/10 shadow-xs"
            : "border-border/75 bg-card/65",
        )}
      >
        <div className="flex items-center justify-between gap-1.5">
          <button
            type="button"
            onClick={() => {
              if (isMobile) setOpenMobile(false);
              void navigate({ to: "/war-room" });
            }}
            className="flex min-w-0 items-center gap-1.5 text-left text-xs font-semibold text-foreground hover:text-primary"
          >
            <UsersIcon className="size-3.5 shrink-0 text-primary" />
            <span className="truncate">WarRooms</span>
            <Badge size="sm" variant={isWarRoomActive ? "default" : "secondary"}>
              {rooms.length}
            </Badge>
          </button>
          <button
            type="button"
            aria-label="New WarRoom"
            onClick={openNewRoom}
            className="inline-flex items-center gap-0.5 rounded-md border border-border/70 bg-background/60 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground transition hover:border-primary/45 hover:text-foreground"
          >
            <PlusIcon className="size-3" />
            New
          </button>
        </div>

        {rooms.length > 0 ? (
          <div className="mt-1.5 max-h-32 space-y-0.5 overflow-y-auto">
            {rooms.slice(0, 6).map((r) => {
              const active = isWarRoomActive && selectedId === r.id;
              return (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => openRoom(r.id)}
                  className={cn(
                    "flex w-full items-center gap-1.5 rounded-lg px-2 py-1 text-left text-[11px] transition",
                    active
                      ? "bg-primary/20 font-semibold text-foreground"
                      : "text-muted-foreground hover:bg-accent/55 hover:text-foreground",
                  )}
                >
                  <span
                    className={cn(
                      "size-1.5 shrink-0 rounded-full",
                      r.status === "running" ? "bg-sky-400 animate-pulse" : "bg-emerald-400/80",
                    )}
                  />
                  <span className="min-w-0 flex-1 truncate">{r.name}</span>
                  {r.mode === "implement" ? (
                    <span className="shrink-0 font-mono text-[9px] text-amber-300">W</span>
                  ) : null}
                </button>
              );
            })}
          </div>
        ) : (
          <button
            type="button"
            onClick={openNewRoom}
            className="mt-1.5 w-full rounded-lg border border-dashed border-border/70 px-2 py-1 text-center text-[11px] text-muted-foreground transition hover:border-primary/50 hover:text-foreground"
          >
            + Assemble your first squad
          </button>
        )}
      </div>
    </div>
  );
}
