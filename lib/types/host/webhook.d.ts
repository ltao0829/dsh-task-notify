import { type WebhookEventPayload, type WebhookSummary } from '../shared/escalation.ts';
export interface WebhookConfigInput {
    url?: string;
    secret?: string;
    format?: unknown;
    clearUrl?: boolean;
    clearSecret?: boolean;
}
export interface HostWebhookDeliverResult {
    ok: boolean;
    status?: number;
    error?: string;
    summary: WebhookSummary;
}
export declare function resolveDefaultWebhookSecretPath(): string | null;
export declare function signWebhookPayload(secret: string, timestampSec: number, rawBody: string): string;
export declare function createHostWebhookStore(opts?: {
    filePath?: string | null;
    fetchImpl?: typeof fetch;
    now?: () => number;
    timeoutMs?: number;
}): {
    getSummary: () => WebhookSummary;
    configure(input: WebhookConfigInput): {
        ok: true;
        summary: WebhookSummary;
    } | {
        ok: false;
        error: string;
        summary: WebhookSummary;
    };
    deliver(event: WebhookEventPayload): Promise<HostWebhookDeliverResult>;
};
export type HostWebhookStore = ReturnType<typeof createHostWebhookStore>;
//# sourceMappingURL=webhook.d.ts.map