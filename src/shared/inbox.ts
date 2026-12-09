/**
 * Shared notification inbox model, catch-up digest builder, and burst coalescer.
 *
 * Strictly pure (zero DOM, zero Node builtins) so both `lib/index.js` and
 * `lib/client.js` bundle it without altering the frozen DSH platform externals.
 * @module @ltao0829/dsh-task-notify/shared/inbox
 */

import {
  RULE_EVENT_KINDS,
  type AlertPriority,
  type RuleEventKind,
} from './rules.ts'

export const BRIDGE_INBOX_PATH = '/api/task-notify/inbox'
export const BRIDGE_INBOX_ACK_PATH = '/api/task-notify/inbox/ack'
export const BRIDGE_INBOX_CLEAR_PATH = '/api/task-notify/inbox/clear'

export const INBOX_MAX_ENTRIES = 100
export const MAX_COALESCE_WINDOW_SECONDS = 30

export type InboxEntryStatus = 'unread' | 'read'

export interface InboxEntry {
  id: string
  createdAt: number
  kind: RuleEventKind
  sessionId: string
  title: string
  body: string
  cwd?: string
  durationMs?: number
  priority: AlertPriority
  matchedRuleId?: string
  count: number
  status: InboxEntryStatus
}

export interface CatchUpDigest {
  totalUnread: number
  counts: Record<RuleEventKind, number>
  urgentCount: number
  sessionsAffected: number
  oldestUnreadAt: number | null
  newestUnreadAt: number | null
  highlights: InboxEntry[]
}

export interface BurstSummaryItem {
  kind: RuleEventKind
  sessionId: string
  title: string
  body: string
  priority: AlertPriority
}

const PRIORITIES: ReadonlySet<AlertPriority> = new Set(['low', 'normal', 'high', 'critical'])
const PRIORITY_RANK: Record<AlertPriority, number> = { low: 0, normal: 1, high: 2, critical: 3 }
const KIND_SEVERITY_RANK: Record<RuleEventKind, number> = { failure: 4, anomaly: 3, review: 2, job: 1, turn: 0 }

/** Clamp burst-coalescing window seconds into `0..30` (0 disables batching). */
export function clampCoalesceWindowSeconds(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0
  return Math.min(MAX_COALESCE_WINDOW_SECONDS, Math.max(0, Math.round(value)))
}

/** Return the highest severity priority from a non-empty or empty list. */
export function highestPriority(priorities: readonly AlertPriority[]): AlertPriority {
  let best: AlertPriority = 'normal'
  let bestRank = -1
  for (const p of priorities) {
    const rank = PRIORITY_RANK[p] ?? 1
    if (rank > bestRank) {
      bestRank = rank
      best = p
    }
  }
  return bestRank === -1 ? 'normal' : best
}

/** Coerce, deduplicate, sort newest-first, and cap an untrusted array of inbox entries. */
export function sanitizeInboxEntries(raw: unknown, maxEntries: number = INBOX_MAX_ENTRIES): InboxEntry[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: InboxEntry[] = []

  for (const item of raw) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue
    const src = item as Record<string, unknown>
    if (typeof src.id !== 'string' || src.id.trim() === '') continue
    const id = src.id.trim().slice(0, 128)
    if (seen.has(id)) continue
    if (!RULE_EVENT_KINDS.includes(src.kind as RuleEventKind)) continue
    if (typeof src.sessionId !== 'string' || src.sessionId.trim() === '') continue
    if (typeof src.title !== 'string' || typeof src.body !== 'string') continue
    const createdAt = typeof src.createdAt === 'number' && Number.isFinite(src.createdAt)
      ? Math.max(0, Math.round(src.createdAt))
      : 0
    const count = typeof src.count === 'number' && Number.isFinite(src.count)
      ? Math.max(1, Math.round(src.count))
      : 1
    const priority: AlertPriority = PRIORITIES.has(src.priority as AlertPriority)
      ? (src.priority as AlertPriority)
      : 'normal'
    const status: InboxEntryStatus = src.status === 'read' ? 'read' : 'unread'

    seen.add(id)
    out.push({
      id,
      createdAt,
      kind: src.kind as RuleEventKind,
      sessionId: src.sessionId.trim().slice(0, 128),
      title: src.title.slice(0, 256),
      body: src.body.slice(0, 1024),
      ...(typeof src.cwd === 'string' && src.cwd !== '' ? { cwd: src.cwd.slice(0, 512) } : {}),
      ...(typeof src.durationMs === 'number' && Number.isFinite(src.durationMs) && src.durationMs >= 0
        ? { durationMs: Math.round(src.durationMs) }
        : {}),
      priority,
      ...(typeof src.matchedRuleId === 'string' && src.matchedRuleId !== ''
        ? { matchedRuleId: src.matchedRuleId.slice(0, 64) }
        : {}),
      count,
      status,
    })
  }

  out.sort((a, b) => b.createdAt - a.createdAt)
  return out.slice(0, Math.max(1, maxEntries))
}

