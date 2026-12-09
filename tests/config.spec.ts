/**
 * Unit tests for the localStorage-backed settings store.
 * Runs in the default node environment with a mocked localStorage.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TaskNotifySettings } from '../src/client/settings.ts'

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

describe('task-notify settings store', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.useRealTimers()
    globalThis.localStorage = memoryStorage()
  })

  it('returns defaults when storage is empty', async () => {
    const { getSettings } = await import('../src/client/settings.ts')
    expect(getSettings()).toEqual({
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
    } satisfies TaskNotifySettings)
  })

  it('merges persisted v3 values over defaults', async () => {
    globalThis.localStorage!.setItem('dsh.taskNotify.v3', JSON.stringify({
      soundMode: 'chime',
      enabled: false,
      focusPolicy: 'background-session',
      ignoreSubagents: false,
      osChannel: 'host',
    }))
    const { getSettings } = await import('../src/client/settings.ts')
    expect(getSettings()).toMatchObject({
      enabled: false,
      soundMode: 'chime',
      focusPolicy: 'background-session',
      ignoreSubagents: false,
      osChannel: 'host',
      turn: true,
      volume: 1,
    })
  })

  it('whitelists invalid osChannel back to auto', async () => {
    globalThis.localStorage!.setItem('dsh.taskNotify.v3', JSON.stringify({ osChannel: 'unknown-mode' }))
    const { getSettings } = await import('../src/client/settings.ts')
    expect(getSettings().osChannel).toBe('auto')
  })

  it('persists, clamps, and exports/imports minDurationSeconds, coalesceWindowSeconds, and routing rules', async () => {
    const { exportSettingsJson, getSettings, importSettingsJson, resetSettings, setSettings } = await import('../src/client/settings.ts')
    setSettings({
      minDurationSeconds: 99999,
      coalesceWindowSeconds: 99,
      stallMinutes: 999,
      toolErrorStreak: 99,
      compactionBurst: 99,
      pendingStaleMinutes: 99,
      rules: [
        { id: 'r1', name: 'Prod', enabled: true, kinds: ['failure'], cwdPattern: '*/prod/*', action: 'urgent' },
      ],
    })
    expect(getSettings().minDurationSeconds).toBe(3600)
    expect(getSettings().coalesceWindowSeconds).toBe(30)
    expect(getSettings().stallMinutes).toBe(120)
    expect(getSettings().toolErrorStreak).toBe(20)
    expect(getSettings().compactionBurst).toBe(10)
    expect(getSettings().pendingStaleMinutes).toBe(60)
    expect(getSettings().rules).toHaveLength(1)

    const exported = exportSettingsJson()
    resetSettings()
    expect(getSettings().minDurationSeconds).toBe(0)
    expect(getSettings().coalesceWindowSeconds).toBe(0)
    expect(getSettings().stallMinutes).toBe(10)
    expect(getSettings().rules).toEqual([])

    const res = importSettingsJson(exported)
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.settings.minDurationSeconds).toBe(3600)
      expect(res.settings.coalesceWindowSeconds).toBe(30)
      expect(res.settings.stallMinutes).toBe(120)
      expect(res.settings.rules[0]).toMatchObject({ id: 'r1', cwdPattern: '*/prod/*', action: 'urgent' })
    }
  })

  it('migrates the v2 record: toggles kept, the sound boolean becomes its mode, v2 key retired', async () => {
    globalThis.localStorage!.setItem('dsh.taskNotify.v2', JSON.stringify({ sound: true, enabled: false }))
    const { getSettings } = await import('../src/client/settings.ts')
    expect(getSettings()).toMatchObject({ enabled: false, soundMode: 'double', turn: true, quietEnabled: false })
    expect(globalThis.localStorage!.getItem('dsh.taskNotify.v2')).toBeNull()
    expect(JSON.parse(globalThis.localStorage!.getItem('dsh.taskNotify.v3')!)).toMatchObject({ enabled: false, soundMode: 'double' })
  })

  it('migrates a v2 record with the sound toggle off to soundMode off', async () => {
    globalThis.localStorage!.setItem('dsh.taskNotify.v2', JSON.stringify({ enabled: true }))
    const { getSettings } = await import('../src/client/settings.ts')
    expect(getSettings()).toMatchObject({ enabled: true, soundMode: 'off' })
  })

  it('persists updates to the v3 key and notifies subscribers', async () => {
    const { getSettings, setSetting, subscribeSettings } = await import('../src/client/settings.ts')
    const listener = vi.fn()
    const unsubscribe = subscribeSettings(listener)
    setSetting('soundMode', 'single')
    expect(getSettings().soundMode).toBe('single')
    expect(listener).toHaveBeenCalledTimes(1)
    const raw = JSON.parse(globalThis.localStorage!.getItem('dsh.taskNotify.v3')!)
    expect(raw.soundMode).toBe('single')
    unsubscribe()
    setSetting('soundMode', 'off')
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('applies atomic patches via setSettings and resets defaults via resetSettings', async () => {
    const { getSettings, resetSettings, setSettings, subscribeSettings } = await import('../src/client/settings.ts')
    const listener = vi.fn()
    subscribeSettings(listener)
    setSettings({ enabled: false, soundMode: 'chime', toastSeconds: 99, mutedSessions: ['  s1 ', '', 's1', 's2'] })
    expect(listener).toHaveBeenCalledTimes(1)
    expect(getSettings()).toMatchObject({
      enabled: false,
      soundMode: 'chime',
      toastSeconds: 15,
      mutedSessions: ['s1', 's2'],
    })
    resetSettings()
    expect(listener).toHaveBeenCalledTimes(2)
    expect(getSettings()).toMatchObject({ enabled: true, soundMode: 'off', toastSeconds: 5, mutedSessions: [] })
  })

  it('exports and imports JSON settings envelopes with strict validation', async () => {
    const {
      SETTINGS_EXPORT_FORMAT,
      SETTINGS_IMPORT_MAX_BYTES,
      exportSettingsJson,
      getSettings,
      importSettingsJson,
      setSettings,
    } = await import('../src/client/settings.ts')

    setSettings({ soundMode: 'chime', focusPolicy: 'unfocused', titleBadge: false, mutedSessions: ['a', 'b'] })
    const exported = exportSettingsJson()
    expect(exported.endsWith('\n')).toBe(true)
    const envelope = JSON.parse(exported) as { format: string; schemaVersion: number; settings: Record<string, unknown> }
    expect(envelope.format).toBe(SETTINGS_EXPORT_FORMAT)
    expect(envelope.schemaVersion).toBe(1)

    setSettings({ soundMode: 'off', focusPolicy: 'always', titleBadge: true, mutedSessions: [] })
    const imported = importSettingsJson(exported)
    expect(imported.ok).toBe(true)
    expect(getSettings()).toMatchObject({ soundMode: 'chime', focusPolicy: 'unfocused', titleBadge: false, mutedSessions: ['a', 'b'] })

    expect(importSettingsJson('   ')).toEqual({ ok: false, code: 'empty-file' })
    expect(importSettingsJson('x'.repeat(SETTINGS_IMPORT_MAX_BYTES + 1))).toEqual({ ok: false, code: 'too-large' })
    expect(importSettingsJson('{bad')).toEqual({ ok: false, code: 'invalid-json' })
    expect(importSettingsJson('[]')).toEqual({ ok: false, code: 'invalid-data' })
    expect(importSettingsJson(JSON.stringify({ format: 'other', schemaVersion: 1, settings: {} }))).toEqual({ ok: false, code: 'invalid-format' })
    expect(importSettingsJson(JSON.stringify({ format: SETTINGS_EXPORT_FORMAT, schemaVersion: 99, settings: {} }))).toEqual({ ok: false, code: 'unsupported-version' })
    expect(importSettingsJson(JSON.stringify({ format: SETTINGS_EXPORT_FORMAT, schemaVersion: 1, settings: null }))).toEqual({ ok: false, code: 'missing-settings' })
  })

  it('validates sound URLs against unsafe schemes and control characters', async () => {
    const { isSafeSoundUrl } = await import('../src/client/settings.ts')
    expect(isSafeSoundUrl('')).toBe(true)
    expect(isSafeSoundUrl('   ')).toBe(true)
    expect(isSafeSoundUrl('a.mp3')).toBe(true)
    expect(isSafeSoundUrl('/assets/ding.wav')).toBe(true)
    expect(isSafeSoundUrl('./ding.ogg')).toBe(true)
    expect(isSafeSoundUrl('https://example.com/ding.mp3')).toBe(true)
    expect(isSafeSoundUrl('http://localhost:8080/ding.mp3')).toBe(true)
    expect(isSafeSoundUrl('blob:https://example.com/1234')).toBe(true)
    expect(isSafeSoundUrl('data:audio/mpeg;base64,AAA=')).toBe(true)

    expect(isSafeSoundUrl('javascript:alert(1)')).toBe(false)
    expect(isSafeSoundUrl('data:text/html,<script>alert(1)</script>')).toBe(false)
    expect(isSafeSoundUrl('file:///etc/passwd')).toBe(false)
    expect(isSafeSoundUrl('//evil.example/a.mp3')).toBe(false)
    expect(isSafeSoundUrl('https://example.com/\nboom.mp3')).toBe(false)
  })

  it('syncs settings across tabs on storage events', async () => {
    const listeners: Array<(e: StorageEvent) => void> = []
    vi.stubGlobal('window', {
      addEventListener: (_type: string, cb: (e: StorageEvent) => void) => listeners.push(cb),
    })
    const { getSettings, subscribeSettings } = await import('../src/client/settings.ts')
    const sub = vi.fn()
    subscribeSettings(sub)
    globalThis.localStorage!.setItem('dsh.taskNotify.v3', JSON.stringify({ soundMode: 'single', titleBadge: false }))
    for (const cb of listeners) {
      cb({ key: 'unrelated' } as StorageEvent)
      cb({ key: 'dsh.taskNotify.v3' } as StorageEvent)
    }
    expect(sub).toHaveBeenCalledTimes(1)
    expect(getSettings()).toMatchObject({ soundMode: 'single', titleBadge: false })
    vi.unstubAllGlobals()
  })

  it('falls back to defaults on corrupt JSON', async () => {
    globalThis.localStorage!.setItem('dsh.taskNotify.v3', '{not-json')
    const { getSettings } = await import('../src/client/settings.ts')
    expect(getSettings().enabled).toBe(true)
  })

  it('ignores the retired v1 record so a fresh install starts from defaults', async () => {
    globalThis.localStorage!.setItem('dsh.taskNotify.v1', JSON.stringify({ sound: true, enabled: false }))
    const { getSettings } = await import('../src/client/settings.ts')
    expect(getSettings()).toMatchObject({ enabled: true, soundMode: 'off' })
  })

  it('sanitizes junk values out of a hand-edited record', async () => {
    globalThis.localStorage!.setItem('dsh.taskNotify.v3', JSON.stringify({
      toastSeconds: 99,
      volume: 5,
      soundMode: 'loud',
      focusPolicy: 'never',
      toastPosition: 'center',
      mutedSessions: ['  s1 ', '', 42, 's1'],
      templateTitle: 42,
      quietFrom: 7,
    }))
    const { getSettings } = await import('../src/client/settings.ts')
    expect(getSettings()).toMatchObject({
      toastSeconds: 15,
      volume: 1,
      soundMode: 'off',
      focusPolicy: 'always',
      toastPosition: 'bottom-right',
      mutedSessions: ['s1'],
      templateTitle: '',
      quietFrom: '22:00',
    })
  })

  it('clamps low values into range as well', async () => {
    globalThis.localStorage!.setItem('dsh.taskNotify.v3', JSON.stringify({ toastSeconds: 1, volume: -2 }))
    const { getSettings } = await import('../src/client/settings.ts')
    expect(getSettings()).toMatchObject({ toastSeconds: 3, volume: 0 })
  })
})

describe('isQuietTime', () => {
  beforeEach(() => {
    vi.resetModules()
    globalThis.localStorage = memoryStorage()
  })

  /** Local `2026-10-02 hh:mm` — `isQuietTime` compares wall-clock minutes. */
  const at = (hours: number, minutes: number): Date => new Date(2026, 9, 2, hours, minutes)

  it('is never quiet when the window is disabled', async () => {
    const { getSettings, isQuietTime } = await import('../src/client/settings.ts')
    const settings = { ...getSettings(), quietEnabled: false, quietFrom: '00:00', quietTo: '23:59' }
    expect(isQuietTime(settings, at(12, 0))).toBe(false)
  })

  it('matches a same-day window with an exclusive end', async () => {
    const { getSettings, isQuietTime } = await import('../src/client/settings.ts')
    const settings = { ...getSettings(), quietEnabled: true, quietFrom: '12:00', quietTo: '13:00' }
    expect(isQuietTime(settings, at(11, 59))).toBe(false)
    expect(isQuietTime(settings, at(12, 0))).toBe(true)
    expect(isQuietTime(settings, at(12, 59))).toBe(true)
    expect(isQuietTime(settings, at(13, 0))).toBe(false)
  })

  it('matches an overnight window across midnight', async () => {
    const { getSettings, isQuietTime } = await import('../src/client/settings.ts')
    const settings = { ...getSettings(), quietEnabled: true, quietFrom: '22:00', quietTo: '08:00' }
    expect(isQuietTime(settings, at(21, 59))).toBe(false)
    expect(isQuietTime(settings, at(23, 30))).toBe(true)
    expect(isQuietTime(settings, at(3, 0))).toBe(true)
    expect(isQuietTime(settings, at(7, 59))).toBe(true)
    expect(isQuietTime(settings, at(8, 0))).toBe(false)
    expect(isQuietTime(settings, at(12, 0))).toBe(false)
  })

  it('treats malformed or zero-length windows as never quiet', async () => {
    const { getSettings, isQuietTime } = await import('../src/client/settings.ts')
    const base = { ...getSettings(), quietEnabled: true }
    expect(isQuietTime({ ...base, quietFrom: '25:00', quietTo: '08:00' }, at(23, 0))).toBe(false)
    expect(isQuietTime({ ...base, quietFrom: 'abc', quietTo: '08:00' }, at(23, 0))).toBe(false)
    expect(isQuietTime({ ...base, quietFrom: '08:00', quietTo: '08:00' }, at(8, 30))).toBe(false)
  })

  it('defaults to the current time when `now` is omitted', async () => {
    const { getSettings, isQuietTime } = await import('../src/client/settings.ts')
    // Two complementary windows cover every minute of the day, so whichever
    // time this runs at, exactly one matches — deterministic without fake timers.
    const morning = { ...getSettings(), quietEnabled: true, quietFrom: '00:00', quietTo: '12:00' }
    const evening = { ...getSettings(), quietEnabled: true, quietFrom: '12:00', quietTo: '00:00' }
    expect(isQuietTime(morning) || isQuietTime(evening)).toBe(true)
  })
})
