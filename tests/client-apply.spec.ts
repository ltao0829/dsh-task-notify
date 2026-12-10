// @vitest-environment jsdom
/**
 * Client-half integration tests: drives `apply(ctx)` against a fake Cordis
 * client context built from the three real source shapes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { apply, inject } from '../src/client/index.ts'
import { getHostBridgeStatus, resetHostBridgeStatusForTest } from '../src/client/host-bridge.ts'
import { getInboxEntries, resetInboxForTest } from '../src/client/inbox.ts'
import { clearToasts } from '../src/client/notify.ts'
import { resetSettings, setSetting } from '../src/client/settings.ts'

/** Minimal observable source with a test-only `set`. */
function source<T>(initial: T) {
  let value = initial
  const listeners = new Set<() => void>()
  return {
    getSnapshot: (): T => value,
    subscribe: (fn: () => void): (() => void) => {
      listeners.add(fn)
      return () => { listeners.delete(fn) }
    },
    set(next: T): void {
      value = next
      for (const fn of [...listeners]) fn()
    },
  }
}

interface ListRowOpt {
  running: boolean
  displayTitle?: string
  cwd?: string
  origin?: 'subagent'
  mainView?: number
}

/** Build a `SessionListState`-shaped snapshot. */
function listState(
  rows: Record<string, ListRowOpt>,
  phase: 'pending' | 'ready' = 'ready',
) {
  const byId: Record<string, unknown> = {}
  for (const [id, row] of Object.entries(rows)) {
    byId[id] = {
      id,
      displayTitle: row.displayTitle ?? id,
      ...(row.cwd === undefined ? {} : { cwd: row.cwd }),
      running: row.running,
      ...(row.origin === undefined ? {} : { origin: row.origin }),
      retainedBy: row.mainView ? { mainView: row.mainView } : {},
      blank: false,
      updatedAt: 0,
    }
  }
  return { ids: Object.keys(rows), byId, phase, projectionsBySession: {} }
}

/** Build a `SessionStatusSnapshot`-shaped map. */
function statusState(
  entries: Record<string, { running?: boolean; pending?: { key: string; kind: string }; completionUnread?: boolean }> = {},
) {
  const map = new Map<string, unknown>()
  for (const [id, value] of Object.entries(entries)) {
    map.set(id, {
      running: value.running,
      pendingInteraction: value.pending === undefined ? undefined : { ...value.pending, sessionId: id },
      completionUnread: value.completionUnread ?? false,
    })
  }
  return map
}

function createHarness(initialPhase: 'pending' | 'ready' = 'ready') {
  const list = source(listState({}, initialPhase))
  const sessionStatus = source(statusState())
  const jobState = source({ rows: {}, observed: {} } as { rows: Record<string, unknown>; observed: Record<string, unknown> })
  const sessionFaces = new Map<string, ReturnType<typeof source<{ lastAgentError: string | null }>>>()

  const effectCallbacks: Array<() => unknown> = []
  const effects: string[] = []
  const registrations: Array<Record<string, unknown>> = []
  const injections: string[] = []
  const dictionaries: Array<{ ns: string; locales: string[] }> = []
  const jobWatchers = new Map<string, ReturnType<typeof vi.fn>>()

  const ctx = {
    effect: (callback: () => unknown, label?: string) => {
      effectCallbacks.push(callback)
      effects.push(label ?? '')
    },
    locale: {
      register: (ns: string, dicts: Record<string, unknown>) => {
        dictionaries.push({ ns, locales: Object.keys(dicts) })
        return () => {}
      },
      bind: (ns: string) => (key: string) => `${ns}:${key}`,
    },
    slots: {
      inject: (key: string, callback: () => unknown) => {
        injections.push(key)
        callback()
        return () => {}
      },
      register: (options: Record<string, unknown>) => {
        registrations.push(options)
        return () => {}
      },
    },
    sessions: {
      list,
      binding: (id: string) => {
        const face = sessionFaces.get(id)
        return face === undefined ? undefined : { session: face }
      },
    },
    uiSession: { sessionStatus },
    jobs: {
      state: jobState,
      watchRows: (id: string) => {
        const stop = vi.fn()
        jobWatchers.set(id, stop)
        return stop
      },
    },
  }

  const start = (): Array<() => void> => effectCallbacks.map((callback) => {
    const disposer = callback()
    const fn = typeof disposer === 'function' ? disposer as () => void : () => {}
    activeDisposers.push(fn)
    return fn
  })

  return {
    ctx,
    list,
    sessionStatus,
    jobState,
    sessionFaces,
    attachFace: (id: string, initialError: string | null = null) => {
      const face = source({ lastAgentError: initialError })
      sessionFaces.set(id, face)
      return face
    },
    start,
    registrations,
    injections,
    dictionaries,
    jobWatchers,
    effects,
  }
}

