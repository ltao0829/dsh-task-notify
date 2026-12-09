/**
 * Client-side interface to the host HTTP bridge (`/api/task-notify/*`).
 * Keeps host capability state synchronized cleanly with React settings UI and
 * the notification dispatcher while degrading silently when headless/absent.
 * @module @ltao0829/dsh-task-notify/client/host-bridge
 */
import { type HostBridgeLang, type HostBridgeSettings, type HostBridgeStatus, type NativeNotifyBackend } from '../shared/bridge.ts';
/** Current cached host bridge capability snapshot, or `null` if unavailable/unprobed. */
export declare function getHostBridgeStatus(): HostBridgeStatus | null;
/** Subscribe to host bridge capability updates; returns the disposer. */
export declare function subscribeHostBridgeStatus(listener: () => void): () => void;
/** Reset cached bridge state (for unit tests). */
export declare function resetHostBridgeStatusForTest(): void;
/** Probe `/api/task-notify/status` once and update the cached host capability snapshot. */
export declare function probeHostBridge(): Promise<HostBridgeStatus | null>;
/** Best-effort push of the current settings (and optional UI language) to the host bridge. */
export declare function pushSettingsToHost(settings: Partial<HostBridgeSettings> | object, lang?: HostBridgeLang): void;
/** Trigger a test native OS notification via `/api/task-notify/test`. */
export declare function triggerHostTestNotification(payload?: {
    title?: string;
    body?: string;
    lang?: HostBridgeLang;
}): Promise<{
    ok: boolean;
    backend?: NativeNotifyBackend;
}>;
//# sourceMappingURL=host-bridge.d.ts.map