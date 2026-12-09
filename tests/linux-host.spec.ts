/**
 * Linux host notification backend and settings bridge tests.
 */
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { JSDOM } from 'jsdom'
import { en } from '../src/client/locales.ts'
import { notifyEvent } from '../src/client/notify.ts'
import { getSettings, setSetting } from '../src/client/settings.ts'

interface SpawnCall {
  cmd: string
  args: string[]
  options?: { env?: Record<string, string | undefined>; windowsHide?: boolean }
  child: EventEmitter
}

const spawnCalls: SpawnCall[] = []
let nextSpawnError: Error | undefined

const spawnMock = vi.fn((
  cmd: string,
  args: string[],
  options?: { env?: Record<string, string | undefined>; windowsHide?: boolean },
) => {
  if (nextSpawnError !== undefined && cmd === 'notify-send') {
    const err = nextSpawnError
    nextSpawnError = undefined
    const child = new EventEmitter()
    spawnCalls.push({ cmd, args, options, child })
    queueMicrotask(() => child.emit('error', err))
    return child
  }
  const child = new EventEmitter()
  spawnCalls.push({ cmd, args, options, child })
  return child
})

vi.mock('node:child_process', () => ({
  spawn: spawnMock,
}))

interface RouteSpec {
  path: string
  methods: string[]
  requestBody: string
  fetch: (request: Request) => Promise<Response>
}

interface HostHarness {
  emit: (event: string, ...args: unknown[]) => void
  route: RouteSpec | undefined
  routes: Map<string, RouteSpec>
  titles: Map<object, { title?: string }>
}

async function setupHost(withConnection = true): Promise<HostHarness> {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>()
  const titles = new Map<object, { title?: string }>()
  const routes = new Map<string, RouteSpec>()

  const ctx = {
    on(event: string, fn: (...args: unknown[]) => void) {
      const list = listeners.get(event) ?? []
      list.push(fn)
      listeners.set(event, list)
    },
    get(service: string) {
      if (service === 'sessionTitle') {
        return { get: (session: object) => titles.get(session) }
      }
      if (service === 'connection' && withConnection) {
        return {
          fetch: {
            register(route: RouteSpec) {
              routes.set(route.path, route)
              return async () => {}
            },
          },
        }
      }
      return undefined
    },
    effect(fn: () => unknown) {
      fn()
    },
  }

  const { apply } = await import('../src/index.ts')
  apply(ctx as never)
  return {
    emit(event: string, ...args: unknown[]) {
      for (const fn of listeners.get(event) ?? []) fn(...args)
    },
    get route() {
      return routes.get('/api/task-notify/settings')
    },
    routes,
    titles,
  }
}

async function postSettings(route: RouteSpec, body: unknown, rawBody?: string): Promise<Response> {
  const req = new Request('http://localhost/api/task-notify/settings', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: rawBody ?? JSON.stringify(body),
  })
  return route.fetch(req)
}

