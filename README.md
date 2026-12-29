<p align="center">
  <img src="./assets/warroom/warroom-icon.png" width="92" height="92" alt="WarRoom logo" />
</p>

<h1 align="center">WarRoom Desktop</h1>

<p align="center">
  <strong>Local-first multi-agent command center for software engineering.</strong><br/>
  Orchestrate Claude Code, OpenAI Codex, Google Antigravity, Gemini CLI, and GitHub Copilot together in one room on one repository.
</p>

<p align="center">
  <a href="https://github.com/nikolailiev22-bot/warroom-desktop/releases/latest">
    <img src="https://img.shields.io/github/v/release/nikolailiev22-bot/warroom-desktop?style=flat-square&color=38bdf8&label=Release" alt="Latest Release" />
  </a>
  <a href="./LICENSE">
    <img src="https://img.shields.io/github/license/nikolailiev22-bot/warroom-desktop?style=flat-square&color=10b981" alt="MIT License" />
  </a>
  <img src="https://img.shields.io/badge/Platform-Windows%20x64-0284c7?style=flat-square" alt="Windows x64" />
  <img src="https://img.shields.io/badge/Architecture-Local--First%20%7C%20SQLite%20FTS5-6366f1?style=flat-square" alt="Local-First SQLite FTS5" />
</p>

<p align="center">
  <a href="https://github.com/nikolailiev22-bot/warroom-desktop/releases">Download Windows Installer</a> ·
  <a href="#how-it-works">How It Works</a> ·
  <a href="#key-features">Key Features</a> ·
  <a href="#supported-providers">Supported Providers</a> ·
  <a href="#build-from-source">Build from Source</a>
</p>

> **Unofficial Fork Notice:** WarRoom is an independent, unofficial desktop application derived from the MIT-licensed T3 Code source code. WarRoom is **not** affiliated with, endorsed by, sponsored by, or maintained by T3 Tools, Inc. All T3 Code trademarks, logos, themes, and branding have been replaced with WarRoom's own branding. The original MIT license is preserved in [LICENSE](./LICENSE).

---

## Screenshots

<p align="center">
  <img src="./assets/warroom/screenshot-command-deck.png" alt="WarRoom Command Deck with side-by-side Compare cards, Synthesize Winner, Review Local Diff, and Mission Log drawer" width="100%" />
  <br/>
  <em>WarRoom Command Deck: left-sidebar WarRooms switcher, side-by-side Compare wave with model-colored accents, Wave Synthesize Winner, Review Local Diff, and collapsible Mission Log drawer.</em>
</p>

<p align="center">
  <img src="./assets/warroom/screenshot-control-center.png" alt="WarRoom Control Center Settings with Saved Squad Profiles and Custom Mission Playbooks" width="100%" />
  <br/>
  <em>Control Center → WarRoom Settings: Saved Squad Profiles, Custom Mission Playbooks, Debate Guardrails, Alerts, and JSON Config Export/Import.</em>
</p>

---

## Why WarRoom?

Instead of switching between disconnected AI chat windows and copy-pasting architecture decisions between models, **WarRoom** puts your entire AI engineering squad into a single local workspace with isolated Git worktrees, peer reviews, verification gates, and shared local memory.

## How It Works

```mermaid
flowchart LR
    User["Your Prompt / Goal"] --> Deck["WarRoom Command Deck"]
    Deck --> Debate["Blind Adversarial Debate<br/>(R1 → R2 → Chairman's Verdict)"]
    Deck --> Split["Split & Delegate<br/>(Disjoint File Lanes)"]
    Split --> WT["Isolated Git Worktrees<br/>+ Verify Gate"]
    WT --> Review["Peer Review & Auto Fix-Loop<br/>→ Diff → Merge / PR"]
    Debate --> Memory["2-Tier Local SQLite FTS5 Memory<br/>(Scratchpad + Project Vault + ADRs)"]
    Review --> Memory
```

