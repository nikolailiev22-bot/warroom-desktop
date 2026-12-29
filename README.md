<p align="center">
  <img src="./assets/warroom/warroom-icon.png" width="92" height="92" alt="WarRoom logo" />
</p>

<h1 align="center">WarRoom</h1>

<p align="center">
  <strong>Local-first multi-agent command center for software engineering.</strong><br/>
  Orchestrate Claude Code, OpenAI Codex, Google Antigravity, Gemini CLI, and GitHub Copilot together in one room on one repository.
</p>

<p align="center">
  <a href="https://github.com/nikolailiev22-bot/warroom-desktop/releases">Download Windows Installer</a> ·
  <a href="#key-features">Key Features</a> ·
  <a href="#supported-providers">Supported Providers</a> ·
  <a href="#build-from-source">Build from Source</a>
</p>

> **Unofficial Fork Notice:** WarRoom is an independent, unofficial desktop application derived from the MIT-licensed T3 Code source code. WarRoom is **not** affiliated with, endorsed by, sponsored by, or maintained by T3 Tools, Inc. All T3 Code trademarks, logos, themes, and branding have been replaced with WarRoom's own branding. The original MIT license is preserved in [LICENSE](./LICENSE).

---

## Why WarRoom?

Instead of switching between disconnected AI chat windows and copy-pasting architecture decisions between models, **WarRoom** puts your entire AI engineering squad into a single local workspace with isolated Git worktrees, peer reviews, verification gates, and shared local memory.

## Key Features

### Multi-Agent Collaboration & Blind Adversarial Debate

- **Shared Command Deck:** Route prompts to `@all` or individual models (`@claude`, `@codex`, `@antigravity`, `@gemini`, `@copilot`) with side-by-side Compare cards, model-colored accents, live streaming previews, Copy, Retry, Critique, Pin, and `→ Task` actions.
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
