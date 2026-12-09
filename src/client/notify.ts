/**
 * Reminder rendering — a self-contained DOM toast (with tone accent, SVG icon,
 * close button, and hover-pausable progress bar) plus optional browser
 * (OS-level) notification and a configurable sound.
 *
 * No React and no slot dependency: the toast mounts directly on document.body
 * so a reminder still works on screens with no Conversation seat (no Session
 * selected, settings panel open, and so on).
 *
 * Every option degrades quietly: a bad template falls back to the built-in
 * copy, a broken or unsafe custom sound falls back to tone/silence, and every
 * rendered string goes through `textContent`, so a template can never inject
 * markup.
 * @module @ltao0829/dsh-task-notify/client/notify
 */

import type { CompletionEvent } from '../detect.ts'
import {
  isLoopbackHost,
  shouldClientSendBrowserNotification,
  type OsChannelMode,
} from '../shared/bridge.ts'
import { formatDuration, pathBasename } from '../shared/rules.ts'
import type { AnomalyKind } from '../shared/watchdog.ts'
import { isSafeSoundUrl, type SoundMode, type ToastPosition } from './settings.ts'
import type { TaskNotifyTranslate } from './locales.ts'
import styles from './notify.module.css'

/** Visual severity tone for a reminder toast. */
export type NotifyTone = 'success' | 'info' | 'warning' | 'error'

/** Resolved notification payload shared between live toasts and UI previews. */
export interface ResolvedNotification {
  event: CompletionEvent
  tone: NotifyTone
  title: string
  body: string
}

/** Notification channels and presentation options the watcher may use. */
export interface NotifyOptions {
  /** Whether to show an in-page toast (`true` unless explicitly `false`). */
  toast?: boolean
  /** Whether to send an OS-level notification (browser Notification or host native). */
  browser: boolean
  /** Preferred OS notification channel (`auto` deduplicates host vs browser). */
  osChannel?: OsChannelMode
  /** Whether the host bridge reported native OS notification support. */
  hostNativeAvailable?: boolean
  /** Which sound to play (`'off'` plays nothing). */
  sound: SoundMode
  /** Audio URL for `sound: 'custom'`; an empty or unsafe URL falls back to the built-in two-tone. */
  soundUrl?: string
  /** Sound volume `0`–`1`; out-of-range or junk values are clamped. */
  volume?: number
  /** Screen corner the toasts dock to. */
  toastPosition?: ToastPosition
  /** Seconds a toast stays on screen, clamped to `3`–`15`. */
  toastSeconds?: number
  /** Title template; empty or blank uses the built-in localized title. */
  templateTitle?: string
  /** Body template; empty or blank uses the built-in localized body. */
  templateBody?: string
}

/** Pluggable delivery channel signature. */
export type NotifyChannel = (notification: ResolvedNotification, options: NotifyOptions) => void

/** How long a toast stays on screen when no (or an invalid) duration is set. */
const DEFAULT_TOAST_SECONDS = 5
const MIN_TOAST_SECONDS = 3
const MAX_TOAST_SECONDS = 15

/** Maximum stacked toasts before the oldest is dropped. */
const MAX_TOASTS = 4

/** Placeholders a custom template may use; anything else stays literal. */
const TEMPLATE_PLACEHOLDER = /\{(title|session|kind|cwd|duration)\}/g

const SVG_NS = 'http://www.w3.org/2000/svg'

let toastHost: HTMLDivElement | null = null
let audio: AudioContext | null = null
const activeTimers = new Map<HTMLElement, () => void>()

/** Dock the fixed toast column to one screen corner while clearing opposite edges. */
function applyHostPosition(host: HTMLDivElement, position: ToastPosition): void {
  host.style.top = position.startsWith('top-') ? '16px' : ''
  host.style.bottom = position.startsWith('bottom-') ? '16px' : ''
  host.style.left = position.endsWith('-left') ? '16px' : ''
  host.style.right = position.endsWith('-right') ? '16px' : ''
}

/** Locate or create the fixed toast column appended to document.body, docked to `position`. */
function ensureToastHost(position: ToastPosition): HTMLDivElement {
  if (toastHost !== null && document.body.contains(toastHost)) {
    toastHost.className = styles.host
    applyHostPosition(toastHost, position)
    return toastHost
  }
  const host = document.createElement('div')
  host.setAttribute('data-task-notify-toasts', '')
  host.className = styles.host
  applyHostPosition(host, position)
  document.body.appendChild(host)
  toastHost = host
  return host
}

