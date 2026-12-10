import { createHmac } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

import {
  formatWebhookPayload,
  maskWebhookUrl,
  normalizeWebhookFormat,
  validateWebhookUrl,
  type WebhookEventPayload,
  type WebhookFormat,
  type WebhookSummary,
} from '../shared/escalation.ts'

interface PersistedWebhookState {
  url?: string
  secret?: string
  format: WebhookFormat
  updatedAt?: number
  lastDeliveryAt?: number
  lastError?: string
}

export interface WebhookConfigInput {
  url?: string
  secret?: string
  format?: unknown
  clearUrl?: boolean
  clearSecret?: boolean
}

export interface HostWebhookDeliverResult {
  ok: boolean
  status?: number
  error?: string
  summary: WebhookSummary
}

export function resolveDefaultWebhookSecretPath(): string | null {
  const override = process.env.DSH_TASK_NOTIFY_WEBHOOK_FILE?.trim()
  if (override) return override
  if (process.env.VITEST) return null
  const dshHome = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
  return join(dshHome, 'storages', 'dsh-task-notify', 'webhook-secret.json')
}

export function signWebhookPayload(secret: string, timestampSec: number, rawBody: string): string {
  const digest = createHmac('sha256', secret)
    .update(`${timestampSec}.${rawBody}`)
    .digest('hex')
  return `sha256=${digest}`
}

function readPersistedState(filePath: string | null): PersistedWebhookState {
  const fallback: PersistedWebhookState = { format: 'generic' }
  if (!filePath || !existsSync(filePath)) return fallback
  try {
    const raw = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<PersistedWebhookState>
    if (!raw || typeof raw !== 'object') return fallback
    return {
      url: typeof raw.url === 'string' && raw.url.trim() ? raw.url.trim() : undefined,
      secret: typeof raw.secret === 'string' && raw.secret.trim() ? raw.secret.trim() : undefined,
      format: normalizeWebhookFormat(raw.format),
      updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : undefined,
      lastDeliveryAt: typeof raw.lastDeliveryAt === 'number' ? raw.lastDeliveryAt : undefined,
      lastError: typeof raw.lastError === 'string' ? raw.lastError : undefined,
    }
  } catch {
    return fallback
  }
}

function writePersistedState(filePath: string | null, state: PersistedWebhookState): void {
  if (!filePath) return
  try {
    mkdirSync(dirname(filePath), { recursive: true })
    const tmp = `${filePath}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(state, null, 2), { encoding: 'utf8', mode: 0o600 })
    renameSync(tmp, filePath)
    try {
      chmodSync(filePath, 0o600)
    } catch {
      // Best-effort permission hardening on Windows/restricted filesystems.
    }
  } catch {
    // Non-fatal persistence failure.
  }
}

export function createHostWebhookStore(opts?: {
  filePath?: string | null
  fetchImpl?: typeof fetch
  now?: () => number
  timeoutMs?: number
}) {
  const filePath = opts?.filePath === undefined ? resolveDefaultWebhookSecretPath() : opts.filePath
  const fetchFn = opts?.fetchImpl ?? fetch
  const nowFn = opts?.now ?? (() => Date.now())
  const timeoutMs = opts?.timeoutMs ?? 5000

  let state = readPersistedState(filePath)

  const getSummary = (): WebhookSummary => ({
    configured: Boolean(state.url),
    maskedUrl: maskWebhookUrl(state.url),
    hasSecret: Boolean(state.secret),
    format: state.format,
    updatedAt: state.updatedAt,
    lastDeliveryAt: state.lastDeliveryAt,
    lastError: state.lastError,
  })

  return {
    getSummary,

    configure(
      input: WebhookConfigInput,
    ): { ok: true; summary: WebhookSummary } | { ok: false; error: string; summary: WebhookSummary } {
      const next: PersistedWebhookState = { ...state }

      if (input.clearUrl) {
        next.url = undefined
        next.lastError = undefined
      } else if (typeof input.url === 'string' && input.url.trim()) {
        const checked = validateWebhookUrl(input.url)
        if (!checked.ok) {
          return { ok: false, error: checked.reason, summary: getSummary() }
        }
        next.url = checked.url
        next.lastError = undefined
      }

      if (input.clearSecret) {
        next.secret = undefined
      } else if (typeof input.secret === 'string' && input.secret.trim()) {
        next.secret = input.secret.trim()
      }

      if (input.format !== undefined) {
        next.format = normalizeWebhookFormat(input.format)
      }

      next.updatedAt = nowFn()
      state = next
      writePersistedState(filePath, state)
      return { ok: true, summary: getSummary() }
    },

    async deliver(event: WebhookEventPayload): Promise<HostWebhookDeliverResult> {
      if (!state.url) {
        return {
          ok: false,
          error: 'Webhook URL is not configured',
          summary: getSummary(),
        }
      }
      const checked = validateWebhookUrl(state.url)
      if (!checked.ok) {
        state = { ...state, lastError: checked.reason }
        writePersistedState(filePath, state)
        return { ok: false, error: checked.reason, summary: getSummary() }
      }

      const payload = formatWebhookPayload(state.format, event)
      const rawBody = JSON.stringify(payload)
      const timestampSec = Math.floor(nowFn() / 1000)
      const headers: Record<string, string> = {
        'content-type': 'application/json',
        'user-agent': 'dsh-task-notify/1.0.0',
        'x-dsh-task-notify-timestamp': String(timestampSec),
      }
      if (state.secret) {
        headers['x-dsh-task-notify-signature'] = signWebhookPayload(state.secret, timestampSec, rawBody)
      }

      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      try {
        const response = await fetchFn(checked.url, {
          method: 'POST',
          headers,
          body: rawBody,
          signal: controller.signal,
        })
        if (!response.ok) {
          const message = `HTTP ${response.status}`
          state = { ...state, lastError: message }
          writePersistedState(filePath, state)
          return { ok: false, status: response.status, error: message, summary: getSummary() }
        }
        state = { ...state, lastDeliveryAt: nowFn(), lastError: undefined }
        writePersistedState(filePath, state)
        return { ok: true, status: response.status, summary: getSummary() }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        state = { ...state, lastError: message }
        writePersistedState(filePath, state)
        return { ok: false, error: message, summary: getSummary() }
      } finally {
        clearTimeout(timer)
      }
    },
  }
}

export type HostWebhookStore = ReturnType<typeof createHostWebhookStore>
