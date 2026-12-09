/**
 * Client-side settings store backed by localStorage. The reminder page and the
 * watcher read/write here instead of a host settings namespace, so the page
 * always renders and its values survive independently of the host config.
 * @module @ltao0829/dsh-task-notify/client/settings
 */

import {
  isQuietWindow,
  OS_CHANNEL_MODES,
  type OsChannelMode,
} from '../shared/bridge.ts'
import { clampCoalesceWindowSeconds } from '../shared/inbox.ts'
import {
  clampMinDurationSeconds,
  sanitizeRoutingRules,
  type RoutingRule,
  type RuleAction,
  type RuleEventKind,
} from '../shared/rules.ts'
import {
  clampCompactionBurst,
  clampPendingStaleMinutes,
  clampStallMinutes,
  clampToolErrorStreak,
  DEFAULT_COMPACTION_BURST,
  DEFAULT_PENDING_STALE_MINUTES,
  DEFAULT_STALL_MINUTES,
  DEFAULT_TOOL_ERROR_STREAK,
} from '../shared/watchdog.ts'
import {
  clampEscalationDelayMinutes,
  clampEscalationMaxAttempts,
  clampEscalationRepeatMinutes,
  DEFAULT_ESCALATION_DELAY_MINUTES,
  DEFAULT_ESCALATION_MAX_ATTEMPTS,
  DEFAULT_ESCALATION_REPEAT_MINUTES,
  normalizeEscalationScope,
  type EscalationScope,
} from '../shared/escalation.ts'
import { pushSettingsToHost } from './host-bridge.ts'

/** Which sound a reminder plays. */
export type SoundMode = 'off' | 'single' | 'double' | 'chime' | 'custom'

export type { EscalationScope, OsChannelMode, RoutingRule, RuleAction, RuleEventKind }

/** Screen corner the toast column docks to. */
export type ToastPosition = 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left'

/** When reminders should fire relative to window focus and active session. */
export type FocusPolicy = 'always' | 'background-session' | 'unfocused'

export interface TaskNotifySettings {
  /** Master switch. */
  enabled: boolean
  /** Remind when an agent turn finishes. */
  turn: boolean
  /** Remind when a background job settles. */
  job: boolean
  /**
   * Watch background jobs in every Session of the Host list.
   *
   * Off (the default) watches only Sessions that have been observed running
   * since this page loaded, which bounds the number of `job.list` streams.
   */
  allSessions: boolean
  /** Remind when a session waits for review (approval / plan / question). */
  review: boolean
  /** Remind when a turn or background job fails. */
  failure: boolean
  /** Remind when runtime watchdog detects stall, tool-error loop, compaction burst, or stale review. */
  anomaly: boolean
  /** Ignore events originating from child subagent sessions (`origin === 'subagent'`). */
  ignoreSubagents: boolean
  /** Also send an OS-level browser notification. */
  browser: boolean
  /** OS notification channel preference (`auto` lets loopback host handle OS popups). */
  osChannel: OsChannelMode
  /** Show unread completion count `(N)` in the window title when unfocused or in background. */
  titleBadge: boolean
  /** Focus-based suppression policy. */
  focusPolicy: FocusPolicy
  /** Which sound to play on a reminder. */
  soundMode: SoundMode
  /** Audio URL for `soundMode: 'custom'`; an empty or unsafe URL falls back to the built-in two-tone. */
  soundUrl: string
  /** Sound volume, `0`–`1`. */
  volume: number
  /** Screen corner the toasts dock to. */
  toastPosition: ToastPosition
  /** Seconds a toast stays on screen, clamped to `3`–`15`. */
  toastSeconds: number
  /** Title template; empty uses the built-in localized title. */
  templateTitle: string
  /** Body template; empty uses the built-in localized body. */
  templateBody: string
  /** Suppress every reminder inside the quiet window. */
  quietEnabled: boolean
  /** Quiet window start, `HH:MM` local time. */
  quietFrom: string
  /** Quiet window end, `HH:MM` local time. Windows may cross midnight. */
  quietTo: string
  /** Session ids that never trigger a reminder. */
  mutedSessions: string[]
  /** Global minimum elapsed turn seconds before triggering a reminder (0 disables). */
  minDurationSeconds: number
  /** Burst coalescing window in seconds (`0` delivers immediately; `1..30` batches dense bursts). */
  coalesceWindowSeconds: number
  /** Silence duration in minutes before emitting a `stall` alert (`0` disables). */
  stallMinutes: number
  /** Consecutive tool error count before emitting a `tool-loop` alert (`0` disables). */
  toolErrorStreak: number
  /** Compaction count in a single run before emitting a `compaction-loop` alert (`0` disables). */
  compactionBurst: number
  /** Minutes a pending review/approval may sit unhandled before alerting (`0` disables). */
  pendingStaleMinutes: number
  /** Enable Host-side escalation for unattended unread important alerts. */
  escalationEnabled: boolean
  /** Initial delay in minutes before the first escalation tier triggers (`1..60`). */
  escalationDelayMinutes: number
  /** Repeat interval in minutes after first escalation (`0` disables repeats; `1..120`). */
  escalationRepeatMinutes: number
  /** Maximum escalation attempts per unread alert (`1..3`). */
  escalationMaxAttempts: number
  /** Event scope eligible for unattended escalation. */
  escalationScope: EscalationScope
  /** Also send repeated local Host OS alerts during escalation when local native OS is enabled. */
  escalationRepeatLocalOs: boolean
  /** Ordered conditional routing rules evaluated top-to-bottom. */
  rules: RoutingRule[]
}

