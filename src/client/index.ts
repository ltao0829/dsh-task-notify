/**
 * dsh-task-notify browser half.
 *
 * DSH 0.2 replaced the single `sessions.list` store (which used to carry
 * `jobsBySession` and a per-row `pendingInteraction`) with three independent
 * sources, and this watcher reads all three:
 *
 * - `ctx.sessions.list` — the Session Controller catalog (ids, titles, the
 *   Host baseline running flag, `origin`, `retainedBy.mainView`, and `phase`);
 * - `ctx.uiSession.sessionStatus` — the live Client status projection
 *   (running, the pending interaction, the unread-completion flag);
 * - `ctx.jobs.state` — the job-controller rosters, fed by one `job.list` stream
 *   per watched Session.
 *
 * It registers the `task-notify` dictionaries and its settings page into the
 * Plugins settings section, diffs consecutive snapshots into reminders, and
 * maintains a Powertools-style `(N)` unread badge in `document.title`.
 * @module @ltao0829/dsh-task-notify/client
 */

import type { Context } from '@deepseek-ai/cordis'
// Type-only imports pull the Client Context merges for ctx.sessions,
// ctx.uiSession and ctx.jobs, plus the slot declarations this plugin
// registers into. They are erased at build time and never reach the module
// table (a cross-plugin value import would either duplicate a runtime instance
// or ask for a specifier the frozen table cannot answer).
import type {} from '@deepseek-ai/dsh-api-job-controller/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import { diffCompletions, toSnapshotView, type CompletionEvent, type SnapshotView } from '../detect.ts'
import {
  buildCatchUpDigest,
  createBurstCoalescer,
  summarizeBurstBatch,
  type BurstSummaryItem,
} from '../shared/inbox.ts'
import { evaluateRules, type RuleDecision } from '../shared/rules.ts'
import { createSessionWatchdog, WATCHDOG_TICK_MS } from '../shared/watchdog.ts'
import {
  fetchWebhookSummary,
  getHostBridgeStatus,
  mirrorEscalationEvent,
  probeHostBridge,
  pushSettingsToHost,
} from './host-bridge.ts'
import { getInboxEntries, markInboxRead, recordInboxEntry, syncInboxFromHost } from './inbox.ts'
import { ensureAudioUnlock, notifyEvent, resolveNotification, type NotifyOptions } from './notify.ts'
import { NS, en, zh } from './locales.ts'
import { getSettings, isQuietTime, subscribeSettings, type TaskNotifySettings } from './settings.ts'
import { TaskNotifySettingsCard } from './TaskNotifySettingsCard.tsx'

export type { TaskNotifySettings } from './TaskNotifySettingsCard.tsx'

/** Services required by this plugin. */
export const inject = ['slots', 'locale', 'sessions', 'uiSession', 'jobs']

/** Window within which a `lastAgentError` failure suppresses the trailing `turn` event. */
const FAILURE_COALESCE_MS = 1500

/** Presentation options derived from the settings snapshot. */
export function optionsFor(cfg: TaskNotifySettings, decision?: RuleDecision): NotifyOptions {
  return {
    toast: decision?.toast ?? true,
    browser: cfg.browser && (decision?.os ?? true),
    osChannel: cfg.osChannel,
    hostNativeAvailable: getHostBridgeStatus()?.hostNativeAvailable === true,
    sound: (decision?.sound ?? true) ? cfg.soundMode : 'off',
    soundUrl: cfg.soundUrl,
    volume: cfg.volume,
    toastPosition: cfg.toastPosition,
    toastSeconds: cfg.toastSeconds,
    templateTitle: cfg.templateTitle,
    templateBody: cfg.templateBody,
  }
}