/** Derive visual severity tone from a completion event. */
export function toneOf(event: CompletionEvent): NotifyTone {
  if (event.kind === 'turn') return 'success'
  if (event.kind === 'review') return 'warning'
  if (event.kind === 'anomaly') return event.anomalyKind === 'tool-loop' ? 'error' : 'warning'
  if (event.kind === 'failure') return 'error'
  if (event.job.status === 'failed' || event.job.status === 'killed') return 'error'
  return 'info'
}

/** Human label for a runtime anomaly kind. */
function anomalyKindLabel(kind: AnomalyKind, t: TaskNotifyTranslate): string {
  if (kind === 'tool-loop') return t('anomaly.toolLoop')
  if (kind === 'compaction-loop') return t('anomaly.compactionLoop')
  if (kind === 'pending-stale') return t('anomaly.pendingStale')
  return t('anomaly.stall')
}

/** Human title for one completion or anomaly event. */
function titleOf(event: CompletionEvent, t: TaskNotifyTranslate): string {
  if (event.kind === 'turn') return t('event.turn')
  if (event.kind === 'job') {
    if (event.job.status === 'failed') return t('event.jobFailed')
    if (event.job.status === 'killed') return t('event.jobKilled')
    return t('event.jobCompleted')
  }
  if (event.kind === 'review') return t('event.review')
  if (event.kind === 'anomaly') return t('event.anomaly')
  return t('event.failure')
}

/** Human body for one completion or anomaly event. */
function bodyOf(event: CompletionEvent, t: TaskNotifyTranslate): string {
  if (event.kind === 'turn') return event.title ?? event.sessionId
  if (event.kind === 'job') return event.job.label === '' ? event.job.kind : event.job.kind + ': ' + event.job.label
  if (event.kind === 'review') return (event.title ?? event.sessionId) + ' · ' + reviewKindLabel(event.pending, t)
  if (event.kind === 'anomaly') {
    const detail = event.message === '' ? '' : ' · ' + event.message
    return (event.title ?? event.sessionId) + ' · ' + anomalyKindLabel(event.anomalyKind, t) + detail
  }
  return (event.title ?? event.sessionId) + (event.message === '' ? '' : ' · ' + event.message)
}

/**
 * The value one template placeholder expands to.
 *
 * `{kind}` is the localized event label ("任务已完成" and friends), `{title}`
 * the most human-readable task label the event carries, `{session}` the raw
 * session id.
 */
function templateValue(
  part: 'title' | 'session' | 'kind' | 'cwd' | 'duration',
  event: CompletionEvent,
  t: TaskNotifyTranslate,
): string {
  if (part === 'session') return event.sessionId
  if (part === 'kind') return titleOf(event, t)
  if (part === 'cwd') return pathBasename(event.cwd)
  if (part === 'duration') return event.kind === 'turn' ? formatDuration(event.durationMs) : ''
  if (event.kind === 'job') return event.job.label === '' ? event.job.kind : event.job.label
  return event.title ?? event.sessionId
}

/**
 * Expand a custom template. Produces a plain string — the toast renders it
 * with `textContent`, so no template can inject markup. Unknown placeholders
 * (`{bogus}`) are left as written rather than silently dropped.
 */
function renderTemplate(template: string, event: CompletionEvent, t: TaskNotifyTranslate): string {
  return template.replace(
    TEMPLATE_PLACEHOLDER,
    (_, part: 'title' | 'session' | 'kind' | 'cwd' | 'duration') => templateValue(part, event, t),
  )
}

/** Human label for a pending-interaction kind. */
function reviewKindLabel(kind: string, t: TaskNotifyTranslate): string {
  if (kind === 'approval') return t('review.approval')
  if (kind === 'plan-review') return t('review.planReview')
  if (kind === 'question') return t('review.question')
  return kind
}

/** Resolve title, body, and tone for a completion event given user options. */
export function resolveNotification(
  event: CompletionEvent,
  options: Pick<NotifyOptions, 'templateTitle' | 'templateBody'>,
  t: TaskNotifyTranslate,
): ResolvedNotification {
  const titleTemplate = options.templateTitle ?? ''
  const bodyTemplate = options.templateBody ?? ''
  const title = titleTemplate.trim() === '' ? titleOf(event, t) : renderTemplate(titleTemplate, event, t)
  const body = bodyTemplate.trim() === '' ? bodyOf(event, t) : renderTemplate(bodyTemplate, event, t)
  return { event, tone: toneOf(event), title, body }
}

