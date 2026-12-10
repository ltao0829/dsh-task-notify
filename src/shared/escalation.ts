import type { InboxEntry } from './inbox.ts'
import type { AlertPriority, RuleEventKind } from './rules.ts'

export const BRIDGE_WEBHOOK_PATH = '/api/task-notify/webhook'
export const BRIDGE_WEBHOOK_TEST_PATH = '/api/task-notify/webhook/test'
export const BRIDGE_ESCALATION_EVENT_PATH = '/api/task-notify/escalation/event'

export const ESCALATION_SCOPES = ['urgent-only', 'important', 'all'] as const
export type EscalationScope = (typeof ESCALATION_SCOPES)[number]

export const WEBHOOK_FORMATS = ['generic', 'bark', 'feishu', 'dingtalk', 'wecom', 'slack'] as const
export type WebhookFormat = (typeof WEBHOOK_FORMATS)[number]

export const ESCALATION_DELAY_MIN_MINUTES = 1
export const ESCALATION_DELAY_MAX_MINUTES = 60
export const DEFAULT_ESCALATION_DELAY_MINUTES = 5

export const ESCALATION_REPEAT_MIN_MINUTES = 0
export const ESCALATION_REPEAT_MAX_MINUTES = 120
export const DEFAULT_ESCALATION_REPEAT_MINUTES = 15

export const ESCALATION_MAX_ATTEMPTS_MIN = 1
export const ESCALATION_MAX_ATTEMPTS_MAX = 3
export const DEFAULT_ESCALATION_MAX_ATTEMPTS = 2

export const ESCALATION_TICK_MS = 15_000

export interface EscalationPolicy {
  enabled: boolean
  delayMinutes: number
  repeatMinutes: number
  maxAttempts: number
  scope: EscalationScope
}

export interface EscalationTrigger {
  entry: InboxEntry
  attempt: number
  maxAttempts: number
  escalatedAt: number
}

export interface EscalationTrackedState {
  entryId: string
  kind: RuleEventKind
  priority: AlertPriority
  sessionId: string
  createdAt: number
  attempts: number
  lastEscalatedAt?: number
}

export interface WebhookEventPayload {
  eventId: string
  title: string
  body: string
  kind: RuleEventKind
  priority: AlertPriority
  sessionId: string
  cwd?: string
  attempt: number
  maxAttempts: number
  createdAt: number
  escalatedAt: number
  isTest?: boolean
}

export interface WebhookSummary {
  configured: boolean
  maskedUrl: string
  hasSecret: boolean
  format: WebhookFormat
  updatedAt?: number
  lastDeliveryAt?: number
  lastError?: string
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const num = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(num)) return fallback
  return Math.min(max, Math.max(min, Math.round(num)))
}

export function clampEscalationDelayMinutes(value: unknown): number {
  return clampInt(
    value,
    ESCALATION_DELAY_MIN_MINUTES,
    ESCALATION_DELAY_MAX_MINUTES,
    DEFAULT_ESCALATION_DELAY_MINUTES,
  )
}

export function clampEscalationRepeatMinutes(value: unknown): number {
  return clampInt(
    value,
    ESCALATION_REPEAT_MIN_MINUTES,
    ESCALATION_REPEAT_MAX_MINUTES,
    DEFAULT_ESCALATION_REPEAT_MINUTES,
  )
}

export function clampEscalationMaxAttempts(value: unknown): number {
  return clampInt(
    value,
    ESCALATION_MAX_ATTEMPTS_MIN,
    ESCALATION_MAX_ATTEMPTS_MAX,
    DEFAULT_ESCALATION_MAX_ATTEMPTS,
  )
}

export function normalizeEscalationScope(value: unknown): EscalationScope {
  if (typeof value === 'string' && (ESCALATION_SCOPES as readonly string[]).includes(value)) {
    return value as EscalationScope
  }
  return 'important'
}

export function normalizeWebhookFormat(value: unknown): WebhookFormat {
  if (typeof value === 'string' && (WEBHOOK_FORMATS as readonly string[]).includes(value)) {
    return value as WebhookFormat
  }
  return 'generic'
}

export function isEventEligibleForEscalation(
  entry: Pick<InboxEntry, 'kind' | 'priority'>,
  scope: EscalationScope,
): boolean {
  if (scope === 'all') return true
  if (scope === 'urgent-only') return entry.priority === 'critical'
  return (
    entry.priority === 'critical'
    || entry.priority === 'high'
    || entry.kind === 'review'
    || entry.kind === 'failure'
    || entry.kind === 'anomaly'
  )
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase()
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.startsWith('127.')
}

function isBlockedHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase()
  return (
    host === '0.0.0.0'
    || host === '::'
    || host === '::ffff:0:0'
    || host === '::ffff:0.0.0.0'
    || host.startsWith('169.254.')
    || host.startsWith('::ffff:a9fe:')
    || host.startsWith('::ffff:169.254.')
    || host.startsWith('fe80:')
    || host === 'metadata.google.internal'
  )
}

