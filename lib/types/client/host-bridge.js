/**
 * Client-side interface to the host HTTP bridge (`/api/task-notify/*`).
 * Keeps host capability state synchronized cleanly with React settings UI and
 * the notification dispatcher while degrading silently when headless/absent.
 * @module @ltao0829/dsh-task-notify/client/host-bridge
 */
import { BRIDGE_ESCALATION_EVENT_PATH, BRIDGE_SETTINGS_PATH, BRIDGE_STATUS_PATH, BRIDGE_TEST_PATH, BRIDGE_WEBHOOK_PATH, BRIDGE_WEBHOOK_TEST_PATH, } from "../shared/bridge.js";
import { normalizeWebhookFormat, } from "../shared/escalation.js";
const VALID_BACKENDS = new Set([
    'notify-send',
    'gdbus',
    'osascript',
    'powershell',
    'unsupported',
]);
let hostStatus = null;
const statusListeners = new Set();
let webhookSummary = null;
const webhookListeners = new Set();
function emitStatus() {
    for (const listener of [...statusListeners])
        listener();
}
function emitWebhook() {
    for (const listener of [...webhookListeners])
        listener();
}
function parseWebhookSummary(raw) {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw))
        return null;
    const rec = raw;
    if (typeof rec.configured !== 'boolean')
        return null;
    if (typeof rec.maskedUrl !== 'string')
        return null;
    if (typeof rec.hasSecret !== 'boolean')
        return null;
    return {
        configured: rec.configured,
        maskedUrl: rec.maskedUrl,
        hasSecret: rec.hasSecret,
        format: normalizeWebhookFormat(rec.format),
        ...(typeof rec.updatedAt === 'number' ? { updatedAt: rec.updatedAt } : {}),
        ...(typeof rec.lastDeliveryAt === 'number' ? { lastDeliveryAt: rec.lastDeliveryAt } : {}),
        ...(typeof rec.lastError === 'string' ? { lastError: rec.lastError } : {}),
    };
}
function parseHostStatus(raw) {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw))
        return null;
    const rec = raw;
    if (rec.ok !== true)
        return null;
    if (typeof rec.protocolVersion !== 'number' || !Number.isFinite(rec.protocolVersion))
        return null;
    if (typeof rec.platform !== 'string' || rec.platform === '')
        return null;
    if (typeof rec.hostNativeAvailable !== 'boolean')
        return null;
    if (!VALID_BACKENDS.has(rec.backend))
        return null;
    return {
        ok: true,
        protocolVersion: rec.protocolVersion,
        platform: rec.platform,
        hostNativeAvailable: rec.hostNativeAvailable,
        backend: rec.backend,
    };
}
/** Current cached host bridge capability snapshot, or `null` if unavailable/unprobed. */
export function getHostBridgeStatus() {
    return hostStatus;
}
/** Subscribe to host bridge capability updates; returns the disposer. */
export function subscribeHostBridgeStatus(listener) {
    statusListeners.add(listener);
    return () => { statusListeners.delete(listener); };
}
/** Reset cached bridge state (for unit tests). */
export function resetHostBridgeStatusForTest() {
    hostStatus = null;
    webhookSummary = null;
    emitStatus();
    emitWebhook();
}
/** Current cached host-only webhook summary, or `null` if unavailable/unprobed. */
export function getWebhookSummary() {
    return webhookSummary;
}
/** Subscribe to host-only webhook summary updates; returns the disposer. */
export function subscribeWebhookSummary(listener) {
    webhookListeners.add(listener);
    return () => { webhookListeners.delete(listener); };
}
/** Probe `/api/task-notify/status` once and update the cached host capability snapshot. */
export async function probeHostBridge() {
    if (typeof fetch !== 'function')
        return null;
    try {
        const response = await fetch(BRIDGE_STATUS_PATH, { method: 'GET' });
        if (!response.ok)
            return null;
        const parsed = parseHostStatus(await response.json());
        if (parsed === null)
            return null;
        hostStatus = parsed;
        emitStatus();
        return parsed;
    }
    catch {
        return null;
    }
}
/** Best-effort push of the current settings (and optional UI language) to the host bridge. */
export function pushSettingsToHost(settings, lang) {
    if (typeof fetch !== 'function')
        return;
    try {
        void Promise.resolve(fetch(BRIDGE_SETTINGS_PATH, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                settings,
                ...(lang === undefined ? {} : { lang }),
            }),
        })).catch(() => { });
    }
    catch {
        // No bridge or transient network error; local behavior continues.
    }
}
/** Trigger a test native OS notification via `/api/task-notify/test`. */
export async function triggerHostTestNotification(payload) {
    if (typeof fetch !== 'function')
        return { ok: false };
    try {
        const response = await fetch(BRIDGE_TEST_PATH, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload ?? {}),
        });
        if (!response.ok)
            return { ok: false };
        const data = (await response.json());
        return {
            ok: data.ok === true,
            ...(VALID_BACKENDS.has(data.backend)
                ? { backend: data.backend }
                : {}),
        };
    }
    catch {
        return { ok: false };
    }
}
/** Fetch host-only webhook status & masked metadata from `GET /api/task-notify/webhook`. */
export async function fetchWebhookSummary() {
    if (typeof fetch !== 'function')
        return null;
    try {
        const response = await fetch(BRIDGE_WEBHOOK_PATH, { method: 'GET' });
        if (!response.ok)
            return null;
        const data = (await response.json());
        const parsed = parseWebhookSummary(data.summary);
        if (parsed === null)
            return null;
        webhookSummary = parsed;
        emitWebhook();
        return parsed;
    }
    catch {
        return null;
    }
}
/** Persist webhook config directly to Host storage (`POST /api/task-notify/webhook`). */
export async function saveWebhookConfig(input) {
    if (typeof fetch !== 'function')
        return { ok: false, error: 'fetch unavailable' };
    try {
        const response = await fetch(BRIDGE_WEBHOOK_PATH, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(input),
        });
        const data = (await response.json());
        const summary = parseWebhookSummary(data.summary);
        if (summary !== null) {
            webhookSummary = summary;
            emitWebhook();
        }
        return {
            ok: response.ok && data.ok === true,
            ...(typeof data.error === 'string' ? { error: data.error } : {}),
            ...(summary === null ? {} : { summary }),
        };
    }
    catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'network error' };
    }
}
/** Deliver a test webhook payload from Host (`POST /api/task-notify/webhook/test`). */
export async function testWebhookDelivery() {
    if (typeof fetch !== 'function')
        return { ok: false, error: 'fetch unavailable' };
    try {
        const response = await fetch(BRIDGE_WEBHOOK_TEST_PATH, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({}),
        });
        const data = (await response.json());
        const summary = parseWebhookSummary(data.summary);
        if (summary !== null) {
            webhookSummary = summary;
            emitWebhook();
        }
        return {
            ok: response.ok && data.ok === true,
            ...(typeof data.status === 'number' ? { status: data.status } : {}),
            ...(typeof data.error === 'string' ? { error: data.error } : {}),
            ...(summary === null ? {} : { summary }),
        };
    }
    catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'network error' };
    }
}
/** Mirror a client-only event (e.g. pending review) to Host inbox for escalation tracking. */
export function mirrorEscalationEvent(payload) {
    if (typeof fetch !== 'function')
        return;
    try {
        void Promise.resolve(fetch(BRIDGE_ESCALATION_EVENT_PATH, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
        })).catch(() => { });
    }
    catch {
        // Best-effort bridge sync.
    }
}
