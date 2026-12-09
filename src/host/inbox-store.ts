/**
 * Host-side bounded persistent notification inbox store.
 *
 * Persists filtered alerts atomically to `<DSH_HOME>/storages/dsh-task-notify/inbox.json`
 * (staying in-memory under Vitest unless explicitly configured) so headless/desktop
 * runs retain a recoverable catch-up digest across page reloads and restarts.
 * @module @ltao0829/dsh-task-notify/host/inbox-store
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  appendInboxEntry,
  buildCatchUpDigest,
  INBOX_MAX_ENTRIES,
  markInboxEntriesRead,
  sanitizeInboxEntries,
  type CatchUpDigest,
  type InboxEntry,
} from '../shared/inbox.ts'
import type { AlertPriority, RuleEventKind } from '../shared/rules.ts'

export interface AddInboxInput {
  id?: string
  createdAt?: number
  kind: RuleEventKind
  sessionId: string
  title: string
  body: string
  cwd?: string
  durationMs?: number
  priority: AlertPriority
  matchedRuleId?: string
  count?: number
  status?: 'unread' | 'read'
}

export interface HostInboxStore {
  list: () => InboxEntry[]
  digest: () => CatchUpDigest
  add: (input: AddInboxInput) => InboxEntry
  ack: (filter?: { ids?: readonly string[]; sessionId?: string }) => InboxEntry[]
  clear: () => InboxEntry[]
}

/** Resolve the host persistence file path, or `null` for in-memory test runs. */
export function resolveDefaultInboxPath(): string | null {
  const explicit = process.env.DSH_TASK_NOTIFY_INBOX_FILE?.trim()
  if (explicit) return explicit
  if (process.env.VITEST) return null
  const dshHome = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
  return join(dshHome, 'storages', 'dsh-task-notify', 'inbox.json')
}

function loadEntriesFromDisk(filePath: string | null, maxEntries: number): InboxEntry[] {
  if (filePath === null || !existsSync(filePath)) return []
  try {
    const raw = readFileSync(filePath, 'utf8')
    const parsed = JSON.parse(raw) as unknown
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return sanitizeInboxEntries((parsed as Record<string, unknown>).entries, maxEntries)
    }
    return sanitizeInboxEntries(parsed, maxEntries)
  } catch {
    return []
  }
}

function persistEntriesToDisk(filePath: string | null, entries: readonly InboxEntry[]): void {
  if (filePath === null) return
  try {
    mkdirSync(dirname(filePath), { recursive: true })
    const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`
    writeFileSync(tmpPath, JSON.stringify({ version: 1, entries }, null, 2), 'utf8')
    renameSync(tmpPath, filePath)
  } catch {
    // Filesystem errors are non-fatal; in-memory inbox keeps functioning.
  }
}

/** Create a bounded persistent host inbox store. */
export function createHostInboxStore(opts?: {
  filePath?: string | null
  maxEntries?: number
}): HostInboxStore {
  const filePath = opts?.filePath !== undefined ? opts.filePath : resolveDefaultInboxPath()
  const maxEntries = opts?.maxEntries ?? INBOX_MAX_ENTRIES
  let entries: InboxEntry[] = loadEntriesFromDisk(filePath, maxEntries)
  let seq = 0

  return {
    list: () => entries,
    digest: () => buildCatchUpDigest(entries),
    add: (input) => {
      const createdAt = input.createdAt ?? Date.now()
      seq += 1
      const entry: InboxEntry = {
        id: input.id ?? `host-${createdAt}-${seq}`,
        createdAt,
        kind: input.kind,
        sessionId: input.sessionId,
        title: input.title.slice(0, 256),
        body: input.body.slice(0, 1024),
        ...(input.cwd !== undefined && input.cwd !== '' ? { cwd: input.cwd.slice(0, 512) } : {}),
        ...(input.durationMs !== undefined && Number.isFinite(input.durationMs)
          ? { durationMs: Math.max(0, Math.round(input.durationMs)) }
          : {}),
        priority: input.priority,
        ...(input.matchedRuleId !== undefined && input.matchedRuleId !== ''
          ? { matchedRuleId: input.matchedRuleId }
          : {}),
        count: Math.max(1, Math.round(input.count ?? 1)),
        status: input.status ?? 'unread',
      }
      entries = appendInboxEntry(entries, entry, maxEntries)
      persistEntriesToDisk(filePath, entries)
      return entry
    },
    ack: (filter) => {
      entries = markInboxEntriesRead(entries, filter)
      persistEntriesToDisk(filePath, entries)
      return entries
    },
    clear: () => {
      entries = []
      persistEntriesToDisk(filePath, entries)
      return entries
    },
  }
}
