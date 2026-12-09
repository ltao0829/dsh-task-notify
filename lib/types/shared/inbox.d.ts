/**
 * Shared notification inbox model, catch-up digest builder, and burst coalescer.
 *
 * Strictly pure (zero DOM, zero Node builtins) so both `lib/index.js` and
 * `lib/client.js` bundle it without altering the frozen DSH platform externals.
 * @module @ltao0829/dsh-task-notify/shared/inbox
 */
import { type AlertPriority, type RuleEventKind } from './rules.ts';
export declare const BRIDGE_INBOX_PATH = "/api/task-notify/inbox";
export declare const BRIDGE_INBOX_ACK_PATH = "/api/task-notify/inbox/ack";
export declare const BRIDGE_INBOX_CLEAR_PATH = "/api/task-notify/inbox/clear";
export declare const INBOX_MAX_ENTRIES = 100;
export declare const MAX_COALESCE_WINDOW_SECONDS = 30;
export type InboxEntryStatus = 'unread' | 'read';
export interface InboxEntry {
    id: string;
    createdAt: number;
    kind: RuleEventKind;
    sessionId: string;
    title: string;
    body: string;
    cwd?: string;
    durationMs?: number;
    priority: AlertPriority;
    matchedRuleId?: string;
    count: number;
    status: InboxEntryStatus;
}
export interface CatchUpDigest {
    totalUnread: number;
    counts: Record<RuleEventKind, number>;
    urgentCount: number;
    sessionsAffected: number;
    oldestUnreadAt: number | null;
    newestUnreadAt: number | null;
    highlights: InboxEntry[];
}
export interface BurstSummaryItem {
    kind: RuleEventKind;
    sessionId: string;
    title: string;
    body: string;
    priority: AlertPriority;
}
/** Clamp burst-coalescing window seconds into `0..30` (0 disables batching). */
export declare function clampCoalesceWindowSeconds(value: unknown): number;
/** Return the highest severity priority from a non-empty or empty list. */
export declare function highestPriority(priorities: readonly AlertPriority[]): AlertPriority;
/** Coerce, deduplicate, sort newest-first, and cap an untrusted array of inbox entries. */
export declare function sanitizeInboxEntries(raw: unknown, maxEntries?: number): InboxEntry[];
/** Prepend one entry (replacing same id if present) and cap the bounded inbox. */
export declare function appendInboxEntry(entries: readonly InboxEntry[], entry: InboxEntry, maxEntries?: number): InboxEntry[];
/** Mark matching entries (`ids`, `sessionId`, or all when filter omitted) as `'read'`. */
export declare function markInboxEntriesRead(entries: readonly InboxEntry[], filter?: {
    ids?: readonly string[];
    sessionId?: string;
}): InboxEntry[];
/** Summarize unread inbox entries into a catch-up digest sorted by severity then recency. */
export declare function buildCatchUpDigest(entries: readonly InboxEntry[], maxHighlights?: number): CatchUpDigest;
/** Summarize a coalesced burst of 1 or more notification items cleanly. */
export declare function summarizeBurstBatch(items: readonly BurstSummaryItem[], lang: 'zh' | 'en'): {
    title: string;
    body: string;
    priority: AlertPriority;
};
export interface BurstCoalescer<T> {
    push: (item: T) => void;
    flush: () => void;
    pendingCount: () => number;
    dispose: () => void;
}
/**
 * Coalesce bursts within a configurable sliding/fixed time window.
 * When `getWindowMs() <= 0`, pushes deliver synchronously; urgent items flush immediately.
 */
export declare function createBurstCoalescer<T>(opts: {
    getWindowMs: () => number;
    isUrgent?: (item: T) => boolean;
    onFlush: (batch: T[]) => void;
}): BurstCoalescer<T>;
//# sourceMappingURL=inbox.d.ts.map