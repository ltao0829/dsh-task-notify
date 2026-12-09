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
export declare const ANOMALY_KINDS: readonly ["stall", "tool-loop", "compaction-loop", "pending-stale"];
export type AnomalyKind = (typeof ANOMALY_KINDS)[number];
export declare const DEFAULT_STALL_MINUTES = 10;
export declare const MAX_STALL_MINUTES = 120;
export declare const DEFAULT_TOOL_ERROR_STREAK = 4;
export declare const MAX_TOOL_ERROR_STREAK = 20;
export declare const DEFAULT_COMPACTION_BURST = 3;
export declare const MAX_COMPACTION_BURST = 10;
export declare const DEFAULT_PENDING_STALE_MINUTES = 5;
export declare const MAX_PENDING_STALE_MINUTES = 60;
export declare const WATCHDOG_TICK_MS = 15000;
export interface WatchdogConfig {
    enabled: boolean;
    stallMinutes: number;
    toolErrorStreak: number;
    compactionBurst: number;
    pendingStaleMinutes: number;
}
export interface WatchdogSessionMeta {
    title?: string;
    cwd?: string;
}
export interface AnomalyAlert {
    anomalyKind: AnomalyKind;
    sessionId: string;
    title?: string;
    cwd?: string;
    message: string;
    fingerprint: string;
}
export interface SessionWatchdog {
    markRunning: (sessionId: string, meta?: WatchdogSessionMeta) => void;
    recordActivity: (sessionId: string, meta?: WatchdogSessionMeta) => void;
    recordToolResult: (sessionId: string, opts: WatchdogSessionMeta & {
        isError: boolean;
        toolName?: string;
        reason?: string;
    }) => void;
    recordCompaction: (sessionId: string, meta?: WatchdogSessionMeta) => void;
    markIdle: (sessionId: string) => void;
    markPending: (sessionId: string, key: string, pendingKind: string, meta?: WatchdogSessionMeta) => void;
    clearPending: (sessionId: string) => void;
    removeSession: (sessionId: string) => void;
    tick: () => void;
    snapshot: () => {
        trackedRunning: number;
        trackedPending: number;
    };
    clear: () => void;
}
export declare function clampStallMinutes(value: unknown): number;
export declare function clampToolErrorStreak(value: unknown): number;
export declare function clampCompactionBurst(value: unknown): number;
export declare function clampPendingStaleMinutes(value: unknown): number;
/** Create a non-destructive runtime anomaly watchdog across running and pending sessions. */
export declare function createSessionWatchdog(opts: {
    getConfig: () => WatchdogConfig;
    now?: () => number;
    onAlert: (alert: AnomalyAlert) => void;
}): SessionWatchdog;
//# sourceMappingURL=watchdog.d.ts.map