const DEFAULTS: TaskNotifySettings = {
  enabled: true,
  turn: true,
  job: true,
  allSessions: false,
  review: true,
  failure: true,
  anomaly: true,
  ignoreSubagents: true,
  browser: true,
  osChannel: 'auto',
  titleBadge: true,
  focusPolicy: 'always',
  soundMode: 'off',
  soundUrl: '',
  volume: 1,
  toastPosition: 'bottom-right',
  toastSeconds: 5,
  templateTitle: '',
  templateBody: '',
  quietEnabled: false,
  quietFrom: '22:00',
  quietTo: '08:00',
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

/** Return a fresh copy of the default settings snapshot. */
export function defaultSettings(): TaskNotifySettings {
  return { ...DEFAULTS, mutedSessions: [], rules: [] }
}

/** Current storage key — the record shape is defined by {@link TaskNotifySettings}. */
const STORAGE_KEY = 'dsh.taskNotify.v3'
/**
 * Retired v2 record: the eight booleans with the same names and semantics as
 * today. Read once for the v2 → v3 migration, then removed.
 */
const LEGACY_KEY = 'dsh.taskNotify.v2'

export const SETTINGS_EXPORT_FORMAT = 'dsh-task-notify-settings'
export const SETTINGS_EXPORT_SCHEMA_VERSION = 1
export const SETTINGS_IMPORT_MAX_BYTES = 128 * 1024

export type SettingsImportErrorCode =
  | 'empty-file'
  | 'too-large'
  | 'invalid-json'
  | 'invalid-data'
  | 'invalid-format'
  | 'unsupported-version'
  | 'missing-settings'

export type SettingsImportResult =
  | { ok: true; settings: TaskNotifySettings }
  | { ok: false; code: SettingsImportErrorCode }

const SOUND_MODES: readonly SoundMode[] = ['off', 'single', 'double', 'chime', 'custom']
const TOAST_POSITIONS: readonly ToastPosition[] = ['bottom-right', 'bottom-left', 'top-right', 'top-left']
const FOCUS_POLICIES: readonly FocusPolicy[] = ['always', 'background-session', 'unfocused']
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/
const MAX_SOUND_URL_LENGTH = 2048

/**
 * Validate whether a custom audio URL is safe to hand to `<audio>`.
 * Empty/whitespace strings are treated as valid (they fall back to two-tone).
 */
export function isSafeSoundUrl(url: string): boolean {
  if (typeof url !== 'string') return false
  const trimmed = url.trim()
  if (trimmed === '') return true
  if (trimmed.length > MAX_SOUND_URL_LENGTH || CONTROL_CHARS_RE.test(trimmed)) return false
  if (trimmed.startsWith('//')) return false
  if (/^data:audio\//i.test(trimmed)) return true
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed)
      return parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'blob:'
    } catch {
      return false
    }
  }
  return true
}

/** Coerce a stored boolean, falling back to the default for non-boolean junk. */
function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

/** Coerce a stored string, falling back to the default for non-string junk. */
function str(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback
}

/** Clamp a stored number into `min`–`max`, falling back when absent or junk. */
function num(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === 'number' && Number.isFinite(value) ? value : fallback
  return Math.min(max, Math.max(min, parsed))
}

