/**
 * Shared contract between the host backend and the browser client: route paths,
 * settings schema, OS notification channel negotiation, and clock/loopback helpers.
 *
 * Kept strictly pure (no DOM, no Node builtins) so both `lib/index.js` and
 * `lib/client.js` bundle it without introducing extra runtime externals.
 * @module @ltao0829/dsh-task-notify/shared/bridge
 */

import {
  BRIDGE_INBOX_ACK_PATH,
  BRIDGE_INBOX_CLEAR_PATH,
  BRIDGE_INBOX_PATH,
  clampCoalesceWindowSeconds,
} from './inbox.ts'
import {
  BRIDGE_ESCALATION_EVENT_PATH,
  BRIDGE_WEBHOOK_PATH,
  BRIDGE_WEBHOOK_TEST_PATH,
  clampEscalationDelayMinutes,
  clampEscalationMaxAttempts,
  clampEscalationRepeatMinutes,
  DEFAULT_ESCALATION_DELAY_MINUTES,
  DEFAULT_ESCALATION_MAX_ATTEMPTS,
  DEFAULT_ESCALATION_REPEAT_MINUTES,
  normalizeEscalationScope,
  type EscalationScope,
} from './escalation.ts'
import {
  clampMinDurationSeconds,
  sanitizeRoutingRules,
  type RoutingRule,
} from './rules.ts'
import {
  clampCompactionBurst,
  clampPendingStaleMinutes,
  clampStallMinutes,
  clampToolErrorStreak,
  DEFAULT_COMPACTION_BURST,
  DEFAULT_PENDING_STALE_MINUTES,
  DEFAULT_STALL_MINUTES,
  DEFAULT_TOOL_ERROR_STREAK,
} from './watchdog.ts'

/** Exact `/api/*` endpoints mounted by the host bridge on `connection.fetch`. */
export const BRIDGE_STATUS_PATH = '/api/task-notify/status'
export const BRIDGE_SETTINGS_PATH = '/api/task-notify/settings'
export const BRIDGE_TEST_PATH = '/api/task-notify/test'
export {
  BRIDGE_INBOX_PATH,
  BRIDGE_INBOX_ACK_PATH,
  BRIDGE_INBOX_CLEAR_PATH,
  BRIDGE_WEBHOOK_PATH,
  BRIDGE_WEBHOOK_TEST_PATH,
  BRIDGE_ESCALATION_EVENT_PATH,
}

/** Bridge wire protocol version returned by the status endpoint. */
export const BRIDGE_PROTOCOL_VERSION = 1

/** Hard request-body size limit for bridge POST payloads (64 KiB). */
export const BRIDGE_MAX_BODY_BYTES = 64 * 1024

/** OS notification delivery preference. */
export type OsChannelMode = 'auto' | 'host' | 'browser'

export const OS_CHANNEL_MODES: readonly OsChannelMode[] = ['auto', 'host', 'browser']

/** Supported host localization dictionaries. */
export type HostBridgeLang = 'zh' | 'en'

/** Host-side native OS notification implementation identifier. */
export type NativeNotifyBackend = 'notify-send' | 'gdbus' | 'osascript' | 'powershell' | 'unsupported'

/** Response shape returned by `GET /api/task-notify/status`. */
export interface HostBridgeStatus {
  ok: true
  protocolVersion: number
  platform: string
  hostNativeAvailable: boolean
  backend: NativeNotifyBackend
}

/** Settings subset honored by the host backend and synchronized via the bridge. */
export interface HostBridgeSettings {
  enabled: boolean
  turn: boolean
  job: boolean
  failure: boolean
  anomaly: boolean
  browser: boolean
  osChannel: OsChannelMode
  allSessions: boolean
  ignoreSubagents: boolean
  quietEnabled: boolean
  quietFrom: string
  quietTo: string
  templateTitle: string
  templateBody: string
  mutedSessions: string[]
  minDurationSeconds: number
  coalesceWindowSeconds: number
  stallMinutes: number
  toolErrorStreak: number
  compactionBurst: number
  pendingStaleMinutes: number
  escalationEnabled: boolean
  escalationDelayMinutes: number
  escalationRepeatMinutes: number
  escalationMaxAttempts: number
  escalationScope: EscalationScope
  escalationRepeatLocalOs: boolean
  rules: RoutingRule[]
}

