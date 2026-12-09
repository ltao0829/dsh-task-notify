/**
 * Client-side settings store backed by localStorage. The reminder page and the
 * watcher read/write here instead of a host settings namespace, so the page
 * always renders and its values survive independently of the host config.
 * @module @ltao0829/dsh-task-notify/client/settings
 */
import { type OsChannelMode } from '../shared/bridge.ts';
import { type RoutingRule, type RuleAction, type RuleEventKind } from '../shared/rules.ts';
import { type EscalationScope } from '../shared/escalation.ts';
/** Which sound a reminder plays. */
export type SoundMode = 'off' | 'single' | 'double' | 'chime' | 'custom';
export type { EscalationScope, OsChannelMode, RoutingRule, RuleAction, RuleEventKind };
/** Screen corner the toast column docks to. */
export type ToastPosition = 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left';
/** When reminders should fire relative to window focus and active session. */
export type FocusPolicy = 'always' | 'background-session' | 'unfocused';
export interface TaskNotifySettings {
    /** Master switch. */
    enabled: boolean;
    /** Remind when an agent turn finishes. */
    turn: boolean;
    /** Remind when a background job settles. */
    job: boolean;
    /**
     * Watch background jobs in every Session of the Host list.
     *
     * Off (the default) watches only Sessions that have been observed running
     * since this page loaded, which bounds the number of `job.list` streams.
     */
    allSessions: boolean;
    /** Remind when a session waits for review (approval / plan / question). */
    review: boolean;
    /** Remind when a turn or background job fails. */
    failure: boolean;
    /** Remind when runtime watchdog detects stall, tool-error loop, compaction burst, or stale review. */
    anomaly: boolean;
    /** Ignore events originating from child subagent sessions (`origin === 'subagent'`). */
    ignoreSubagents: boolean;
    /** Also send an OS-level browser notification. */
    browser: boolean;
    /** OS notification channel preference (`auto` lets loopback host handle OS popups). */
    osChannel: OsChannelMode;
    /** Show unread completion count `(N)` in the window title when unfocused or in background. */
    titleBadge: boolean;
    /** Focus-based suppression policy. */
    focusPolicy: FocusPolicy;
    /** Which sound to play on a reminder. */
    soundMode: SoundMode;
    /** Audio URL for `soundMode: 'custom'`; an empty or unsafe URL falls back to the built-in two-tone. */
    soundUrl: string;
    /** Sound volume, `0`–`1`. */
    volume: number;
    /** Screen corner the toasts dock to. */
    toastPosition: ToastPosition;
    /** Seconds a toast stays on screen, clamped to `3`–`15`. */
    toastSeconds: number;
    /** Title template; empty uses the built-in localized title. */
    templateTitle: string;
    /** Body template; empty uses the built-in localized body. */
    templateBody: string;
    /** Suppress every reminder inside the quiet window. */
    quietEnabled: boolean;
    /** Quiet window start, `HH:MM` local time. */
    quietFrom: string;
    /** Quiet window end, `HH:MM` local time. Windows may cross midnight. */
    quietTo: string;
    /** Session ids that never trigger a reminder. */
    mutedSessions: string[];
    /** Global minimum elapsed turn seconds before triggering a reminder (0 disables). */
    minDurationSeconds: number;
    /** Burst coalescing window in seconds (`0` delivers immediately; `1..30` batches dense bursts). */
    coalesceWindowSeconds: number;
    /** Silence duration in minutes before emitting a `stall` alert (`0` disables). */
    stallMinutes: number;
    /** Consecutive tool error count before emitting a `tool-loop` alert (`0` disables). */
    toolErrorStreak: number;
    /** Compaction count in a single run before emitting a `compaction-loop` alert (`0` disables). */
    compactionBurst: number;
    /** Minutes a pending review/approval may sit unhandled before alerting (`0` disables). */
    pendingStaleMinutes: number;
    /** Enable Host-side escalation for unattended unread important alerts. */
    escalationEnabled: boolean;
    /** Initial delay in minutes before the first escalation tier triggers (`1..60`). */
    escalationDelayMinutes: number;
    /** Repeat interval in minutes after first escalation (`0` disables repeats; `1..120`). */
    escalationRepeatMinutes: number;
    /** Maximum escalation attempts per unread alert (`1..3`). */
    escalationMaxAttempts: number;
    /** Event scope eligible for unattended escalation. */
    escalationScope: EscalationScope;
    /** Also send repeated local Host OS alerts during escalation when local native OS is enabled. */
    escalationRepeatLocalOs: boolean;
    /** Ordered conditional routing rules evaluated top-to-bottom. */
    rules: RoutingRule[];
}
/** Return a fresh copy of the default settings snapshot. */
export declare function defaultSettings(): TaskNotifySettings;
export declare const SETTINGS_EXPORT_FORMAT = "dsh-task-notify-settings";
export declare const SETTINGS_EXPORT_SCHEMA_VERSION = 1;
export declare const SETTINGS_IMPORT_MAX_BYTES: number;
export type SettingsImportErrorCode = 'empty-file' | 'too-large' | 'invalid-json' | 'invalid-data' | 'invalid-format' | 'unsupported-version' | 'missing-settings';
export type SettingsImportResult = {
    ok: true;
    settings: TaskNotifySettings;
} | {
    ok: false;
    code: SettingsImportErrorCode;
};
/**
 * Validate whether a custom audio URL is safe to hand to `<audio>`.
 * Empty/whitespace strings are treated as valid (they fall back to two-tone).
 */
export declare function isSafeSoundUrl(url: string): boolean;
/** Read the current settings snapshot (stable reference until a change). */
export declare function getSettings(): TaskNotifySettings;
/** Set one field, sanitize, persist, sync to native host if present, and notify subscribers. */
export declare function setSetting<K extends keyof TaskNotifySettings>(key: K, value: TaskNotifySettings[K]): void;
/** Apply a partial settings patch atomically, sanitize, persist, sync to native host if present, and notify once. */
export declare function setSettings(patch: Partial<TaskNotifySettings>): void;
/** Restore every setting to its documented default. */
export declare function resetSettings(): void;
/** Export the current settings as a formatted JSON envelope (matches Powertools transfer style). */
export declare function exportSettingsJson(): string;
/** Validate and import a JSON settings backup, returning structured error codes on failure. */
export declare function importSettingsJson(rawText: string): SettingsImportResult;
/** Subscribe to settings changes; returns the disposer. */
export declare function subscribeSettings(listener: () => void): () => void;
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
export declare function isQuietTime(settings: TaskNotifySettings, now?: Date): boolean;
//# sourceMappingURL=settings.d.ts.map