import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHostWebhookStore, signWebhookPayload } from '../src/host/webhook.ts'
import {
  clampEscalationDelayMinutes,
  clampEscalationMaxAttempts,
  clampEscalationRepeatMinutes,
  createEscalationEngine,
  formatWebhookPayload,
  isEventEligibleForEscalation,
  maskWebhookUrl,
  normalizeEscalationScope,
  normalizeWebhookFormat,
  validateWebhookUrl,
  type WebhookEventPayload,
} from '../src/shared/escalation.ts'
import type { InboxEntry } from '../src/shared/inbox.ts'

function makeEntry(overrides: Partial<InboxEntry> = {}): InboxEntry {
  return {
    id: 'entry-1',
    createdAt: 1000,
    kind: 'failure',
    sessionId: 'sess-1',
    title: 'Build failed',
    body: 'Exit code 1',
    priority: 'high',
    count: 1,
    status: 'unread',
    ...overrides,
  }
}

describe('escalation policy & webhook helpers', () => {
  const tempDirs: string[] = []

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('clamps numeric settings and normalizes scope/format enums safely', () => {
    expect(clampEscalationDelayMinutes(0)).toBe(1)
    expect(clampEscalationDelayMinutes(999)).toBe(60)
    expect(clampEscalationDelayMinutes('bad')).toBe(5)

    expect(clampEscalationRepeatMinutes(-5)).toBe(0)
    expect(clampEscalationRepeatMinutes(300)).toBe(120)
    expect(clampEscalationRepeatMinutes(Number.NaN)).toBe(15)

    expect(clampEscalationMaxAttempts(0)).toBe(1)
    expect(clampEscalationMaxAttempts(10)).toBe(3)
    expect(clampEscalationMaxAttempts(undefined)).toBe(2)

    expect(normalizeEscalationScope('urgent-only')).toBe('urgent-only')
    expect(normalizeEscalationScope('bogus')).toBe('important')

    expect(normalizeWebhookFormat('slack')).toBe('slack')
    expect(normalizeWebhookFormat('unknown')).toBe('generic')
  })

  it('validates webhook URLs against SSRF, credentials, control chars, and cleartext remote http', () => {
    expect(validateWebhookUrl('https://hooks.slack.com/services/T000/B000/XXXX')).toEqual({
      ok: true,
      url: 'https://hooks.slack.com/services/T000/B000/XXXX',
    })
    expect(validateWebhookUrl('http://127.0.0.1:8787/hook')).toEqual({
      ok: true,
      url: 'http://127.0.0.1:8787/hook',
    })
    expect(validateWebhookUrl('http://localhost:3000/hook').ok).toBe(true)

    expect(validateWebhookUrl('').ok).toBe(false)
    expect(validateWebhookUrl('http://example.com/hook').ok).toBe(false)
    expect(validateWebhookUrl('ftp://example.com/hook').ok).toBe(false)
    expect(validateWebhookUrl('https://user:pass@example.com/hook').ok).toBe(false)
    expect(validateWebhookUrl('https://169.254.169.254/latest/meta-data').ok).toBe(false)
    expect(validateWebhookUrl('https://[::ffff:169.254.169.254]/latest/meta-data').ok).toBe(false)
    expect(validateWebhookUrl('https://[::ffff:0.0.0.0]/hook').ok).toBe(false)
    expect(validateWebhookUrl('http://0.0.0.0:8080/hook').ok).toBe(false)
    expect(validateWebhookUrl('https://example.com/\n').ok).toBe(false)
  })

  it('masks webhook URLs without leaking secrets or query tokens', () => {
    expect(maskWebhookUrl('')).toBe('')
    expect(maskWebhookUrl('https://hooks.slack.com/services/T00/B00/SECRET999?token=abc')).toBe(
      'https://hooks.slack.com/****T999',
    )
    expect(maskWebhookUrl('not-a-url')).toBe('****')
  })

  it('formats webhook payloads across all 6 supported targets', () => {
    const sample: WebhookEventPayload = {
      eventId: 'ev-1',
      title: '[1/2] Build failed',
      body: 'Tests exited with code 1',
      kind: 'failure',
      priority: 'critical',
      sessionId: 'sess-9',
      cwd: '/repo/app',
      attempt: 1,
      maxAttempts: 2,
      createdAt: 1000,
      escalatedAt: 2000,
    }

    expect(formatWebhookPayload('generic', sample)).toMatchObject({ source: 'dsh-task-notify', eventId: 'ev-1' })
    expect(formatWebhookPayload('bark', sample)).toMatchObject({
      title: '[1/2] Build failed',
      level: 'timeSensitive',
      group: 'dsh-task-notify',
    })
    expect(formatWebhookPayload('feishu', sample)).toEqual({
      msg_type: 'text',
      content: { text: '[1/2] Build failed\nTests exited with code 1' },
    })
    expect(formatWebhookPayload('dingtalk', sample)).toEqual({
      msgtype: 'text',
      text: { content: '[1/2] Build failed\nTests exited with code 1' },
    })
    expect(formatWebhookPayload('wecom', sample)).toEqual({
      msgtype: 'text',
      text: { content: '[1/2] Build failed\nTests exited with code 1' },
    })
    expect(formatWebhookPayload('slack', sample)).toEqual({
      text: '*[1/2] Build failed*\nTests exited with code 1',
    })
  })

  it('evaluates scope eligibility and drives multi-tier escalation with auto-cancel on ack', () => {
    expect(isEventEligibleForEscalation({ kind: 'turn', priority: 'normal' }, 'important')).toBe(false)
    expect(isEventEligibleForEscalation({ kind: 'turn', priority: 'normal' }, 'all')).toBe(true)
    expect(isEventEligibleForEscalation({ kind: 'failure', priority: 'high' }, 'urgent-only')).toBe(false)
    expect(isEventEligibleForEscalation({ kind: 'failure', priority: 'critical' }, 'urgent-only')).toBe(true)

    let now = 0
    const engine = createEscalationEngine({ now: () => now })
    const entry = makeEntry({ id: 'e-1', createdAt: 0, kind: 'review', priority: 'high' })
    const policy = {
      enabled: true,
      delayMinutes: 5,
      repeatMinutes: 10,
      maxAttempts: 2,
      scope: 'important' as const,
    }

    now = 4 * 60_000
    expect(engine.tick([entry], policy)).toHaveLength(0)

    // Tier 1 fires after 5 minutes.
    now = 5 * 60_000
    const first = engine.tick([entry], policy)
    expect(first).toHaveLength(1)
    expect(first[0]?.attempt).toBe(1)

    // Before repeat interval elapses -> silent.
    now = 14 * 60_000
    expect(engine.tick([entry], policy)).toHaveLength(0)

    // Tier 2 fires after 10 more minutes.
    now = 15 * 60_000
    const second = engine.tick([entry], policy)
    expect(second).toHaveLength(1)
    expect(second[0]?.attempt).toBe(2)

    // Max attempts (2) reached -> no further escalation.
    now = 30 * 60_000
    expect(engine.tick([entry], policy)).toHaveLength(0)

    // Entry removed from unread -> tracked entry auto-cleared.
    expect(engine.tick([], policy)).toHaveLength(0)
    expect(engine.snapshot()).toHaveLength(0)

    // Explicit ack removes tracked session entries.
    const e2 = makeEntry({ id: 'e-2', createdAt: 30 * 60_000, sessionId: 'sess-2' })
    now = 35 * 60_000
    expect(engine.tick([e2], policy)).toHaveLength(1)
    engine.ack({ sessionId: 'sess-2' })
    expect(engine.snapshot()).toHaveLength(0)
  })

  it('persists webhook config strictly on host storage and delivers HMAC-SHA256 signed requests', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-tn-webhook-'))
    tempDirs.push(dir)
    const filePath = join(dir, 'webhook-secret.json')

    const requests: Array<{ url: string; headers: Record<string, string>; body: string }> = []
    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      requests.push({
        url: String(url),
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: String(init?.body ?? ''),
      })
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    })

    const store = createHostWebhookStore({
      filePath,
      fetchImpl: fetchMock as unknown as typeof fetch,
      now: () => 1_700_000_000_000,
    })

    // Unconfigured delivery returns structured error.
    const unconfigured = await store.deliver({
      eventId: 'ev-0',
      title: 'Test',
      body: 'Body',
      kind: 'turn',
      priority: 'normal',
      sessionId: 's0',
      attempt: 1,
      maxAttempts: 1,
      createdAt: 1000,
      escalatedAt: 2000,
    })
    expect(unconfigured.ok).toBe(false)

    // Rejects remote plain http URL.
    const bad = store.configure({ url: 'http://remote.example.com/hook' })
    expect(bad.ok).toBe(false)

    // Accepts https / loopback + HMAC secret, never leaking secret in summary.
    const good = store.configure({
      url: 'http://127.0.0.1:9999/hooks/secret1234',
      secret: 'top-secret-key',
      format: 'feishu',
    })
    expect(good.ok).toBe(true)
    expect(good.summary.configured).toBe(true)
    expect(good.summary.hasSecret).toBe(true)
    expect(good.summary.maskedUrl).toBe('http://127.0.0.1:9999/****1234')
    expect(JSON.stringify(good.summary)).not.toContain('top-secret-key')
    expect(readFileSync(filePath, 'utf8')).toContain('top-secret-key')

    const delivered = await store.deliver({
      eventId: 'ev-1',
      title: '[1/2] Task stalled',
      body: 'No progress',
      kind: 'anomaly',
      priority: 'high',
      sessionId: 's1',
      attempt: 1,
      maxAttempts: 2,
      createdAt: 1000,
      escalatedAt: 1_700_000_000_000,
    })
    expect(delivered.ok).toBe(true)
    expect(delivered.status).toBe(200)
    expect(requests).toHaveLength(1)
    expect(requests[0]!.headers['x-dsh-task-notify-timestamp']).toBe('1700000000')
    expect(requests[0]!.headers['x-dsh-task-notify-signature']).toBe(
      signWebhookPayload('top-secret-key', 1_700_000_000, requests[0]!.body),
    )

    // Re-loading from disk preserves URL, secret, and lastDeliveryAt.
    const reloaded = createHostWebhookStore({ filePath })
    expect(reloaded.getSummary()).toMatchObject({
      configured: true,
      hasSecret: true,
      format: 'feishu',
      lastDeliveryAt: 1_700_000_000_000,
    })
  })
})
