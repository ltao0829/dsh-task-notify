/**
 * Pure conditional filtering and smart notification routing engine.
 *
 * Shared between the host backend and browser client (zero DOM, zero Node
 * builtins) so duration gating, workspace (`cwd`) filtering, keyword matching,
 * and priority routing behave identically everywhere.
 * @module @ltao0829/dsh-task-notify/shared/rules
 */

export const RULE_EVENT_KINDS = ['turn', 'job', 'review', 'failure', 'anomaly'] as const
export type RuleEventKind = (typeof RULE_EVENT_KINDS)[number]

export const RULE_ACTIONS = ['silent', 'toast-only', 'standard', 'urgent'] as const
export type RuleAction = (typeof RULE_ACTIONS)[number]

export type AlertPriority = 'low' | 'normal' | 'high' | 'critical'

export const MAX_ROUTING_RULES = 32
export const MAX_MIN_DURATION_SECONDS = 3600
export const MAX_RULE_DURATION_SECONDS = 86400

const MAX_RULE_NAME_CHARS = 80
const MAX_PATTERN_CHARS = 256

/** Declarative rule matched top-to-bottom; first matching enabled rule wins. */
export interface RoutingRule {
  id: string
  name: string
  enabled: boolean
  /** Event kinds matched; empty/omitted matches all event kinds. */
  kinds?: RuleEventKind[]
  /** Comma/semicolon-separated workspace path substrings or `*` wildcards. */
  cwdPattern?: string
  /** Comma/semicolon-separated case-insensitive keywords across title/message/job. */
  keywordPattern?: string
  /** Minimum elapsed duration in seconds (applies when event carries `durationMs`). */
  minDurationSec?: number
  action: RuleAction
}

/** Normalized event facts evaluated against routing rules and duration gate. */
export interface RuleEventInput {
  kind: RuleEventKind
  sessionId: string
  title?: string
  cwd?: string
  message?: string
  jobKind?: string
  jobLabel?: string
  jobStatus?: string
  durationMs?: number
}

/** Delivery plan produced by the rule engine for one notification event. */
export interface RuleDecision {
  allow: boolean
  action: RuleAction
  priority: AlertPriority
  toast: boolean
  os: boolean
  sound: boolean
  bypassQuiet: boolean
  bypassFocus: boolean
  matchedRuleId?: string
  suppressedByMinDuration?: boolean
}

/** Rule engine configuration subset read by both host and client. */
export interface RuleEvaluationConfig {
  minDurationSeconds: number
  rules: readonly RoutingRule[]
}

export type RulePresetId = 'urgent-failure' | 'error-keywords' | 'quiet-sandbox'

/** Clamp a numeric threshold into `0..max` integer seconds. */
export function clampMinDurationSeconds(value: unknown, max: number = MAX_MIN_DURATION_SECONDS): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0
  return Math.min(max, Math.max(0, Math.round(value)))
}

/** Normalize path separators to forward slashes and lowercase for cross-OS matching. */
export function normalizePathForMatch(value: string): string {
  return value.replace(/\\/g, '/').trim().toLowerCase()
}

function splitPatternTokens(pattern: string): string[] {
  return pattern
    .split(/[,;]+/)
    .map((part) => part.trim())
    .filter((part) => part !== '')
}

/** Linear-time ordered `*` wildcard match without raw user-supplied RegExp. */
function matchesWildcardToken(normalizedPath: string, normalizedToken: string): boolean {
  const segments = normalizedToken.split('*')
  let cursor = 0
  for (const segment of segments) {
    if (segment === '') continue
    const foundAt = normalizedPath.indexOf(segment, cursor)
    if (foundAt === -1) return false
    cursor = foundAt + segment.length
  }
  return true
}

/** Match workspace `cwd` against comma/semicolon-separated substrings or `*` globs. */
export function matchesCwdPattern(cwd: string | undefined, pattern: string | undefined): boolean {
  if (typeof pattern !== 'string' || pattern.trim() === '') return true
  if (typeof cwd !== 'string' || cwd.trim() === '') return false
  const normalizedCwd = normalizePathForMatch(cwd)
  const tokens = splitPatternTokens(pattern)
  if (tokens.length === 0) return true
  for (const rawToken of tokens) {
    const token = normalizePathForMatch(rawToken)
    if (token === '') continue
    if (token.includes('*')) {
      if (matchesWildcardToken(normalizedCwd, token)) return true
    } else if (normalizedCwd.includes(token)) {
      return true
    }
  }
  return false
}