export const DEFAULT_HOST_SETTINGS: HostBridgeSettings = {
  enabled: true,
  turn: true,
  job: true,
  failure: true,
  anomaly: true,
  browser: true,
  osChannel: 'auto',
  allSessions: false,
  ignoreSubagents: true,
  quietEnabled: false,
  quietFrom: '22:00',
  quietTo: '08:00',
  templateTitle: '',
  templateBody: '',
  mutedSessions: [],
  minDurationSeconds: 0,
  coalesceWindowSeconds: 0,
  stallMinutes: DEFAULT_STALL_MINUTES,
  toolErrorStreak: DEFAULT_TOOL_ERROR_STREAK,
  compactionBurst: DEFAULT_COMPACTION_BURST,
  pendingStaleMinutes: DEFAULT_PENDING_STALE_MINUTES,
  escalationEnabled: false,
  escalationDelayMinutes: DEFAULT_ESCALATION_DELAY_MINUTES,
  escalationRepeatMinutes: DEFAULT_ESCALATION_REPEAT_MINUTES,
  escalationMaxAttempts: DEFAULT_ESCALATION_MAX_ATTEMPTS,
  escalationScope: 'important',
  escalationRepeatLocalOs: true,
  rules: [],
}

const HH_MM = /^([01]\d|2[0-3]):([0-5]\d)$/

/** Parse a `HH:MM` clock string into minutes since midnight, or `null` when malformed. */
export function parseClockMinutes(value: string): number | null {
  const match = HH_MM.exec(value)
  if (match === null) return null
  return Number(match[1]) * 60 + Number(match[2])
}

/**
 * Whether `now` (local time) falls inside the configured quiet window.
 *
 * A disabled, malformed, or zero-length window is never quiet; overnight windows
 * wrap cleanly across midnight.
 */
export function isQuietWindow(
  settings: Pick<HostBridgeSettings, 'quietEnabled' | 'quietFrom' | 'quietTo'>,
  now: Date = new Date(),
): boolean {
  if (!settings.quietEnabled) return false
  const from = parseClockMinutes(settings.quietFrom)
  const to = parseClockMinutes(settings.quietTo)
  if (from === null || to === null || from === to) return false
  const current = now.getHours() * 60 + now.getMinutes()
  return from < to ? current >= from && current < to : current >= from || current < to
}

/**
 * Coerce a wire settings object into a full {@link HostBridgeSettings} snapshot.
 * Returns `undefined` when `raw` is not a plain object so callers keep existing state.
 */
