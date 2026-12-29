# WarRoom Fork Guide

WarRoom is a local-first multi-agent command center built as a thin-seam fork of `pingdotgg/t3code`.

## Architecture & Upstream Seam

All WarRoom features live in isolated directories:

- **Backend + SQLite + MCP tools:** `apps/server/src/war-room/`
  - Stored in `<stateDir>/war-room.sqlite` (never modifies `statev2.sqlite`)
- **Frontend UI + SSE client:** `apps/web/src/war-room/` + `apps/web/src/routes/_chat.war-room.tsx`
- **Windows packaging helpers:** `scripts/build-warroom-win.ps1`, `scripts/ensure-win-resedit-retry.mjs`

Minimal upstream touchpoints:

- `apps/server/src/server.ts` (provide `WarRoomService.layer` & mount `WarRoomHttp.layer`)
- `apps/server/src/mcp/McpHttpServer.ts` (register `WarRoomToolkit` when `WarRoomService` is present)
- `apps/web/src/components/sidebar/SidebarChrome.tsx` & `mainAppLocation.ts` (sidebar entry)
- `apps/web/src/components/CommandPalette.tsx` (`Open War Room` command)
- Desktop branding (`apps/desktop/package.json`, `DesktopEnvironment.ts`, `DesktopUserData.ts`, `T3Wordmark.tsx`, `scripts/build-desktop-artifact.ts`, icon assets)

## Syncing Upstream T3 Code Updates

```powershell
git fetch upstream
git checkout feat/war-room
git merge upstream/main
```

Because WarRoom logic is isolated under `war-room/`, upstream merges typically touch only the 5 seam files above.

## Building the Windows x64 Standalone Installer

```powershell
powershell -ExecutionPolicy Bypass -File scripts/build-warroom-win.ps1
```

Output: `release/WarRoom-Setup-<version>-x64.exe`

## Running WarRoom Unit Tests

```powershell
$env:PATH = "$env:LOCALAPPDATA\vite-plus\bin;$env:PATH"
Set-Location apps\server
vp test run src/war-room/warRoom.test.ts
```