/** Fire every enabled channel for one completion event. */
export function notifyEvent(event: CompletionEvent, options: NotifyOptions, t: TaskNotifyTranslate): void {
  const resolved = resolveNotification(event, options, t)
  if (options.toast !== false) {
    showToast(resolved, options.toastSeconds, options.toastPosition ?? 'bottom-right', t('toast.close'))
  }
  if (options.browser) showBrowserNotification(resolved, options)
  if (options.sound !== 'off') playSound(options.sound, options.volume ?? 1, options.soundUrl ?? '')
}

/** Clamp a configured toast duration into the supported range. */
function toastMs(seconds: number | undefined): number {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return DEFAULT_TOAST_SECONDS * 1000
  return Math.min(MAX_TOAST_SECONDS, Math.max(MIN_TOAST_SECONDS, Math.round(seconds))) * 1000
}

/** Build a small tone-matched SVG icon using DOM primitives (no innerHTML). */
function createToneIcon(tone: NotifyTone): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', '0 0 20 20')
  svg.setAttribute('width', '18')
  svg.setAttribute('height', '18')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.8')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')

  const circle = document.createElementNS(SVG_NS, 'circle')
  circle.setAttribute('cx', '10')
  circle.setAttribute('cy', '10')
  circle.setAttribute('r', '8')
  svg.appendChild(circle)

  const path = document.createElementNS(SVG_NS, 'path')
  if (tone === 'success') {
    path.setAttribute('d', 'M6.8 10.2 9 12.4l4.4-4.6')
  } else if (tone === 'warning') {
    path.setAttribute('d', 'M10 6.3v4.4M10 13.5h.01')
  } else if (tone === 'error') {
    path.setAttribute('d', 'M7.5 7.5l5 5M12.5 7.5l-5 5')
  } else {
    path.setAttribute('d', 'M10 9v4.2M10 6.5h.01')
  }
  svg.appendChild(path)
  return svg
}

function disposeToastNode(node: Element): void {
  const cleanup = activeTimers.get(node as HTMLElement)
  if (cleanup !== undefined) {
    activeTimers.delete(node as HTMLElement)
    cleanup()
  }
  node.remove()
}

/** Append one auto-dismissing toast card with close button and hover-to-pause timer. */
function showToast(
  notification: ResolvedNotification,
  seconds: number | undefined,
  position: ToastPosition,
  closeLabel: string,
): void {
  const host = ensureToastHost(position)
  while (host.children.length >= MAX_TOASTS) {
    const first = host.firstElementChild
    if (first === null) break
    disposeToastNode(first)
  }

  const duration = toastMs(seconds)
  const toast = document.createElement('div')
  toast.setAttribute('role', 'status')
  toast.setAttribute('data-tone', notification.tone)
  toast.className = styles.toast
  toast.style.setProperty('--tn-duration', `${duration}ms`)

  const iconWrap = document.createElement('span')
  iconWrap.className = styles.icon
  iconWrap.appendChild(createToneIcon(notification.tone))

  const content = document.createElement('div')
  content.className = styles.content

  const titleEl = document.createElement('div')
  titleEl.className = styles.title
  titleEl.textContent = notification.title

  const bodyEl = document.createElement('div')
  bodyEl.className = styles.body
  bodyEl.textContent = notification.body

  content.appendChild(titleEl)
  content.appendChild(bodyEl)

  const closeBtn = document.createElement('button')
  closeBtn.type = 'button'
  closeBtn.className = styles.close
  closeBtn.setAttribute('aria-label', closeLabel)
  closeBtn.textContent = '×'

  const progress = document.createElement('div')
  progress.className = styles.progress

  toast.appendChild(iconWrap)
  toast.appendChild(content)
  toast.appendChild(closeBtn)
  toast.appendChild(progress)
  host.appendChild(toast)

  let remainingMs = duration
  let startedAt = Date.now()
  let timerId: number | null = null

  const remove = (): void => {
    disposeToastNode(toast)
  }

  const startTimer = (): void => {
    if (timerId !== null) return
    startedAt = Date.now()
    timerId = window.setTimeout(remove, remainingMs)
  }

  const stopTimer = (): void => {
    if (timerId !== null) {
      window.clearTimeout(timerId)
      timerId = null
    }
  }

  const onEnter = (): void => {
    if (timerId === null) return
    remainingMs = Math.max(0, remainingMs - (Date.now() - startedAt))
    stopTimer()
  }

  const onLeave = (): void => {
    if (!toast.isConnected || timerId !== null) return
    startTimer()
  }

  toast.addEventListener('mouseenter', onEnter)
  toast.addEventListener('mouseleave', onLeave)
  closeBtn.addEventListener('click', remove)
  activeTimers.set(toast, () => {
    stopTimer()
    toast.removeEventListener('mouseenter', onEnter)
    toast.removeEventListener('mouseleave', onLeave)
  })

  startTimer()
}