export function sanitizeHostSettings(raw: unknown): HostBridgeSettings | undefined {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const src = raw as Record<string, unknown>
  const bool = (key: keyof HostBridgeSettings, fallback: boolean): boolean =>
    typeof src[key] === 'boolean' ? (src[key] as boolean) : fallback
  const clock = (key: 'quietFrom' | 'quietTo', fallback: string): string => {
    const value = src[key]
    return typeof value === 'string' && HH_MM.test(value) ? value : fallback
  }
  const text = (key: 'templateTitle' | 'templateBody'): string =>
    typeof src[key] === 'string' ? (src[key] as string) : ''
  const osChannel: OsChannelMode = OS_CHANNEL_MODES.includes(src.osChannel as OsChannelMode)
    ? (src.osChannel as OsChannelMode)
    : DEFAULT_HOST_SETTINGS.osChannel

  const seen = new Set<string>()
  const mutedSessions: string[] = []
  if (Array.isArray(src.mutedSessions)) {
    for (const item of src.mutedSessions) {
      if (typeof item !== 'string') continue
      const trimmed = item.trim()
      if (trimmed === '' || seen.has(trimmed)) continue
      seen.add(trimmed)
      mutedSessions.push(trimmed)
    }
  }

  return {
    enabled: bool('enabled', DEFAULT_HOST_SETTINGS.enabled),
    turn: bool('turn', DEFAULT_HOST_SETTINGS.turn),
    job: bool('job', DEFAULT_HOST_SETTINGS.job),
    failure: bool('failure', DEFAULT_HOST_SETTINGS.failure),
    anomaly: bool('anomaly', DEFAULT_HOST_SETTINGS.anomaly),
    browser: bool('browser', DEFAULT_HOST_SETTINGS.browser),
    osChannel,
    allSessions: bool('allSessions', DEFAULT_HOST_SETTINGS.allSessions),
    ignoreSubagents: bool('ignoreSubagents', DEFAULT_HOST_SETTINGS.ignoreSubagents),
    quietEnabled: bool('quietEnabled', DEFAULT_HOST_SETTINGS.quietEnabled),
    quietFrom: clock('quietFrom', DEFAULT_HOST_SETTINGS.quietFrom),
    quietTo: clock('quietTo', DEFAULT_HOST_SETTINGS.quietTo),
    templateTitle: text('templateTitle'),
    templateBody: text('templateBody'),
    mutedSessions,
    minDurationSeconds: clampMinDurationSeconds(src.minDurationSeconds),
    coalesceWindowSeconds: clampCoalesceWindowSeconds(src.coalesceWindowSeconds),
    stallMinutes: clampStallMinutes(src.stallMinutes),
    toolErrorStreak: clampToolErrorStreak(src.toolErrorStreak),
    compactionBurst: clampCompactionBurst(src.compactionBurst),
    pendingStaleMinutes: clampPendingStaleMinutes(src.pendingStaleMinutes),
    escalationEnabled: bool('escalationEnabled', DEFAULT_HOST_SETTINGS.escalationEnabled),
    escalationDelayMinutes: clampEscalationDelayMinutes(src.escalationDelayMinutes),
    escalationRepeatMinutes: clampEscalationRepeatMinutes(src.escalationRepeatMinutes),
    escalationMaxAttempts: clampEscalationMaxAttempts(src.escalationMaxAttempts),
    escalationScope: normalizeEscalationScope(src.escalationScope),
    escalationRepeatLocalOs: bool('escalationRepeatLocalOs', DEFAULT_HOST_SETTINGS.escalationRepeatLocalOs),
    rules: sanitizeRoutingRules(src.rules),
  }
}

/** Whether a hostname refers to the local loopback interface. */
export function isLoopbackHost(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase()
  return (
    normalized === 'localhost'
    || normalized === '127.0.0.1'
    || normalized === '::1'
    || normalized === '[::1]'
    || normalized.endsWith('.localhost')
  )
}

/**
 * Decide whether the browser half should fire a Web `Notification`.
 *
 * In `'auto'` mode, browser OS notifications stay silent whenever the host
 * already owns native OS notifications on a local loopback session (or on a
 * Linux desktop fallback), preventing duplicate OS popups while still allowing
 * remote web sessions to receive notifications in the operator's browser.
 */
export function shouldClientSendBrowserNotification(opts: {
  browser: boolean
  osChannel: OsChannelMode
  hostNativeAvailable: boolean
  isLoopback: boolean
  isLinuxDesktopFallback: boolean
}): boolean {
  if (!opts.browser) return false
  if (opts.osChannel === 'browser') return true
  if (opts.osChannel === 'host') return false
  if ((opts.hostNativeAvailable || opts.isLinuxDesktopFallback) && opts.isLoopback) return false
  return true
}

/** Decide whether the host backend should dispatch a native OS notification. */
export function shouldHostSendNativeNotification(opts: {
  enabled: boolean
  browser: boolean
  osChannel: OsChannelMode
  hostNativeAvailable: boolean
}): boolean {
  return opts.enabled && opts.browser && opts.hostNativeAvailable && opts.osChannel !== 'browser'
}