export function validateWebhookUrl(
  raw: unknown,
): { ok: true; url: string } | { ok: false; reason: string } {
  if (typeof raw !== 'string') {
    return { ok: false, reason: 'Webhook URL must be a string' }
  }
  if (/[\u0000-\u001f\u007f]/.test(raw)) {
    return { ok: false, reason: 'Webhook URL contains invalid control characters' }
  }
  const trimmed = raw.trim()
  if (!trimmed) {
    return { ok: false, reason: 'Webhook URL cannot be empty' }
  }
  if (trimmed.length > 2048) {
    return { ok: false, reason: 'Webhook URL exceeds maximum length' }
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { ok: false, reason: 'Webhook URL is malformed' }
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, reason: 'Webhook URL must use https or loopback http' }
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'Webhook URL must not embed credentials' }
  }
  if (!parsed.hostname || isBlockedHost(parsed.hostname)) {
    return { ok: false, reason: 'Webhook target host is not allowed' }
  }
  if (parsed.protocol === 'http:' && !isLoopbackHost(parsed.hostname)) {
    return { ok: false, reason: 'Non-loopback webhooks must use HTTPS' }
  }
  return { ok: true, url: parsed.toString() }
}

export function maskWebhookUrl(raw: string | undefined | null): string {
  if (!raw || typeof raw !== 'string') return ''
  try {
    const parsed = new URL(raw.trim())
    const tail = parsed.pathname.length > 5 ? parsed.pathname.slice(-4) : ''
    const maskedPath = parsed.pathname === '/' ? '/' : `/****${tail}`
    return `${parsed.protocol}//${parsed.host}${maskedPath}`
  } catch {
    return '****'
  }
}

export function formatWebhookPayload(
  format: WebhookFormat,
  event: WebhookEventPayload,
): Record<string, unknown> {
  const summaryText = `${event.title}\n${event.body}`
  switch (format) {
    case 'bark':
      return {
        title: event.title,
        body: event.body,
        group: 'dsh-task-notify',
        level: event.priority === 'critical' ? 'timeSensitive' : 'active',
      }
    case 'feishu':
      return {
        msg_type: 'text',
        content: { text: summaryText },
      }
    case 'dingtalk':
      return {
        msgtype: 'text',
        text: { content: summaryText },
      }
    case 'wecom':
      return {
        msgtype: 'text',
        text: { content: summaryText },
      }
    case 'slack':
      return {
        text: `*${event.title}*\n${event.body}`,
      }
    case 'generic':
    default:
      return {
        source: 'dsh-task-notify',
        ...event,
      }
  }
}

export function createEscalationEngine(opts?: { now?: () => number }) {
  const nowFn = opts?.now ?? (() => Date.now())
  const tracked = new Map<string, EscalationTrackedState>()

  return {
    tick(unreadEntries: readonly InboxEntry[], policy: EscalationPolicy): EscalationTrigger[] {
      const now = nowFn()
      const unreadIds = new Set(unreadEntries.map((entry) => entry.id))
      for (const existingId of tracked.keys()) {
        if (!unreadIds.has(existingId)) {
          tracked.delete(existingId)
        }
      }
      if (!policy.enabled) {
        return []
      }

      const delayMs = clampEscalationDelayMinutes(policy.delayMinutes) * 60_000
      const repeatMs = clampEscalationRepeatMinutes(policy.repeatMinutes) * 60_000
      const maxAttempts = clampEscalationMaxAttempts(policy.maxAttempts)
      const scope = normalizeEscalationScope(policy.scope)
      const triggers: EscalationTrigger[] = []

      for (const entry of unreadEntries) {
        if (!isEventEligibleForEscalation(entry, scope)) {
          tracked.delete(entry.id)
          continue
        }
        let state = tracked.get(entry.id)
        if (!state) {
          state = {
            entryId: entry.id,
            kind: entry.kind,
            priority: entry.priority,
            sessionId: entry.sessionId,
            createdAt: entry.createdAt,
            attempts: 0,
          }
          tracked.set(entry.id, state)
        }
        if (state.attempts >= maxAttempts) {
          continue
        }
        const due = state.attempts === 0
          ? now - entry.createdAt >= delayMs
          : repeatMs > 0 && now - (state.lastEscalatedAt ?? entry.createdAt) >= repeatMs
        if (!due) {
          continue
        }
        state.attempts += 1
        state.lastEscalatedAt = now
        triggers.push({
          entry,
          attempt: state.attempts,
          maxAttempts,
          escalatedAt: now,
        })
      }

      return triggers
    },

    ack(filter?: { ids?: string[]; sessionId?: string }): void {
      if (!filter || (!filter.ids?.length && !filter.sessionId)) {
        tracked.clear()
        return
      }
      const idSet = filter.ids ? new Set(filter.ids) : null
      for (const [id, state] of tracked.entries()) {
        if ((idSet && idSet.has(id)) || (filter.sessionId && state.sessionId === filter.sessionId)) {
          tracked.delete(id)
        }
      }
    },

    clear(): void {
      tracked.clear()
    },

    snapshot(): EscalationTrackedState[] {
      return Array.from(tracked.values(), (item) => ({ ...item }))
    },
  }
}

export type EscalationEngine = ReturnType<typeof createEscalationEngine>
