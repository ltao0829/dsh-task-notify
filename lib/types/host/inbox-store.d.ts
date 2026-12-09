/**
 * Host-side bounded persistent notification inbox store.
 *
 * Persists filtered alerts atomically to `<DSH_HOME>/storages/dsh-task-notify/inbox.json`
 * (staying in-memory under Vitest unless explicitly configured) so headless/desktop
 * runs retain a recoverable catch-up digest across page reloads and restarts.
 * @module @ltao0829/dsh-task-notify/host/inbox-store
 */
import { type CatchUpDigest, type InboxEntry } from '../shared/inbox.ts';
import type { AlertPriority, RuleEventKind } from '../shared/rules.ts';
export interface AddInboxInput {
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
    status?: 'unread' | 'read';
}
export interface HostInboxStore {
    list: () => InboxEntry[];
    digest: () => CatchUpDigest;
    add: (input: AddInboxInput) => InboxEntry;
    ack: (filter?: {
        ids?: readonly string[];
        sessionId?: string;
    }) => InboxEntry[];
    clear: () => InboxEntry[];
}
/** Resolve the host persistence file path, or `null` for in-memory test runs. */
export declare function resolveDefaultInboxPath(): string | null;
/** Create a bounded persistent host inbox store. */
export declare function createHostInboxStore(opts?: {
    filePath?: string | null;
    maxEntries?: number;
}): HostInboxStore;
//# sourceMappingURL=inbox-store.d.ts.map