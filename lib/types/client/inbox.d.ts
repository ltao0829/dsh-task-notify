/**
 * Client-side reactive notification inbox store backed by localStorage and
 * synchronized best-effort with the host bridge (`/api/task-notify/inbox*`).
 * @module @ltao0829/dsh-task-notify/client/inbox
 */
import { type InboxEntry, type InboxEntryStatus } from '../shared/inbox.ts';
import type { AlertPriority, RuleEventKind } from '../shared/rules.ts';
/** Read the current bounded inbox entries (newest-first). */
export declare function getInboxEntries(): readonly InboxEntry[];
/** Subscribe to inbox changes; returns the disposer. */
export declare function subscribeInbox(listener: () => void): () => void;
export interface RecordInboxInput {
    id?: string;
    createdAt?: number;
    kind: RuleEventKind;
    sessionId: string;
    title: string;
    body: string;
    cwd?: string;
    durationMs?: number;
    priority: AlertPriority;
    matchedRuleId?: string;
    count?: number;
    status?: InboxEntryStatus;
}
/** Record one notification event into the local inbox store. */
export declare function recordInboxEntry(input: RecordInboxInput): InboxEntry;
/** Mark matching inbox entries (`ids`, `sessionId`, or all when omitted) as read and sync to host. */
export declare function markInboxRead(filter?: {
    ids?: readonly string[];
    sessionId?: string;
}): void;
/** Clear all inbox entries locally and on the host bridge. */
export declare function clearInbox(): void;
/** Reset cached inbox entries (for unit tests). */
export declare function resetInboxForTest(): void;
/** Pull host inbox entries on startup and merge cleanly with client-side entries. */
export declare function syncInboxFromHost(): Promise<readonly InboxEntry[] | null>;
//# sourceMappingURL=inbox.d.ts.map