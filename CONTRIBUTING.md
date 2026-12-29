# Contributing to WarRoom Desktop

Thank you for your interest in contributing to **WarRoom Desktop**!

WarRoom Desktop is an independent, local-first multi-agent engineering desktop app maintained at
[nikolailiev22-bot/warroom-desktop](https://github.com/nikolailiev22-bot/warroom-desktop).

## Ways to Contribute

- **Bug reports:** Open an issue with clear reproduction steps, OS/version info, and relevant logs.
- **Feature ideas & UX polish:** Open an issue describing the workflow you want to improve.
- **Pull requests:** Bug fixes, WarRoom multi-agent features, custom themes, provider improvements, and documentation updates are welcome.

## Local Development Setup

```bash
vp install
node scripts/dev-runner.ts dev
```

## Before Opening a Pull Request

Please verify your changes pass tests, TypeScript checks, and formatting/linting:

```bash
# WarRoom server test suites
vp run --filter @t3tools/server test run src/war-room/warRoom.test.ts src/war-room/gitIntegration.test.ts src/war-room/httpIntegration.test.ts src/war-room/mcpAndEdgeCases.test.ts

# Monorepo typecheck
./node_modules/.bin/effect-tsgo vp check --no-lint --no-fmt
```

- Keep pull requests focused and include before/after screenshots for UI changes.
- Respect [NOTICE.md](./NOTICE.md) and [TRADEMARK.md](./TRADEMARK.md): do not add upstream T3 Code branding or logos.
