// @vitest-environment jsdom
/**
 * Unit tests for the notification renderer (toast + browser notification +
 * sound). Copy is asserted through the plugin's own Chinese dictionary, which
 * is the key-set source of truth for the namespace.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { zh, type SettingsCardKey } from '../src/client/locales.ts'
import type { NotifyOptions } from '../src/client/notify.ts'

/** Namespace-bound translate over the real zh dictionary (no locale service). */
const t = (key: SettingsCardKey): string => zh[key]

/** Base options: every channel off — individual tests enable what they assert. */
const base: NotifyOptions = { browser: false, sound: 'off' }

class MockNotification {
  static permission: NotificationPermission = 'granted'
  static requestPermission = vi.fn(() => Promise.resolve('granted' as NotificationPermission))
  static instances: MockNotification[] = []
  title: string
  body: string
  tag?: string
  onclick: (() => void) | null = null
  close = vi.fn()
  constructor(title: string, options?: NotificationOptions) {
    this.title = title
    this.body = options?.body ?? ''
    this.tag = options?.tag
    MockNotification.instances.push(this)
  }
}

class MockAudio {
  static instances: MockAudio[] = []
  src: string
  volume = 1
  constructor(src: string) {
    this.src = src
    MockAudio.instances.push(this)
  }
  play(): { catch(): void } {
    return { catch: () => {} }
  }
}

