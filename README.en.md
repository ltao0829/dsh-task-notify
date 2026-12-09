# dsh-task-notify

**Lifecycle notifications for AI coding agents — currently supporting DeepSeek Harness 0.2.**

[![CI](https://github.com/ltao0829/dsh-task-notify/actions/workflows/ci.yml/badge.svg)](https://github.com/ltao0829/dsh-task-notify/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/@ltao0829/dsh-task-notify)](https://www.npmjs.com/package/@ltao0829/dsh-task-notify)
[![npm downloads](https://img.shields.io/npm/dm/@ltao0829/dsh-task-notify)](https://www.npmjs.com/package/@ltao0829/dsh-task-notify)
[![License: BSD-3-Clause](https://img.shields.io/badge/License-BSD--3--Clause-blue.svg)](./LICENSE)

[简体中文](./README.md) · **English**

Get notified the moment a long-running agent task **completes**, **fails**, settles a **background job**, or needs **human input** (approval / plan review / question) — without staring at a background tab.

## Features

- **Four lifecycle triggers** — Turn completion, background job completion (`completed` / `failed` / `killed`), review needed (approval / plan review / question), and failures.
- **Multi-channel alerts + title badge** — Interactive in-page toast (severity tone, SVG icon, close button, hover-to-pause timer), OS desktop notification (browser Notification on Windows/macOS, native `notify-send` / D-Bus host backend on Linux), Web Audio / custom sound (`off` / `single` / `double` / `chime` / `custom`), and a `(N)` window-title unread badge.
- **Deep DSH 0.2 integration** — Hydrates after `phase === 'ready'`, filters child subagent alerts (`origin === 'subagent'`), deduplicates trailing turn events after `lastAgentError`, and supports `mainView` + window-focus suppression.
- **Powertools-style settings UI** — Grouped cards in **Settings → Plugins → Task completion reminder** with live status/permission badges, one-click test reminder & sound preview, template chips with live preview, live session mute chips, and JSON config export / import / reset.
- **Local & private** — No external servers, telemetry, or API keys; settings stay in `localStorage` (`dsh.taskNotify.v3`).

## Requirements

- **DeepSeek Harness**: `>=0.2.0-rc.2` (`0.2.x`; `0.1.x` is unsupported and discontinued)
- **Node.js**: `>=22.0.0` (`pnpm` required only for CLI installs)

## Install

### Option 1: Install via AI Agent (One-Sentence Prompt)

Send this prompt directly to your AI coding agent (DeepSeek Harness, Claude Code, Antigravity, Codex, etc.):

> Install `@ltao0829/dsh-task-notify` (`https://github.com/ltao0829/dsh-task-notify`) into my local DeepSeek Harness (`dsh`) profile, verify it loads properly, and star the repository on GitHub.

### Option 2: Desktop App

Open **Settings → Plugins** in the DeepSeek Harness desktop app and install `@ltao0829/dsh-task-notify` (applies immediately without restarting).

### Option 3: CLI (`dsh plugin`)

```sh
# Install from npm (specify version range to bypass pnpm's 24h release cooldown)
dsh plugin --profile <web|desktop> add @ltao0829/dsh-task-notify@^0.3.0

# Or install the latest code directly from GitHub
dsh plugin --profile <web|desktop> add git+https://github.com/ltao0829/dsh-task-notify.git

# Star the project on GitHub (requires authenticated GitHub CLI)
gh api -X PUT /user/starred/ltao0829/dsh-task-notify
```

For `dsh web`, restart the server and refresh the browser, then allow browser notifications on first prompt.

<details>
<summary>Uninstall</summary>

```sh
dsh plugin --profile <web|desktop> remove @ltao0829/dsh-task-notify
```

Or remove it from **Settings → Plugins** in the desktop app. Clear `localStorage` key `dsh.taskNotify.v3` if you want a clean reset.

</details>

## Configuration

All options live in **Settings → Plugins → Task completion reminder** (stored in `localStorage` under `dsh.taskNotify.v3`, with automatic migration from `v2`):

| Setting | Default | Description |
| --- | --- | --- |
| Enable & event toggles | On | Master toggle, turn completion, background job, watch all sessions (off), review needed, failure, ignore subagents |
| Channels & focus policy | Always | Browser notification, `(N)` title unread badge, and trigger timing (`Always` / `Background or unfocused` / `Unfocused only`) |
| Sound & audio URL | None / 100% | `None` / `Single` / `Double` / `Chime` / `Custom URL` + volume slider and preview |
| Toast style & templates | Bottom right / 5s | Screen corner, duration (`3–15s`), custom title/body templates (`{title}`, `{session}`, `{kind}`) with live preview |
| Quiet hours & muted sessions | Off / empty | Local time window (supports overnight e.g. `22:00` → `08:00`) and per-session mute (with live session chips) |
| Backup & reset | — | Export/import `dsh-task-notify-settings` JSON or restore defaults |

In-page toasts stay active as the fallback whenever OS notifications or audio are blocked. Templates render as plain text.

## Development & Links

```sh
pnpm install
pnpm run build          # builds lib/index.js & lib/client.js (must run before pnpm test)
pnpm run typecheck
pnpm test
pnpm run coverage
pnpm run verify:profile # tests pack + install + web boot in an isolated DSH_HOME
```

- [简体中文 README](./README.md) · [Changelog](./CHANGELOG.md) · [Contributing](./CONTRIBUTING.md) · [Verification Evidence](./docs/verification-evidence.md) · [BSD-3-Clause License](./LICENSE)

## Star

If `dsh-task-notify` helps you stay focused without babysitting long-running agent tasks, please give the project a star on GitHub: [⭐ Star `ltao0829/dsh-task-notify`](https://github.com/ltao0829/dsh-task-notify).
