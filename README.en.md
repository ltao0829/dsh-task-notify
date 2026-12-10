# dsh-task-notify

**Lifecycle governance and multi-channel notifications for AI coding agents — built for DeepSeek Harness 0.2.**

[![CI](https://github.com/ltao0829/dsh-task-notify/actions/workflows/ci.yml/badge.svg)](https://github.com/ltao0829/dsh-task-notify/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/@ltao0829/dsh-task-notify)](https://www.npmjs.com/package/@ltao0829/dsh-task-notify)
[![npm downloads](https://img.shields.io/npm/dm/@ltao0829/dsh-task-notify)](https://www.npmjs.com/package/@ltao0829/dsh-task-notify)
[![License: BSD-3-Clause](https://img.shields.io/badge/License-BSD--3--Clause-blue.svg)](./LICENSE)

[简体中文](./README.md) · **English**

Get notified the moment a long-running agent task **completes**, **fails**, settles a **background job**, needs **human input** (approval / plan review / question), or hits a **runtime anomaly** — across cross-platform host OS alerts, interactive toasts, audio cues, `(N)` title badges, persistent inbox & away catch-up digests, and HMAC-signed webhooks.

## Features

- **Five lifecycle & anomaly triggers** — Turn completion, background job completion (`completed` / `failed` / `killed`), review needed (approval / plan review / question), failures, and a **non-destructive runtime anomaly watchdog** (`stall`, `tool-loop`, `compaction-loop`, `pending-stale` — alert-only, never kills or aborts running tasks).
- **Unified cross-platform host native notifications** — Native OS backends for **Windows** (WinRT Toast), **macOS** (`osascript` via safe `argv`), and **Linux** (`notify-send` / D-Bus `gdbus`) keep delivering even when browser tabs are minimized or closed, with `auto` / `host` / `browser` loopback deduplication.
- **Conditional filtering & smart routing engine** — Suppress trivial quick turns via `minDurationSeconds` and route events top-to-bottom by workspace wildcard (`cwdPattern`), keywords (`keywordPattern`), event kinds, and duration into `silent`, `toast-only`, `standard`, or `urgent` (bypasses quiet hours & focus suppression). Templates support `{title}`, `{session}`, `{kind}`, `{cwd}`, and `{duration}`.
- **Burst coalescing, persistent inbox & away catch-up digest** — Batch rapid completions inside `0–30s`, keep a bounded host inbox (`<DSH_HOME>/storages/dsh-task-notify/inbox.json`), automatically ack alerts for focused `mainView` sessions, and pop an **away catch-up digest** upon returning.
- **Multi-tier timeout escalation & host-only HMAC webhooks** — Escalate unattended unread alerts by initial delay, repeat interval, max attempts (1–3), and priority scope, automatically canceling once acknowledged. Supports Generic JSON, Bark, Feishu, DingTalk, WeCom, and Slack payloads with `X-DSH-Task-Notify-Signature` (`HMAC-SHA256`) and strict HTTPS/loopback SSRF validation.
- **Strict secret boundary** — Webhook URLs and HMAC secrets are persisted **exclusively on host disk** (`webhook-secret.json`, `0o600` best-effort) — never saved to browser `localStorage`, never included in exported JSON backups, and never returned unmasked over HTTP.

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
dsh plugin --profile <web|desktop> add @ltao0829/dsh-task-notify@^1.0.0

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

Or remove it from **Settings → Plugins** in the desktop app. To clear local state, remove `dsh.taskNotify.v3` / `dsh.taskNotify.inbox.v1` from `localStorage` and `<DSH_HOME>/storages/dsh-task-notify/` on host disk.

</details>

## Configuration

All settings live under **Settings → Plugins → Task completion reminder** (stored in `dsh.taskNotify.v3` with automatic `v2` migration; host persists only inbox history and masked-isolated webhook credentials):

| Group | Defaults | Description |
| --- | --- | --- |
| Events & subagents | On | Master toggle, turn completion, background job, watch all sessions (off), review needed, failures, runtime anomaly alerts, ignore subagents |
| Inbox & away digest | Enabled | Filter by all / unread / failure / anomaly / review, mark read or clear synced with `/api/task-notify/inbox*`, away catch-up summary toast |
| Filtering & routing rules | Empty | Global `minDurationSeconds`, burst coalescing (`0–30s`), presets, and ordered wildcard/keyword routing rules |
| Runtime anomaly watchdog | 10m / 4 / 3 / 5m | Non-destructive thresholds for `stall`, `tool-loop`, `compaction-loop`, and `pending-stale` (`0` disables any check) |
| Escalation & webhook | Off / 5m / 15m / 2 | Multi-tier timeout escalation policy + 6-format `HMAC-SHA256` webhook stored strictly on host |
| Channels & focus | Auto dedup / Always | OS channel preference (`auto` / `host` / `browser`), `(N)` title unread badge, and focus policy |
| Sound & templates | None / Bottom right / 5s | Five sound presets + custom URL, 4 corners, `3–15s` duration, 5 placeholders (`{title}` `{session}` `{kind}` `{cwd}` `{duration}`) |
| Quiet hours & backup | Off / empty | Overnight quiet window, live session mute chips, JSON export/import (excludes webhook secrets), and reset |

## Development & Links

```sh
pnpm install
pnpm run build          # builds lib/index.js & lib/client.js (must run before pnpm test)
pnpm run typecheck
pnpm test
pnpm run coverage
pnpm run verify:profile # tests pack + install + web boot in an isolated DSH_HOME
```

- [简体中文 README](./README.md) · [Changelog](./CHANGELOG.md) · [Contributing](./CONTRIBUTING.md) · [Security](./SECURITY.md) · [Verification Evidence](./docs/verification-evidence.md) · [BSD-3-Clause License](./LICENSE)

## Star

If `dsh-task-notify` helps you stay focused without babysitting long-running agent tasks, please give the project a star on GitHub: [⭐ Star `ltao0829/dsh-task-notify`](https://github.com/ltao0829/dsh-task-notify).