---

## Key Features

### Multi-Agent Collaboration & Blind Adversarial Debate

- **Shared Command Deck:** Route prompts to `@all` or individual models (`@claude`, `@codex`, `@antigravity`, `@gemini`, `@copilot`) with side-by-side Compare cards, model-colored top accent bars, live streaming previews, Copy, Retry, Critique, Pin, and `→ Task` actions.
- **Blind Adversarial Debate:** Run independent parallel Round 1 positions, Round 2 peer rebuttals, and a gold-bordered **Chairman's Verdict** synthesis without groupthink — or toggle **Fast Debate** to skip Round 2.
- **Wave "Synthesize Winner":** Compare parallel model answers side-by-side and invoke a lead judge in one click to synthesize the winning plan.
- **1-Click "Review Local Diff":** Pull your current uncommitted Git changes straight into the room for multi-model review before committing.
- **External Model Reply Bridge:** Copy formatted room context to any external AI chat (such as Gemini Desktop App, ChatGPT web, or Claude web) and paste its reply back into WarRoom as an attributed card for peer critique or memory pinning.

### 2-Tier Free Local Shared Memory (SQLite FTS5)

- **Live Room Working Scratchpad:** Auto-updated after syntheses and verdicts, injected into every turn so newly joined models sync instantly.
- **Project Memory Vault:** Store repo-wide conventions, architecture rules, gotchas, and API contracts inherited automatically across every WarRoom on the same repository — with 1-click **Sync `.warroom/memory.md`**.
- **Room ADRs & Cross-Room FTS5 Recall:** Pin room Architecture Decision Records, promote ADRs to the Project Vault, and search across all past rooms locally with SQLite FTS5 (zero cloud cost, 100% isolated in `war-room.sqlite`).
- **Built-in WarRoom MCP Tools:** Agents can query and update the room mid-turn (`warroom_list_rooms`, `warroom_read_feed`, `warroom_post_message`, `warroom_create_task`, `warroom_request_review`, `warroom_search_memory`, `warroom_save_project_memory`).

### Parallel Git Worktree Pipeline & Safety Guards

- **Split & Delegate:** Break high-level goals across models into isolated Git worktrees with file-ownership lanes.
- **5-Stage Task Pipeline:** Track each task through `Open → Running → Verified → Reviewed → Merged` with configurable verification gates (`pnpm test`, `pytest`, etc.), multi-lens council reviews, auto fix-loops, inline unified diffs, merge radar, 1-click GitHub PR creation, and safe **Undo Merge**.
- **Provider-Level Read-Only Safety:** `DISCUSS` turns enforce read-only planning mode, and `IMPLEMENT` mode enforces a single-writer lock on shared checkouts.
- **Non-Git Folder Guard:** Detect non-Git folders upfront with 1-click **Initialize Git Repo**.

### Mission Control UX, Settings & Signature Themes

- **First-Class Left Sidebar `WarRooms` Switcher** & collapsible right-hand **Mission Log** audit drawer.
- **Control Center → WarRoom Settings:** Configure Saved Squad Profiles, Custom Mission Playbooks, debate guardrails, desktop alerts + subtle completion chime, and **Export / Import JSON** config presets.
- **8 Signature WarRoom Themes (Light & Dark):** _WarRoom Command_, _Aegis Obsidian_, _Cobalt Pulse_, _Solar Forge_, _Emerald Ops_, _Crimson Vanguard_, _Violet Citadel_, and _Nordic Frost_ in **Settings → Appearance**.

---

## Keyboard Shortcuts & Slash Commands

