/**
 * Shared contract between the host backend and the browser client: route paths,
 * settings schema, OS notification channel negotiation, and clock/loopback helpers.
 *
 * Kept strictly pure (no DOM, no Node builtins) so both `lib/index.js` and
 * `lib/client.js` bundle it without introducing extra runtime externals.
 * @module @ltao0829/dsh-task-notify/shared/bridge
 */
import { BRIDGE_INBOX_ACK_PATH, BRIDGE_INBOX_CLEAR_PATH, BRIDGE_INBOX_PATH } from './inbox.ts';
import { BRIDGE_ESCALATION_EVENT_PATH, BRIDGE_WEBHOOK_PATH, BRIDGE_WEBHOOK_TEST_PATH, type EscalationScope } from './escalation.ts';
import { type RoutingRule } from './rules.ts';
/** Exact `/api/*` endpoints mounted by the host bridge on `connection.fetch`. */
export declare const BRIDGE_STATUS_PATH = "/api/task-notify/status";
export declare const BRIDGE_SETTINGS_PATH = "/api/task-notify/settings";
export declare const BRIDGE_TEST_PATH = "/api/task-notify/test";
export { BRIDGE_INBOX_PATH, BRIDGE_INBOX_ACK_PATH, BRIDGE_INBOX_CLEAR_PATH, BRIDGE_WEBHOOK_PATH, BRIDGE_WEBHOOK_TEST_PATH, BRIDGE_ESCALATION_EVENT_PATH, };
/** Bridge wire protocol version returned by the status endpoint. */
export declare const BRIDGE_PROTOCOL_VERSION = 1;
/** Hard request-body size limit for bridge POST payloads (64 KiB). */
export declare const BRIDGE_MAX_BODY_BYTES: number;
/** OS notification delivery preference. */
export type OsChannelMode = 'auto' | 'host' | 'browser';
export declare const OS_CHANNEL_MODES: readonly OsChannelMode[];
/** Supported host localization dictionaries. */
export type HostBridgeLang = 'zh' | 'en';
/** Host-side native OS notification implementation identifier. */
export type NativeNotifyBackend = 'notify-send' | 'gdbus' | 'osascript' | 'powershell' | 'unsupported';
/** Response shape returned by `GET /api/task-notify/status`. */
export interface HostBridgeStatus {
    ok: true;
    protocolVersion: number;
    platform: string;
    hostNativeAvailable: boolean;
    backend: NativeNotifyBackend;
}
/** Settings subset honored by the host backend and synchronized via the bridge. */
export interface HostBridgeSettings {
    enabled: boolean;
    turn: boolean;
    job: boolean;
    failure: boolean;
    anomaly: boolean;
    browser: boolean;
    osChannel: OsChannelMode;
    allSessions: boolean;
    ignoreSubagents: boolean;
    quietEnabled: boolean;
    quietFrom: string;
    quietTo: string;
    templateTitle: string;
    templateBody: string;
    mutedSessions: string[];
    minDurationSeconds: number;
    coalesceWindowSeconds: number;
    stallMinutes: number;
    toolErrorStreak: number;
    compactionBurst: number;
    pendingStaleMinutes: number;
    escalationEnabled: boolean;
    escalationDelayMinutes: number;
    escalationRepeatMinutes: number;
    escalationMaxAttempts: number;
    escalationScope: EscalationScope;
    escalationRepeatLocalOs: boolean;
    rules: RoutingRule[];
}
export declare const DEFAULT_HOST_SETTINGS: HostBridgeSettings;
/** Parse a `HH:MM` clock string into minutes since midnight, or `null` when malformed. */
export declare function parseClockMinutes(value: string): number | null;
/**
 * Whether `now` (local time) falls inside the configured quiet window.
 *
 * A disabled, malformed, or zero-length window is never quiet; overnight windows
 * wrap cleanly across midnight.
 */
export declare function isQuietWindow(settings: Pick<HostBridgeSettings, 'quietEnabled' | 'quietFrom' | 'quietTo'>, now?: Date): boolean;
/**
 * Coerce a wire settings object into a full {@link HostBridgeSettings} snapshot.
 * Returns `undefined` when `raw` is not a plain object so callers keep existing state.
 */
export declare function sanitizeHostSettings(raw: unknown): HostBridgeSettings | undefined;
/** Whether a hostname refers to the local loopback interface. */
export declare function isLoopbackHost(hostname: string): boolean;
/**
 * Decide whether the browser half should fire a Web `Notification`.
 *
 * In `'auto'` mode, browser OS notifications stay silent whenever the host
 * already owns native OS notifications on a local loopback session (or on a
 * Linux desktop fallback), preventing duplicate OS popups while still allowing
 * remote web sessions to receive notifications in the operator's browser.
 */
export declare function shouldClientSendBrowserNotification(opts: {
    browser: boolean;
    osChannel: OsChannelMode;
    hostNativeAvailable: boolean;
    isLoopback: boolean;
    isLinuxDesktopFallback: boolean;
}): boolean;
/** Decide whether the host backend should dispatch a native OS notification. */
export declare function shouldHostSendNativeNotification(opts: {
    enabled: boolean;
    browser: boolean;
    osChannel: OsChannelMode;
    hostNativeAvailable: boolean;
}): boolean;
//# sourceMappingURL=bridge.d.ts.map