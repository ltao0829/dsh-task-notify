import type { InboxEntry } from './inbox.ts';
import type { AlertPriority, RuleEventKind } from './rules.ts';
export declare const BRIDGE_WEBHOOK_PATH = "/api/task-notify/webhook";
export declare const BRIDGE_WEBHOOK_TEST_PATH = "/api/task-notify/webhook/test";
export declare const BRIDGE_ESCALATION_EVENT_PATH = "/api/task-notify/escalation/event";
export declare const ESCALATION_SCOPES: readonly ["urgent-only", "important", "all"];
export type EscalationScope = (typeof ESCALATION_SCOPES)[number];
export declare const WEBHOOK_FORMATS: readonly ["generic", "bark", "feishu", "dingtalk", "wecom", "slack"];
export type WebhookFormat = (typeof WEBHOOK_FORMATS)[number];
export declare const ESCALATION_DELAY_MIN_MINUTES = 1;
export declare const ESCALATION_DELAY_MAX_MINUTES = 60;
export declare const DEFAULT_ESCALATION_DELAY_MINUTES = 5;
export declare const ESCALATION_REPEAT_MIN_MINUTES = 0;
export declare const ESCALATION_REPEAT_MAX_MINUTES = 120;
export declare const DEFAULT_ESCALATION_REPEAT_MINUTES = 15;
export declare const ESCALATION_MAX_ATTEMPTS_MIN = 1;
export declare const ESCALATION_MAX_ATTEMPTS_MAX = 3;
export declare const DEFAULT_ESCALATION_MAX_ATTEMPTS = 2;
export declare const ESCALATION_TICK_MS = 15000;
export interface EscalationPolicy {
    enabled: boolean;
    delayMinutes: number;
    repeatMinutes: number;
    maxAttempts: number;
    scope: EscalationScope;
}
export interface EscalationTrigger {
    entry: InboxEntry;
    attempt: number;
    maxAttempts: number;
    escalatedAt: number;
}
export interface EscalationTrackedState {
    entryId: string;
    kind: RuleEventKind;
    priority: AlertPriority;
    sessionId: string;
    createdAt: number;
    attempts: number;
    lastEscalatedAt?: number;
}
export interface WebhookEventPayload {
    eventId: string;
    title: string;
    body: string;
    kind: RuleEventKind;
    priority: AlertPriority;
    sessionId: string;
    cwd?: string;
    attempt: number;
    maxAttempts: number;
    createdAt: number;
    escalatedAt: number;
    isTest?: boolean;
}
export interface WebhookSummary {
    configured: boolean;
    maskedUrl: string;
    hasSecret: boolean;
    format: WebhookFormat;
    updatedAt?: number;
    lastDeliveryAt?: number;
    lastError?: string;
}
export declare function clampEscalationDelayMinutes(value: unknown): number;
export declare function clampEscalationRepeatMinutes(value: unknown): number;
export declare function clampEscalationMaxAttempts(value: unknown): number;
export declare function normalizeEscalationScope(value: unknown): EscalationScope;
export declare function normalizeWebhookFormat(value: unknown): WebhookFormat;
export declare function isEventEligibleForEscalation(entry: Pick<InboxEntry, 'kind' | 'priority'>, scope: EscalationScope): boolean;
export declare function validateWebhookUrl(raw: unknown): {
    ok: true;
    url: string;
} | {
    ok: false;
    reason: string;
};
export declare function maskWebhookUrl(raw: string | undefined | null): string;
export declare function formatWebhookPayload(format: WebhookFormat, event: WebhookEventPayload): Record<string, unknown>;
export declare function createEscalationEngine(opts?: {
    now?: () => number;
}): {
    tick(unreadEntries: readonly InboxEntry[], policy: EscalationPolicy): EscalationTrigger[];
    ack(filter?: {
        ids?: string[];
        sessionId?: string;
    }): void;
    clear(): void;
    snapshot(): EscalationTrackedState[];
};
export type EscalationEngine = ReturnType<typeof createEscalationEngine>;
//# sourceMappingURL=escalation.d.ts.map