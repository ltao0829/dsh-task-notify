// @vitest-environment jsdom
/**
 * Render tests for the task-notify settings page. Mounts the component via
 * react-dom createRoot and drives native controls and action buttons through
 * DOM events, verifying persistence, live previews, and DSH catalog chips.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { zh, type SettingsCardKey } from '../src/client/locales.ts'
import { clearToasts } from '../src/client/notify.ts'
import { probeHostBridge, resetHostBridgeStatusForTest } from '../src/client/host-bridge.ts'
import { recordInboxEntry, resetInboxForTest } from '../src/client/inbox.ts'
import { exportSettingsJson, getSettings, resetSettings, setSetting, type TaskNotifySettings } from '../src/client/settings.ts'
import { TaskNotifySettingsCard, type TaskNotifySettingsCardProps } from '../src/client/TaskNotifySettingsCard.tsx'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const t = (key: SettingsCardKey): string => zh[key]

function memoryStorage(): Storage {
  const map = new Map<string, string>()
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => { map.set(key, String(value)) },
    removeItem: (key) => { map.delete(key) },
    clear: () => { map.clear() },
    key: (index) => [...map.keys()][index] ?? null,
    get length() { return map.size },
  } as unknown as Storage
}

const DEFAULTS: TaskNotifySettings = {
  enabled: true,
  turn: true,
  job: true,
  allSessions: false,
  review: true,
  failure: true,
  anomaly: true,
  ignoreSubagents: true,
  browser: true,
  osChannel: 'auto',
  titleBadge: true,
  focusPolicy: 'always',
  soundMode: 'off',
  soundUrl: '',
  volume: 1,
  toastPosition: 'bottom-right',
  toastSeconds: 5,
  templateTitle: '',
  templateBody: '',
  quietEnabled: false,
  quietFrom: '22:00',
  quietTo: '08:00',
  mutedSessions: [],
  minDurationSeconds: 0,
  coalesceWindowSeconds: 0,
  stallMinutes: 10,
  toolErrorStreak: 4,
  compactionBurst: 3,
  pendingStaleMinutes: 5,
  escalationEnabled: false,
  escalationDelayMinutes: 5,
  escalationRepeatMinutes: 15,
  escalationMaxAttempts: 2,
  escalationScope: 'important',
  escalationRepeatLocalOs: true,
  rules: [],
}

let container: HTMLElement
let root: Root | null = null

async function renderCard(extraProps: Partial<TaskNotifySettingsCardProps> = {}): Promise<HTMLElement> {
  container = document.createElement('div')
  document.body.appendChild(container)
  await act(async () => {
    root = createRoot(container)
    root.render(<TaskNotifySettingsCard {...({ t, ...extraProps } as unknown as TaskNotifySettingsCardProps)} />)
  })
  return container
}

async function change(node: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, value: string): Promise<void> {
  const proto: object = node instanceof HTMLTextAreaElement
    ? HTMLTextAreaElement.prototype
    : node instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : HTMLInputElement.prototype
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(node, value)
    node.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

async function click(node: Element): Promise<void> {
  await act(async () => {
    node.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}

beforeEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  resetHostBridgeStatusForTest()
  resetInboxForTest()
  globalThis.localStorage = memoryStorage()
  for (const key of Object.keys(DEFAULTS) as (keyof TaskNotifySettings)[]) {
    setSetting(key, DEFAULTS[key])
  }
  clearToasts()
  document.body.innerHTML = ''
})

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  clearToasts()
  document.body.innerHTML = ''
})

describe('TaskNotifySettingsCard', () => {
  it('renders the page title, status pills, grouped controls, and customization inputs', async () => {
    const page = await renderCard()
    expect(page.textContent).toContain('任务完成提醒')
    expect(page.querySelector('[data-testid="tn-status-pill"]')?.textContent).toContain('监听中')
    expect(page.querySelectorAll('input[type=checkbox]')).toHaveLength(12)
    expect(page.querySelectorAll('select')).toHaveLength(2)
    expect(page.querySelector('textarea')).not.toBeNull()
    expect(page.textContent).toContain('{title}（任务标题）')
  })

  it('reflects the current store state in the checkboxes', async () => {
    await renderCard()
    expect(container.querySelector<HTMLInputElement>('[data-setting="enabled"]')!.checked).toBe(true)
    expect(container.querySelector<HTMLInputElement>('[data-setting="allSessions"]')!.checked).toBe(false)
    expect(container.querySelector<HTMLInputElement>('[data-setting="ignoreSubagents"]')!.checked).toBe(true)
    expect(container.querySelector<HTMLInputElement>('[data-setting="titleBadge"]')!.checked).toBe(true)
  })

  it('toggles boolean rows through the store and updates the status pill', async () => {
    await renderCard()
    const enabled = container.querySelector<HTMLInputElement>('[data-setting="enabled"]')!
    await click(enabled)
    expect(getSettings().enabled).toBe(false)
    expect(container.querySelector('[data-testid="tn-status-pill"]')?.textContent).toContain('已暂停')
    await click(enabled)
    expect(getSettings().enabled).toBe(true)
    expect(container.querySelector('[data-testid="tn-status-pill"]')?.textContent).toContain('监听中')
  })

  it('switches focus policy via the segmented pill controls', async () => {
    await renderCard()
    const bgBtn = container.querySelector<HTMLButtonElement>('[data-focus-policy="background-session"]')!
    await click(bgBtn)
    expect(getSettings().focusPolicy).toBe('background-session')
    expect(bgBtn.getAttribute('aria-pressed')).toBe('true')
  })

  it('shows the volume slider, preview button, and URL field only for matching sound modes', async () => {
    await renderCard()
    expect(container.querySelector('input[type=url]')).toBeNull()
    expect(container.querySelector('input[type=range]')).toBeNull()
    expect(container.querySelector('[data-action="preview-sound"]')).toBeNull()

    const soundSelect = container.querySelector<HTMLSelectElement>('[data-setting="soundMode"]')!
    await change(soundSelect, 'chime')
    expect(getSettings().soundMode).toBe('chime')
    expect(container.querySelector('input[type=range]')).not.toBeNull()
    expect(container.querySelector('[data-action="preview-sound"]')).not.toBeNull()

    await change(soundSelect, 'custom')
    expect(container.querySelector('input[type=url]')).not.toBeNull()
    await change(container.querySelector<HTMLInputElement>('[data-setting="soundUrl"]')!, 'javascript:alert(1)')
    expect(container.textContent).toContain('当前 URL 协议不受支持')
  })

  it('writes the custom sound URL and clamped volume through the store', async () => {
    await renderCard()
    await change(container.querySelector<HTMLSelectElement>('[data-setting="soundMode"]')!, 'custom')
    await change(container.querySelector<HTMLInputElement>('[data-setting="soundUrl"]')!, 'https://example.com/ding.mp3')
    expect(getSettings().soundUrl).toBe('https://example.com/ding.mp3')
    const volume = container.querySelector<HTMLInputElement>('[data-setting="volume"]')!
    await change(volume, '0.25')
    expect(getSettings().volume).toBe(0.25)
  })

  it('writes the toast position and the configured duration through the store', async () => {
    await renderCard()
    await change(container.querySelector<HTMLSelectElement>('[data-setting="toastPosition"]')!, 'top-right')
    expect(getSettings().toastPosition).toBe('top-right')
    const seconds = container.querySelector<HTMLInputElement>('[data-setting="toastSeconds"]')!
    await change(seconds, '9')
    expect(getSettings().toastSeconds).toBe(9)
    await change(seconds, '99')
    expect(getSettings().toastSeconds).toBe(9)
    await act(async () => {
      seconds.value = '99'
      seconds.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    })
    expect(getSettings().toastSeconds).toBe(15)
  })

  it('renders template fields, placeholder insertion chips for both title and body, and live preview', async () => {
    await renderCard()
    const title = container.querySelector<HTMLInputElement>('[data-setting="templateTitle"]')!
    const body = container.querySelector<HTMLInputElement>('[data-setting="templateBody"]')!
    await act(async () => {
      title.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    })
    await click(container.querySelector('[data-placeholder="{kind}"]')!)
    await change(title, `${getSettings().templateTitle} {title}`)
    await act(async () => {
      body.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    })
    await change(body, 'session ')
    await click(container.querySelector('[data-placeholder="{session}"]')!)
    expect(getSettings().templateTitle).toBe('{kind} {title}')
    expect(getSettings().templateBody).toBe('session {session}')
    const preview = container.querySelector('[data-testid="tn-template-preview"]')!
    expect(preview.textContent).toContain('任务已完成 重构登录模块并补充测试')
    expect(preview.textContent).toContain('session sess-demo')
  })

  it('requests notification permission via the pill button and previews sound', async () => {
    const req = vi.fn(async () => 'granted' as NotificationPermission)
    vi.stubGlobal('Notification', { permission: 'default', requestPermission: req })
    await renderCard()
    expect(container.querySelector('[data-testid="tn-perm-pill"]')?.textContent).toContain('待授权')
    await click(container.querySelector('[data-action="request-permission"]')!)
    expect(req).toHaveBeenCalledTimes(1)
    expect(container.querySelector('[data-testid="tn-perm-pill"]')?.textContent).toContain('已授权')

    await change(container.querySelector<HTMLSelectElement>('[data-setting="soundMode"]')!, 'double')
    await click(container.querySelector('[data-action="preview-sound"]')!)
  })

  it('fires a test toast when clicking the Test reminder button', async () => {
    await renderCard()
    await click(container.querySelector('[data-action="test-notify"]')!)
    expect(document.querySelector('[data-task-notify-toasts]')?.textContent).toContain('重构登录模块并补充测试')
  })

  it('reveals the quiet-time fields when enabled and writes them through the store', async () => {
    await renderCard()
    expect(container.querySelectorAll('input[type=time]')).toHaveLength(0)
    const quiet = container.querySelector<HTMLInputElement>('[data-setting="quietEnabled"]')!
    await click(quiet)
    expect(getSettings().quietEnabled).toBe(true)
    const times = container.querySelectorAll<HTMLInputElement>('input[type=time]')
    expect(times).toHaveLength(2)
    expect(times[0]!.value).toBe('22:00')
    await change(times[1]!, '07:00')
    expect(getSettings().quietTo).toBe('07:00')
  })

  it('renders DSH live session chips when useSessions is provided and toggles mute', async () => {
    const useSessions = ((sel: (list: unknown) => unknown) => sel({
      ids: ['s1', 's2', 'sub1'],
      byId: {
        s1: { id: 's1', displayTitle: 'Main Feature' },
        s2: { id: 's2', displayTitle: 'Bug Fix' },
        sub1: { id: 'sub1', displayTitle: 'Child Worker', origin: 'subagent' },
      },
      phase: 'ready',
      projectionsBySession: {},
    })) as unknown as TaskNotifySettingsCardProps['useSessions']

    await renderCard({ useSessions })
    expect(container.querySelector('[data-session-chip="sub1"]')).toBeNull()
    const chip = container.querySelector<HTMLButtonElement>('[data-session-chip="s1"]')!
    expect(chip.getAttribute('data-muted')).toBe('false')
    await click(chip)
    expect(getSettings().mutedSessions).toEqual(['s1'])
    expect(chip.getAttribute('data-muted')).toBe('true')
    await click(chip)
    expect(getSettings().mutedSessions).toEqual([])
  })

  it('keeps the muted-sessions draft while storing the filtered id list', async () => {
    await renderCard()
    const textarea = container.querySelector<HTMLTextAreaElement>('[data-setting="mutedSessions"]')!
    await change(textarea, 'sess_a\nsess_b')
    expect(getSettings().mutedSessions).toEqual(['sess_a', 'sess_b'])
    expect(textarea.value).toBe('sess_a\nsess_b')
  })

  it('exports, imports, and resets settings cleanly with status feedback', async () => {
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    await renderCard()

    await act(async () => {
      setSetting('soundMode', 'chime')
    })
    await click(container.querySelector('[data-action="export"]')!)
    expect(clickSpy).toHaveBeenCalledTimes(1)
    expect(container.querySelector('[data-testid="tn-config-feedback"]')?.textContent).toContain('已导出配置文件')

    const backup = exportSettingsJson()
    await click(container.querySelector('[data-action="reset"]')!)
    expect(getSettings().soundMode).toBe('off')
    expect(container.querySelector('[data-testid="tn-config-feedback"]')?.textContent).toContain('已恢复默认设置')

    const fileInput = container.querySelector<HTMLInputElement>('[data-testid="tn-import-input"]')!
    const validFile = { text: async () => backup } as unknown as File
    Object.defineProperty(fileInput, 'files', { value: [validFile], configurable: true })
    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(getSettings().soundMode).toBe('chime')
    expect(container.querySelector('[data-testid="tn-config-feedback"]')?.textContent).toContain('已导入并应用配置')

    for (const payload of [
      '',
      '[]',
      JSON.stringify({ format: 'bad', schemaVersion: 1, settings: {} }),
      JSON.stringify({ format: 'dsh-task-notify-settings', schemaVersion: 9, settings: {} }),
      JSON.stringify({ format: 'dsh-task-notify-settings', schemaVersion: 1, settings: null }),
    ]) {
      const badFile = { text: async () => payload } as unknown as File
      Object.defineProperty(fileInput, 'files', { value: [badFile], configurable: true })
      await act(async () => {
        fileInput.dispatchEvent(new Event('change', { bubbles: true }))
        await new Promise((r) => setTimeout(r, 0))
      })
      expect(container.querySelector('[data-testid="tn-config-feedback"]')?.getAttribute('role')).toBe('alert')
    }
    await act(async () => {
      resetSettings()
    })
  })

  it('re-renders when the store changes from outside the card', async () => {
    await renderCard()
    await act(async () => {
      setSetting('toastPosition', 'top-left')
    })
    expect(container.querySelector<HTMLSelectElement>('[data-setting="toastPosition"]')!.value).toBe('top-left')
  })

  it('starts from the documented defaults whatever an earlier test touched', async () => {
    await renderCard()
    expect(getSettings()).toMatchObject(DEFAULTS)
    expect(container.querySelector<HTMLSelectElement>('[data-setting="toastPosition"]')!.value).toBe('bottom-right')
  })

  it('displays host native pill, switches osChannel, and triggers host test notification cleanly', async () => {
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
      if (url === '/api/task-notify/test') {
        return new Response(JSON.stringify({ ok: true, backend: 'powershell' }), { status: 200 })
      }
      return new Response('ok', { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)

    await probeHostBridge()
    await renderCard()
    expect(container.querySelector('[data-testid="tn-host-pill"]')?.textContent).toContain('宿主通知已就绪 (win32)')

    const hostBtn = container.querySelector<HTMLButtonElement>('[data-os-channel="host"]')!
    await click(hostBtn)
    expect(getSettings().osChannel).toBe('host')
    expect(hostBtn.getAttribute('aria-pressed')).toBe('true')

    await click(container.querySelector('[data-action="test-notify"]')!)
    expect(fetchMock).toHaveBeenCalledWith('/api/task-notify/test', expect.objectContaining({ method: 'POST' }))
  })

  it('configures minDurationSeconds and adds, edits, reorders, toggles, and deletes routing rules', async () => {
    await renderCard()
    expect(container.querySelector('[data-testid="tn-rules-empty"]')).not.toBeNull()

    const minInput = container.querySelector<HTMLInputElement>('[data-setting="minDurationSeconds"]')!
    await change(minInput, '45')
    expect(getSettings().minDurationSeconds).toBe(45)

    // Add preset and custom rule.
    await click(container.querySelector('[data-rule-preset="urgent-failure"]')!)
    await click(container.querySelector('[data-action="add-rule"]')!)
    expect(getSettings().rules).toHaveLength(2)
    expect(container.querySelector('[data-testid="tn-rule-list"]')).not.toBeNull()

    const customId = getSettings().rules[1]!.id
    await change(container.querySelector<HTMLInputElement>(`[data-rule-name="${customId}"]`)!, 'Prod Docs')
    await change(container.querySelector<HTMLSelectElement>(`[data-rule-action="${customId}"]`)!, 'toast-only')
    await change(container.querySelector<HTMLInputElement>(`[data-rule-cwd="${customId}"]`)!, '*/docs/*')
    await change(container.querySelector<HTMLInputElement>(`[data-rule-keyword="${customId}"]`)!, 'readme')
    await change(container.querySelector<HTMLInputElement>(`[data-rule-min-sec="${customId}"]`)!, '15')
    await click(container.querySelector(`[data-rule-kind="${customId}:turn"]`)!)
    await click(container.querySelector(`[data-rule-toggle="${customId}"]`)!)

    expect(getSettings().rules[1]).toMatchObject({
      name: 'Prod Docs',
      enabled: false,
      action: 'toast-only',
      cwdPattern: '*/docs/*',
      keywordPattern: 'readme',
      minDurationSec: 15,
      kinds: ['turn'],
    })

    // Reorder second rule up to first, then delete first preset.
    await click(container.querySelector(`[data-rule-up="${customId}"]`)!)
    expect(getSettings().rules[0]!.id).toBe(customId)
    await click(container.querySelector(`[data-rule-delete="${customId}"]`)!)
    expect(getSettings().rules).toHaveLength(1)
  })

  it('renders notification inbox digest, filters entries, marks read, clears, and sets coalesceWindowSeconds', async () => {
    const e1 = recordInboxEntry({
      kind: 'failure',
      sessionId: 's-1',
      title: 'Deploy failed',
      body: 'Port conflict',
      cwd: '/repo/api',
      priority: 'high',
      createdAt: 1000,
    })
    recordInboxEntry({
      kind: 'turn',
      sessionId: 's-2',
      title: 'Turn finished',
      body: 'Refactor done',
      priority: 'normal',
      createdAt: 2000,
    })

    await renderCard()
    expect(container.querySelector('[data-testid="tn-inbox-digest"]')?.textContent).toContain('2 未读')
    expect(container.querySelectorAll('[data-inbox-item]')).toHaveLength(2)

    await click(container.querySelector('[data-inbox-filter="failure"]')!)
    expect(container.querySelectorAll('[data-inbox-item]')).toHaveLength(1)
    await click(container.querySelector('[data-inbox-filter="all"]')!)

    await click(container.querySelector(`[data-inbox-read="${e1.id}"]`)!)
    expect(container.querySelector('[data-testid="tn-inbox-digest"]')?.textContent).toContain('1 未读')

    await click(container.querySelector('[data-action="inbox-mark-all"]')!)
    expect(container.querySelector('[data-testid="tn-inbox-digest"]')?.textContent).toContain('全部通知均已处理')

    await click(container.querySelector('[data-action="inbox-clear"]')!)
    expect(container.querySelector('[data-testid="tn-inbox-list"]')).toBeNull()

    await change(container.querySelector<HTMLInputElement>('[data-setting="coalesceWindowSeconds"]')!, '12')
    expect(getSettings().coalesceWindowSeconds).toBe(12)
  })

  it('toggles anomaly alerts and configures watchdog thresholds cleanly', async () => {
    await renderCard()
    await change(container.querySelector<HTMLInputElement>('[data-setting="stallMinutes"]')!, '15')
    await change(container.querySelector<HTMLInputElement>('[data-setting="toolErrorStreak"]')!, '6')
    await change(container.querySelector<HTMLInputElement>('[data-setting="compactionBurst"]')!, '4')
    await change(container.querySelector<HTMLInputElement>('[data-setting="pendingStaleMinutes"]')!, '8')
    expect(getSettings()).toMatchObject({
      stallMinutes: 15,
      toolErrorStreak: 6,
      compactionBurst: 4,
      pendingStaleMinutes: 8,
    })

    await click(container.querySelector<HTMLInputElement>('[data-setting="anomaly"]')!)
    expect(getSettings().anomaly).toBe(false)
  })

  it('configures multi-tier escalation policy and host-only webhook save, test, and clear', async () => {
    let savedOnHost: Record<string, unknown> | null = null
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url === '/api/task-notify/webhook' && (!init?.method || init.method === 'GET')) {
        return new Response(
          JSON.stringify({
            ok: true,
            summary: { configured: false, maskedUrl: '', hasSecret: false, format: 'generic' },
          }),
          { status: 200 },
        )
      }
      if (url === '/api/task-notify/webhook' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>
        if (body.clearUrl) {
          savedOnHost = null
          return new Response(
            JSON.stringify({
              ok: true,
              summary: { configured: false, maskedUrl: '', hasSecret: false, format: 'generic' },
            }),
            { status: 200 },
          )
        }
        savedOnHost = body
        return new Response(
          JSON.stringify({
            ok: true,
            summary: {
              configured: true,
              maskedUrl: 'https://hooks.example.com/****hook',
              hasSecret: Boolean(body.secret),
              format: body.format ?? 'generic',
            },
          }),
          { status: 200 },
        )
      }
      if (url === '/api/task-notify/webhook/test' && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            ok: true,
            status: 200,
            summary: {
              configured: true,
              maskedUrl: 'https://hooks.example.com/****hook',
              hasSecret: true,
              format: 'slack',
              lastDeliveryAt: 123456,
            },
          }),
          { status: 200 },
        )
      }
      return new Response('ok', { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)

    await renderCard()
    await click(container.querySelector<HTMLInputElement>('[data-setting="escalationEnabled"]')!)
    expect(getSettings().escalationEnabled).toBe(true)

    await change(container.querySelector<HTMLInputElement>('[data-setting="escalationDelayMinutes"]')!, '10')
    await change(container.querySelector<HTMLInputElement>('[data-setting="escalationRepeatMinutes"]')!, '20')
    await change(container.querySelector<HTMLInputElement>('[data-setting="escalationMaxAttempts"]')!, '3')
    await change(container.querySelector<HTMLSelectElement>('[data-setting="escalationScope"]')!, 'all')
    expect(getSettings()).toMatchObject({
      escalationDelayMinutes: 10,
      escalationRepeatMinutes: 20,
      escalationMaxAttempts: 3,
      escalationScope: 'all',
    })

    // Exported settings JSON must NEVER include webhook URL or secret.
    await change(container.querySelector<HTMLSelectElement>('[data-webhook-field="format"]')!, 'slack')
    await change(container.querySelector<HTMLInputElement>('[data-webhook-field="url"]')!, 'https://hooks.example.com/services/secret-hook')
    await change(container.querySelector<HTMLInputElement>('[data-webhook-field="secret"]')!, 'my-hmac-secret')
    expect(exportSettingsJson()).not.toContain('hooks.example.com')
    expect(exportSettingsJson()).not.toContain('my-hmac-secret')

    await click(container.querySelector('[data-action="webhook-save"]')!)
    await act(async () => { await Promise.resolve() })
    expect(savedOnHost).toMatchObject({
      url: 'https://hooks.example.com/services/secret-hook',
      secret: 'my-hmac-secret',
      format: 'slack',
    })
    expect(container.querySelector('[data-testid="tn-webhook-status"]')?.textContent).toContain('****hook')
    expect(container.querySelector('[data-testid="tn-webhook-feedback"]')?.textContent).toContain('已安全保存至宿主')

    await click(container.querySelector('[data-action="webhook-test"]')!)
    await act(async () => { await Promise.resolve() })
    expect(container.querySelector('[data-testid="tn-webhook-feedback"]')?.textContent).toContain('成功送达')

    await click(container.querySelector('[data-action="webhook-clear"]')!)
    await act(async () => { await Promise.resolve() })
    expect(container.querySelector('[data-testid="tn-webhook-status"]')?.textContent).toContain('未配置')
  })
})
