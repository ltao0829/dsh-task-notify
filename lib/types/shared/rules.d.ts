/**
 * Pure conditional filtering and smart notification routing engine.
 *
 * Shared between the host backend and browser client (zero DOM, zero Node
 * builtins) so duration gating, workspace (`cwd`) filtering, keyword matching,
 * and priority routing behave identically everywhere.
 * @module @ltao0829/dsh-task-notify/shared/rules
 */
export declare const RULE_EVENT_KINDS: readonly ["turn", "job", "review", "failure", "anomaly"];
export type RuleEventKind = (typeof RULE_EVENT_KINDS)[number];
export declare const RULE_ACTIONS: readonly ["silent", "toast-only", "standard", "urgent"];
export type RuleAction = (typeof RULE_ACTIONS)[number];
export type AlertPriority = 'low' | 'normal' | 'high' | 'critical';
export declare const MAX_ROUTING_RULES = 32;
export declare const MAX_MIN_DURATION_SECONDS = 3600;
export declare const MAX_RULE_DURATION_SECONDS = 86400;
/** Declarative rule matched top-to-bottom; first matching enabled rule wins. */
export interface RoutingRule {
    id: string;
    name: string;
    enabled: boolean;
    /** Event kinds matched; empty/omitted matches all event kinds. */
    kinds?: RuleEventKind[];
    /** Comma/semicolon-separated workspace path substrings or `*` wildcards. */
    cwdPattern?: string;
    /** Comma/semicolon-separated case-insensitive keywords across title/message/job. */
    keywordPattern?: string;
    /** Minimum elapsed duration in seconds (applies when event carries `durationMs`). */
    minDurationSec?: number;
    action: RuleAction;
}
/** Normalized event facts evaluated against routing rules and duration gate. */
export interface RuleEventInput {
    kind: RuleEventKind;
    sessionId: string;
    title?: string;
    cwd?: string;
    message?: string;
    jobKind?: string;
    jobLabel?: string;
    jobStatus?: string;
    durationMs?: number;
}
/** Delivery plan produced by the rule engine for one notification event. */
export interface RuleDecision {
    allow: boolean;
    action: RuleAction;
    priority: AlertPriority;
    toast: boolean;
    os: boolean;
    sound: boolean;
    bypassQuiet: boolean;
    bypassFocus: boolean;
    matchedRuleId?: string;
    suppressedByMinDuration?: boolean;
}
/** Rule engine configuration subset read by both host and client. */
export interface RuleEvaluationConfig {
    minDurationSeconds: number;
    rules: readonly RoutingRule[];
}
export type RulePresetId = 'urgent-failure' | 'error-keywords' | 'quiet-sandbox';
/** Clamp a numeric threshold into `0..max` integer seconds. */
export declare function clampMinDurationSeconds(value: unknown, max?: number): number;
/** Normalize path separators to forward slashes and lowercase for cross-OS matching. */
export declare function normalizePathForMatch(value: string): string;
/** Match workspace `cwd` against comma/semicolon-separated substrings or `*` globs. */
export declare function matchesCwdPattern(cwd: string | undefined, pattern: string | undefined): boolean;
/** Match event title, error message, or job metadata against comma/semicolon-separated keywords. */
export declare function matchesKeywordPattern(event: RuleEventInput, pattern: string | undefined): boolean;
/** Coerce and sanitize an untrusted array of routing rules. */
export declare function sanitizeRoutingRules(raw: unknown): RoutingRule[];
/** Expand a {@link RuleAction} into concrete channel and bypass flags. */
export declare function decisionForAction(action: RuleAction, matchedRuleId?: string, suppressedByMinDuration?: boolean): RuleDecision;
/**
 * Evaluate routing rules top-to-bottom, falling back to the global minimum
 * turn-duration gate when no explicit rule matched.
 */
export declare function evaluateRules(event: RuleEventInput, config: RuleEvaluationConfig): RuleDecision;
/** Format an elapsed millisecond duration cleanly for templates (`<1s`, `12s`, `2m 5s`, `1h 1m`). */
export declare function formatDuration(durationMs: number | undefined): string;
/** Pure cross-platform basename for POSIX `/` and Windows `\` workspace paths. */
export declare function pathBasename(cwd: string | undefined): string;
/** Build one ready-to-use preset rule with a unique identifier. */
export declare function createPresetRule(preset: RulePresetId, existingIds: readonly string[], customLabel?: string): RoutingRule;
//# sourceMappingURL=rules.d.ts.map