/**
 * Unit tests for Stage 3: burst coalescing, catch-up digest, and persistent host inbox store.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHostInboxStore } from '../src/host/inbox-store.ts'
import {
  appendInboxEntry,
  buildCatchUpDigest,
  clampCoalesceWindowSeconds,
  createBurstCoalescer,
  highestPriority,
  markInboxEntriesRead,
  sanitizeInboxEntries,
  summarizeBurstBatch,
  type InboxEntry,
} from '../src/shared/inbox.ts'

describe('shared inbox and burst coalescing', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('clamps coalesceWindowSeconds and ranks priorities safely', () => {
    expect(clampCoalesceWindowSeconds('bad')).toBe(0)
    expect(clampCoalesceWindowSeconds(-4)).toBe(0)
    expect(clampCoalesceWindowSeconds(7.6)).toBe(8)
    expect(clampCoalesceWindowSeconds(120)).toBe(30)

    expect(highestPriority([])).toBe('normal')
    expect(highestPriority(['low', 'high', 'normal'])).toBe('high')
    expect(highestPriority(['high', 'critical'])).toBe('critical')
  })

  it('sanitizes, deduplicates, caps, appends, and acknowledges inbox entries', () => {
    expect(sanitizeInboxEntries('not-array')).toEqual([])

    const sanitized = sanitizeInboxEntries([
      null,
      { id: '', kind: 'turn', sessionId: 's1', title: 't', body: 'b' },
      { id: 'e1', kind: 'bogus', sessionId: 's1', title: 't', body: 'b' },
      { id: 'e1', kind: 'turn', sessionId: 's1', title: 'First', body: 'Body 1', createdAt: 100, priority: 'normal', status: 'unread' },
      { id: 'e1', kind: 'turn', sessionId: 's1', title: 'Dup', body: 'Dup', createdAt: 200 },
      { id: 'e2', kind: 'failure', sessionId: 's2', title: 'Fail', body: 'Boom', createdAt: 300, priority: 'critical', status: 'read', cwd: '/repo/app', durationMs: 5000, matchedRuleId: 'r1' },
    ], 10)
    expect(sanitized).toHaveLength(2)
    expect(sanitized[0]!.id).toBe('e2')
    expect(sanitized[1]!.id).toBe('e1')

    const appended = appendInboxEntry(sanitized, {
      id: 'e3',
      createdAt: 400,
      kind: 'review',
      sessionId: 's1',
      title: 'Review',
      body: 'Approve',
      priority: 'high',
      count: 1,
      status: 'unread',
    }, 2)
    expect(appended.map((e) => e.id)).toEqual(['e3', 'e2'])

    const readBySession = markInboxEntriesRead(sanitized, { sessionId: 's1' })
    expect(readBySession.every((e) => e.status === 'read')).toBe(true)

    const readByIds = markInboxEntriesRead(appended, { ids: ['e3'] })
    expect(readByIds[0]!.status).toBe('read')
  })

  it('builds a severity-ordered catch-up digest from unread entries', () => {
    const entries: InboxEntry[] = [
      { id: '1', createdAt: 100, kind: 'turn', sessionId: 's1', title: 'Done 1', body: 'App', priority: 'normal', count: 1, status: 'unread' },
      { id: '2', createdAt: 200, kind: 'review', sessionId: 's2', title: 'Review', body: 'Plan', priority: 'normal', count: 1, status: 'unread' },
      { id: '3', createdAt: 300, kind: 'failure', sessionId: 's3', title: 'Failed', body: 'Timeout', priority: 'high', count: 1, status: 'unread' },
      { id: '4', createdAt: 400, kind: 'job', sessionId: 's1', title: 'Job read', body: 'Done', priority: 'high', count: 1, status: 'read' },
    ]
    const digest = buildCatchUpDigest(entries, 2)
    expect(digest.totalUnread).toBe(3)
    expect(digest.sessionsAffected).toBe(3)
    expect(digest.urgentCount).toBe(1)
    expect(digest.counts).toEqual({ turn: 1, job: 0, review: 1, failure: 1, anomaly: 0 })
    expect(digest.oldestUnreadAt).toBe(100)
    expect(digest.newestUnreadAt).toBe(300)
    expect(digest.highlights.map((h) => h.id)).toEqual(['3', '2'])
  })

  it('summarizes single and multi-item burst batches in zh and en', () => {
    expect(summarizeBurstBatch([], 'en').body).toBe('')
    expect(summarizeBurstBatch([
      { kind: 'turn', sessionId: 's1', title: 'Done', body: 'Alpha', priority: 'normal' },
    ], 'zh')).toEqual({ title: 'Done', body: 'Alpha', priority: 'normal' })

    const batch = [
      { kind: 'failure' as const, sessionId: 's1', title: 'Fail', body: 'API crash', priority: 'high' as const },
      { kind: 'anomaly' as const, sessionId: 's5', title: 'Warn', body: 'Stalled 10m', priority: 'normal' as const },
      { kind: 'review' as const, sessionId: 's2', title: 'Review', body: 'Plan check', priority: 'normal' as const },
      { kind: 'job' as const, sessionId: 's3', title: 'Job', body: 'vitest', priority: 'normal' as const },
      { kind: 'turn' as const, sessionId: 's4', title: 'Turn', body: 'Docs update', priority: 'normal' as const },
    ]
    const zhSummary = summarizeBurstBatch(batch, 'zh')
    expect(zhSummary.title).toBe('收到 5 条任务提醒（1 失败、1 异常、1 审核、1 后台、1 完成）')
    expect(zhSummary.body).toBe('API crash · Stalled 10m · Plan check 等 5 项')
    expect(zhSummary.priority).toBe('high')

    const enSummary = summarizeBurstBatch(batch, 'en')
    expect(enSummary.title).toBe('5 task alerts (1 failed, 1 anomaly, 1 review, 1 job, 1 turn)')
    expect(enSummary.body).toBe('API crash · Stalled 10m · Plan check +2 more')
  })

  it('coalesces dense bursts on timer, flushes immediately when urgent or 0ms, and disposes cleanly', () => {
    vi.useFakeTimers()
    let windowMs = 0
    const batches: number[][] = []
    const coalescer = createBurstCoalescer<number>({
      getWindowMs: () => windowMs,
      isUrgent: (n) => n === 99,
      onFlush: (batch) => batches.push(batch),
    })

    // Window 0ms delivers synchronously.
    coalescer.push(1)
    expect(batches).toEqual([[1]])

    // Window 3000ms batches 2 & 3 until timer elapses.
    windowMs = 3000
    coalescer.push(2)
    coalescer.push(3)
    expect(coalescer.pendingCount()).toBe(2)
    expect(batches).toEqual([[1]])
    vi.advanceTimersByTime(3000)
    expect(batches).toEqual([[1], [2, 3]])
    expect(coalescer.pendingCount()).toBe(0)

    // Urgent item flushes pending batch immediately.
    coalescer.push(4)
    coalescer.push(99)
    expect(batches).toEqual([[1], [2, 3], [4, 99]])

    // Dispose cancels pending flush.
    coalescer.push(5)
    coalescer.dispose()
    vi.advanceTimersByTime(5000)
    expect(batches).toEqual([[1], [2, 3], [4, 99]])
  })
})

describe('createHostInboxStore', () => {
  it('persists entries atomically to disk, reloads cleanly, handles corrupt files, and acks/clears', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-tn-inbox-'))
    const filePath = join(dir, 'inbox.json')
    try {
      const store1 = createHostInboxStore({ filePath, maxEntries: 5 })
      const added = store1.add({
        kind: 'failure',
        sessionId: 'sess-1',
        title: 'Task failed',
        body: 'Out of memory',
        cwd: '/repo/api',
        priority: 'high',
        createdAt: 1000,
      })
      store1.add({
        kind: 'turn',
        sessionId: 'sess-2',
        title: 'Turn finished',
        body: 'UI fix',
        priority: 'normal',
        createdAt: 2000,
      })
      expect(store1.digest().totalUnread).toBe(2)
      expect(JSON.parse(readFileSync(filePath, 'utf8')).entries).toHaveLength(2)

      // Reload from disk.
      const store2 = createHostInboxStore({ filePath, maxEntries: 5 })
      expect(store2.list()).toHaveLength(2)
      store2.ack({ ids: [added.id] })
      expect(store2.digest().totalUnread).toBe(1)

      store2.clear()
      expect(store2.list()).toHaveLength(0)

      // Corrupt JSON falls back cleanly to empty inbox.
      writeFileSync(filePath, '{corrupt', 'utf8')
      const store3 = createHostInboxStore({ filePath })
      expect(store3.list()).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