describe('Linux host notification backend', () => {
  const realPlatform = process.platform

  beforeEach(() => {
    spawnCalls.length = 0
    nextSpawnError = undefined
    spawnMock.mockClear()
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
  })

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: realPlatform, configurable: true })
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('no-ops on stub contexts without hooks and reports unsupported platforms cleanly', async () => {
    const { apply } = await import('../src/index.ts')
    expect(() => apply(null as never)).not.toThrow()
    expect(() => apply({} as never)).not.toThrow()

    Object.defineProperty(process, 'platform', { value: 'freebsd', configurable: true })
    const host = await setupHost()
    const statusRes = await host.routes.get('/api/task-notify/status')!.fetch(
      new Request('http://localhost/api/task-notify/status', { method: 'GET' }),
    )
    expect(statusRes.status).toBe(200)
    expect(await statusRes.json()).toEqual({
      ok: true,
      protocolVersion: 1,
      platform: 'freebsd',
      hostNativeAvailable: false,
      backend: 'unsupported',
    })

    const testRes = await host.routes.get('/api/task-notify/test')!.fetch(
      new Request('http://localhost/api/task-notify/test', { method: 'POST', body: '{}' }),
    )
    expect(testRes.status).toBe(501)
    expect(spawnCalls).toHaveLength(0)
  })

  it('dispatches native notifications on win32 and darwin without script injection and handles status/test routes', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    const winHost = await setupHost()
    const winStatus = await (
      await winHost.routes.get('/api/task-notify/status')!.fetch(
        new Request('http://localhost/api/task-notify/status'),
      )
    ).json()
    expect(winStatus).toEqual({
      ok: true,
      protocolVersion: 1,
      platform: 'win32',
      hostNativeAvailable: true,
      backend: 'powershell',
    })

    const winSession = { id: 'win-1', header: { cwd: 'C:\\repo\\dsh-task-notify' } }
    winHost.titles.set(winSession, { title: '"); Remove-Item C:\\bad; #' })
    winHost.emit('agent/status', { agent: { session: winSession }, status: 'running' })
    winHost.emit('agent/status', { agent: { session: winSession }, status: 'idle' })
    expect(spawnCalls).toHaveLength(1)
    expect(spawnCalls[0].cmd).toBe('powershell.exe')
    expect(spawnCalls[0].options?.windowsHide).toBe(true)
    expect(spawnCalls[0].options?.env?.DSH_TN_TITLE).toBe('Turn finished')
    expect(spawnCalls[0].options?.env?.DSH_TN_BODY).toBe('"); Remove-Item C:\\bad; #')
    expect(spawnCalls[0].args.join(' ')).not.toContain('Remove-Item')

    const winTestRes = await winHost.routes.get('/api/task-notify/test')!.fetch(
      new Request('http://localhost/api/task-notify/test', { method: 'POST', body: '' }),
    )
    expect(winTestRes.status).toBe(200)
    expect(await winTestRes.json()).toEqual({ ok: true, backend: 'powershell' })
    expect(spawnCalls).toHaveLength(2)

    spawnCalls.length = 0
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
    const macHost = await setupHost()
    const macTestRes = await macHost.routes.get('/api/task-notify/test')!.fetch(
      new Request('http://localhost/api/task-notify/test', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'Mac Title', body: 'Mac "Body"', lang: 'zh' }),
      }),
    )
    expect(macTestRes.status).toBe(200)
    expect(spawnCalls).toHaveLength(1)
    expect(spawnCalls[0].cmd).toBe('osascript')
    expect(spawnCalls[0].args.slice(-3)).toEqual(['--', 'Mac Title', 'Mac "Body"'])
  })

  it('rejects oversized bodies with 413 and malformed test payloads with 400, and honors osChannel/ignoreSubagents', async () => {
    const host = await setupHost()
    const hugeBody = JSON.stringify({ settings: { templateBody: 'a'.repeat(70 * 1024) } })
    const res413 = await postSettings(host.route!, null, hugeBody)
    expect(res413.status).toBe(413)

    const test400 = await host.routes.get('/api/task-notify/test')!.fetch(
      new Request('http://localhost/api/task-notify/test', { method: 'POST', body: '{bad' }),
    )
    expect(test400.status).toBe(400)

    // osChannel: 'browser' suppresses host native notifications even when enabled.
    await postSettings(host.route!, { settings: { osChannel: 'browser', ignoreSubagents: false } })
    const subSession = { id: 'sub-allowed', header: { origin: 'subagent' as const } }
    host.emit('agent/status', { agent: { session: subSession }, status: 'running' })
    host.emit('agent/status', { agent: { session: subSession }, status: 'idle' })
    expect(spawnCalls).toHaveLength(0)

    // Switching back to 'auto' allows subagent turns when ignoreSubagents is false.
    await postSettings(host.route!, { settings: { osChannel: 'auto', ignoreSubagents: false } })
    host.emit('agent/status', { agent: { session: subSession }, status: 'running' })
    host.emit('agent/status', { agent: { session: subSession }, status: 'idle' })
    expect(spawnCalls).toHaveLength(1)
  })

  it('mounts host bridge lazily when Cordis ctx.inject resolves connection asynchronously', async () => {
    const routes = new Map<string, RouteSpec>()
    let injectDeps: string[] | undefined
    let injectCb: ((ctx: unknown) => unknown) | undefined

    const { apply } = await import('../src/index.ts')
    apply({
      on: vi.fn(),
      get: () => undefined,
      inject(deps: string[], cb: (ctx: unknown) => unknown) {
        injectDeps = deps
        injectCb = cb
      },
    } as never)

    expect(injectDeps).toEqual(['connection'])
    expect(routes.size).toBe(0)

    const disposer = injectCb!({
      get: (service: string) => service === 'connection'
        ? {
            fetch: {
              register(route: RouteSpec) {
                routes.set(route.path, route)
                return async () => { routes.delete(route.path) }
              },
            },
          }
        : undefined,
    }) as (() => Promise<void>) | undefined

    expect([...routes.keys()].sort()).toEqual([
      '/api/task-notify/escalation/event',
      '/api/task-notify/inbox',
      '/api/task-notify/inbox/ack',
      '/api/task-notify/inbox/clear',
      '/api/task-notify/settings',
      '/api/task-notify/status',
      '/api/task-notify/test',
      '/api/task-notify/webhook',
      '/api/task-notify/webhook/test',
    ])
    await disposer?.()
    expect(routes.size).toBe(0)
  })

  it('handles settings bridge POST 200, sanitization, and 400 on malformed/non-object bodies', async () => {
    const host = await setupHost()
    expect(host.route?.path).toBe('/api/task-notify/settings')

    const badJson = await postSettings(host.route!, null, '{not-json')
    expect(badJson.status).toBe(400)

    const badArray = await postSettings(host.route!, [1, 2, 3])
    expect(badArray.status).toBe(400)

    const badNull = await postSettings(host.route!, null)
    expect(badNull.status).toBe(400)

    const good = await postSettings(host.route!, {
      lang: 'zh',
      settings: {
        enabled: true,
        turn: true,
        quietEnabled: false,
        quietFrom: 'not-a-clock',
        mutedSessions: ['s-muted', 123],
      },
    })
    expect(good.status).toBe(200)

    const session = { id: 's-1', header: { cwd: '/tmp/work' } }
    host.emit('agent/status', { agent: { session }, status: 'running' })
    host.emit('agent/status', { agent: { session }, status: 'idle' })
    expect(spawnCalls).toHaveLength(1)
    expect(spawnCalls[0].cmd).toBe('notify-send')
    expect(spawnCalls[0].args).toEqual(['-a', 'dsh', '-t', '6000', '任务已完成', 'work'])

    // Muted session is suppressed despite invalid string filter preserving only 's-muted'.
    const mutedSession = { id: 's-muted', header: { cwd: '/tmp/other' } }
    host.emit('agent/status', { agent: { session: mutedSession }, status: 'running' })
    host.emit('agent/status', { agent: { session: mutedSession }, status: 'idle' })
    expect(spawnCalls).toHaveLength(1)
  })

  it('tracks agent/status, agent/disposed, agent/error, and subagent filtering', async () => {
    const host = await setupHost(false)
    const sMain = { id: 'main-1', header: { cwd: '/tmp/repo' } }
    host.titles.set(sMain, { title: 'Fix Linux notify' })

    // Initial idle without prior running is ignored.
    host.emit('agent/status', { agent: { session: sMain }, status: 'idle' })
    expect(spawnCalls).toHaveLength(0)

    // Disposed while running clears baseline so a trailing idle does not notify.
    host.emit('agent/status', { agent: { session: sMain }, status: 'running' })
    host.emit('agent/disposed', { agent: { session: sMain } })
    host.emit('agent/status', { agent: { session: sMain }, status: 'idle' })
    expect(spawnCalls).toHaveLength(0)

    // Subagent turn and error are ignored.
    const sSub = { id: 'sub-1', header: { origin: 'subagent' as const } }
    host.emit('agent/status', { agent: { session: sSub }, status: 'running' })
    host.emit('agent/status', { agent: { session: sSub }, status: 'idle' })
    host.emit('agent/error', { agent: { session: sSub }, error: new Error('sub fail') })
    expect(spawnCalls).toHaveLength(0)

    // Main session error truncates long error messages to 160 chars.
    const longMsg = 'x'.repeat(200)
    host.emit('agent/error', { agent: { session: sMain }, error: new Error(longMsg) })
    expect(spawnCalls).toHaveLength(1)
    expect(spawnCalls[0].args).toEqual([
      '-a',
      'dsh',
      '-t',
      '6000',
      'Task failed',
      `Fix Linux notify · ${'x'.repeat(160)}`,
    ])
  })

  it('notifies job/settled events and respects allSessions on subagent sessions', async () => {
    const host = await setupHost()
    const main = { id: 's-main', header: { cwd: '/tmp/app' } }
    const sub = { id: 's-sub', header: { origin: 'subagent' as const } }

    host.emit('session/event', main, {
      type: 'job/settled',
      data: { owner: 's-main', kind: 'bash', label: 'npm test', status: 'completed' },
    })
    host.emit('session/event', main, {
      type: 'job/settled',
      data: { owner: 's-main', kind: 'bash', label: 'lint', status: 'failed' },
    })
    host.emit('session/event', main, {
      type: 'job/settled',
      data: { owner: 's-main', kind: 'bash', label: '', status: 'killed' },
    })
    expect(spawnCalls.map((c) => [c.args[4], c.args[5]])).toEqual([
      ['Background job finished', 'bash: npm test'],
      ['Background job failed', 'bash: lint'],
      ['Background job was killed', 'bash'],
    ])

    // Subagent job/settled is suppressed unless allSessions is true.
    host.emit('session/event', sub, {
      type: 'job/settled',
      data: { owner: 's-sub', kind: 'subagent', label: 'worker', status: 'completed' },
    })
    expect(spawnCalls).toHaveLength(3)

    await postSettings(host.route!, { settings: { allSessions: true } })
    host.emit('session/event', sub, {
      type: 'job/settled',
      data: { owner: 's-sub', kind: 'subagent', label: 'worker', status: 'completed' },
    })
    expect(spawnCalls).toHaveLength(4)
  })

  it('supports quiet hours (daytime, overnight, equal bounds), toggles, and custom templates', async () => {
    vi.useFakeTimers()
    const host = await setupHost()
    const session = { id: 's-q', header: { cwd: '/tmp/proj' } }

    // Overnight quiet hours 22:00 - 08:00: 23:30 is suppressed, 09:00 fires.
    await postSettings(host.route!, {
      settings: {
        quietEnabled: true,
        quietFrom: '22:00',
        quietTo: '08:00',
        templateTitle: '[{kind}] {title}',
        templateBody: 'Session={session}',
      },
    })
    vi.setSystemTime(new Date(2026, 9, 2, 23, 30, 0))
    host.emit('agent/status', { agent: { session }, status: 'running' })
    host.emit('agent/status', { agent: { session }, status: 'idle' })
    expect(spawnCalls).toHaveLength(0)

    vi.setSystemTime(new Date(2026, 9, 2, 9, 0, 0))
    host.emit('agent/status', { agent: { session }, status: 'running' })
    host.emit('agent/status', { agent: { session }, status: 'idle' })
    expect(spawnCalls).toHaveLength(1)
    expect(spawnCalls[0].args.slice(4)).toEqual(['[Turn finished] proj', 'Session=s-q'])

    // Equal quiet bounds (08:00 - 08:00) treat quiet window as disabled, matching client.
    await postSettings(host.route!, {
      settings: { quietEnabled: true, quietFrom: '08:00', quietTo: '08:00' },
    })
    vi.setSystemTime(new Date(2026, 9, 2, 8, 0, 0))
    host.emit('agent/status', { agent: { session }, status: 'running' })
    host.emit('agent/status', { agent: { session }, status: 'idle' })
    expect(spawnCalls).toHaveLength(2)

    // Daytime quiet window 12:00 - 14:00 suppresses 13:00; browser: false and enabled: false suppress.
    await postSettings(host.route!, {
      settings: { quietEnabled: true, quietFrom: '12:00', quietTo: '14:00' },
    })
    vi.setSystemTime(new Date(2026, 9, 2, 13, 0, 0))
    host.emit('agent/status', { agent: { session }, status: 'running' })
    host.emit('agent/status', { agent: { session }, status: 'idle' })
    expect(spawnCalls).toHaveLength(2)

    await postSettings(host.route!, { settings: { browser: false } })
    host.emit('agent/status', { agent: { session }, status: 'running' })
    host.emit('agent/status', { agent: { session }, status: 'idle' })
    expect(spawnCalls).toHaveLength(2)

    await postSettings(host.route!, { settings: { enabled: false, browser: true } })
    host.emit('agent/status', { agent: { session }, status: 'running' })
    host.emit('agent/status', { agent: { session }, status: 'idle' })
    expect(spawnCalls).toHaveLength(2)
  })

  it('falls back to gdbus D-Bus call when notify-send emits ENOENT', async () => {
    const enoent = Object.assign(new Error('spawn notify-send ENOENT'), { code: 'ENOENT' })
    nextSpawnError = enoent
    const host = await setupHost()
    const session = { id: 's-dbus', header: { cwd: '/tmp/dbus' } }

    host.emit('agent/status', { agent: { session }, status: 'running' })
    host.emit('agent/status', { agent: { session }, status: 'idle' })
    await Promise.resolve()

    expect(spawnCalls.map((c) => c.cmd)).toEqual(['notify-send', 'gdbus'])
    expect(spawnCalls[1].args).toContain('org.freedesktop.Notifications.Notify')
    expect(spawnCalls[1].args).toContain('Turn finished')
    expect(spawnCalls[1].args).toContain('dbus')
  })

  it('pushes client setSetting updates to /api/task-notify/settings and suppresses browser Notification on Linux desktop', () => {
    const fetchMock = vi.fn(async () => new Response('ok', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    setSetting('toastSeconds', 9)
    expect(getSettings().toastSeconds).toBe(9)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/api/task-notify/settings')
    expect(init.method).toBe('POST')
    expect(JSON.parse(String(init.body)).settings.toastSeconds).toBe(9)

    const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/' })
    const created: Array<{ title: string; body: string }> = []
    class MockNotification {
      static permission = 'granted'
      constructor(title: string, opts?: { body?: string }) {
        created.push({ title, body: opts?.body ?? '' })
      }
    }

    vi.stubGlobal('window', dom.window)
    vi.stubGlobal('document', dom.window.document)
    vi.stubGlobal('navigator', {
      platform: 'Linux x86_64',
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36',
    })
    vi.stubGlobal('Notification', MockNotification)

    const t = ((key: keyof typeof en) => en[key]) as never
    notifyEvent({ kind: 'turn', sessionId: 's-1', title: 'Task A' }, { browser: true, sound: 'off' }, t)

    // In-page toast still renders, while OS browser Notification is suppressed on Linux desktop.
    expect(dom.window.document.querySelector('[data-task-notify-toasts]')?.children.length).toBe(1)
    expect(created).toHaveLength(0)
  })

  it('applies host-side minDurationSeconds, cwd rules, quiet bypass on urgent, and {cwd}/{duration} templates', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 9, 2, 23, 30, 0))
    const host = await setupHost()

    await postSettings(host.route!, {
      lang: 'zh',
      settings: {
        quietEnabled: true,
        quietFrom: '22:00',
        quietTo: '08:00',
        minDurationSeconds: 30,
        templateTitle: '[{cwd}] {kind}',
        templateBody: '{title} ({duration})',
        rules: [
          { id: 'urgent-prod', name: 'Prod Urgent', enabled: true, kinds: ['failure'], cwdPattern: '*/prod/*', action: 'urgent' },
          { id: 'toast-only-turn', name: 'Toast only logs', enabled: true, kinds: ['turn'], keywordPattern: 'quiet-os', action: 'toast-only' },
        ],
      },
    })

    // 1. Urgent prod failure bypasses quiet hours and expands {cwd}.
    const prodSession = { id: 's-prod', header: { cwd: '/srv/prod/payments' } }
    host.titles.set(prodSession, { title: 'Billing worker' })
    host.emit('agent/error', { agent: { session: prodSession }, error: new Error('timeout') })
    expect(spawnCalls).toHaveLength(1)
    expect(spawnCalls[0].args.slice(-2)).toEqual(['[payments] 任务失败', 'Billing worker ()'])

    // Turn off quiet hours (client always pushes complete settings snapshot).
    await postSettings(host.route!, {
      lang: 'zh',
      settings: {
        quietEnabled: false,
        minDurationSeconds: 30,
        templateTitle: '[{cwd}] {kind}',
        templateBody: '{title} ({duration})',
        rules: [
          { id: 'urgent-prod', name: 'Prod Urgent', enabled: true, kinds: ['failure'], cwdPattern: '*/prod/*', action: 'urgent' },
          { id: 'toast-only-turn', name: 'Toast only logs', enabled: true, kinds: ['turn'], keywordPattern: 'quiet-os', action: 'toast-only' },
        ],
      },
    })

    // 2. Short 5s turn is suppressed by minDurationSeconds: 30.
    const devSession = { id: 's-dev', header: { cwd: '/tmp/dev-app' } }
    host.titles.set(devSession, { title: 'Quick chat' })
    host.emit('agent/status', { agent: { session: devSession }, status: 'running' })
    vi.advanceTimersByTime(5_000)
    host.emit('agent/status', { agent: { session: devSession }, status: 'idle' })
    expect(spawnCalls).toHaveLength(1)

    // 3. Long 45s turn passes threshold and expands {cwd} and {duration}.
    host.titles.set(devSession, { title: 'Deep refactor' })
    host.emit('agent/status', { agent: { session: devSession }, status: 'running' })
    vi.advanceTimersByTime(45_000)
    host.emit('agent/status', { agent: { session: devSession }, status: 'idle' })
    expect(spawnCalls).toHaveLength(2)
    expect(spawnCalls[1].args.slice(-2)).toEqual(['[dev-app] 任务已完成', 'Deep refactor (45s)'])

    // 4. Matched toast-only rule suppresses Host OS dispatch.
    host.titles.set(devSession, { title: 'Run quiet-os task' })
    host.emit('agent/status', { agent: { session: devSession }, status: 'running' })
    vi.advanceTimersByTime(45_000)
    host.emit('agent/status', { agent: { session: devSession }, status: 'idle' })
    expect(spawnCalls).toHaveLength(2)
  })

  it('batches dense bursts when coalesceWindowSeconds > 0, records inbox during quiet hours, and serves inbox ack/clear routes', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 9, 2, 12, 0, 0))
    const host = await setupHost()

    // Enable 5-second burst coalescing.
    await postSettings(host.route!, {
      lang: 'zh',
      settings: {
        coalesceWindowSeconds: 5,
        quietEnabled: false,
      },
    })

    const s1 = { id: 'b-1', header: { cwd: '/tmp/a' } }
    const s2 = { id: 'b-2', header: { cwd: '/tmp/b' } }
    host.titles.set(s1, { title: 'Task One' })
    host.titles.set(s2, { title: 'Task Two' })

    host.emit('agent/status', { agent: { session: s1 }, status: 'running' })
    host.emit('agent/status', { agent: { session: s1 }, status: 'idle' })
    host.emit('agent/status', { agent: { session: s2 }, status: 'running' })
    host.emit('agent/status', { agent: { session: s2 }, status: 'idle' })

    // Still inside 5s coalescing window -> no spawn yet.
    expect(spawnCalls).toHaveLength(0)

    // Advance 5s -> collapsed into ONE summarized native notification.
    vi.advanceTimersByTime(5_000)
    expect(spawnCalls).toHaveLength(1)
    expect(spawnCalls[0].args.slice(-2)).toEqual([
      '收到 2 条任务提醒（2 完成）',
      'Task One · Task Two',
    ])

    // Verify GET /api/task-notify/inbox contains both recorded entries + digest.
    const inboxRoute = host.routes.get('/api/task-notify/inbox')!
    const ackRoute = host.routes.get('/api/task-notify/inbox/ack')!
    const clearRoute = host.routes.get('/api/task-notify/inbox/clear')!

    const inboxData = await (await inboxRoute.fetch(new Request('http://localhost/api/task-notify/inbox'))).json() as {
      ok: boolean
      entries: Array<{ id: string; sessionId: string; status: string }>
      digest: { totalUnread: number; sessionsAffected: number }
    }
    expect(inboxData.ok).toBe(true)
    expect(inboxData.entries).toHaveLength(2)
    expect(inboxData.digest.totalUnread).toBe(2)

    // Quiet hours suppress OS spawn while still capturing into inbox.
    await postSettings(host.route!, {
      lang: 'zh',
      settings: { quietEnabled: true, quietFrom: '00:00', quietTo: '23:59', coalesceWindowSeconds: 5 },
    })
    host.emit('agent/status', { agent: { session: s1 }, status: 'running' })
    host.emit('agent/status', { agent: { session: s1 }, status: 'idle' })
    vi.advanceTimersByTime(5_000)
    expect(spawnCalls).toHaveLength(1)

    // Ack by sessionId reduces unread count; clear empties inbox.
    const ackRes = await (await ackRoute.fetch(new Request('http://localhost/api/task-notify/inbox/ack', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 'b-1' }),
    }))).json() as { digest: { totalUnread: number } }
    expect(ackRes.digest.totalUnread).toBe(1)

    const clearRes = await (await clearRoute.fetch(new Request('http://localhost/api/task-notify/inbox/clear', {
      method: 'POST',
    }))).json() as { entries: unknown[] }
    expect(clearRes.entries).toHaveLength(0)
  })

  it('observes Host session/event tool error streaks, compaction bursts, and stall timeouts without killing tasks', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 9, 2, 14, 0, 0))
    const host = await setupHost()

    await postSettings(host.route!, {
      lang: 'zh',
      settings: {
        anomaly: true,
        stallMinutes: 2,
        toolErrorStreak: 2,
        compactionBurst: 2,
      },
    })

    const session = { id: 's-watch', header: { cwd: '/tmp/repo' } }
    host.titles.set(session, { title: 'Long refactor' })
    host.emit('agent/status', { agent: { session }, status: 'running' })

    // 1. Consecutive tool/result errors trigger tool-loop anomaly.
    host.emit('session/event', session, {
      type: 'tool/result',
      data: { error: { name: 'run_command', code: 'EXIT_1', reason: 'build failed' } },
    })
    host.emit('session/event', session, {
      type: 'tool/result',
      data: { message: { isError: true, toolName: 'run_command' } },
    })
    expect(spawnCalls).toHaveLength(1)
    expect(spawnCalls[0].args.slice(-2)).toEqual([
      '运行异常预警',
      expect.stringContaining('工具连续报错'),
    ])

    // 2. Compaction burst triggers compaction-loop anomaly.
    host.emit('session/event', session, { type: 'compaction/start', data: {} })
    host.emit('session/event', session, { type: 'compaction/start', data: {} })
    expect(spawnCalls).toHaveLength(2)
    expect(spawnCalls[1].args.slice(-1)[0]).toContain('上下文频繁压缩')

    // 3. Advancing past stallMinutes without new events triggers stall warning.
    vi.advanceTimersByTime(120_000)
    expect(spawnCalls).toHaveLength(3)
    expect(spawnCalls[2].args.slice(-1)[0]).toContain('长时间无响应')

    // Disabling anomaly suppresses further anomaly alerts.
    await postSettings(host.route!, { settings: { anomaly: false } })
    host.emit('session/event', session, {
      type: 'tool/result',
      data: { message: { isError: false, toolName: 'run_command' } },
    })
    host.emit('session/event', session, {
      type: 'tool/result',
      data: { error: { name: 'run_command', code: 'ERR' } },
    })
    host.emit('session/event', session, {
      type: 'tool/result',
      data: { error: { name: 'run_command', code: 'ERR' } },
    })
    expect(spawnCalls).toHaveLength(3)
  })

  it('escalates unattended failures and mirrored reviews over Host OS and HMAC webhook until acked', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 9, 2, 16, 0, 0))
    const deliveredWebhooks: Array<{ url: string; headers: Record<string, string>; body: string }> = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL, init?: RequestInit) => {
        deliveredWebhooks.push({
          url: String(url),
          headers: (init?.headers ?? {}) as Record<string, string>,
          body: String(init?.body ?? ''),
        })
        return new Response('ok', { status: 200 })
      }),
    )

    const host = await setupHost()
    const webhookRoute = host.routes.get('/api/task-notify/webhook')!
    const webhookTestRoute = host.routes.get('/api/task-notify/webhook/test')!
    const escalationEventRoute = host.routes.get('/api/task-notify/escalation/event')!
    const ackRoute = host.routes.get('/api/task-notify/inbox/ack')!

    expect(webhookRoute.methods).toEqual(['GET', 'POST'])

    // Reject invalid remote HTTP webhook config and keep 400 on test when unconfigured.
    const badCfg = await webhookRoute.fetch(new Request('http://localhost/api/task-notify/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'http://example.com/hook' }),
    }))
    expect(badCfg.status).toBe(400)
    const testUnconf = await webhookTestRoute.fetch(new Request('http://localhost/api/task-notify/webhook/test', {
      method: 'POST',
    }))
    expect(testUnconf.status).toBe(400)

    // Save valid loopback HTTPS/http webhook + HMAC secret, then verify GET masks secret.
    const saveRes = await webhookRoute.fetch(new Request('http://localhost/api/task-notify/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        url: 'http://127.0.0.1:9876/hooks/abcd9999',
        secret: 'host-secret-xyz',
        format: 'slack',
      }),
    }))
    expect(saveRes.status).toBe(200)
    const getRes = await webhookRoute.fetch(new Request('http://localhost/api/task-notify/webhook', {
      method: 'GET',
    }))
    const getBody = await getRes.json() as {
      ok: boolean
      summary: { configured: boolean; maskedUrl: string; hasSecret: boolean; format: string }
    }
    expect(getBody.summary).toMatchObject({
      configured: true,
      maskedUrl: 'http://127.0.0.1:9876/****9999',
      hasSecret: true,
      format: 'slack',
    })
    expect(JSON.stringify(getBody)).not.toContain('host-secret-xyz')

    // Webhook test delivers immediately with HMAC header.
    const testRes = await webhookTestRoute.fetch(new Request('http://localhost/api/task-notify/webhook/test', {
      method: 'POST',
    }))
    expect(testRes.status).toBe(200)
    expect(deliveredWebhooks).toHaveLength(1)
    expect(deliveredWebhooks[0]!.headers['x-dsh-task-notify-signature']).toMatch(/^sha256=[0-9a-f]{64}$/)

    // Enable escalation: delay 1 min, repeat 1 min, maxAttempts 2.
    await postSettings(host.route!, {
      lang: 'zh',
      settings: {
        escalationEnabled: true,
        escalationDelayMinutes: 1,
        escalationRepeatMinutes: 1,
        escalationMaxAttempts: 2,
        escalationScope: 'important',
        escalationRepeatLocalOs: true,
      },
    })

    // Mirror an unattended client review event.
    const mirrorRes = await escalationEventRoute.fetch(new Request('http://localhost/api/task-notify/escalation/event', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        kind: 'review',
        sessionId: 'sess-review-1',
        title: '需要你的审核',
        body: 'Deploy plan approval',
        priority: 'high',
      }),
    }))
    expect(mirrorRes.status).toBe(200)

    // Advance 60s -> tier 1 triggers both Host OS repeat and webhook POST.
    await vi.advanceTimersByTimeAsync(60_000)
    expect(spawnCalls).toHaveLength(1)
    expect(spawnCalls[0].args.slice(-2)[0]).toBe('[1/2] 需要你的审核')
    expect(deliveredWebhooks).toHaveLength(2)

    // Ack before tier 2 -> prevents tier 2 from ever firing.
    await ackRoute.fetch(new Request('http://localhost/api/task-notify/inbox/ack', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 'sess-review-1' }),
    }))
    await vi.advanceTimersByTimeAsync(120_000)
    expect(spawnCalls).toHaveLength(1)
    expect(deliveredWebhooks).toHaveLength(2)
  })
})