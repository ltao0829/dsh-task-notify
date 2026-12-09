/**
 * Client-side reactive notification inbox store backed by localStorage and
 * synchronized best-effort with the host bridge (`/api/task-notify/inbox*`).
 * @module @ltao0829/dsh-task-notify/client/inbox
 */
import { appendInboxEntry, BRIDGE_INBOX_ACK_PATH, BRIDGE_INBOX_CLEAR_PATH, BRIDGE_INBOX_PATH, INBOX_MAX_ENTRIES, markInboxEntriesRead, sanitizeInboxEntries, } from "../shared/inbox.js";
const INBOX_STORAGE_KEY = 'dsh.taskNotify.inbox.v1';
const MERGE_DEDUP_WINDOW_MS = 3000;
function load() {
    if (typeof localStorage === 'undefined')
        return [];
    try {
        const raw = localStorage.getItem(INBOX_STORAGE_KEY);
        if (raw === null)
            return [];
        return sanitizeInboxEntries(JSON.parse(raw), INBOX_MAX_ENTRIES);
    }
    catch {
        return [];
    }
}
let entries = load();
let seq = 0;
const listeners = new Set();
function emit() {
    for (const listener of [...listeners])
        listener();
}
function persist() {
    if (typeof localStorage === 'undefined')
        return;
    try {
        localStorage.setItem(INBOX_STORAGE_KEY, JSON.stringify(entries));
    }
    catch {
        // Non-fatal; in-memory state keeps working.
    }
}
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('storage', (event) => {
        if (event.key !== null && event.key !== INBOX_STORAGE_KEY)
            return;
        entries = load();
        emit();
    });
}
/** Read the current bounded inbox entries (newest-first). */
export function getInboxEntries() {
    return entries;
}
/** Subscribe to inbox changes; returns the disposer. */
export function subscribeInbox(listener) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}
/** Record one notification event into the local inbox store. */
export function recordInboxEntry(input) {
    const createdAt = input.createdAt ?? Date.now();
    seq += 1;
    const entry = {
        id: input.id ?? `cli-${createdAt}-${seq}`,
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
    };
    entries = appendInboxEntry(entries, entry, INBOX_MAX_ENTRIES);
    persist();
    emit();
    return entry;
}
function postInboxAction(path, body) {
    if (typeof fetch !== 'function')
        return;
    try {
        void Promise.resolve(fetch(path, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        })).catch(() => { });
    }
    catch {
        // Non-fatal in headless or offline tests.
    }
}
/** Mark matching inbox entries (`ids`, `sessionId`, or all when omitted) as read and sync to host. */
export function markInboxRead(filter) {
    const next = markInboxEntriesRead(entries, filter);
    const changed = next.some((item, index) => item !== entries[index]);
    if (changed) {
        entries = next;
        persist();
        emit();
    }
    postInboxAction(BRIDGE_INBOX_ACK_PATH, filter ?? {});
}
/** Clear all inbox entries locally and on the host bridge. */
export function clearInbox() {
    if (entries.length > 0) {
        entries = [];
        persist();
        emit();
    }
    postInboxAction(BRIDGE_INBOX_CLEAR_PATH, {});
}
/** Reset cached inbox entries (for unit tests). */
export function resetInboxForTest() {
    entries = [];
    persist();
    emit();
}
function mergeHostAndLocal(hostEntries, localEntries) {
    const merged = [...hostEntries];
    for (const local of localEntries) {
        const duplicate = hostEntries.find((host) => host.id === local.id
            || (host.sessionId === local.sessionId
                && host.kind === local.kind
                && Math.abs(host.createdAt - local.createdAt) <= MERGE_DEDUP_WINDOW_MS));
        if (duplicate === undefined) {
            merged.push(local);
        }
        else if (local.status === 'read' && duplicate.status === 'unread') {
            const idx = merged.indexOf(duplicate);
            if (idx !== -1)
                merged[idx] = { ...duplicate, status: 'read' };
        }
    }
    merged.sort((a, b) => b.createdAt - a.createdAt);
    return merged.slice(0, INBOX_MAX_ENTRIES);
}
/** Pull host inbox entries on startup and merge cleanly with client-side entries. */
export async function syncInboxFromHost() {
    if (typeof fetch !== 'function')
        return null;
    try {
        const response = await fetch(BRIDGE_INBOX_PATH, { method: 'GET' });
        if (!response.ok)
            return null;
        const data = (await response.json());
        if (data?.ok !== true)
            return null;
        const hostEntries = sanitizeInboxEntries(data.entries, INBOX_MAX_ENTRIES);
        entries = mergeHostAndLocal(hostEntries, entries);
        persist();
        emit();
        return entries;
    }
    catch {
        return null;
    }
}