| Command / Shortcut                   | Action                                                           |
| :----------------------------------- | :--------------------------------------------------------------- |
| `/debate <topic>`                    | Launch a Blind Adversarial Debate (R1 → R2 → Chairman's Verdict) |
| `/split <goal>`                      | Split a goal into parallel Git worktree tasks across your squad  |
| `/writer @handle`                    | Assign the single-writer lock in `IMPLEMENT` mode                |
| `/stop`                              | Stop active model turns and cancel queued hops                   |
| `Ctrl + 1` / `Ctrl + 2` / `Ctrl + 3` | Switch between **Chat**, **Tasks**, and **Memory** tabs          |
| `Ctrl + Shift + D`                   | Toggle **Blind Debate** mode in the composer                     |
| `Esc`                                | Dismiss active pickers, drawers, or popovers                     |

---

## Supported Providers

WarRoom runs locally using your existing CLI logins or API keys — no WarRoom subscription or middleman proxy required:

| Provider                                | How It Connects                     | Notes                                                   |
| :-------------------------------------- | :---------------------------------- | :------------------------------------------------------ |
| **Claude Code** (`@claude`)             | Local `claude` CLI                  | Full file editing, shell, MCP tools                     |
| **OpenAI Codex** (`@codex`)             | Local `codex` CLI / ChatGPT sign-in | Full file editing, shell, MCP tools                     |
| **Google Antigravity** (`@antigravity`) | Local `agy` CLI                     | Uses your Google AI / Antigravity pool                  |
| **Gemini CLI** (`@gemini`)              | ACP Registry (`@google/gemini-cli`) | Separate pool via Google AI Studio API key or Vertex AI |
| **GitHub Copilot** (`@copilot`)         | Local Copilot CLI                   | Fast peer review & code tasks                           |
| **Any ACP Agent**                       | Built-in ACP Registry               | Add additional ACP-compatible coding agents             |
| **External Chat Apps**                  | Built-in **External Reply** bridge  | Manual copy-context / paste-reply workflow              |

---

## Install (Windows)

1. Download the latest `WarRoom-Setup-*-x64.exe` from [GitHub Releases](https://github.com/nikolailiev22-bot/warroom-desktop/releases).
2. Run the installer — WarRoom installs cleanly into `%LOCALAPPDATA%\Programs\warroom\WarRoom.exe` with an isolated profile and database (`%USERPROFILE%\.t3\userdata\war-room.sqlite`).
3. Open **Settings → Agents → Providers** to connect your preferred local AI CLIs, then open **WarRoom** from the left sidebar.

> **Windows SmartScreen Note:** Because WarRoom Desktop is an unsigned community open-source build, Windows Defender SmartScreen may display a prompt on first launch. Click **More info → Run anyway**, verify the **SHA256 checksum** listed on the [Releases page](https://github.com/nikolailiev22-bot/warroom-desktop/releases), or build the installer directly from source below.

---

## Build from Source

### Prerequisites

- Node.js 22+ (or [Vite+ / `vp`](https://viteplus.dev))
- Git

### Development Mode

```bash
vp install
node scripts/dev-runner.ts dev
```

### Build Windows x64 NSIS Installer

```powershell
powershell -ExecutionPolicy Bypass -File scripts/build-warroom-win.ps1
```

### Run WarRoom Test Suites

```bash
vp run --filter @t3tools/server test run src/war-room/warRoom.test.ts src/war-room/gitIntegration.test.ts src/war-room/httpIntegration.test.ts src/war-room/mcpAndEdgeCases.test.ts
```

---

## Privacy & Local Storage

WarRoom is **100% local-first**:

- Provider credentials stay strictly inside each CLI's own local profile and your OS credential store.
- WarRoom rooms, messages, tasks, ADRs, and FTS5 Project Memory live locally on your machine in `war-room.sqlite`.

## License

Licensed under the [MIT License](./LICENSE) — Copyright (c) 2026 Nikola Iliev (WarRoom Desktop) and Copyright (c) 2026 T3 Tools Inc. (original MIT-licensed T3 Code base). See [NOTICE.md](./NOTICE.md) and [WARROOM_FORK.md](./WARROOM_FORK.md) for attribution and architecture details.