function whitelist<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback
}

/** Trim, drop blanks, and deduplicate session id arrays while preserving order. */
function normalizeMutedSessions(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (trimmed === '' || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out
}

/**
 * Force a parsed record into a fully-typed settings object.
 *
 * Every field is checked instead of trusted: localStorage can be hand-edited
 * or carry an older shape, and a bad value must degrade to the default rather
 * than break the reminder page or the watcher.
 */
function sanitize(parsed: Partial<TaskNotifySettings>): TaskNotifySettings {
  return {
    enabled: bool(parsed.enabled, DEFAULTS.enabled),
    turn: bool(parsed.turn, DEFAULTS.turn),
    job: bool(parsed.job, DEFAULTS.job),
    allSessions: bool(parsed.allSessions, DEFAULTS.allSessions),
    review: bool(parsed.review, DEFAULTS.review),
    failure: bool(parsed.failure, DEFAULTS.failure),
    anomaly: bool(parsed.anomaly, DEFAULTS.anomaly),
    ignoreSubagents: bool(parsed.ignoreSubagents, DEFAULTS.ignoreSubagents),
    browser: bool(parsed.browser, DEFAULTS.browser),
    osChannel: whitelist(parsed.osChannel, OS_CHANNEL_MODES, DEFAULTS.osChannel),
    titleBadge: bool(parsed.titleBadge, DEFAULTS.titleBadge),
    focusPolicy: whitelist(parsed.focusPolicy, FOCUS_POLICIES, DEFAULTS.focusPolicy),
    soundMode: whitelist(parsed.soundMode, SOUND_MODES, DEFAULTS.soundMode),
    soundUrl: str(parsed.soundUrl, DEFAULTS.soundUrl),
    volume: num(parsed.volume, DEFAULTS.volume, 0, 1),
    toastPosition: whitelist(parsed.toastPosition, TOAST_POSITIONS, DEFAULTS.toastPosition),
    toastSeconds: num(parsed.toastSeconds, DEFAULTS.toastSeconds, 3, 15),
    templateTitle: str(parsed.templateTitle, DEFAULTS.templateTitle),
    templateBody: str(parsed.templateBody, DEFAULTS.templateBody),
    quietEnabled: bool(parsed.quietEnabled, DEFAULTS.quietEnabled),
    quietFrom: str(parsed.quietFrom, DEFAULTS.quietFrom),
    quietTo: str(parsed.quietTo, DEFAULTS.quietTo),
    mutedSessions: normalizeMutedSessions(parsed.mutedSessions),
    minDurationSeconds: clampMinDurationSeconds(parsed.minDurationSeconds),
    coalesceWindowSeconds: clampCoalesceWindowSeconds(parsed.coalesceWindowSeconds),
    stallMinutes: clampStallMinutes(parsed.stallMinutes),
    toolErrorStreak: clampToolErrorStreak(parsed.toolErrorStreak),
    compactionBurst: clampCompactionBurst(parsed.compactionBurst),
    pendingStaleMinutes: clampPendingStaleMinutes(parsed.pendingStaleMinutes),
    escalationEnabled: bool(parsed.escalationEnabled, DEFAULTS.escalationEnabled),
    escalationDelayMinutes: clampEscalationDelayMinutes(parsed.escalationDelayMinutes),
    escalationRepeatMinutes: clampEscalationRepeatMinutes(parsed.escalationRepeatMinutes),
    escalationMaxAttempts: clampEscalationMaxAttempts(parsed.escalationMaxAttempts),
    escalationScope: normalizeEscalationScope(parsed.escalationScope),
    escalationRepeatLocalOs: bool(parsed.escalationRepeatLocalOs, DEFAULTS.escalationRepeatLocalOs),
    rules: sanitizeRoutingRules(parsed.rules),
  }
}

/** Map the retired v2 record onto the v3 shape: the boolean sound toggle becomes its mode. */
function migrateV2(parsed: Record<string, unknown>): TaskNotifySettings {
  return sanitize({ ...(parsed as Partial<TaskNotifySettings>), soundMode: parsed.sound === true ? 'double' : 'off' })
}

function parse(raw: string | null, legacy: boolean): TaskNotifySettings {
  if (raw === null) return defaultSettings()
  try {
    const parsed = JSON.parse(raw) as unknown
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return defaultSettings()
    return legacy ? migrateV2(parsed as Record<string, unknown>) : sanitize(parsed as Partial<TaskNotifySettings>)
  } catch {
    return defaultSettings()
  }
}

function load(): TaskNotifySettings {
  if (typeof localStorage === 'undefined') return defaultSettings()
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw !== null) return parse(raw, false)
    // First run on v3: carry a v2 record over (toggles preserved, the sound
    // boolean becomes its mode), then retire the old key.
    const legacy = localStorage.getItem(LEGACY_KEY)
    if (legacy === null) return defaultSettings()
    const migrated = parse(legacy, true)
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(migrated))
      localStorage.removeItem(LEGACY_KEY)
    } catch {
      // Migration is best-effort; the in-memory value still works this session.
    }
    return migrated
  } catch {
    return defaultSettings()
  }
}