/** Prepend one entry (replacing same id if present) and cap the bounded inbox. */
export function appendInboxEntry(
  entries: readonly InboxEntry[],
  entry: InboxEntry,
  maxEntries: number = INBOX_MAX_ENTRIES,
): InboxEntry[] {
  const filtered = entries.filter((item) => item.id !== entry.id)
  return [entry, ...filtered].slice(0, Math.max(1, maxEntries))
}

/** Mark matching entries (`ids`, `sessionId`, or all when filter omitted) as `'read'`. */
export function markInboxEntriesRead(
  entries: readonly InboxEntry[],
  filter?: { ids?: readonly string[]; sessionId?: string },
): InboxEntry[] {
  const idSet = filter?.ids !== undefined && filter.ids.length > 0 ? new Set(filter.ids) : null
  const sessionId = typeof filter?.sessionId === 'string' && filter.sessionId !== '' ? filter.sessionId : null
  return entries.map((entry) => {
    if (entry.status === 'read') return entry
    if (idSet !== null && !idSet.has(entry.id)) return entry
    if (sessionId !== null && entry.sessionId !== sessionId) return entry
    return { ...entry, status: 'read' }
  })
}

/** Summarize unread inbox entries into a catch-up digest sorted by severity then recency. */
export function buildCatchUpDigest(
  entries: readonly InboxEntry[],
  maxHighlights: number = 5,
): CatchUpDigest {
  const counts: Record<RuleEventKind, number> = { turn: 0, job: 0, review: 0, failure: 0, anomaly: 0 }
  const unread: InboxEntry[] = []
  const sessions = new Set<string>()
  let urgentCount = 0
  let oldestUnreadAt: number | null = null
  let newestUnreadAt: number | null = null

  for (const entry of entries) {
    if (entry.status !== 'unread') continue
    unread.push(entry)
    counts[entry.kind] += 1
    sessions.add(entry.sessionId)
    if (entry.priority === 'high' || entry.priority === 'critical') urgentCount += 1
    if (oldestUnreadAt === null || entry.createdAt < oldestUnreadAt) oldestUnreadAt = entry.createdAt
    if (newestUnreadAt === null || entry.createdAt > newestUnreadAt) newestUnreadAt = entry.createdAt
  }

  const highlights = [...unread]
    .sort((a, b) => {
      const pDiff = (PRIORITY_RANK[b.priority] ?? 1) - (PRIORITY_RANK[a.priority] ?? 1)
      if (pDiff !== 0) return pDiff
      const kDiff = (KIND_SEVERITY_RANK[b.kind] ?? 0) - (KIND_SEVERITY_RANK[a.kind] ?? 0)
      if (kDiff !== 0) return kDiff
      return b.createdAt - a.createdAt
    })
    .slice(0, Math.max(0, maxHighlights))

  return {
    totalUnread: unread.length,
    counts,
    urgentCount,
    sessionsAffected: sessions.size,
    oldestUnreadAt,
    newestUnreadAt,
    highlights,
  }
}