/** Match event title, error message, or job metadata against comma/semicolon-separated keywords. */
export function matchesKeywordPattern(event: RuleEventInput, pattern: string | undefined): boolean {
  if (typeof pattern !== 'string' || pattern.trim() === '') return true
  const tokens = splitPatternTokens(pattern)
  if (tokens.length === 0) return true
  const haystack = [
    event.title,
    event.message,
    event.jobKind,
    event.jobLabel,
    event.jobStatus,
  ]
    .filter((part): part is string => typeof part === 'string' && part !== '')
    .join('\n')
    .toLowerCase()
  if (haystack === '') return false
  for (const rawToken of tokens) {
    if (haystack.includes(rawToken.toLowerCase())) return true
  }
  return false
}

/** Coerce and sanitize an untrusted array of routing rules. */
export function sanitizeRoutingRules(raw: unknown): RoutingRule[] {
  if (!Array.isArray(raw)) return []
  const seenIds = new Set<string>()
  const out: RoutingRule[] = []

  for (let i = 0; i < raw.length && out.length < MAX_ROUTING_RULES; i++) {
    const entry = raw[i]
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue
    const src = entry as Record<string, unknown>

    const rawId = typeof src.id === 'string' ? src.id.trim().slice(0, 64) : ''
    let id = rawId === '' ? `rule-${out.length + 1}` : rawId
    while (seenIds.has(id)) {
      id = `${id}-${out.length + 1}`
    }
    seenIds.add(id)

    const name = typeof src.name === 'string' ? src.name.trim().slice(0, MAX_RULE_NAME_CHARS) : ''
    const enabled = typeof src.enabled === 'boolean' ? src.enabled : true
    const action: RuleAction = RULE_ACTIONS.includes(src.action as RuleAction)
      ? (src.action as RuleAction)
      : 'standard'

    let kinds: RuleEventKind[] | undefined
    if (Array.isArray(src.kinds)) {
      const seenKinds = new Set<RuleEventKind>()
      const validKinds: RuleEventKind[] = []
      for (const k of src.kinds) {
        if (RULE_EVENT_KINDS.includes(k as RuleEventKind) && !seenKinds.has(k as RuleEventKind)) {
          seenKinds.add(k as RuleEventKind)
          validKinds.push(k as RuleEventKind)
        }
      }
      if (validKinds.length > 0 && validKinds.length < RULE_EVENT_KINDS.length) {
        kinds = validKinds
      }
    }

    const cwdPattern = typeof src.cwdPattern === 'string'
      ? src.cwdPattern.trim().slice(0, MAX_PATTERN_CHARS)
      : ''
    const keywordPattern = typeof src.keywordPattern === 'string'
      ? src.keywordPattern.trim().slice(0, MAX_PATTERN_CHARS)
      : ''
    const minDurationSec = clampMinDurationSeconds(src.minDurationSec, MAX_RULE_DURATION_SECONDS)

    out.push({
      id,
      name,
      enabled,
      ...(kinds === undefined ? {} : { kinds }),
      ...(cwdPattern === '' ? {} : { cwdPattern }),
      ...(keywordPattern === '' ? {} : { keywordPattern }),
      ...(minDurationSec > 0 ? { minDurationSec } : {}),
      action,
    })
  }

  return out
}

