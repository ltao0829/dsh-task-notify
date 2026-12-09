/**
 * Client-side interface to the host HTTP bridge (`/api/task-notify/*`).
 * Keeps host capability state synchronized cleanly with React settings UI and
 * the notification dispatcher while degrading silently when headless/absent.
 * @module @ltao0829/dsh-task-notify/client/host-bridge
 */
import { type HostBridgeLang, type HostBridgeSettings, type HostBridgeStatus, type NativeNotifyBackend } from '../shared/bridge.ts';
import { type WebhookFormat, type WebhookSummary } from '../shared/escalation.ts';
import type { AlertPriority, RuleEventKind } from '../shared/rules.ts';
/** Current cached host bridge capability snapshot, or `null` if unavailable/unprobed. */
export declare function getHostBridgeStatus(): HostBridgeStatus | null;
/** Subscribe to host bridge capability updates; returns the disposer. */
export declare function subscribeHostBridgeStatus(listener: () => void): () => void;
/** Reset cached bridge state (for unit tests). */
export declare function resetHostBridgeStatusForTest(): void;
/** Current cached host-only webhook summary, or `null` if unavailable/unprobed. */
export declare function getWebhookSummary(): WebhookSummary | null;
/** Subscribe to host-only webhook summary updates; returns the disposer. */
export declare function subscribeWebhookSummary(listener: () => void): () => void;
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
/** Fetch host-only webhook status & masked metadata from `GET /api/task-notify/webhook`. */
export declare function fetchWebhookSummary(): Promise<WebhookSummary | null>;
/** Persist webhook config directly to Host storage (`POST /api/task-notify/webhook`). */
export declare function saveWebhookConfig(input: {
    url?: string;
    secret?: string;
    format?: WebhookFormat;
    clearUrl?: boolean;
    clearSecret?: boolean;
}): Promise<{
    ok: boolean;
    error?: string;
    summary?: WebhookSummary;
}>;
/** Deliver a test webhook payload from Host (`POST /api/task-notify/webhook/test`). */
export declare function testWebhookDelivery(): Promise<{
    ok: boolean;
    status?: number;
    error?: string;
    summary?: WebhookSummary;
}>;
/** Mirror a client-only event (e.g. pending review) to Host inbox for escalation tracking. */
export declare function mirrorEscalationEvent(payload: {
    kind: RuleEventKind;
    sessionId: string;
    title: string;
    body: string;
    cwd?: string;
    priority?: AlertPriority;
}): void;
//# sourceMappingURL=host-bridge.d.ts.map