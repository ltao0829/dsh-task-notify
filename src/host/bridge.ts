/**
 * Host HTTP bridge mounted through DSH's `connection.fetch.register`, inheriting
 * DSH's Browser-Trust fence and operator authentication automatically.
 * @module @ltao0829/dsh-task-notify/host/bridge
 */

import {
  BRIDGE_ESCALATION_EVENT_PATH,
  BRIDGE_INBOX_ACK_PATH,
  BRIDGE_INBOX_CLEAR_PATH,
  BRIDGE_INBOX_PATH,
  BRIDGE_MAX_BODY_BYTES,
  BRIDGE_SETTINGS_PATH,
  BRIDGE_STATUS_PATH,
  BRIDGE_TEST_PATH,
  BRIDGE_WEBHOOK_PATH,
  BRIDGE_WEBHOOK_TEST_PATH,
  type HostBridgeLang,
  type HostBridgeStatus,
  type NativeNotifyBackend,
} from '../shared/bridge.ts'
import type { WebhookSummary } from '../shared/escalation.ts'
import type { CatchUpDigest, InboxEntry } from '../shared/inbox.ts'

export interface BridgeRouteSpec {
  path: string
  methods: readonly ('GET' | 'HEAD' | 'POST')[]
  requestBody: 'buffered'
  fetch: (request: Request) => Promise<Response>
}

export interface ConnectionFetchService {
  fetch: {
    register(route: BridgeRouteSpec): () => Promise<void>
  }
}

export interface InboxSnapshotPayload {
  entries: InboxEntry[]
  digest: CatchUpDigest
}

export interface HostBridgeHandlers {
  getStatus: () => HostBridgeStatus
  onSettings: (payload: Record<string, unknown>) => void
  onTest: (input: { title?: string; body?: string; lang?: HostBridgeLang }) => {
    ok: boolean
    backend: NativeNotifyBackend
  }
  getInbox: () => InboxSnapshotPayload
  onInboxAck: (filter: { ids?: string[]; sessionId?: string }) => InboxSnapshotPayload
  onInboxClear: () => InboxSnapshotPayload
  getWebhookSummary: () => WebhookSummary
  onWebhookConfig: (payload: Record<string, unknown>) => {
    ok: boolean
    error?: string
    summary: WebhookSummary
  }
  onWebhookTest: () => Promise<{
    ok: boolean
    status?: number
    error?: string
    summary: WebhookSummary
  }>
  onEscalationEvent: (payload: Record<string, unknown>) => {
    ok: boolean
    error?: string
    entry?: InboxEntry
  }
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  })
}

async function readJsonObject(
  request: Request,
  allowEmpty: boolean,
): Promise<{ ok: true; value: Record<string, unknown> } | { ok: false; response: Response }> {
  let raw = ''
  try {
    raw = await request.text()
  } catch {
    return { ok: false, response: new Response('invalid body', { status: 400 }) }
  }
  if (Buffer.byteLength(raw, 'utf8') > BRIDGE_MAX_BODY_BYTES) {
    return { ok: false, response: new Response('payload too large', { status: 413 }) }
  }
  if (raw.trim() === '') {
    return allowEmpty
      ? { ok: true, value: {} }
      : { ok: false, response: new Response('invalid body', { status: 400 }) }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { ok: false, response: new Response('invalid body', { status: 400 }) }
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, response: new Response('invalid body', { status: 400 }) }
  }
  return { ok: true, value: parsed as Record<string, unknown> }
}

/**
 * Register `/api/task-notify/status`, `/api/task-notify/settings`, and
 * `/api/task-notify/test` on DSH's host connection service.
 */
export function registerHostBridge(
  connection: ConnectionFetchService,
  handlers: HostBridgeHandlers,
): () => Promise<void> {
  const disposers = [
    connection.fetch.register({
      path: BRIDGE_STATUS_PATH,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async () => jsonResponse(handlers.getStatus()),
    }),
    connection.fetch.register({
      path: BRIDGE_SETTINGS_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request: Request): Promise<Response> => {
        const parsed = await readJsonObject(request, false)
        if (!parsed.ok) return parsed.response
        handlers.onSettings(parsed.value)
        return new Response('ok', { status: 200 })
      },
    }),
    connection.fetch.register({
      path: BRIDGE_TEST_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request: Request): Promise<Response> => {
        const parsed = await readJsonObject(request, true)
        if (!parsed.ok) return parsed.response
        const payload = parsed.value
        const title = typeof payload.title === 'string' ? payload.title : undefined
        const body = typeof payload.body === 'string' ? payload.body : undefined
        const lang = payload.lang === 'zh' || payload.lang === 'en' ? payload.lang : undefined
        const result = handlers.onTest({ title, body, lang })
        if (!result.ok && result.backend === 'unsupported') {
          return jsonResponse({ ok: false, backend: result.backend }, 501)
        }
        return jsonResponse({ ok: result.ok, backend: result.backend }, result.ok ? 200 : 500)
      },
    }),
    connection.fetch.register({
      path: BRIDGE_INBOX_PATH,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async () => jsonResponse({ ok: true, ...handlers.getInbox() }),
    }),
    connection.fetch.register({
      path: BRIDGE_INBOX_ACK_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request: Request): Promise<Response> => {
        const parsed = await readJsonObject(request, true)
        if (!parsed.ok) return parsed.response
        const payload = parsed.value
        const ids = Array.isArray(payload.ids)
          ? payload.ids.filter((item): item is string => typeof item === 'string' && item !== '')
          : undefined
        const sessionId = typeof payload.sessionId === 'string' && payload.sessionId !== ''
          ? payload.sessionId
          : undefined
        return jsonResponse({ ok: true, ...handlers.onInboxAck({ ids, sessionId }) })
      },
    }),
    connection.fetch.register({
      path: BRIDGE_INBOX_CLEAR_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async () => jsonResponse({ ok: true, ...handlers.onInboxClear() }),
    }),
    connection.fetch.register({
      path: BRIDGE_WEBHOOK_PATH,
      methods: ['GET', 'POST'],
      requestBody: 'buffered',
      fetch: async (request: Request): Promise<Response> => {
        if (request.method === 'GET') {
          return jsonResponse({ ok: true, summary: handlers.getWebhookSummary() })
        }
        const parsed = await readJsonObject(request, false)
        if (!parsed.ok) return parsed.response
        const result = handlers.onWebhookConfig(parsed.value)
        if (!result.ok) {
          return jsonResponse({ ok: false, error: result.error ?? 'invalid webhook config', summary: result.summary }, 400)
        }
        return jsonResponse({ ok: true, summary: result.summary }, 200)
      },
    }),
    connection.fetch.register({
      path: BRIDGE_WEBHOOK_TEST_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async () => {
        const result = await handlers.onWebhookTest()
        const status = result.ok
          ? 200
          : result.error === 'Webhook URL is not configured'
            ? 400
            : 502
        return jsonResponse(
          {
            ok: result.ok,
            ...(result.status === undefined ? {} : { status: result.status }),
            ...(result.error === undefined ? {} : { error: result.error }),
            summary: result.summary,
          },
          status,
        )
      },
    }),
    connection.fetch.register({
      path: BRIDGE_ESCALATION_EVENT_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request: Request): Promise<Response> => {
        const parsed = await readJsonObject(request, false)
        if (!parsed.ok) return parsed.response
        const result = handlers.onEscalationEvent(parsed.value)
        return jsonResponse(result, result.ok ? 200 : 400)
      },
    }),
  ]

  return async () => {
    for (const dispose of disposers) {
      await dispose()
    }
  }
}