/** Build a rule-engine event input from a CompletionEvent. */
function toRuleInput(event: CompletionEvent) {
  return {
    kind: event.kind,
    sessionId: event.sessionId,
    title: event.kind === 'job' ? undefined : event.title,
    cwd: event.cwd,
    message: event.kind === 'failure' || event.kind === 'anomaly' ? event.message : undefined,
    jobKind: event.kind === 'job' ? event.job.kind : undefined,
    jobLabel: event.kind === 'job' ? event.job.label : undefined,
    jobStatus: event.kind === 'job' ? event.job.status : undefined,
    durationMs: event.kind === 'turn' ? event.durationMs : undefined,
  }
}

/** Whether a reminder is muted for this session. */
function isMutedSession(cfg: TaskNotifySettings, sessionId: string): boolean {
  return cfg.mutedSessions.includes(sessionId)
}

/** Whether the browser window/tab is currently visible and focused. */
function isWindowFocused(): boolean {
  if (typeof document === 'undefined') return true
  if (document.visibilityState === 'hidden') return false
  if (typeof document.hasFocus === 'function') return document.hasFocus()
  return true
}

/** Whether the configured focus policy suppresses an alert for this session right now. */
function suppressedByFocus(cfg: TaskNotifySettings, isMainView: boolean): boolean {
  if (cfg.focusPolicy === 'always') return false
  const focused = isWindowFocused()
  if (cfg.focusPolicy === 'unfocused') return focused
  return focused && isMainView
}

function stripTitleBadge(value: string): string {
  return value.replace(/^\(\d+\)\s+/, '')
}

/**
 * The Controller's branded Session identity, spelled from its own signature so
 * this module needs no value import of the session types package.
 */
type SessionKey = Parameters<
  import('@deepseek-ai/dsh-api-session-controller/client').ISessions['binding']
>[0]