let current: TaskNotifySettings = load()

const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of [...listeners]) listener()
}

function persist(): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(current))
  } catch {
    // Best effort; the in-memory value still works for this session.
  }
}

// Keep multiple open browser tabs/windows in sync when settings change elsewhere.
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', (event) => {
    if (event.key !== null && event.key !== STORAGE_KEY) return
    current = load()
    emit()
  })
}

/** Read the current settings snapshot (stable reference until a change). */
export function getSettings(): TaskNotifySettings {
  return current
}

/** Set one field, sanitize, persist, sync to native host if present, and notify subscribers. */
export function setSetting<K extends keyof TaskNotifySettings>(key: K, value: TaskNotifySettings[K]): void {
  current = sanitize({ ...current, [key]: value })
  persist()
  pushSettingsToHost(current)
  emit()
}

/** Apply a partial settings patch atomically, sanitize, persist, sync to native host if present, and notify once. */
export function setSettings(patch: Partial<TaskNotifySettings>): void {
  current = sanitize({ ...current, ...patch })
  persist()
  pushSettingsToHost(current)
  emit()
}

/** Restore every setting to its documented default. */
export function resetSettings(): void {
  current = defaultSettings()
  persist()
  pushSettingsToHost(current)
  emit()
}

/** Export the current settings as a formatted JSON envelope (matches Powertools transfer style). */
export function exportSettingsJson(): string {
  return `${JSON.stringify({
    format: SETTINGS_EXPORT_FORMAT,
    schemaVersion: SETTINGS_EXPORT_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    settings: current,
  }, null, 2)}\n`
}

/** Validate and import a JSON settings backup, returning structured error codes on failure. */
export function importSettingsJson(rawText: string): SettingsImportResult {
  if (typeof rawText !== 'string' || rawText.trim() === '') {
    return { ok: false, code: 'empty-file' }
  }
  const bytes = typeof TextEncoder === 'function'
    ? new TextEncoder().encode(rawText).length
    : rawText.length
  if (bytes > SETTINGS_IMPORT_MAX_BYTES) {
    return { ok: false, code: 'too-large' }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    return { ok: false, code: 'invalid-json' }
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, code: 'invalid-data' }
  }
  const envelope = parsed as Record<string, unknown>
  if (envelope.format !== SETTINGS_EXPORT_FORMAT) {
    return { ok: false, code: 'invalid-format' }
  }
  if (envelope.schemaVersion !== SETTINGS_EXPORT_SCHEMA_VERSION) {
    return { ok: false, code: 'unsupported-version' }
  }
  const rawSettings = envelope.settings
  if (rawSettings === null || typeof rawSettings !== 'object' || Array.isArray(rawSettings)) {
    return { ok: false, code: 'missing-settings' }
  }
  const next = sanitize(rawSettings as Partial<TaskNotifySettings>)
  current = next
  persist()
  pushSettingsToHost(current)
  emit()
  return { ok: true, settings: next }
}

/** Subscribe to settings changes; returns the disposer. */
export function subscribeSettings(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/**
 * Whether `now` (local time) falls inside the settings' quiet window.
 *
 * A disabled, malformed, or zero-length window is never quiet — a broken
 * clock string degrades to "reminders on" instead of silencing them.
 * A window whose start is after its end (e.g. `22:00`–`08:00`) crosses
 * midnight and matches either side.
 * @param settings - settings snapshot supplying the quiet window.
 * @param now - injection point for tests; defaults to the current time.
 * @returns true when reminders should be suppressed.
 */
export function isQuietTime(settings: TaskNotifySettings, now: Date = new Date()): boolean {
  return isQuietWindow(settings, now)
}