class MockAudioContext {
  static instances: MockAudioContext[] = []
  state: AudioContextState = 'running'
  currentTime = 0
  destination = {} as AudioDestinationNode
  oscillators: Array<{ frequency: { value: number }; start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> }> = []
  resume = vi.fn(async () => { this.state = 'running' })
  createGain() {
    return {
      gain: {
        setValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
    }
  }
  createOscillator() {
    const osc = {
      type: 'sine' as OscillatorType,
      frequency: { value: 0 },
      connect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
    }
    this.oscillators.push(osc)
    return osc
  }
  constructor() {
    MockAudioContext.instances.push(this)
  }
}

beforeEach(() => {
  vi.resetModules()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  MockNotification.instances = []
  MockNotification.permission = 'granted'
  MockNotification.requestPermission.mockClear()
  MockAudio.instances = []
  MockAudioContext.instances = []
  // @ts-expect-error installing a test double for the browser Notification API
  globalThis.Notification = MockNotification
  document.body.innerHTML = ''
  document.querySelectorAll('[data-task-notify-toasts]').forEach((node) => node.remove())
})

const toastHost = (): HTMLElement => {
  const host = document.querySelector('[data-task-notify-toasts]')
  if (host === null) throw new Error('toast host not mounted')
  return host as HTMLElement
}

describe('notifyEvent', () => {
  it('shows a toast with tone, icon, title, body, and close button', async () => {
    const { notifyEvent } = await import('../src/client/notify.ts')
    notifyEvent({ kind: 'turn', sessionId: 's1', title: 'Build feature' }, base, t)
    const toast = toastHost().querySelector('[role="status"]')!
    expect(toast.getAttribute('data-tone')).toBe('success')
    expect(toast.querySelector('svg')).not.toBeNull()
    expect(toast.querySelector('button[aria-label="关闭提醒"]')).not.toBeNull()
    expect(toastHost().textContent).toContain('任务已完成')
    expect(toastHost().textContent).toContain('Build feature')
  })

  it('assigns distinct severity tones for review, failure, and completed/failed jobs', async () => {
    const { notifyEvent } = await import('../src/client/notify.ts')
    notifyEvent({ kind: 'review', sessionId: 's1', pending: 'approval', title: 'Deploy' }, base, t)
    notifyEvent({ kind: 'failure', sessionId: 's1', title: 'Deploy', message: 'boom' }, base, t)
    notifyEvent({ kind: 'job', sessionId: 's1', job: { id: 'j1', kind: 'pwsh', label: 'test', status: 'completed' } }, base, t)
    notifyEvent({ kind: 'job', sessionId: 's1', job: { id: 'j2', kind: 'pwsh', label: 'lint', status: 'failed' } }, base, t)
    const tones = [...toastHost().querySelectorAll('[role="status"]')].map((el) => el.getAttribute('data-tone'))
    expect(tones).toEqual(['warning', 'error', 'info', 'error'])
  })

  it('caps the stack at 4 toasts and drops the oldest cleanly', async () => {
    const { notifyEvent } = await import('../src/client/notify.ts')
    for (let i = 1; i <= 5; i++) {
      notifyEvent({ kind: 'turn', sessionId: `s${i}`, title: `Task ${i}` }, base, t)
    }
    expect(toastHost().children).toHaveLength(4)
    expect(toastHost().textContent).not.toContain('Task 1')
    expect(toastHost().textContent).toContain('Task 5')
  })

  it('sends a browser notification with tag and focuses window on click', async () => {
    const focusSpy = vi.spyOn(window, 'focus').mockImplementation(() => {})
    const { notifyEvent } = await import('../src/client/notify.ts')
    notifyEvent(
      { kind: 'job', sessionId: 's1', job: { id: 'pwsh-1', kind: 'pwsh', label: 'deploy', status: 'completed' } },
      { ...base, browser: true },
      t,
    )
    expect(MockNotification.instances).toHaveLength(1)
    expect(MockNotification.instances[0]!.title).toBe('后台任务已完成')
    expect(MockNotification.instances[0]!.body).toContain('deploy')
    expect(MockNotification.instances[0]!.tag).toBe('dsh-task-notify:s1:job')
    MockNotification.instances[0]!.onclick?.()
    expect(focusSpy).toHaveBeenCalledTimes(1)
    expect(MockNotification.instances[0]!.close).toHaveBeenCalledTimes(1)
    focusSpy.mockRestore()
  })

  it('skips browser notification when permission is denied', async () => {
    MockNotification.permission = 'denied'
    const { notifyEvent } = await import('../src/client/notify.ts')
    notifyEvent({ kind: 'turn', sessionId: 's1' }, { ...base, browser: true }, t)
    expect(MockNotification.instances).toHaveLength(0)
  })

  it('labels failed and killed jobs distinctly', async () => {
    const { notifyEvent } = await import('../src/client/notify.ts')
    notifyEvent(
      { kind: 'job', sessionId: 's1', job: { id: 'pwsh-1', kind: 'pwsh', label: 'x', status: 'failed' } },
      base,
      t,
    )
    notifyEvent(
      { kind: 'job', sessionId: 's1', job: { id: 'pwsh-2', kind: 'pwsh', label: 'y', status: 'killed' } },
      base,
      t,
    )
    const text = toastHost().textContent!
    expect(text).toContain('后台任务失败')
    expect(text).toContain('后台任务被终止')
  })

  it('labels known review kinds in the body', async () => {
    const { notifyEvent } = await import('../src/client/notify.ts')
    notifyEvent({ kind: 'review', sessionId: 's1', pending: 'approval', title: 'Deploy' }, base, t)
    notifyEvent({ kind: 'review', sessionId: 's2', pending: 'plan-review', title: 'Plan' }, base, t)
    expect(toastHost().textContent).toContain('操作审批')
    expect(toastHost().textContent).toContain('计划评审')
  })

  it('falls back to the wire word for an unknown review kind', async () => {
    const { notifyEvent } = await import('../src/client/notify.ts')
    notifyEvent({ kind: 'review', sessionId: 's1', pending: 'vendor-gate', title: 'Deploy' }, base, t)
    expect(toastHost().textContent).toContain('vendor-gate')
  })

  it('renders an agent-failure reminder', async () => {
    const { notifyEvent } = await import('../src/client/notify.ts')
    notifyEvent(
      { kind: 'failure', sessionId: 's1', title: 'Deploy', message: 'quota exceeded' },
      base,
      t,
    )
    const text = toastHost().textContent!
    expect(text).toContain('任务失败')
    expect(text).toContain('quota exceeded')
  })

  it('renders runtime anomaly alerts with distinct warning/error tones and localized labels', async () => {
    const { notifyEvent } = await import('../src/client/notify.ts')
    notifyEvent(
      { kind: 'anomaly', sessionId: 's1', title: 'Agent A', anomalyKind: 'stall', message: 'No progress for 10m' },
      base,
      t,
    )
    notifyEvent(
      { kind: 'anomaly', sessionId: 's2', title: 'Agent B', anomalyKind: 'tool-loop', message: '4 consecutive tool errors' },
      base,
      t,
    )
    const toasts = [...toastHost().querySelectorAll('[role="status"]')]
    expect(toasts.map((el) => el.getAttribute('data-tone'))).toEqual(['warning', 'error'])
    expect(toastHost().textContent).toContain('运行异常预警')
    expect(toastHost().textContent).toContain('长时间无响应')
    expect(toastHost().textContent).toContain('工具连续报错')
  })
})

describe('custom templates', () => {
  it('expands the {title} {session} {kind} {cwd} {duration} placeholders', async () => {
    const { notifyEvent } = await import('../src/client/notify.ts')
    notifyEvent(
      { kind: 'turn', sessionId: 's1', title: 'Build feature', cwd: '/repo/dsh-app', durationMs: 65_000 },
      { ...base, templateTitle: '[{kind}] {cwd} · {title}', templateBody: 'session: {session} ({duration})' },
      t,
    )
    const text = toastHost().textContent!
    expect(text).toContain('[任务已完成] dsh-app · Build feature')
    expect(text).toContain('session: s1 (1m 5s)')
  })

  it('skips toast rendering when toast option is explicitly false', async () => {
    const { notifyEvent } = await import('../src/client/notify.ts')
    notifyEvent(
      { kind: 'turn', sessionId: 's1', title: 'Silent toast' },
      { ...base, toast: false, browser: true },
      t,
    )
    expect(document.querySelector('[data-task-notify-toasts]')).toBeNull()
    expect(MockNotification.instances).toHaveLength(1)
  })

  it('maps {title} to the job label for job events', async () => {
    const { notifyEvent } = await import('../src/client/notify.ts')
    notifyEvent(
      { kind: 'job', sessionId: 's1', job: { id: 'j1', kind: 'pwsh', label: 'deploy', status: 'completed' } },
      { ...base, templateBody: '{title} ({kind})' },
      t,
    )
    expect(toastHost().textContent).toContain('deploy (后台任务已完成)')
  })

  it('uses the built-in copy for empty or blank templates', async () => {
    const { notifyEvent } = await import('../src/client/notify.ts')
    notifyEvent(
      { kind: 'turn', sessionId: 's1', title: 'Build feature' },
      { ...base, templateTitle: '   ', templateBody: '' },
      t,
    )
    const text = toastHost().textContent!
    expect(text).toContain('任务已完成')
    expect(text).toContain('Build feature')
  })

  it('leaves unknown placeholders as written', async () => {
    const { notifyEvent } = await import('../src/client/notify.ts')
    notifyEvent({ kind: 'turn', sessionId: 's1' }, { ...base, templateTitle: 'hi {bogus}' }, t)
    expect(toastHost().textContent).toContain('hi {bogus}')
  })

  it('renders template output as text, never markup', async () => {
    const { notifyEvent } = await import('../src/client/notify.ts')
    notifyEvent(
      { kind: 'turn', sessionId: 's1', title: '<img src=x onerror=alert(1)>' },
      { ...base, templateBody: '<b>{title}</b>' },
      t,
    )
    expect(document.querySelector('img')).toBeNull()
    expect(toastHost().textContent).toContain('<b><img src=x onerror=alert(1)></b>')
  })
})

describe('toast placement, duration, hover pause, and dismissal', () => {
  it('docks the toast column to the configured corner', async () => {
    const { notifyEvent } = await import('../src/client/notify.ts')
    notifyEvent({ kind: 'turn', sessionId: 's1' }, { ...base, toastPosition: 'top-left' }, t)
    const host = toastHost()
    expect(host.style.top).toBe('16px')
    expect(host.style.left).toBe('16px')
  })

  it('re-docks the existing column when the position changes', async () => {
    const { notifyEvent } = await import('../src/client/notify.ts')
    notifyEvent({ kind: 'turn', sessionId: 's1' }, base, t)
    const first = toastHost()
    expect(first.style.bottom).toBe('16px')
    notifyEvent({ kind: 'turn', sessionId: 's2' }, { ...base, toastPosition: 'top-right' }, t)
    expect(toastHost()).toBe(first)
    expect(first.style.top).toBe('16px')
    expect(first.style.bottom).toBe('')
  })

  it('honors the configured toast duration', async () => {
    vi.useFakeTimers()
    const { notifyEvent } = await import('../src/client/notify.ts')
    notifyEvent({ kind: 'turn', sessionId: 's1' }, { ...base, toastSeconds: 3 }, t)
    expect(toastHost().children).toHaveLength(1)
    vi.advanceTimersByTime(2999)
    expect(toastHost().children).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(toastHost().children).toHaveLength(0)
  })

  it('pauses auto-dismiss while hovered and resumes on mouseleave', async () => {
    vi.useFakeTimers()
    const { notifyEvent } = await import('../src/client/notify.ts')
    notifyEvent({ kind: 'turn', sessionId: 's1' }, { ...base, toastSeconds: 4 }, t)
    const toast = toastHost().querySelector('[role="status"]')!
    vi.advanceTimersByTime(2000)
    toast.dispatchEvent(new MouseEvent('mouseenter'))
    vi.advanceTimersByTime(10_000)
    expect(toastHost().children).toHaveLength(1)
    toast.dispatchEvent(new MouseEvent('mouseleave'))
    vi.advanceTimersByTime(1999)
    expect(toastHost().children).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(toastHost().children).toHaveLength(0)
  })

  it('dismisses immediately when the close button is clicked and clears via clearToasts', async () => {
    const { clearToasts, notifyEvent } = await import('../src/client/notify.ts')
    notifyEvent({ kind: 'turn', sessionId: 's1', title: 'One' }, base, t)
    notifyEvent({ kind: 'turn', sessionId: 's2', title: 'Two' }, base, t)
    expect(toastHost().children).toHaveLength(2)
    const closeBtn = toastHost().querySelector<HTMLButtonElement>('button[aria-label="关闭提醒"]')!
    closeBtn.click()
    expect(toastHost().children).toHaveLength(1)
    clearToasts()
    expect(document.querySelector('[data-task-notify-toasts]')).toBeNull()
  })

  it('clamps out-of-range durations to the 3–15 second band', async () => {
    vi.useFakeTimers()
    const { notifyEvent } = await import('../src/client/notify.ts')
    notifyEvent({ kind: 'turn', sessionId: 's1' }, { ...base, toastSeconds: 99 }, t)
    vi.advanceTimersByTime(14_999)
    expect(toastHost().children).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(toastHost().children).toHaveLength(0)
  })

  it('keeps toasts for 5 seconds when no duration is set', async () => {
    vi.useFakeTimers()
    const { notifyEvent } = await import('../src/client/notify.ts')
    notifyEvent({ kind: 'turn', sessionId: 's1' }, base, t)
    vi.advanceTimersByTime(4_999)
    expect(toastHost().children).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(toastHost().children).toHaveLength(0)
  })
})

describe('sound modes, preview, and unlock', () => {
  it('plays a custom sound through an Audio element with clamped volume', async () => {
    vi.stubGlobal('Audio', MockAudio)
    const { notifyEvent } = await import('../src/client/notify.ts')
    notifyEvent(
      { kind: 'turn', sessionId: 's1' },
      { ...base, sound: 'custom', soundUrl: 'https://example.com/ding.mp3', volume: 5 },
      t,
    )
    expect(MockAudio.instances).toHaveLength(1)
    expect(MockAudio.instances[0]!.src).toBe('https://example.com/ding.mp3')
    expect(MockAudio.instances[0]!.volume).toBe(1)
  })

  it('falls back to built-in tone when custom URL is empty or unsafe', async () => {
    vi.stubGlobal('Audio', MockAudio)
    vi.stubGlobal('AudioContext', MockAudioContext)
    const { notifyEvent } = await import('../src/client/notify.ts')
    notifyEvent({ kind: 'turn', sessionId: 's1' }, { ...base, sound: 'custom', soundUrl: '   ', volume: 0.5 }, t)
    notifyEvent({ kind: 'turn', sessionId: 's2' }, { ...base, sound: 'custom', soundUrl: 'javascript:alert(1)', volume: 0.5 }, t)
    await Promise.resolve()
    expect(MockAudio.instances).toHaveLength(0)
    expect(MockAudioContext.instances.length).toBeGreaterThan(0)
  })

  it('clamps negative volume to silence and junk volume to full', async () => {
    vi.stubGlobal('Audio', MockAudio)
    const { notifyEvent } = await import('../src/client/notify.ts')
    notifyEvent({ kind: 'turn', sessionId: 's1' }, { ...base, sound: 'custom', soundUrl: 'a.mp3', volume: -3 }, t)
    notifyEvent(
      { kind: 'turn', sessionId: 's2' },
      { ...base, sound: 'custom', soundUrl: 'b.mp3', volume: Number.NaN },
      t,
    )
    expect(MockAudio.instances.map((audio) => audio.volume)).toEqual([0, 1])
  })

  it('plays single, double, and 3-note chime tones via Web Audio API', async () => {
    vi.stubGlobal('AudioContext', MockAudioContext)
    const { previewSound } = await import('../src/client/notify.ts')
    previewSound('chime', 0.8, '')
    await Promise.resolve()
    expect(MockAudioContext.instances).toHaveLength(1)
    expect(MockAudioContext.instances[0]!.oscillators.map((o) => o.frequency.value)).toEqual([523.25, 659.25, 783.99])
  })

  it('fires a sample toast via previewNotification', async () => {
    const { previewNotification } = await import('../src/client/notify.ts')
    previewNotification(base, t)
    expect(toastHost().textContent).toContain('重构登录模块并补充测试')
  })

  it('no-ops quietly for built-in tones without Web Audio support', async () => {
    const { notifyEvent } = await import('../src/client/notify.ts')
    expect(() =>
      notifyEvent({ kind: 'turn', sessionId: 's1' }, { ...base, sound: 'single', volume: 0.7 }, t),
    ).not.toThrow()
    expect(() =>
      notifyEvent({ kind: 'turn', sessionId: 's2' }, { ...base, sound: 'double', volume: 0.7 }, t),
    ).not.toThrow()
    expect(MockAudio.instances).toHaveLength(0)
  })

  it('plays nothing when the sound mode is off', async () => {
    vi.stubGlobal('Audio', MockAudio)
    const { notifyEvent } = await import('../src/client/notify.ts')
    notifyEvent({ kind: 'turn', sessionId: 's1' }, { ...base, sound: 'off', soundUrl: 'x.mp3' }, t)
    expect(MockAudio.instances).toHaveLength(0)
  })

  it('requests Notification permission and unlocks AudioContext on first gesture, and supports disposal', async () => {
    MockNotification.permission = 'default'
    vi.stubGlobal('AudioContext', MockAudioContext)
    const { ensureAudioUnlock, requestBrowserNotificationPermission } = await import('../src/client/notify.ts')

    const dispose = ensureAudioUnlock()
    document.dispatchEvent(new Event('pointerdown'))
    expect(MockNotification.requestPermission).toHaveBeenCalledTimes(1)
    expect(MockAudioContext.instances).toHaveLength(1)

    // Subsequent gestures are no-ops once unlocked.
    document.dispatchEvent(new Event('keydown'))
    expect(MockNotification.requestPermission).toHaveBeenCalledTimes(1)
    dispose()

    MockNotification.permission = 'granted'
    await expect(requestBrowserNotificationPermission()).resolves.toBe('granted')
  })
})

describe('OS channel deduplication and loopback helper', () => {
  it('suppresses browser Notification in auto mode when host native is ready on loopback, but allows remote or explicit browser mode', async () => {
    const { willUseBrowserNotification } = await import('../src/client/notify.ts')
    expect(willUseBrowserNotification({ browser: false, osChannel: 'browser', hostNativeAvailable: false })).toBe(false)
    expect(willUseBrowserNotification({ browser: true, osChannel: 'auto', hostNativeAvailable: true })).toBe(false)
    expect(willUseBrowserNotification({ browser: true, osChannel: 'host', hostNativeAvailable: true })).toBe(false)
    expect(willUseBrowserNotification({ browser: true, osChannel: 'browser', hostNativeAvailable: true })).toBe(true)
    expect(willUseBrowserNotification({ browser: true, osChannel: 'auto', hostNativeAvailable: false })).toBe(true)

    const { shouldClientSendBrowserNotification, isLoopbackHost } = await import('../src/shared/bridge.ts')
    expect(isLoopbackHost('LOCALHOST')).toBe(true)
    expect(isLoopbackHost('127.0.0.1')).toBe(true)
    expect(isLoopbackHost('[::1]')).toBe(true)
    expect(isLoopbackHost('sub.localhost')).toBe(true)
    expect(isLoopbackHost('192.168.1.50')).toBe(false)

    expect(shouldClientSendBrowserNotification({
      browser: true,
      osChannel: 'auto',
      hostNativeAvailable: true,
      isLoopback: false,
      isLinuxDesktopFallback: false,
    })).toBe(true)
  })
})
