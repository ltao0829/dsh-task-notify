/**
 * Host HTTP bridge mounted through DSH's `connection.fetch.register`, inheriting
 * DSH's Browser-Trust fence and operator authentication automatically.
 * @module @ltao0829/dsh-task-notify/host/bridge
 */
import { type HostBridgeLang, type HostBridgeStatus, type NativeNotifyBackend } from '../shared/bridge.ts';
import type { WebhookSummary } from '../shared/escalation.ts';
import type { CatchUpDigest, InboxEntry } from '../shared/inbox.ts';
export interface BridgeRouteSpec {
    path: string;
    methods: readonly ('GET' | 'HEAD' | 'POST')[];
    requestBody: 'buffered';
    fetch: (request: Request) => Promise<Response>;
}
export interface ConnectionFetchService {
    fetch: {
        register(route: BridgeRouteSpec): () => Promise<void>;
    };
}
export interface InboxSnapshotPayload {
    entries: InboxEntry[];
    digest: CatchUpDigest;
}
export interface HostBridgeHandlers {
    getStatus: () => HostBridgeStatus;
    onSettings: (payload: Record<string, unknown>) => void;
    onTest: (input: {
        title?: string;
        body?: string;
        lang?: HostBridgeLang;
    }) => {
        ok: boolean;
        backend: NativeNotifyBackend;
    };
    getInbox: () => InboxSnapshotPayload;
    onInboxAck: (filter: {
        ids?: string[];
        sessionId?: string;
    }) => InboxSnapshotPayload;
    onInboxClear: () => InboxSnapshotPayload;
    getWebhookSummary: () => WebhookSummary;
    onWebhookConfig: (payload: Record<string, unknown>) => {
        ok: boolean;
        error?: string;
        summary: WebhookSummary;
    };
    onWebhookTest: () => Promise<{
        ok: boolean;
        status?: number;
        error?: string;
        summary: WebhookSummary;
    }>;
    onEscalationEvent: (payload: Record<string, unknown>) => {
        ok: boolean;
        error?: string;
        entry?: InboxEntry;
    };
}
/**
 * Register `/api/task-notify/status`, `/api/task-notify/settings`, and
 * `/api/task-notify/test` on DSH's host connection service.
 */
export declare function registerHostBridge(connection: ConnectionFetchService, handlers: HostBridgeHandlers): () => Promise<void>;
//# sourceMappingURL=bridge.d.ts.map