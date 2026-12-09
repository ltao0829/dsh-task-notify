/**
 * Non-destructive runtime anomaly watchdog state machine shared between the host
 * and browser client (zero DOM, zero Node builtins).
 *
 * Observes running tasks and emits early alerts without killing tasks when:
 * - `stall`: a running session emits no activity for `stallMinutes`
 * - `tool-loop`: consecutive `tool/result` errors reach `toolErrorStreak`
 * - `compaction-loop`: context compactions in one turn reach `compactionBurst`
 * - `pending-stale`: an approval/review/question waits longer than `pendingStaleMinutes`
 * @module @ltao0829/dsh-task-notify/shared/watchdog
 */
export const ANOMALY_KINDS = ['stall', 'tool-loop', 'compaction-loop', 'pending-stale'];
export const DEFAULT_STALL_MINUTES = 10;
export const MAX_STALL_MINUTES = 120;
export const DEFAULT_TOOL_ERROR_STREAK = 4;
export const MAX_TOOL_ERROR_STREAK = 20;
export const DEFAULT_COMPACTION_BURST = 3;
export const MAX_COMPACTION_BURST = 10;
export const DEFAULT_PENDING_STALE_MINUTES = 5;
export const MAX_PENDING_STALE_MINUTES = 60;
export const WATCHDOG_TICK_MS = 15_000;
function clampBoundedInt(value, fallback, max) {
    if (typeof value !== 'number' || !Number.isFinite(value))
        return fallback;
    return Math.min(max, Math.max(0, Math.round(value)));
}
export function clampStallMinutes(value) {
    return clampBoundedInt(value, DEFAULT_STALL_MINUTES, MAX_STALL_MINUTES);
}
export function clampToolErrorStreak(value) {
    return clampBoundedInt(value, DEFAULT_TOOL_ERROR_STREAK, MAX_TOOL_ERROR_STREAK);
}
export function clampCompactionBurst(value) {
    return clampBoundedInt(value, DEFAULT_COMPACTION_BURST, MAX_COMPACTION_BURST);
}
export function clampPendingStaleMinutes(value) {
    return clampBoundedInt(value, DEFAULT_PENDING_STALE_MINUTES, MAX_PENDING_STALE_MINUTES);
}
/** Create a non-destructive runtime anomaly watchdog across running and pending sessions. */
export function createSessionWatchdog(opts) {
    const nowFn = opts.now ?? (() => Date.now());
    const runningSessions = new Map();
    const pendingSessions = new Map();
    const mergeMeta = (target, meta) => {
        if (meta?.title !== undefined && meta.title !== '')
            target.title = meta.title;
        if (meta?.cwd !== undefined && meta.cwd !== '')
            target.cwd = meta.cwd;
    };
    const ensureRunning = (sessionId, meta) => {
        const existing = runningSessions.get(sessionId);
        if (existing !== undefined) {
            mergeMeta(existing, meta);
            return existing;
        }
        const ts = nowFn();
        const created = {
            startedAt: ts,
            lastActivityAt: ts,
            stallAlerted: false,
            toolErrorCount: 0,
            toolLoopAlerted: false,
            compactionCount: 0,
            compactionAlerted: false,
            ...(meta?.title ? { title: meta.title } : {}),
            ...(meta?.cwd ? { cwd: meta.cwd } : {}),
        };
        runningSessions.set(sessionId, created);
        return created;
    };
    const markRunning = (sessionId, meta) => {
        ensureRunning(sessionId, meta);
    };
    const recordActivity = (sessionId, meta) => {
        const tracker = ensureRunning(sessionId, meta);
        tracker.lastActivityAt = nowFn();
        tracker.stallAlerted = false;
    };
    const recordToolResult = (sessionId, info) => {
        const tracker = ensureRunning(sessionId, info);
        tracker.lastActivityAt = nowFn();
        tracker.stallAlerted = false;
        if (!info.isError) {
            tracker.toolErrorCount = 0;
            tracker.toolLoopAlerted = false;
            return;
        }
        tracker.toolErrorCount += 1;
        const cfg = opts.getConfig();
        if (cfg.enabled
            && cfg.toolErrorStreak > 0
            && tracker.toolErrorCount >= cfg.toolErrorStreak
            && !tracker.toolLoopAlerted) {
            tracker.toolLoopAlerted = true;
            const detailParts = [info.toolName, info.reason].filter((part) => typeof part === 'string' && part !== '');
            const detail = detailParts.length > 0 ? `: ${detailParts.join(' · ').slice(0, 120)}` : '';
            opts.onAlert({
                anomalyKind: 'tool-loop',
                sessionId,
                ...(tracker.title ? { title: tracker.title } : {}),
                ...(tracker.cwd ? { cwd: tracker.cwd } : {}),
                message: `${tracker.toolErrorCount} consecutive tool errors${detail}`,
                fingerprint: `tool-loop:${sessionId}:${tracker.startedAt}`,
            });
        }
    };
    const recordCompaction = (sessionId, meta) => {
        const tracker = ensureRunning(sessionId, meta);
        tracker.lastActivityAt = nowFn();
        tracker.stallAlerted = false;
        tracker.compactionCount += 1;
        const cfg = opts.getConfig();
        if (cfg.enabled
            && cfg.compactionBurst > 0
            && tracker.compactionCount >= cfg.compactionBurst
            && !tracker.compactionAlerted) {
            tracker.compactionAlerted = true;
            opts.onAlert({
                anomalyKind: 'compaction-loop',
                sessionId,
                ...(tracker.title ? { title: tracker.title } : {}),
                ...(tracker.cwd ? { cwd: tracker.cwd } : {}),
                message: `${tracker.compactionCount} context compactions in current run`,
                fingerprint: `compaction-loop:${sessionId}:${tracker.startedAt}`,
            });
        }
    };
    const markIdle = (sessionId) => {
        runningSessions.delete(sessionId);
    };
    const markPending = (sessionId, key, pendingKind, meta) => {
        const existing = pendingSessions.get(sessionId);
        if (existing !== undefined && existing.key === key) {
            mergeMeta(existing, meta);
            return;
        }
        pendingSessions.set(sessionId, {
            key,
            pendingKind,
            pendingSince: nowFn(),
            alerted: false,
            ...(meta?.title ? { title: meta.title } : {}),
            ...(meta?.cwd ? { cwd: meta.cwd } : {}),
        });
    };
    const clearPending = (sessionId) => {
        pendingSessions.delete(sessionId);
    };
    const removeSession = (sessionId) => {
        runningSessions.delete(sessionId);
        pendingSessions.delete(sessionId);
    };
    const tick = () => {
        const cfg = opts.getConfig();
        if (!cfg.enabled)
            return;
        const current = nowFn();
        if (cfg.stallMinutes > 0) {
            const stallMs = cfg.stallMinutes * 60_000;
            for (const [sessionId, tracker] of runningSessions) {
                if (tracker.stallAlerted)
                    continue;
                if (current - tracker.lastActivityAt < stallMs)
                    continue;
                tracker.stallAlerted = true;
                opts.onAlert({
                    anomalyKind: 'stall',
                    sessionId,
                    ...(tracker.title ? { title: tracker.title } : {}),
                    ...(tracker.cwd ? { cwd: tracker.cwd } : {}),
                    message: `No progress for ${cfg.stallMinutes}m`,
                    fingerprint: `stall:${sessionId}:${tracker.lastActivityAt}`,
                });
            }
        }
        if (cfg.pendingStaleMinutes > 0) {
            const staleMs = cfg.pendingStaleMinutes * 60_000;
            for (const [sessionId, tracker] of pendingSessions) {
                if (tracker.alerted)
                    continue;
                if (current - tracker.pendingSince < staleMs)
                    continue;
                tracker.alerted = true;
                opts.onAlert({
                    anomalyKind: 'pending-stale',
                    sessionId,
                    ...(tracker.title ? { title: tracker.title } : {}),
                    ...(tracker.cwd ? { cwd: tracker.cwd } : {}),
                    message: `Waiting on ${tracker.pendingKind} for ${cfg.pendingStaleMinutes}m`,
                    fingerprint: `pending-stale:${sessionId}:${tracker.key}`,
                });
            }
        }
    };
    return {
        markRunning,
        recordActivity,
        recordToolResult,
        recordCompaction,
        markIdle,
        markPending,
        clearPending,
        removeSession,
        tick,
        snapshot: () => ({
            trackedRunning: runningSessions.size,
            trackedPending: pendingSessions.size,
        }),
        clear: () => {
            runningSessions.clear();
            pendingSessions.clear();
        },
    };
}