/** Summarize a coalesced burst of 1 or more notification items cleanly. */
export function summarizeBurstBatch(
  items: readonly BurstSummaryItem[],
  lang: 'zh' | 'en',
): { title: string; body: string; priority: AlertPriority } {
  if (items.length === 0) {
    return {
      title: lang === 'zh' ? '任务完成提醒' : 'Task notifications',
      body: '',
      priority: 'normal',
    }
  }
  if (items.length === 1) {
    return {
      title: items[0]!.title,
      body: items[0]!.body,
      priority: items[0]!.priority,
    }
  }

  const counts: Record<RuleEventKind, number> = { turn: 0, job: 0, review: 0, failure: 0, anomaly: 0 }
  const snippets: string[] = []
  const seenLabels = new Set<string>()
  for (const item of items) {
    counts[item.kind] += 1
    const label = item.body.trim() !== '' ? item.body.trim() : item.title.trim()
    if (label !== '' && !seenLabels.has(label)) {
      seenLabels.add(label)
      if (snippets.length < 3) snippets.push(label)
    }
  }

  const parts: string[] = []
  if (counts.failure > 0) parts.push(lang === 'zh' ? `${counts.failure} 失败` : `${counts.failure} failed`)
  if (counts.anomaly > 0) parts.push(lang === 'zh' ? `${counts.anomaly} 异常` : `${counts.anomaly} anomaly`)
  if (counts.review > 0) parts.push(lang === 'zh' ? `${counts.review} 审核` : `${counts.review} review`)
  if (counts.job > 0) parts.push(lang === 'zh' ? `${counts.job} 后台` : `${counts.job} job`)
  if (counts.turn > 0) parts.push(lang === 'zh' ? `${counts.turn} 完成` : `${counts.turn} turn`)
  const breakdown = parts.join(lang === 'zh' ? '、' : ', ')

  const title = lang === 'zh'
    ? `收到 ${items.length} 条任务提醒（${breakdown}）`
    : `${items.length} task alerts (${breakdown})`

  const remaining = seenLabels.size - snippets.length
  const tail = remaining > 0
    ? (lang === 'zh' ? ` 等 ${seenLabels.size} 项` : ` +${remaining} more`)
    : ''
  const body = `${snippets.join(' · ')}${tail}`

  return {
    title,
    body,
    priority: highestPriority(items.map((item) => item.priority)),
  }
}

export interface BurstCoalescer<T> {
  push: (item: T) => void
  flush: () => void
  pendingCount: () => number
  dispose: () => void
}

/**
 * Coalesce bursts within a configurable sliding/fixed time window.
 * When `getWindowMs() <= 0`, pushes deliver synchronously; urgent items flush immediately.
 */
export function createBurstCoalescer<T>(opts: {
  getWindowMs: () => number
  isUrgent?: (item: T) => boolean
  onFlush: (batch: T[]) => void
}): BurstCoalescer<T> {
  let queue: T[] = []
  let timer: ReturnType<typeof setTimeout> | null = null

  const clearTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  const flush = (): void => {
    clearTimer()
    if (queue.length === 0) return
    const batch = queue
    queue = []
    opts.onFlush(batch)
  }

  const push = (item: T): void => {
    const windowMs = opts.getWindowMs()
    if (windowMs <= 0) {
      if (queue.length > 0) {
        queue.push(item)
        flush()
      } else {
        opts.onFlush([item])
      }
      return
    }
    queue.push(item)
    if (opts.isUrgent?.(item)) {
      flush()
      return
    }
    if (timer === null) {
      timer = setTimeout(flush, windowMs)
    }
  }

  const dispose = (): void => {
    clearTimer()
    queue = []
  }

  return {
    push,
    flush,
    pendingCount: () => queue.length,
    dispose,
  }
}