/** Expand a {@link RuleAction} into concrete channel and bypass flags. */
export function decisionForAction(
  action: RuleAction,
  matchedRuleId?: string,
  suppressedByMinDuration?: boolean,
): RuleDecision {
  const base =
    action === 'silent'
      ? { allow: false, action, priority: 'low' as const, toast: false, os: false, sound: false, bypassQuiet: false, bypassFocus: false }
      : action === 'toast-only'
        ? { allow: true, action, priority: 'low' as const, toast: true, os: false, sound: false, bypassQuiet: false, bypassFocus: false }
        : action === 'urgent'
          ? { allow: true, action, priority: 'high' as const, toast: true, os: true, sound: true, bypassQuiet: true, bypassFocus: true }
          : { allow: true, action: 'standard' as const, priority: 'normal' as const, toast: true, os: true, sound: true, bypassQuiet: false, bypassFocus: false }

  return {
    ...base,
    ...(matchedRuleId === undefined ? {} : { matchedRuleId }),
    ...(suppressedByMinDuration ? { suppressedByMinDuration: true } : {}),
  }
}

/**
 * Evaluate routing rules top-to-bottom, falling back to the global minimum
 * turn-duration gate when no explicit rule matched.
 */
export function evaluateRules(event: RuleEventInput, config: RuleEvaluationConfig): RuleDecision {
  for (const rule of config.rules) {
    if (!rule.enabled) continue
    if (rule.kinds !== undefined && rule.kinds.length > 0 && !rule.kinds.includes(event.kind)) {
      continue
    }
    if (!matchesCwdPattern(event.cwd, rule.cwdPattern)) continue
    if (!matchesKeywordPattern(event, rule.keywordPattern)) continue
    if (rule.minDurationSec !== undefined && rule.minDurationSec > 0) {
      if (event.durationMs === undefined || event.durationMs < rule.minDurationSec * 1000) {
        continue
      }
    }
    return decisionForAction(rule.action, rule.id)
  }

  if (
    event.kind === 'turn'
    && config.minDurationSeconds > 0
    && event.durationMs !== undefined
    && event.durationMs < config.minDurationSeconds * 1000
  ) {
    return decisionForAction('silent', undefined, true)
  }

  return decisionForAction('standard')
}

/** Format an elapsed millisecond duration cleanly for templates (`<1s`, `12s`, `2m 5s`, `1h 1m`). */
export function formatDuration(durationMs: number | undefined): string {
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0) return ''
  if (durationMs < 1000) return '<1s'
  const totalSeconds = Math.floor(durationMs / 1000)
  if (totalSeconds < 60) return `${totalSeconds}s`
  const totalMinutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  if (totalMinutes < 60) return seconds > 0 ? `${totalMinutes}m ${seconds}s` : `${totalMinutes}m`
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`
}

/** Pure cross-platform basename for POSIX `/` and Windows `\` workspace paths. */
export function pathBasename(cwd: string | undefined): string {
  if (typeof cwd !== 'string') return ''
  const trimmed = cwd.trim().replace(/[\\/]+$/, '')
  if (trimmed === '') return ''
  const parts = trimmed.split(/[\\/]/)
  return parts[parts.length - 1] ?? ''
}

function uniqueRuleId(prefix: string, existingIds: readonly string[]): string {
  const existing = new Set(existingIds)
  if (!existing.has(prefix)) return prefix
  let n = 2
  while (existing.has(`${prefix}-${n}`)) n++
  return `${prefix}-${n}`
}

/** Build one ready-to-use preset rule with a unique identifier. */
export function createPresetRule(
  preset: RulePresetId,
  existingIds: readonly string[],
  customLabel?: string,
): RoutingRule {
  if (preset === 'urgent-failure') {
    return {
      id: uniqueRuleId('urgent-failure', existingIds),
      name: customLabel ?? 'Urgent Failures & Reviews',
      enabled: true,
      kinds: ['failure', 'review'],
      action: 'urgent',
    }
  }
  if (preset === 'error-keywords') {
    return {
      id: uniqueRuleId('error-keywords', existingIds),
      name: customLabel ?? 'Critical Keywords',
      enabled: true,
      kinds: ['turn', 'job', 'failure'],
      keywordPattern: 'error,failed,exception,timeout,panic',
      action: 'urgent',
    }
  }
  return {
    id: uniqueRuleId('quiet-sandbox', existingIds),
    name: customLabel ?? 'Quiet Sandbox',
    enabled: true,
    cwdPattern: '*/sandbox/*,*/tmp/*',
    action: 'silent',
  }
}