function toastText(): string {
  return document.querySelector('[data-task-notify-toasts]')?.textContent ?? ''
}

const activeDisposers: Array<() => void> = []

function clearToastsDom(): void {
  clearToasts()
  document.querySelectorAll('[data-task-notify-toasts]').forEach((node) => node.remove())
}

afterEach(() => {
  while (activeDisposers.length > 0) {
    activeDisposers.pop()?.()
  }
  clearToastsDom()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

beforeEach(() => {
  vi.restoreAllMocks()
  document.body.innerHTML = ''
  clearToastsDom()
  localStorage.clear()
  resetHostBridgeStatusForTest()
  resetInboxForTest()
  resetSettings()
  document.title = 'DeepSeek Harness'
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
})

describe('client inject surface', () => {
  it('declares the services the DSH 0.2 data sources live on', () => {
    expect(inject).toEqual(['slots', 'locale', 'sessions', 'uiSession', 'jobs'])
  })
})

describe('apply(ctx)', () => {
  it('registers the dictionaries for both shipped locales', () => {
    const harness = createHarness()
    apply(harness.ctx as never)
    expect(harness.dictionaries).toEqual([])
    harness.start()
    expect(harness.dictionaries).toEqual([{ ns: 'task-notify', locales: ['zh', 'en'] }])
    expect(harness.effects).toContain('task-notify: dictionaries')
  })

  it('registers the settings page into the DSH 0.2 Plugins tab seat', () => {
    const harness = createHarness()
    apply(harness.ctx as never)
    expect(harness.injections).toEqual(['settings.plugins.tab'])
    expect(harness.registrations).toHaveLength(1)
    const registration = harness.registrations[0]!
    expect(registration.name).toBe('settings.plugins.tab')
    expect(registration.id).toBe('task-notify')
    expect(registration.locale).toBe('task-notify')
    expect(typeof registration.label).toBe('function')
    expect((registration.label as () => string)()).toBe('task-notify:settings.title')
  })

  it('does not touch the retired settings.plugin.item seat', () => {
    const harness = createHarness()
    apply(harness.ctx as never)
    expect(harness.injections).not.toContain('settings.plugin.item')
  })

  it('waits until list.phase becomes ready before establishing baseline', () => {
    const harness = createHarness('pending')
    apply(harness.ctx as never)
    harness.start()

    harness.list.set(listState({ a: { running: true, displayTitle: 'Hydrating' } }, 'pending'))
    harness.list.set(listState({ a: { running: false, displayTitle: 'Hydrating' } }, 'ready'))
    expect(toastText()).toBe('')

    harness.list.set(listState({ a: { running: true, displayTitle: 'Hydrating' } }, 'ready'))
    harness.list.set(listState({ a: { running: false, displayTitle: 'Hydrating' } }, 'ready'))
    expect(toastText()).toContain('task-notify:event.turn')
  })

  it('establishes a silent baseline and then reminds on a finished turn', () => {
    const harness = createHarness()
    apply(harness.ctx as never)
    harness.start()

    harness.list.set(listState({ a: { running: true, displayTitle: 'Deploy' } }))
    expect(toastText()).toBe('')

    harness.list.set(listState({ a: { running: false, displayTitle: 'Deploy' } }))
    expect(toastText()).toContain('task-notify:event.turn')
    expect(toastText()).toContain('Deploy')
  })

  it('reminds when a pending interaction appears on the status projection', () => {
    const harness = createHarness()
    apply(harness.ctx as never)
    harness.start()

    const rows = listState({ a: { running: true, displayTitle: 'Deploy' } })
    harness.list.set(rows)
    harness.sessionStatus.set(statusState({ a: { running: true, pending: { key: 'req-1', kind: 'approval' } } }))
    expect(toastText()).toContain('task-notify:event.review')
    expect(toastText()).toContain('task-notify:review.approval')
  })

  it('suppresses child subagent sessions when ignoreSubagents is enabled', () => {
    const harness = createHarness()
    apply(harness.ctx as never)
    harness.start()

    harness.list.set(listState({
      child: { running: true, displayTitle: 'Subagent', origin: 'subagent' },
    }))
    harness.list.set(listState({
      child: { running: false, displayTitle: 'Subagent', origin: 'subagent' },
    }))
    expect(toastText()).toBe('')

    setSetting('ignoreSubagents', false)
    harness.list.set(listState({
      child: { running: true, displayTitle: 'Subagent', origin: 'subagent' },
    }))
    harness.list.set(listState({
      child: { running: false, displayTitle: 'Subagent', origin: 'subagent' },
    }))
    expect(toastText()).toContain('Subagent')
  })

  it('respects focusPolicy for background-session and unfocused modes', () => {
    const harness = createHarness()
    apply(harness.ctx as never)
    harness.start()

    setSetting('focusPolicy', 'background-session')
    harness.list.set(listState({
      main: { running: true, displayTitle: 'Main', mainView: 1 },
      bg: { running: true, displayTitle: 'Background' },
    }))
    // Focused mainView is suppressed.
    harness.list.set(listState({
      main: { running: false, displayTitle: 'Main', mainView: 1 },
      bg: { running: true, displayTitle: 'Background' },
    }))
    expect(toastText()).toBe('')

    // Background session fires even while focused.
    harness.list.set(listState({
      main: { running: false, displayTitle: 'Main', mainView: 1 },
      bg: { running: false, displayTitle: 'Background' },
    }))
    expect(toastText()).toContain('Background')

    // Unfocused mode suppresses while focused, fires when blurred/hidden.
    clearToastsDom()
    setSetting('focusPolicy', 'unfocused')
    harness.list.set(listState({ bg: { running: true, displayTitle: 'Hidden' } }))
    harness.list.set(listState({ bg: { running: false, displayTitle: 'Hidden' } }))
    expect(toastText()).toBe('')

    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    harness.list.set(listState({ bg: { running: true, displayTitle: 'Hidden' } }))
    harness.list.set(listState({ bg: { running: false, displayTitle: 'Hidden' } }))
    expect(toastText()).toContain('Hidden')
  })

  it('emits failure alert from lastAgentError and coalesces the trailing turn completion', () => {
    const harness = createHarness()
    const face = harness.attachFace('a', null)
    apply(harness.ctx as never)
    harness.start()

    harness.list.set(listState({ a: { running: true, displayTitle: 'Deploy' } }))
    face.set({ lastAgentError: 'rate limited' })
    expect(toastText()).toContain('task-notify:event.failure')
    expect(toastText()).toContain('rate limited')

    clearToastsDom()
    harness.list.set(listState({ a: { running: false, displayTitle: 'Deploy' } }))
    // Trailing turn transition right after failure must not trigger a second "turn finished" toast.
    expect(toastText()).toBe('')
  })

  it('updates and clears the (N) window title badge across completionUnread, focus, and teardown', () => {
    const harness = createHarness()
    apply(harness.ctx as never)
    const disposers = harness.start()

    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    harness.list.set(listState({
      a: { running: true, displayTitle: 'Alpha', mainView: 1 },
      b: { running: false, displayTitle: 'Beta' },
    }))
    harness.list.set(listState({
      a: { running: false, displayTitle: 'Alpha', mainView: 1 },
      b: { running: false, displayTitle: 'Beta' },
    }))
    harness.sessionStatus.set(statusState({
      b: { running: false, completionUnread: true },
    }))
    expect(document.title).toBe('(2) DeepSeek Harness')

    // Focusing the window clears the focused mainView session `a`, leaving background `b`.
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    window.dispatchEvent(new Event('focus'))
    expect(document.title).toBe('(1) DeepSeek Harness')

    // Disabling titleBadge restores clean document.title.
    setSetting('titleBadge', false)
    expect(document.title).toBe('DeepSeek Harness')

    setSetting('titleBadge', true)
    expect(document.title).toBe('(1) DeepSeek Harness')

    for (const dispose of disposers) dispose()
    expect(document.title).toBe('DeepSeek Harness')
  })

  it('suppresses muted sessions and watches all sessions when allSessions is toggled', () => {
    const harness = createHarness()
    apply(harness.ctx as never)
    const disposers = harness.start()

    harness.list.set(listState({ a: { running: false }, b: { running: true } }))
    expect([...harness.jobWatchers.keys()]).toEqual(['b'])

    setSetting('allSessions', true)
    expect([...harness.jobWatchers.keys()].sort()).toEqual(['a', 'b'])

    setSetting('mutedSessions', ['b'])
    harness.list.set(listState({ a: { running: false }, b: { running: false } }))
    expect(toastText()).toBe('')

    // Removing session `a` stops its job watcher.
    harness.list.set(listState({ b: { running: false } }))
    expect(harness.jobWatchers.get('a')).toHaveBeenCalledTimes(1)

    for (const dispose of disposers) dispose()
    expect(harness.jobWatchers.get('b')).toHaveBeenCalledTimes(1)
  })

  it('stops reminding after teardown', () => {
    const harness = createHarness()
    apply(harness.ctx as never)
    const disposers = harness.start()

    harness.list.set(listState({ a: { running: true, displayTitle: 'Deploy' } }))
    harness.list.set(listState({ a: { running: false, displayTitle: 'Deploy' } }))
    expect(toastText()).toContain('task-notify:event.turn')

    for (const dispose of disposers) dispose()
    clearToastsDom()
    harness.list.set(listState({ a: { running: true, displayTitle: 'Deploy' } }))
    harness.list.set(listState({ a: { running: false, displayTitle: 'Deploy' } }))
    expect(toastText()).toBe('')
  })

  it('probes /api/task-notify/status on startup and deduplicates browser notifications on loopback host', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/task-notify/status') {
        return new Response(JSON.stringify({
          ok: true,
          protocolVersion: 1,
          platform: 'win32',
          hostNativeAvailable: true,
          backend: 'powershell',
        }), { status: 200 })
      }
      return new Response('ok', { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)
    const notifCtor = vi.fn()
    vi.stubGlobal('Notification', Object.assign(notifCtor, {
      permission: 'granted',
      requestPermission: vi.fn(async () => 'granted'),
    }))

    const harness = createHarness()
    apply(harness.ctx as never)
    harness.start()
    await vi.waitFor(() => {
      expect(getHostBridgeStatus()?.hostNativeAvailable).toBe(true)
    })

    expect(fetchMock).toHaveBeenCalledWith('/api/task-notify/settings', expect.objectContaining({ method: 'POST' }))
    expect(fetchMock).toHaveBeenCalledWith('/api/task-notify/status', { method: 'GET' })

    harness.list.set(listState({ a: { running: true, displayTitle: 'Build' } }))
    harness.list.set(listState({ a: { running: false, displayTitle: 'Build' } }))
    expect(toastText()).toContain('Build')
    expect(notifCtor).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })

  it('enforces minDurationSeconds, cwd silent rules, toast-only channel routing, and urgent bypasses', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 9, 2, 23, 30, 0))
    const notifCtor = vi.fn()
    vi.stubGlobal('Notification', Object.assign(notifCtor, {
      permission: 'granted',
      requestPermission: vi.fn(async () => 'granted'),
    }))

    setSetting('quietEnabled', true)
    setSetting('quietFrom', '22:00')
    setSetting('quietTo', '08:00')
    setSetting('minDurationSeconds', 30)
    setSetting('rules', [
      { id: 'mute-sandbox', name: 'Mute sandbox', enabled: true, cwdPattern: '*/sandbox/*', action: 'silent' },
      { id: 'toast-only-turn', name: 'Toast only', enabled: true, kinds: ['turn'], cwdPattern: '*/docs/*', action: 'toast-only' },
      { id: 'urgent-prod', name: 'Prod fail urgent', enabled: true, kinds: ['failure'], cwdPattern: '*/prod/*', action: 'urgent' },
    ])

    const harness = createHarness()
    const prodFace = harness.attachFace('prod', null)
    apply(harness.ctx as never)
    harness.start()

    // 1. Prod failure matches urgent rule -> breaks through quiet hours + focus suppression.
    harness.list.set(listState({
      prod: { running: true, displayTitle: 'Prod Deploy', cwd: '/srv/prod/web', mainView: 1 },
      sandbox: { running: false, displayTitle: 'Test', cwd: '/tmp/sandbox/a' },
      docs: { running: false, displayTitle: 'Docs', cwd: '/repo/docs/guide' },
      app: { running: false, displayTitle: 'App', cwd: '/repo/app' },
    }))
    setSetting('focusPolicy', 'unfocused')
    prodFace.set({ lastAgentError: 'connection refused' })
    expect(toastText()).toContain('connection refused')
    expect(notifCtor).toHaveBeenCalledTimes(1)

    // Turn off quiet hours & restore focus always for subsequent turn checks.
    clearToastsDom()
    notifCtor.mockClear()
    setSetting('quietEnabled', false)
    setSetting('focusPolicy', 'always')

    // 2. Sandbox turn is silently dropped even after 60s.
    harness.list.set(listState({
      sandbox: { running: true, displayTitle: 'Sandbox task', cwd: '/tmp/sandbox/a' },
      docs: { running: true, displayTitle: 'Update docs', cwd: '/repo/docs/guide' },
      app: { running: true, displayTitle: 'Quick turn', cwd: '/repo/app' },
    }))
    vi.advanceTimersByTime(10_000)
    harness.list.set(listState({
      sandbox: { running: true, displayTitle: 'Sandbox task', cwd: '/tmp/sandbox/a' },
      docs: { running: true, displayTitle: 'Update docs', cwd: '/repo/docs/guide' },
      app: { running: false, displayTitle: 'Quick turn', cwd: '/repo/app' },
    }))
    // 10s turn in /repo/app suppressed by minDurationSeconds: 30.
    expect(toastText()).toBe('')

    vi.advanceTimersByTime(50_000)
    // Docs matches toast-only -> renders toast without browser Notification.
    harness.list.set(listState({
      sandbox: { running: false, displayTitle: 'Sandbox task', cwd: '/tmp/sandbox/a' },
      docs: { running: false, displayTitle: 'Update docs', cwd: '/repo/docs/guide' },
      app: { running: false, displayTitle: 'Quick turn', cwd: '/repo/app' },
    }))
    expect(toastText()).toContain('Update docs')
    expect(toastText()).not.toContain('Sandbox task')
    expect(notifCtor).not.toHaveBeenCalled()

    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('batches dense completions when coalesceWindowSeconds > 0, auto-acks mainView, and shows away catch-up digest', () => {
    vi.useFakeTimers()
    setSetting('coalesceWindowSeconds', 4)

    const harness = createHarness()
    apply(harness.ctx as never)
    harness.start()

    // Window blurs (user steps away).
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    window.dispatchEvent(new Event('blur'))

    harness.list.set(listState({
      a: { running: true, displayTitle: 'Worker A', mainView: 1 },
      b: { running: true, displayTitle: 'Worker B' },
      c: { running: true, displayTitle: 'Worker C' },
    }))

    // Rapid background completions inside 4s window get coalesced into one toast.
    vi.advanceTimersByTime(1000)
    harness.list.set(listState({
      a: { running: true, displayTitle: 'Worker A', mainView: 1 },
      b: { running: false, displayTitle: 'Worker B' },
      c: { running: false, displayTitle: 'Worker C' },
    }))
    expect(toastText()).toBe('')
    expect(getInboxEntries()).toHaveLength(2)

    vi.advanceTimersByTime(4000)
    expect(document.querySelectorAll('[data-task-notify-toasts] [role="status"]')).toHaveLength(1)
    expect(toastText()).toContain('收到 2 条任务提醒')

    // User returns to focused window while `a` (mainView) still has an unread entry -> auto-acks `a`,
    // and fires away catch-up digest toast summarizing remaining unread entries `b` and `c`.
    clearToastsDom()
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    window.dispatchEvent(new Event('focus'))
    expect(toastText()).toContain('task-notify:settings.digestAwayTitle')
    expect(toastText()).toContain('2 条未读')

    vi.useRealTimers()
  })

  it('triggers Client pending-stale and stall watchdog alerts via interval ticks', () => {
    vi.useFakeTimers()
    setSetting('stallMinutes', 2)
    setSetting('pendingStaleMinutes', 1)

    const harness = createHarness()
    apply(harness.ctx as never)
    harness.start()

    harness.list.set(listState({
      w: { running: true, displayTitle: 'Overnight Job', cwd: '/repo/worker' },
    }))
    harness.sessionStatus.set(statusState({
      w: { running: true, pending: { key: 'req-1', kind: 'approval' } },
    }))
    clearToastsDom()

    // 1 minute passes -> pending-stale fires.
    vi.advanceTimersByTime(60_000)
    expect(toastText()).toContain('task-notify:anomaly.pendingStale')

    // Pending cleared; another minute passes (total 2m running with no stop) -> stall fires.
    clearToastsDom()
    harness.sessionStatus.set(statusState({ w: { running: true } }))
    vi.advanceTimersByTime(60_000)
    expect(toastText()).toContain('task-notify:anomaly.stall')

    vi.useRealTimers()
  })

  it('acks the host inbox immediately when a notification fires on a focused mainView session', () => {
    const fetchMock = vi.fn(async () => new Response('ok', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const harness = createHarness()
    apply(harness.ctx as never)
    harness.start()

    harness.list.set(listState({ focusSess: { running: true, displayTitle: 'Active Session', mainView: 1 } }))
    harness.list.set(listState({ focusSess: { running: false, displayTitle: 'Active Session', mainView: 1 } }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/task-notify/inbox/ack',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ sessionId: 'focusSess' }),
      }),
    )
    vi.unstubAllGlobals()
  })
})