/**
 * Register the reminder watcher, title-bar unread badge, and settings page.
 * @param ctx - client root context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'task-notify: dictionaries')
  const t = ctx.locale.bind(NS)

  // Seed the host native backend with current settings and probe its platform
  // capability once at startup; later setting edits re-push on their own.
  const localeSnapshot = (
    ctx.locale as { getSnapshot?: () => { active?: string } } | undefined
  )?.getSnapshot?.()
  const initialLang = localeSnapshot?.active === 'zh' ? 'zh' : 'en'
  pushSettingsToHost(getSettings(), initialLang)
  void probeHostBridge()
  void fetchWebhookSummary()
  void syncInboxFromHost()

  const activeLocaleLang = (): 'zh' | 'en' => {
    const active = (
      ctx.locale as { getSnapshot?: () => { active?: string } } | undefined
    )?.getSnapshot?.()?.active
    return active === 'en' ? 'en' : 'zh'
  }

  ctx.slots.inject('settings.plugins.tab', () => ctx.slots.register({
    name: 'settings.plugins.tab',
    id: NS,
    order: 10,
    label: () => t('settings.title'),
    locale: NS,
  }, TaskNotifySettingsCard))

  const sessions = ctx.sessions
  const ui = ctx.uiSession
  const jobs = ctx.jobs

  // Sessions observed running at least once since this page loaded. Used as the
  // default job-stream target set: a Session that never ran here cannot hold a
  // job whose completion this page is waiting on, and watching every catalog
  // row would open one `job.list` stream per Session.
  const activeSessions = new Set<string>()
  const jobWatchers = new Map<string, () => void>()

  /** Open and release job rosters so exactly `targets` are watched. */
  const syncJobWatchers = (targets: ReadonlySet<string>): void => {
    for (const [id, stop] of [...jobWatchers]) {
      if (targets.has(id)) continue
      stop()
      jobWatchers.delete(id)
    }
    for (const id of targets) {
      if (jobWatchers.has(id)) continue
      jobWatchers.set(id, jobs.watchRows(id as SessionKey))
    }
  }

  const recentFailureAt = new Map<string, number>()
  const runningSince = new Map<string, number>()
  const trackedWatchdogIds = new Set<string>()
  const unfocusedFinishedIds = new Set<string>()
  let latestSnapshot: SnapshotView | null = null
  let titleSyncing = false
  let appliedTitleBadge = false
  let awaySince: number | null = isWindowFocused() ? null : Date.now()

  interface QueuedDelivery extends BurstSummaryItem {
    event: CompletionEvent
    options: NotifyOptions
    urgent: boolean
  }

  const deliveryCoalescer = createBurstCoalescer<QueuedDelivery>({
    getWindowMs: () => getSettings().coalesceWindowSeconds * 1000,
    isUrgent: (item) => item.urgent,
    onFlush: (batch) => {
      if (batch.length === 1) {
        const single = batch[0]!
        notifyEvent(single.event, single.options, t)
        return
      }
      const summary = summarizeBurstBatch(batch, activeLocaleLang())
      const representative = batch.find((item) => item.kind === 'failure')
        ?? batch.find((item) => item.kind === 'review')
        ?? batch[0]!
      const sound = batch.find((item) => item.options.sound !== 'off')?.options.sound ?? 'off'
      const firstOpts = representative.options
      notifyEvent(
        representative.event,
        {
          ...firstOpts,
          toast: batch.some((item) => item.options.toast !== false),
          browser: batch.some((item) => item.options.browser),
          sound,
          templateTitle: summary.title,
          templateBody: summary.body,
        },
        t,
      )
    },
  })

  const dispatchEvent = (
    event: CompletionEvent,
    cfg: TaskNotifySettings,
    decision: RuleDecision,
    isMain: boolean,
  ): void => {
    const focused = isWindowFocused()
    const opts = optionsFor(cfg, decision)
    const resolved = resolveNotification(event, opts, t)

    recordInboxEntry({
      kind: event.kind,
      sessionId: event.sessionId,
      title: resolved.title,
      body: resolved.body,
      cwd: event.cwd,
      durationMs: event.kind === 'turn' ? event.durationMs : undefined,
      priority: decision.priority,
      matchedRuleId: decision.matchedRuleId,
      status: focused && isMain ? 'read' : 'unread',
    })

    if (focused && isMain) {
      markInboxRead({ sessionId: event.sessionId })
    } else if (cfg.escalationEnabled && event.kind === 'review') {
      mirrorEscalationEvent({
        kind: 'review',
        sessionId: event.sessionId,
        title: resolved.title,
        body: resolved.body,
        cwd: event.cwd,
        priority: decision.priority,
      })
    }

    if (!decision.bypassFocus && suppressedByFocus(cfg, isMain)) return
    deliveryCoalescer.push({
      event,
      options: opts,
      kind: event.kind,
      sessionId: event.sessionId,
      title: resolved.title,
      body: resolved.body,
      priority: decision.priority,
      urgent: decision.priority === 'high' || decision.priority === 'critical',
    })
  }

  const ackFocusedMainSessions = (): void => {
    const list = sessions.list.getSnapshot()
    const mainIds = new Set<string>()
    for (const [id, row] of Object.entries(list.byId)) {
      if ((row.retainedBy?.mainView ?? 0) > 0) mainIds.add(id)
    }
    if (mainIds.size === 0) return
    const unread = getInboxEntries()
    for (const id of mainIds) {
      if (unread.some((entry) => entry.status === 'unread' && entry.sessionId === id)) {
        markInboxRead({ sessionId: id })
      }
    }
  }

  const watchdog = createSessionWatchdog({
    getConfig: () => {
      const cfg = getSettings()
      return {
        enabled: cfg.enabled && cfg.anomaly,
        stallMinutes: cfg.stallMinutes,
        toolErrorStreak: cfg.toolErrorStreak,
        compactionBurst: cfg.compactionBurst,
        pendingStaleMinutes: cfg.pendingStaleMinutes,
      }
    },
    onAlert: (alert) => {
      const cfg = getSettings()
      if (!cfg.enabled || !cfg.anomaly) return
      if (isMutedSession(cfg, alert.sessionId)) return
      const row = sessions.list.getSnapshot().byId[alert.sessionId as SessionKey]
      if (cfg.ignoreSubagents && row?.origin === 'subagent') return
      const anomalyEvent: CompletionEvent = {
        kind: 'anomaly',
        sessionId: alert.sessionId,
        ...(alert.title === undefined ? {} : { title: alert.title }),
        ...(alert.cwd === undefined ? {} : { cwd: alert.cwd }),
        anomalyKind: alert.anomalyKind,
        message: alert.message,
      }
      const decision = evaluateRules(toRuleInput(anomalyEvent), {
        minDurationSeconds: cfg.minDurationSeconds,
        rules: cfg.rules,
      })
      if (!decision.allow) return
      if (isQuietTime(cfg) && !decision.bypassQuiet) return
      const isMain = (row?.retainedBy?.mainView ?? 0) > 0
      if (!isWindowFocused()) {
        unfocusedFinishedIds.add(alert.sessionId)
        syncTitleBadge()
      }
      dispatchEvent(anomalyEvent, cfg, decision, isMain)
    },
  })

  const syncTitleBadge = (): void => {
    if (typeof document === 'undefined') return
    const cfg = getSettings()
    const list = sessions.list.getSnapshot()
    const status = ui.sessionStatus.getSnapshot()
    const focused = isWindowFocused()

    for (const id of [...unfocusedFinishedIds]) {
      const row = list.byId[id as SessionKey]
      if (row === undefined) {
        unfocusedFinishedIds.delete(id)
        continue
      }
      const isMain = (row.retainedBy?.mainView ?? 0) > 0
      const liveRunning = status.get(id as SessionKey)?.running ?? row.running
      if (liveRunning || (focused && isMain)) {
        unfocusedFinishedIds.delete(id)
      }
    }

    let count = 0
    if (cfg.enabled && cfg.titleBadge) {
      const unread = new Set<string>()
      const skip = (id: string): boolean => {
        if (cfg.mutedSessions.includes(id)) return true
        const row = list.byId[id as SessionKey]
        return cfg.ignoreSubagents && row?.origin === 'subagent'
      }

      for (const id of unfocusedFinishedIds) {
        if (!skip(id)) unread.add(id)
      }
      for (const [id, st] of status) {
        if (skip(id)) continue
        const isMain = (list.byId[id]?.retainedBy?.mainView ?? 0) > 0
        if (st.completionUnread && !(focused && isMain)) {
          unread.add(id)
        } else if (st.pendingInteraction !== undefined && !(focused && isMain)) {
          unread.add(id)
        }
      }
      count = unread.size
    }

    if (typeof document.title === 'string' && document.title !== '') {
      const clean = stripTitleBadge(document.title)
      const nextTitle = count > 0 ? `(${count}) ${clean}` : clean
      if (document.title !== nextTitle && (count > 0 || appliedTitleBadge)) {
        titleSyncing = true
        try {
          document.title = nextTitle
        } finally {
          titleSyncing = false
        }
      }
      appliedTitleBadge = count > 0
    }
  }

  // Turn-failure watcher. `lastAgentError` lives on the Session face, and a
  // face exists only for a retained generation, so this observes exactly the
  // Sessions the workspace already keeps open — the same reach the 0.1.x
  // `sessions.binding(id)?.session` watcher had, and it costs no extra retain.
  const errorSeen = new Map<string, string | null>()
  const errorUnsubs = new Map<string, () => void>()

  const syncErrorWatchers = (): void => {
    const list = sessions.list.getSnapshot()
    const ids = new Set<string>(list.ids as readonly string[])
    for (const [id, unsubscribe] of [...errorUnsubs]) {
      if (ids.has(id)) continue
      unsubscribe()
      errorUnsubs.delete(id)
      errorSeen.delete(id)
    }
    for (const id of ids) {
      if (errorUnsubs.has(id)) continue
      const binding = sessions.binding(id as SessionKey)
      if (binding === undefined) continue
      const face = binding.session
      const onSnapshot = (): void => {
        const error = face.getSnapshot().lastAgentError
        const before = errorSeen.get(id)
        errorSeen.set(id, error)
        if (before === undefined || before !== null || error === null) return

        recentFailureAt.set(id, Date.now())
        const cfg = getSettings()
        if (!cfg.enabled || !cfg.failure) return
        const row = sessions.list.getSnapshot().byId[id as SessionKey]
        if (cfg.ignoreSubagents && row?.origin === 'subagent') return
        if (isMutedSession(cfg, id)) return
        const title = row?.displayTitle ?? id
        const cwd = row?.cwd
        const failureEvent: CompletionEvent = {
          kind: 'failure',
          sessionId: id,
          title,
          ...(typeof cwd === 'string' && cwd !== '' ? { cwd } : {}),
          message: error,
        }
        const decision = evaluateRules(toRuleInput(failureEvent), {
          minDurationSeconds: cfg.minDurationSeconds,
          rules: cfg.rules,
        })
        if (!decision.allow) return
        if (isQuietTime(cfg) && !decision.bypassQuiet) return
        const isMain = (row?.retainedBy?.mainView ?? 0) > 0
        if (!isWindowFocused()) {
          unfocusedFinishedIds.add(id)
          syncTitleBadge()
        }
        dispatchEvent(failureEvent, cfg, decision, isMain)
      }
      errorUnsubs.set(id, face.subscribe(onSnapshot))
      onSnapshot()
    }
  }

  let prev: SnapshotView | null = null
  let inited = false

  /** One reconcile pass over the three sources. */
  const reconcileOnce = (): void => {
    const list = sessions.list.getSnapshot()
    const status = ui.sessionStatus.getSnapshot()
    const cfg = getSettings()

    const inList = new Set<string>(Object.keys(list.byId))
    for (const id of activeSessions) if (!inList.has(id)) activeSessions.delete(id)
    for (const id of runningSince.keys()) if (!inList.has(id)) runningSince.delete(id)

    const now = Date.now()
    const statusRunning = new Map<string, boolean>()
    for (const [id, value] of status) {
      if (value.running !== undefined) statusRunning.set(id, value.running)
    }
    for (const id of inList) {
      const running = statusRunning.get(id) ?? list.byId[id as SessionKey]?.running ?? false
      if (running) {
        activeSessions.add(id)
        if (!runningSince.has(id)) runningSince.set(id, now)
      }
    }

    syncJobWatchers(cfg.allSessions ? inList : activeSessions)
    syncErrorWatchers()

    const next = toSnapshotView(list, status, jobs.state.getSnapshot())
    latestSnapshot = next

    // Wait for the initial Session list hydration (`phase === 'ready'`) before
    // firing diff events so reconnecting/booting never replays settled turns.
    if (list.phase !== 'ready') {
      prev = next
      syncTitleBadge()
      return
    }
    if (!inited) {
      // First ready observation only establishes a baseline — page load never
      // replays history for every already-settled task.
      prev = next
      inited = true
      syncTitleBadge()
      return
    }

    const events = diffCompletions(prev, next)
    prev = next

    for (const [id, row] of Object.entries(next.sessions)) {
      if (!row.running && events.every((event) => !(event.kind === 'turn' && event.sessionId === id))) {
        runningSince.delete(id)
      }
    }

    // Keep client watchdog aligned with live running & pending-interaction state.
    for (const id of [...trackedWatchdogIds]) {
      if (next.sessions[id] === undefined) {
        trackedWatchdogIds.delete(id)
        watchdog.removeSession(id)
      }
    }
    for (const [id, row] of Object.entries(next.sessions)) {
      if (cfg.ignoreSubagents && row.isSubagent) continue
      trackedWatchdogIds.add(id)
      const meta = { title: row.title, cwd: row.cwd }
      if (row.running) watchdog.markRunning(id, meta)
      else watchdog.markIdle(id)
      if (row.pending !== undefined) {
        watchdog.markPending(id, row.pending.key, row.pending.kind, meta)
      } else {
        watchdog.clearPending(id)
      }
    }

    if (events.length === 0) {
      syncTitleBadge()
      return
    }

    const focused = isWindowFocused()
    for (const event of events) {
      const row = next.sessions[event.sessionId]
      const isSubagent = row?.isSubagent === true
      const isMain = row?.isMainView === true

      if (event.kind === 'turn') {
        const startedAt = runningSince.get(event.sessionId)
        runningSince.delete(event.sessionId)
        if (startedAt !== undefined) {
          event.durationMs = Math.max(0, now - startedAt)
        }
      }

      if (event.kind !== 'job' && cfg.ignoreSubagents && isSubagent) continue

      if (event.kind === 'turn') {
        const failedRecently = now - (recentFailureAt.get(event.sessionId) ?? -Infinity) <= FAILURE_COALESCE_MS
        const liveError = sessions.binding(event.sessionId as SessionKey)?.session.getSnapshot().lastAgentError
        if (failedRecently || (liveError !== undefined && liveError !== null)) continue
      }

      if (!cfg.enabled) continue
      if (event.kind === 'turn' && !cfg.turn) continue
      if (event.kind === 'review' && !cfg.review) continue
      if (event.kind === 'failure' && !cfg.failure) continue
      if (event.kind === 'job') {
        const failed = event.job.status === 'failed' || event.job.status === 'killed'
        if (failed && !cfg.failure) continue
        if (!failed && !cfg.job) continue
      }
      if (isMutedSession(cfg, event.sessionId)) continue

      const decision = evaluateRules(toRuleInput(event), {
        minDurationSeconds: cfg.minDurationSeconds,
        rules: cfg.rules,
      })
      if (!decision.allow) continue
      if (isQuietTime(cfg) && !decision.bypassQuiet) continue

      if (!focused && (event.kind === 'turn' || event.kind === 'review')) {
        unfocusedFinishedIds.add(event.sessionId)
      }

      dispatchEvent(event, cfg, decision, isMain)
    }

    syncTitleBadge()
  }

  // One subscription can make another fire (opening a job stream publishes a
  // roster). Collapse that cascade into a bounded re-run instead of recursing.
  let reconciling = false
  let queued = false
  const reconcile = (): void => {
    if (reconciling) {
      queued = true
      return
    }
    reconciling = true
    try {
      reconcileOnce()
    } finally {
      reconciling = false
    }
    if (queued) {
      queued = false
      reconcile()
    }
  }

  ctx.effect(() => {
    // Unlock Web Audio and request OS notification permission on first gesture.
    const disposeAudioUnlock = ensureAudioUnlock()

    const unsubscribers = [
      sessions.list.subscribe(reconcile),
      ui.sessionStatus.subscribe(reconcile),
      jobs.state.subscribe(reconcile),
      subscribeSettings(() => {
        reconcile()
        syncTitleBadge()
      }),
    ]

    const onWindowFocusChange = (): void => {
      syncTitleBadge()
      const focused = isWindowFocused()
      if (!focused) {
        if (awaySince === null) awaySince = Date.now()
        return
      }
      ackFocusedMainSessions()
      if (awaySince === null) return
      const leftAt = awaySince
      awaySince = null
      const cfg = getSettings()
      if (!cfg.enabled) return
      const awayEntries = getInboxEntries().filter(
        (entry) => entry.status === 'unread' && entry.createdAt >= leftAt,
      )
      if (awayEntries.length < 2) return
      const digest = buildCatchUpDigest(awayEntries, 3)
      const lang = activeLocaleLang()
      const parts: string[] = []
      if (digest.counts.failure > 0) parts.push(lang === 'zh' ? `${digest.counts.failure} 失败` : `${digest.counts.failure} failed`)
      if (digest.counts.anomaly > 0) parts.push(lang === 'zh' ? `${digest.counts.anomaly} 异常` : `${digest.counts.anomaly} anomaly`)
      if (digest.counts.review > 0) parts.push(lang === 'zh' ? `${digest.counts.review} 审核` : `${digest.counts.review} review`)
      if (digest.counts.job > 0) parts.push(lang === 'zh' ? `${digest.counts.job} 后台` : `${digest.counts.job} job`)
      if (digest.counts.turn > 0) parts.push(lang === 'zh' ? `${digest.counts.turn} 完成` : `${digest.counts.turn} turn`)
      const highlightsText = digest.highlights
        .map((item) => item.body || item.title)
        .filter((item) => item !== '')
        .slice(0, 3)
        .join(' · ')
      const countPrefix = lang === 'zh'
        ? `${digest.totalUnread} 条未读`
        : `${digest.totalUnread} unread`
      const summaryLine = parts.length > 0
        ? `${countPrefix}（${parts.join(lang === 'zh' ? '、' : ', ')}）`
        : countPrefix
      const bodyText = highlightsText !== '' ? `${summaryLine} — ${highlightsText}` : summaryLine
      const digestTitle = t('settings.digestAwayTitle')
      const digestSessionId = digest.highlights[0]?.sessionId ?? 'digest'
      const digestEvent: CompletionEvent = digest.counts.failure > 0
        ? { kind: 'failure', sessionId: digestSessionId, title: digestTitle, message: bodyText }
        : { kind: 'turn', sessionId: digestSessionId, title: digestTitle }
      notifyEvent(
        digestEvent,
        {
          ...optionsFor(cfg),
          toast: true,
          browser: false,
          sound: 'off',
          templateTitle: digestTitle,
          templateBody: bodyText,
        },
        t,
      )
    }
    const hasWindow = typeof window !== 'undefined' && typeof window.addEventListener === 'function'
    const hasDoc = typeof document !== 'undefined' && typeof document.addEventListener === 'function'
    if (hasWindow) {
      window.addEventListener('focus', onWindowFocusChange)
      window.addEventListener('blur', onWindowFocusChange)
    }
    if (hasDoc) {
      document.addEventListener('visibilitychange', onWindowFocusChange)
    }

    const titleEl = typeof document !== 'undefined' ? document.querySelector('title') : null
    const titleObserver = titleEl !== null && typeof MutationObserver === 'function'
      ? new MutationObserver(() => {
          if (!titleSyncing && latestSnapshot !== null) syncTitleBadge()
        })
      : null
    if (titleObserver !== null && titleEl !== null) {
      titleObserver.observe(titleEl, { childList: true, characterData: true, subtree: true })
    }

    const watchdogTimer = setInterval(() => watchdog.tick(), WATCHDOG_TICK_MS)

    reconcile()
    return () => {
      clearInterval(watchdogTimer)
      watchdog.clear()
      trackedWatchdogIds.clear()
      disposeAudioUnlock()
      for (const unsubscribe of unsubscribers) unsubscribe()
      if (hasWindow) {
        window.removeEventListener('focus', onWindowFocusChange)
        window.removeEventListener('blur', onWindowFocusChange)
      }
      if (hasDoc) {
        document.removeEventListener('visibilitychange', onWindowFocusChange)
      }
      titleObserver?.disconnect()
      if (appliedTitleBadge && typeof document !== 'undefined' && typeof document.title === 'string') {
        const clean = stripTitleBadge(document.title)
        if (document.title !== clean) {
          titleSyncing = true
          try {
            document.title = clean
          } finally {
            titleSyncing = false
          }
        }
        appliedTitleBadge = false
      }
      for (const stop of jobWatchers.values()) stop()
      jobWatchers.clear()
      for (const unsubscribe of errorUnsubs.values()) unsubscribe()
      errorUnsubs.clear()
      errorSeen.clear()
      unfocusedFinishedIds.clear()
      recentFailureAt.clear()
      runningSince.clear()
      deliveryCoalescer.dispose()
    }
  }, 'task-notify: watcher')
}