/** Dismiss all active toasts and remove the toast host container. */
export function clearToasts(): void {
  for (const cleanup of [...activeTimers.values()]) cleanup()
  activeTimers.clear()
  if (toastHost !== null) {
    toastHost.remove()
    toastHost = null
  }
}

/**
 * True when running on a Linux desktop browser. There the host half owns the
 * OS-notification channel via `notify-send`/D-Bus, so the browser notification
 * stays silent to prevent duplicate popups while keeping toast and sound active.
 */
function isNativeLinuxDesktop(): boolean {
  if (typeof navigator === 'undefined') return false
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } }
  const platform = nav.userAgentData?.platform ?? nav.platform ?? ''
  return /linux/i.test(platform) && !/android/i.test(nav.userAgent ?? '')
}

/** Whether the current browser page is served from a local loopback host. */
export function isCurrentOriginLoopback(): boolean {
  if (typeof window === 'undefined') return true
  const hostname = window.location?.hostname
  if (typeof hostname !== 'string' || hostname === '') return true
  return isLoopbackHost(hostname)
}

/**
 * Whether this browser half should emit a Web `Notification` given channel
 * preference, host native availability, and loopback origin check.
 */
export function willUseBrowserNotification(
  options: Pick<NotifyOptions, 'browser' | 'osChannel' | 'hostNativeAvailable'>,
): boolean {
  return shouldClientSendBrowserNotification({
    browser: options.browser,
    osChannel: options.osChannel ?? 'auto',
    hostNativeAvailable: options.hostNativeAvailable === true,
    isLoopback: isCurrentOriginLoopback(),
    isLinuxDesktopFallback: isNativeLinuxDesktop(),
  })
}

/** Send an OS-level browser notification when permitted and not handled by the host. */
function showBrowserNotification(
  notification: ResolvedNotification,
  options: Pick<NotifyOptions, 'browser' | 'osChannel' | 'hostNativeAvailable'>,
): void {
  if (!willUseBrowserNotification(options)) return
  if (typeof Notification === 'undefined') return
  if (Notification.permission !== 'granted') return
  try {
    const instance = new Notification(notification.title, {
      body: notification.body,
      tag: `dsh-task-notify:${notification.event.sessionId}:${notification.event.kind}`,
    })
    instance.onclick = () => {
      try {
        window.focus()
      } catch {
        // Non-fatal in headless/restricted environments.
      }
      try {
        instance.close()
      } catch {
        // Non-fatal.
      }
    }
  } catch {
    // Some engines throw despite a granted permission (e.g. mobile); the
    // toast is already showing, so a failed OS notification is non-fatal.
  }
}

/**
 * Request browser-notification permission. Must be called from a user gesture
 * (the settings card's save handler does this when the toggle is enabled).
 * @returns the resulting permission state.
 */
export function requestBrowserNotificationPermission(): Promise<NotificationPermission> {
  if (typeof Notification === 'undefined') return Promise.resolve('denied')
  if (Notification.permission !== 'default') return Promise.resolve(Notification.permission)
  return Notification.requestPermission()
}

/** Clamp a configured volume into the `0`–`1` range Web Audio and `<audio>` accept. */
function clampVolume(volume: number): number {
  return Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 1
}

/**
 * Play a custom audio file. An empty or unsafe URL falls back to the built-in
 * two-tone; an unloadable URL or an autoplay refusal degrades to silence — the
 * toast is already showing either way.
 */
