/**
 * Client-side interface to the host HTTP bridge (`/api/task-notify/*`).
 * Keeps host capability state synchronized cleanly with React settings UI and
 * the notification dispatcher while degrading silently when headless/absent.
 * @module @ltao0829/dsh-task-notify/client/host-bridge
 */
import { BRIDGE_SETTINGS_PATH, BRIDGE_STATUS_PATH, BRIDGE_TEST_PATH, } from "../shared/bridge.js";
const VALID_BACKENDS = new Set([
    'notify-send',
    'gdbus',
    'osascript',
    'powershell',
    'unsupported',
]);
let hostStatus = null;
const statusListeners = new Set();
function emitStatus() {
    for (const listener of [...statusListeners])
        listener();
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
    emitStatus();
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
