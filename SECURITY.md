# Security — WarRoom Desktop

> **Note:** WarRoom Desktop is an independent open-source project maintained at
> [nikolailiev22-bot/warroom-desktop](https://github.com/nikolailiev22-bot/warroom-desktop).
> T3 Tools, Inc. is **not** affiliated with or responsible for WarRoom Desktop.

## Reporting a Vulnerability

Please report security issues privately using GitHub Security Advisories:

- https://github.com/nikolailiev22-bot/warroom-desktop/security/advisories/new

See [.github/SECURITY.md](.github/SECURITY.md) for disclosure guidance.

## Security Model Overview

WarRoom Desktop runs a local backend server as the current OS user to coordinate local AI coding CLIs, terminals, and Git worktrees:

- **Local Authentication:** API and WebSocket routes require authenticated session credentials (Bearer / DPoP tokens or paired session cookies).
- **Local-First Credentials:** AI provider logins and API keys remain inside each CLI's own local profile and OS credential store — never synced to Git or bundled into installers.
- **Database Isolation:** WarRoom state (rooms, messages, tasks, ADRs, scratchpads, and FTS5 Project Memory) is stored locally in `war-room.sqlite`, isolated from other application state.
- **Execution Guardrails:**
  - `DISCUSS` mode enforces read-only planning mode on supported providers.
  - `IMPLEMENT` mode enforces a single-writer lock on shared checkouts or isolates parallel coding tasks into separate Git worktrees.
  - Untrusted rendered Markdown and previews must not execute scripts in the desktop renderer or access Electron IPC / Node APIs.

## High-Priority Security Findings

1. **Authentication bypass or scope escalation** on any HTTP, WebSocket, or MCP route.
2. **Credential or token leakage** into logs, traces, error messages, or untrusted origins.
3. **Client-side script execution (XSS / RCE)** from rendered Markdown, agent output, or attachments into Electron renderer / IPC.
4. **Path traversal or unauthorized writes** outside expected workspace / attachment boundaries.