function playCustomSound(url: string, volume: number): void {
  const trimmed = url.trim()
  if (trimmed === '' || !isSafeSoundUrl(trimmed)) {
    playTone('double', volume)
    return
  }
  try {
    const audioEl = new Audio(trimmed)
    audioEl.volume = clampVolume(volume)
    const played = audioEl.play()
    if (played !== undefined) void played.catch(() => { /* non-fatal; the toast already shows */ })
  } catch {
    // The engine refused the element; a missed beep is fine.
  }
}

const TONE_SCHEDULES: Record<
  Extract<SoundMode, 'single' | 'double' | 'chime'>,
  { notes: ReadonlyArray<readonly [number, number]>; noteDuration: number; envelopeDuration: number }
> = {
  single: { notes: [[0, 880]], noteDuration: 0.16, envelopeDuration: 0.24 },
  double: { notes: [[0, 880], [0.12, 1174.66]], noteDuration: 0.16, envelopeDuration: 0.30 },
  chime: { notes: [[0, 523.25], [0.09, 659.25], [0.18, 783.99]], noteDuration: 0.18, envelopeDuration: 0.42 },
}

/**
 * Play the built-in tone through the Web Audio API: a single 880 Hz tone,
 * the classic two-tone (880 Hz then 1174.66 Hz), or a gentle C5-E5-G5 triad chime.
 */
function playTone(mode: Extract<SoundMode, 'single' | 'double' | 'chime'>, volume: number): void {
  try {
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (Ctor === undefined) return
    if (audio === null) audio = new Ctor()
    const ctx = audio
    const peak = Math.max(0.0001, 0.16 * clampVolume(volume))
    const spec = TONE_SCHEDULES[mode]
    void ctx.resume().then(() => {
      if (ctx.state !== 'running') return
      const now = ctx.currentTime
      const gain = ctx.createGain()
      gain.gain.setValueAtTime(0.0001, now)
      gain.gain.exponentialRampToValueAtTime(peak, now + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, now + spec.envelopeDuration)
      gain.connect(ctx.destination)
      for (const [delay, freq] of spec.notes) {
        const osc = ctx.createOscillator()
        osc.type = 'sine'
        osc.frequency.value = freq
        osc.connect(gain)
        osc.start(now + delay)
        osc.stop(now + delay + spec.noteDuration)
      }
    })
  } catch {
    // Autoplay policies may block audio until a gesture; a missed beep is fine.
  }
}

/** Play the configured sound; `'off'` never reaches the audio paths. */
function playSound(mode: SoundMode, volume: number, url: string): void {
  if (mode === 'off') return
  if (mode === 'custom') {
    playCustomSound(url, volume)
    return
  }
  playTone(mode, volume)
}

/** Preview a sound directly from the settings UI. */
export function previewSound(mode: SoundMode, volume: number, url: string): void {
  playSound(mode, volume, url)
}

/** Fire a realistic sample notification so the user can test toast, OS alert, and audio. */
export function previewNotification(options: NotifyOptions, t: TaskNotifyTranslate): void {
  notifyEvent(
    { kind: 'turn', sessionId: 'session-preview', title: t('settings.previewSampleTitle') },
    options,
    t,
  )
}

/**
 * Unlock audio on the first user gesture. Web Audio starts suspended until a
 * gesture, so a reminder that fires before the user has clicked would
 * otherwise be silent even after they enable the sound toggle.
 * @returns a disposer removing the gesture listeners if torn down early.
 */
export function ensureAudioUnlock(): () => void {
  if (typeof document === 'undefined') return () => {}
  const unlock = (): void => {
    // Request the OS notification permission on the first user gesture (the
    // browser only shows the prompt during a gesture). Idempotent: a no-op
    // once the permission is granted or denied.
    if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
      try {
        void Notification.requestPermission()
      } catch {
        // Non-fatal; the reminder still shows its in-page toast.
      }
    }
    try {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (Ctor !== undefined) {
        if (audio === null) audio = new Ctor()
        void audio.resume()
      }
    } catch {
      // Non-fatal; the beep simply stays muted until a later gesture.
    }
    document.removeEventListener('pointerdown', unlock)
    document.removeEventListener('keydown', unlock)
  }
  document.addEventListener('pointerdown', unlock)
  document.addEventListener('keydown', unlock)
  return () => {
    document.removeEventListener('pointerdown', unlock)
    document.removeEventListener('keydown', unlock)
  }
}
