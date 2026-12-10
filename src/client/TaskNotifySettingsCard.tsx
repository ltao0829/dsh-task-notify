/**
 * The task-notify settings page: Powertools-inspired grouped cards over the
 * localStorage-backed settings store, contributed to the Plugins settings
 * section's `settings.plugins.tab` seat.
 *
 * Uses native controls + CSS Modules styled with DSH 0.2 theme tokens so the
 * client bundle never requires any module outside `build/platform-modules.json`.
 */

import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import {
  fetchWebhookSummary,
  getHostBridgeStatus,
  getWebhookSummary,
  saveWebhookConfig,
  subscribeHostBridgeStatus,
  subscribeWebhookSummary,
  testWebhookDelivery,
  triggerHostTestNotification,
} from './host-bridge.ts'
import type { SettingsCardKey, TaskNotifyTranslate } from './locales.ts'
import {
  buildCatchUpDigest,
  clampCoalesceWindowSeconds,
  MAX_COALESCE_WINDOW_SECONDS,
} from '../shared/inbox.ts'
import {
  clampMinDurationSeconds,
  createPresetRule,
  MAX_MIN_DURATION_SECONDS,
  MAX_ROUTING_RULES,
  MAX_RULE_DURATION_SECONDS,
  pathBasename,
  type RulePresetId,
} from '../shared/rules.ts'
import {
  clampCompactionBurst,
  clampPendingStaleMinutes,
  clampStallMinutes,
  clampToolErrorStreak,
  MAX_COMPACTION_BURST,
  MAX_PENDING_STALE_MINUTES,
  MAX_STALL_MINUTES,
  MAX_TOOL_ERROR_STREAK,
} from '../shared/watchdog.ts'
import {
  clampEscalationDelayMinutes,
  clampEscalationMaxAttempts,
  clampEscalationRepeatMinutes,
  ESCALATION_DELAY_MAX_MINUTES,
  ESCALATION_DELAY_MIN_MINUTES,
  ESCALATION_MAX_ATTEMPTS_MAX,
  ESCALATION_MAX_ATTEMPTS_MIN,
  ESCALATION_REPEAT_MAX_MINUTES,
  ESCALATION_REPEAT_MIN_MINUTES,
  type EscalationScope,
  type WebhookFormat,
} from '../shared/escalation.ts'
import { clearInbox, getInboxEntries, markInboxRead, subscribeInbox } from './inbox.ts'
import {
  exportSettingsJson,
  getSettings,
  importSettingsJson,
  isQuietTime,
  isSafeSoundUrl,
  resetSettings,
  setSetting,
  subscribeSettings,
  type FocusPolicy,
  type OsChannelMode,
  type RoutingRule,
  type RuleAction,
  type RuleEventKind,
  type SettingsImportErrorCode,
  type SoundMode,
  type TaskNotifySettings,
  type ToastPosition,
} from './settings.ts'
import {
  previewNotification,
  previewSound,
  requestBrowserNotificationPermission,
  resolveNotification,
  willUseBrowserNotification,
} from './notify.ts'
import styles from './TaskNotifySettingsCard.module.css'

export type { TaskNotifySettings }

/** Props the renderer binds for the task-notify settings page. */
export type TaskNotifySettingsCardProps = PropsRuntime<'settings.plugins.tab'> & PropsLocale<'task-notify'>

interface RowSpec {
  key: BooleanSettingKey
  label: SettingsCardKey
  hint: SettingsCardKey
  sub?: boolean
}

type BooleanSettingKey =
  | 'enabled'
  | 'turn'
  | 'job'
  | 'allSessions'
  | 'review'
  | 'failure'
  | 'anomaly'
  | 'ignoreSubagents'
  | 'escalationEnabled'
  | 'escalationRepeatLocalOs'
  | 'browser'
  | 'titleBadge'

const EVENT_ROWS: readonly RowSpec[] = [
  { key: 'turn', label: 'settings.turn', hint: 'settings.turnHint' },
  { key: 'job', label: 'settings.job', hint: 'settings.jobHint' },
  { key: 'allSessions', label: 'settings.allSessions', hint: 'settings.allSessionsHint', sub: true },
  { key: 'review', label: 'settings.review', hint: 'settings.reviewHint' },
  { key: 'failure', label: 'settings.failure', hint: 'settings.failureHint' },
  { key: 'anomaly', label: 'settings.anomaly', hint: 'settings.anomalyHint' },
  { key: 'ignoreSubagents', label: 'settings.ignoreSubagents', hint: 'settings.ignoreSubagentsHint' },
]

const CHANNEL_ROWS: readonly RowSpec[] = [
  { key: 'browser', label: 'settings.browser', hint: 'settings.browserHint' },
  { key: 'titleBadge', label: 'settings.titleBadge', hint: 'settings.titleBadgeHint' },
]

const SOUND_OPTIONS: ReadonlyArray<{ value: SoundMode; label: SettingsCardKey }> = [
  { value: 'off', label: 'settings.soundOff' },
  { value: 'single', label: 'settings.soundSingle' },
  { value: 'double', label: 'settings.soundDouble' },
  { value: 'chime', label: 'settings.soundChime' },
  { value: 'custom', label: 'settings.soundCustom' },
]

const POSITION_OPTIONS: ReadonlyArray<{ value: ToastPosition; label: SettingsCardKey }> = [
  { value: 'bottom-right', label: 'settings.toastBottomRight' },
  { value: 'bottom-left', label: 'settings.toastBottomLeft' },
  { value: 'top-right', label: 'settings.toastTopRight' },
  { value: 'top-left', label: 'settings.toastTopLeft' },
]

const FOCUS_OPTIONS: ReadonlyArray<{ value: FocusPolicy; label: SettingsCardKey }> = [
  { value: 'always', label: 'settings.focusAlways' },
  { value: 'background-session', label: 'settings.focusBackgroundSession' },
  { value: 'unfocused', label: 'settings.focusUnfocused' },
]

const OS_CHANNEL_OPTIONS: ReadonlyArray<{ value: OsChannelMode; label: SettingsCardKey }> = [
  { value: 'auto', label: 'settings.osChannelAuto' },
  { value: 'host', label: 'settings.osChannelHost' },
  { value: 'browser', label: 'settings.osChannelBrowser' },
]

const PLACEHOLDERS = ['{title}', '{session}', '{kind}', '{cwd}', '{duration}'] as const
const MAX_VISIBLE_INBOX = 12

type InboxFilter = 'all' | 'unread' | 'failure' | 'anomaly' | 'review'

const INBOX_FILTERS: ReadonlyArray<{ value: InboxFilter; label: SettingsCardKey }> = [
  { value: 'all', label: 'settings.inboxFilterAll' },
  { value: 'unread', label: 'settings.inboxFilterUnread' },
  { value: 'failure', label: 'settings.inboxFilterFailure' },
  { value: 'anomaly', label: 'settings.inboxFilterAnomaly' },
  { value: 'review', label: 'settings.inboxFilterReview' },
]

const RULE_KIND_OPTIONS: ReadonlyArray<{ value: RuleEventKind; label: SettingsCardKey }> = [
  { value: 'turn', label: 'settings.ruleKindTurn' },
  { value: 'job', label: 'settings.ruleKindJob' },
  { value: 'review', label: 'settings.ruleKindReview' },
  { value: 'failure', label: 'settings.ruleKindFailure' },
  { value: 'anomaly', label: 'settings.ruleKindAnomaly' },
]

const RULE_ACTION_OPTIONS: ReadonlyArray<{ value: RuleAction; label: SettingsCardKey }> = [
  { value: 'silent', label: 'settings.ruleActionSilent' },
  { value: 'toast-only', label: 'settings.ruleActionToastOnly' },
  { value: 'standard', label: 'settings.ruleActionStandard' },
  { value: 'urgent', label: 'settings.ruleActionUrgent' },
]

const ESCALATION_SCOPE_OPTIONS: ReadonlyArray<{ value: EscalationScope; label: SettingsCardKey }> = [
  { value: 'urgent-only', label: 'settings.escalationScopeUrgentOnly' },
  { value: 'important', label: 'settings.escalationScopeImportant' },
  { value: 'all', label: 'settings.escalationScopeAll' },
]

const WEBHOOK_FORMAT_OPTIONS: ReadonlyArray<{ value: WebhookFormat; label: SettingsCardKey }> = [
  { value: 'generic', label: 'settings.webhookFormatGeneric' },
  { value: 'bark', label: 'settings.webhookFormatBark' },
  { value: 'feishu', label: 'settings.webhookFormatFeishu' },
  { value: 'dingtalk', label: 'settings.webhookFormatDingtalk' },
  { value: 'wecom', label: 'settings.webhookFormatWecom' },
  { value: 'slack', label: 'settings.webhookFormatSlack' },
]

const MIN_SECONDS = 3
const MAX_SECONDS = 15
const MAX_RECENT_SESSION_CHIPS = 8

function clampSeconds(raw: string): number {
  const value = Number(raw)
  if (raw === '' || !Number.isFinite(value)) return 5
  return Math.min(MAX_SECONDS, Math.max(MIN_SECONDS, Math.round(value)))
}

function readPermission(): NotificationPermission | 'unsupported' {
  if (typeof Notification === 'undefined') return 'unsupported'
  return Notification.permission
}

function importErrorKey(code: SettingsImportErrorCode): SettingsCardKey {
  switch (code) {
    case 'empty-file': return 'settings.errEmptyFile'
    case 'too-large': return 'settings.errTooLarge'
    case 'invalid-json': return 'settings.errInvalidJson'
    case 'invalid-data': return 'settings.errInvalidData'
    case 'invalid-format': return 'settings.errInvalidFormat'
    case 'unsupported-version': return 'settings.errUnsupportedVersion'
    case 'missing-settings': return 'settings.errMissingSettings'
  }
}

function Card(props: { title: string; right?: ReactNode; disabled?: boolean; children: ReactNode }) {
  return (
    <div className={styles.card} data-disabled={props.disabled ? 'true' : undefined}>
      <div className={styles.cardHead}>
        <h3 className={styles.cardTitle}>{props.title}</h3>
        {props.right ?? null}
      </div>
      <div className={styles.cardBody}>{props.children}</div>
    </div>
  )
}

function SwitchRow(props: {
  settingKey: BooleanSettingKey | 'quietEnabled'
  label: string
  hint: string
  checked: boolean
  sub?: boolean
  onToggle: (next: boolean) => void
}) {
  return (
    <label className={`${styles.row} ${styles.toggleRow}${props.sub ? ` ${styles.subRow}` : ''}`}>
      <span className={styles.rowText}>
        <span className={styles.label}>{props.label}</span>
        <span className={styles.hint}>{props.hint}</span>
      </span>
      <input
        type="checkbox"
        data-setting={props.settingKey}
        className={styles.switch}
        checked={props.checked}
        onChange={(event) => props.onToggle(event.target.checked)}
      />
    </label>
  )
}

export interface RecentSessionItem {
  id: string
  title: string
}

function sameRecentSessions(left: readonly RecentSessionItem[], right: readonly RecentSessionItem[]): boolean {
  if (left.length !== right.length) return false
  for (let i = 0; i < left.length; i++) {
    if (left[i]!.id !== right[i]!.id || left[i]!.title !== right[i]!.title) return false
  }
  return true
}

function selectRecentSessions(list: {
  ids: readonly string[]
  byId: Record<string, { id: string; displayTitle: string; origin?: string }>
}): RecentSessionItem[] {
  const out: RecentSessionItem[] = []
  for (const id of list.ids) {
    const row = list.byId[id]
    if (row === undefined || row.origin === 'subagent') continue
    out.push({ id: row.id, title: row.displayTitle || row.id })
    if (out.length >= MAX_RECENT_SESSION_CHIPS) break
  }
  return out
}

/**
 * Render the task-notify settings page.
 * @param props - runtime hooks and locale copy injected by the slot renderer.
 * @returns the settings page body.
 */
export function TaskNotifySettingsCard(props: TaskNotifySettingsCardProps) {
  const t = props.t as TaskNotifyTranslate
  const settings = useSyncExternalStore(subscribeSettings, getSettings)
  const hostStatus = useSyncExternalStore(subscribeHostBridgeStatus, getHostBridgeStatus)
  const webhookSummary = useSyncExternalStore(subscribeWebhookSummary, getWebhookSummary)
  const inboxEntries = useSyncExternalStore(subscribeInbox, getInboxEntries)
  // DSH runtime supplies `useSessions` consistently; unit tests without the
  // full DSH provider omit it. The presence check stays invariant per mount.
  const recentSessions: RecentSessionItem[] = typeof props.useSessions === 'function'
    ? props.useSessions(selectRecentSessions, sameRecentSessions)
    : []

  const [permission, setPermission] = useState<NotificationPermission | 'unsupported'>(readPermission)
  const [mutedDraft, setMutedDraft] = useState(() => getSettings().mutedSessions.join('\n'))
  const [activeTemplateTarget, setActiveTemplateTarget] = useState<'title' | 'body'>('body')
  const [inboxFilter, setInboxFilter] = useState<InboxFilter>('all')
  const [configFeedback, setConfigFeedback] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null)
  const [webhookUrlDraft, setWebhookUrlDraft] = useState('')
  const [webhookSecretDraft, setWebhookSecretDraft] = useState('')
  const [webhookFormatOverride, setWebhookFormatOverride] = useState<WebhookFormat | null>(null)
  const [webhookFeedback, setWebhookFeedback] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null)
  const importInputRef = useRef<HTMLInputElement | null>(null)
  const effectiveWebhookFormat: WebhookFormat = webhookFormatOverride ?? webhookSummary?.format ?? 'generic'

  useEffect(() => {
    if (webhookSummary === null) void fetchWebhookSummary()
  }, [])
  const digest = buildCatchUpDigest(inboxEntries)
  const visibleInbox = inboxEntries
    .filter((entry) => {
      if (inboxFilter === 'unread') return entry.status === 'unread'
      if (inboxFilter === 'failure') return entry.kind === 'failure'
      if (inboxFilter === 'anomaly') return entry.kind === 'anomaly'
      if (inboxFilter === 'review') return entry.kind === 'review'
      return true
    })
    .slice(0, MAX_VISIBLE_INBOX)

  useEffect(() => {
    // Keep textarea draft aligned when `mutedSessions` changes externally
    // (via session chips, import, reset, or cross-tab sync), while preserving
    // trailing newlines mid-typing when the normalized ID lists still match.
    const draftIds = mutedDraft.split('\n').map((line) => line.trim()).filter((line) => line !== '')
    const same =
      draftIds.length === settings.mutedSessions.length &&
      draftIds.every((id, index) => id === settings.mutedSessions[index])
    if (!same) {
      setMutedDraft(settings.mutedSessions.join('\n'))
    }
  }, [settings.mutedSessions])

  const quietActive = isQuietTime(settings)
  const statusPill = !settings.enabled
    ? { tone: 'muted' as const, label: t('settings.statusPaused') }
    : quietActive
      ? { tone: 'warn' as const, label: t('settings.statusQuietNow') }
      : { tone: 'ok' as const, label: t('settings.statusActive') }

  const permPill = permission === 'granted'
    ? { tone: 'ok' as const, label: t('settings.permGranted') }
    : permission === 'denied'
      ? { tone: 'error' as const, label: t('settings.permDenied') }
      : permission === 'default'
        ? { tone: 'warn' as const, label: t('settings.permDefault') }
        : { tone: 'muted' as const, label: t('settings.permUnsupported') }

  const preview = resolveNotification(
    {
      kind: 'turn',
      sessionId: 'sess-demo',
      title: t('settings.previewSampleTitle'),
      cwd: '/workspace/dsh-app',
      durationMs: 42_000,
    },
    { templateTitle: settings.templateTitle, templateBody: settings.templateBody },
    t,
  )

  const requestPermission = async (): Promise<void> => {
    const next = await requestBrowserNotificationPermission()
    setPermission(next)
  }

  const toggleMutedSession = (id: string): void => {
    const exists = settings.mutedSessions.includes(id)
    const next = exists
      ? settings.mutedSessions.filter((item) => item !== id)
      : [...settings.mutedSessions, id]
    setSetting('mutedSessions', next)
    setMutedDraft(next.join('\n'))
  }

  const updateRule = (id: string, patch: Partial<RoutingRule>): void => {
    setSetting(
      'rules',
      settings.rules.map((rule) => (rule.id === id ? { ...rule, ...patch } : rule)),
    )
  }

  const toggleRuleKind = (rule: RoutingRule, kind: RuleEventKind): void => {
    const current = rule.kinds ?? []
    const next = current.includes(kind)
      ? current.filter((item) => item !== kind)
      : [...current, kind]
    updateRule(rule.id, { kinds: next.length === 0 || next.length === RULE_KIND_OPTIONS.length ? undefined : next })
  }

  const moveRule = (index: number, delta: -1 | 1): void => {
    const target = index + delta
    if (target < 0 || target >= settings.rules.length) return
    const next = [...settings.rules]
    const [item] = next.splice(index, 1)
    if (item === undefined) return
    next.splice(target, 0, item)
    setSetting('rules', next)
  }

  const removeRule = (id: string): void => {
    setSetting('rules', settings.rules.filter((rule) => rule.id !== id))
  }

  const addCustomRule = (): void => {
    if (settings.rules.length >= MAX_ROUTING_RULES) return
    const existing = new Set(settings.rules.map((r) => r.id))
    let seq = settings.rules.length + 1
    while (existing.has(`rule-${seq}`)) seq++
    setSetting('rules', [
      ...settings.rules,
      { id: `rule-${seq}`, name: '', enabled: true, action: 'standard' },
    ])
  }

  const addPresetRule = (preset: RulePresetId): void => {
    if (settings.rules.length >= MAX_ROUTING_RULES) return
    const labelKey = preset === 'urgent-failure'
      ? 'settings.rulePresetUrgentFailure'
      : preset === 'error-keywords'
        ? 'settings.rulePresetErrorKeywords'
        : 'settings.rulePresetQuietSandbox'
    const label = t(labelKey).replace(/^\+\s*/, '')
    setSetting('rules', [
      ...settings.rules,
      createPresetRule(preset, settings.rules.map((r) => r.id), label),
    ])
  }

  const insertPlaceholder = (token: string): void => {
    if (activeTemplateTarget === 'title') {
      setSetting('templateTitle', `${settings.templateTitle}${token}`)
    } else {
      setSetting('templateBody', `${settings.templateBody}${token}`)
    }
  }

  const handleExport = (): void => {
    const json = exportSettingsJson()
    const hasBlob = typeof Blob === 'function' && typeof URL?.createObjectURL === 'function'
    const url = hasBlob
      ? URL.createObjectURL(new Blob([json], { type: 'application/json;charset=utf-8' }))
      : `data:application/json;charset=utf-8,${encodeURIComponent(json)}`
    const link = document.createElement('a')
    link.href = url
    link.download = 'dsh-task-notify-settings.json'
    link.style.display = 'none'
    document.body.appendChild(link)
    link.click()
    link.remove()
    if (url.startsWith('blob:')) {
      window.setTimeout(() => {
        try {
          URL.revokeObjectURL(url)
        } catch {
          // ignore
        }
      }, 1500)
    }
    setConfigFeedback({ tone: 'ok', text: t('settings.statusExported') })
  }

  const handleImportFile = async (event: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
    const input = event.target
    const file = input.files?.[0]
    try {
      input.value = ''
    } catch {
      // ignore in mocked inputs
    }
    if (file === undefined) return
    const rawText = typeof file.text === 'function'
      ? await file.text()
      : await new Promise<string>((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '')
          reader.onerror = () => reject(reader.error ?? new Error('Read failed'))
          reader.readAsText(file)
        })
    const result = importSettingsJson(rawText)
    if (result.ok) {
      setMutedDraft(result.settings.mutedSessions.join('\n'))
      setConfigFeedback({ tone: 'ok', text: t('settings.statusImported') })
    } else {
      setConfigFeedback({
        tone: 'error',
        text: `${t('settings.statusImportError')}: ${t(importErrorKey(result.code))}`,
      })
    }
  }

  const handleReset = (): void => {
    resetSettings()
    setMutedDraft('')
    setConfigFeedback({ tone: 'ok', text: t('settings.statusReset') })
  }

  const urlUnsafe = settings.soundMode === 'custom' && !isSafeSoundUrl(settings.soundUrl)

  return (
    <section className={styles.page} aria-label={t('settings.title')}>
      <div className={styles.header}>
        <div className={styles.headerText}>
          <div className={styles.title}>{t('settings.title')}</div>
          <div className={styles.desc}>{t('settings.description')}</div>
        </div>
        <div className={styles.headerActions}>
          <span className={styles.pill} data-tone={statusPill.tone} data-testid="tn-status-pill">
            <span className={styles.pillDot} />
            {statusPill.label}
          </span>
          <span className={styles.pill} data-tone={permPill.tone} data-testid="tn-perm-pill">
            <span className={styles.pillDot} />
            {permPill.label}
            {permission === 'default' ? (
              <button
                type="button"
                className={styles.pillAction}
                data-action="request-permission"
                onClick={() => { void requestPermission() }}
              >
                {t('settings.permRequest')}
              </button>
            ) : null}
          </span>
          {hostStatus?.hostNativeAvailable ? (
            <span className={styles.pill} data-tone="ok" data-testid="tn-host-pill">
              <span className={styles.pillDot} />
              {`${t('settings.hostConnected')} (${hostStatus.platform})`}
            </span>
          ) : null}
          <button
            type="button"
            className={`${styles.btn} ${styles.btnPrimary}`}
            data-action="test-notify"
            onClick={() => {
              const hostNativeAvailable = hostStatus?.hostNativeAvailable === true
              const previewOptions = {
                browser: settings.browser,
                osChannel: settings.osChannel,
                hostNativeAvailable,
                sound: settings.soundMode,
                soundUrl: settings.soundUrl,
                volume: settings.volume,
                toastPosition: settings.toastPosition,
                toastSeconds: settings.toastSeconds,
                templateTitle: settings.templateTitle,
                templateBody: settings.templateBody,
              }
              previewNotification(previewOptions, t)
              if (
                settings.browser
                && hostNativeAvailable
                && settings.osChannel !== 'browser'
                && !willUseBrowserNotification(previewOptions)
              ) {
                void triggerHostTestNotification({ title: preview.title, body: preview.body })
              }
            }}
          >
            {t('settings.testNotify')}
          </button>
        </div>
      </div>

      <div className={styles.card}>
        <div className={styles.cardBody}>
          <SwitchRow
            settingKey="enabled"
            label={t('settings.enabled')}
            hint={t('settings.enabledHint')}
            checked={settings.enabled}
            onToggle={(on) => setSetting('enabled', on)}
          />
        </div>
      </div>

      <Card
        title={t('settings.group.inbox')}
        right={inboxEntries.length > 0 ? (
          <div className={styles.controlsInline}>
            {digest.totalUnread > 0 ? (
              <button
                type="button"
                className={styles.btn}
                data-action="inbox-mark-all"
                onClick={() => markInboxRead()}
              >
                {t('settings.inboxMarkAllRead')}
              </button>
            ) : null}
            <button
              type="button"
              className={styles.btn}
              data-action="inbox-clear"
              onClick={() => clearInbox()}
            >
              {t('settings.inboxClear')}
            </button>
          </div>
        ) : undefined}
      >
        <div className={styles.fieldBlock}>
          <div className={styles.inboxSummary} data-testid="tn-inbox-digest">
            {digest.totalUnread > 0 ? (
              <>
                <span className={styles.pill} data-tone="warn">
                  <span className={styles.pillDot} />
                  {`${digest.totalUnread} ${t('settings.inboxUnread')}`}
                </span>
                <span className={styles.pill}>
                  {`${digest.sessionsAffected} ${t('settings.inboxSessions')}`}
                </span>
                {digest.counts.failure > 0 ? (
                  <span className={styles.pill} data-tone="error">
                    {`${digest.counts.failure} ${t('settings.inboxFilterFailure')}`}
                  </span>
                ) : null}
                {digest.counts.anomaly > 0 ? (
                  <span className={styles.pill} data-tone="warn">
                    {`${digest.counts.anomaly} ${t('settings.inboxFilterAnomaly')}`}
                  </span>
                ) : null}
                {digest.counts.review > 0 ? (
                  <span className={styles.pill} data-tone="warn">
                    {`${digest.counts.review} ${t('settings.inboxFilterReview')}`}
                  </span>
                ) : null}
                {digest.urgentCount > 0 ? (
                  <span className={styles.pill} data-tone="error">
                    {`${digest.urgentCount} ${t('settings.inboxUrgent')}`}
                  </span>
                ) : null}
              </>
            ) : (
              <span className={styles.hint}>
                {inboxEntries.length === 0 ? t('settings.inboxEmpty') : t('settings.inboxAllRead')}
              </span>
            )}
          </div>

          {inboxEntries.length > 0 ? (
            <>
              <div className={styles.chips}>
                {INBOX_FILTERS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    className={`${styles.chipBtn} ${styles.ruleKindChip}`}
                    data-inbox-filter={opt.value}
                    aria-pressed={inboxFilter === opt.value}
                    onClick={() => setInboxFilter(opt.value)}
                  >
                    {t(opt.label)}
                  </button>
                ))}
              </div>
              <div className={styles.inboxList} data-testid="tn-inbox-list">
                {visibleInbox.map((entry) => {
                  const cwdTag = pathBasename(entry.cwd)
                  const clock = new Date(entry.createdAt).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  })
                  return (
                    <div
                      key={entry.id}
                      className={`${styles.inboxItem}${entry.status === 'unread' ? ` ${styles.inboxItemUnread}` : ''}`}
                      data-inbox-item={entry.id}
                      data-severity={entry.kind}
                      data-status={entry.status}
                    >
                      <div className={styles.rowText}>
                        <div className={styles.previewTitle}>{entry.title}</div>
                        <div className={styles.previewBody}>{entry.body}</div>
                        <div className={styles.inboxMeta}>
                          <span>{clock}</span>
                          <span>{cwdTag || entry.sessionId}</span>
                        </div>
                      </div>
                      {entry.status === 'unread' ? (
                        <button
                          type="button"
                          className={styles.btn}
                          data-inbox-read={entry.id}
                          onClick={() => markInboxRead({ ids: [entry.id] })}
                        >
                          {t('settings.inboxMarkRead')}
                        </button>
                      ) : null}
                    </div>
                  )
                })}
              </div>
            </>
          ) : null}
        </div>
      </Card>

      <Card title={t('settings.group.events')} disabled={!settings.enabled}>
        {EVENT_ROWS.map((row) => (
          <SwitchRow
            key={row.key}
            settingKey={row.key}
            label={t(row.label)}
            hint={t(row.hint)}
            checked={settings[row.key]}
            sub={row.sub}
            onToggle={(on) => setSetting(row.key, on)}
          />
        ))}
      </Card>

      <Card title={t('settings.group.rules')} disabled={!settings.enabled}>
        <div className={styles.fieldBlock}>
          <div className={styles.fieldTop}>
            <span className={styles.rowText}>
              <label className={styles.label} htmlFor="tn-min-duration">{t('settings.minDuration')}</label>
              <span className={styles.hint}>{t('settings.minDurationHint')}</span>
            </span>
            <input
              id="tn-min-duration"
              type="number"
              data-setting="minDurationSeconds"
              className={`${styles.input} ${styles.numberInput}`}
              min={0}
              max={MAX_MIN_DURATION_SECONDS}
              step={1}
              value={settings.minDurationSeconds}
              onChange={(event) => {
                if (event.target.value === '') return
                const parsed = Number(event.target.value)
                if (Number.isFinite(parsed) && parsed >= 0 && parsed <= MAX_MIN_DURATION_SECONDS) {
                  setSetting('minDurationSeconds', Math.round(parsed))
                }
              }}
              onBlur={(event) => setSetting('minDurationSeconds', clampMinDurationSeconds(Number(event.target.value)))}
            />
          </div>
          <div className={styles.fieldTop}>
            <span className={styles.rowText}>
              <label className={styles.label} htmlFor="tn-coalesce-window">{t('settings.coalesceWindow')}</label>
              <span className={styles.hint}>{t('settings.coalesceWindowHint')}</span>
            </span>
            <input
              id="tn-coalesce-window"
              type="number"
              data-setting="coalesceWindowSeconds"
              className={`${styles.input} ${styles.numberInput}`}
              min={0}
              max={MAX_COALESCE_WINDOW_SECONDS}
              step={1}
              value={settings.coalesceWindowSeconds}
              onChange={(event) => {
                if (event.target.value === '') return
                const parsed = Number(event.target.value)
                if (Number.isFinite(parsed) && parsed >= 0 && parsed <= MAX_COALESCE_WINDOW_SECONDS) {
                  setSetting('coalesceWindowSeconds', Math.round(parsed))
                }
              }}
              onBlur={(event) => setSetting('coalesceWindowSeconds', clampCoalesceWindowSeconds(Number(event.target.value)))}
            />
          </div>
        </div>

        <div className={styles.fieldBlock}>
          <div className={styles.fieldTop}>
            <span className={styles.rowText}>
              <span className={styles.label}>{t('settings.rulesTitle')}</span>
              <span className={styles.hint}>{t('settings.rulesHint')}</span>
            </span>
          </div>
          <div className={styles.chips}>
            <button
              type="button"
              className={styles.btn}
              data-action="add-rule"
              onClick={addCustomRule}
            >
              {t('settings.ruleAdd')}
            </button>
            <button
              type="button"
              className={styles.chipBtn}
              data-rule-preset="urgent-failure"
              onClick={() => addPresetRule('urgent-failure')}
            >
              {t('settings.rulePresetUrgentFailure')}
            </button>
            <button
              type="button"
              className={styles.chipBtn}
              data-rule-preset="error-keywords"
              onClick={() => addPresetRule('error-keywords')}
            >
              {t('settings.rulePresetErrorKeywords')}
            </button>
            <button
              type="button"
              className={styles.chipBtn}
              data-rule-preset="quiet-sandbox"
              onClick={() => addPresetRule('quiet-sandbox')}
            >
              {t('settings.rulePresetQuietSandbox')}
            </button>
          </div>

          {settings.rules.length === 0 ? (
            <span className={styles.hint} data-testid="tn-rules-empty">{t('settings.rulesEmpty')}</span>
          ) : (
            <div className={styles.ruleList} data-testid="tn-rule-list">
              {settings.rules.map((rule, index) => (
                <div key={rule.id} className={styles.ruleItem} data-rule-item={rule.id}>
                  <div className={styles.ruleHead}>
                    <input
                      type="checkbox"
                      className={styles.switch}
                      data-rule-toggle={rule.id}
                      aria-label={rule.name || rule.id}
                      checked={rule.enabled}
                      onChange={(event) => updateRule(rule.id, { enabled: event.target.checked })}
                    />
                    <input
                      type="text"
                      className={`${styles.input} ${styles.ruleName}`}
                      data-rule-name={rule.id}
                      value={rule.name}
                      placeholder={t('settings.ruleNamePlaceholder')}
                      onChange={(event) => updateRule(rule.id, { name: event.target.value })}
                    />
                    <select
                      className={styles.select}
                      data-rule-action={rule.id}
                      aria-label={t('settings.ruleAction')}
                      value={rule.action}
                      onChange={(event) => updateRule(rule.id, { action: event.target.value as RuleAction })}
                    >
                      {RULE_ACTION_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>{t(opt.label)}</option>
                      ))}
                    </select>
                    <div className={styles.ruleActions}>
                      <button
                        type="button"
                        className={styles.btn}
                        data-rule-up={rule.id}
                        disabled={index === 0}
                        aria-label={t('settings.ruleMoveUp')}
                        onClick={() => moveRule(index, -1)}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className={styles.btn}
                        data-rule-down={rule.id}
                        disabled={index === settings.rules.length - 1}
                        aria-label={t('settings.ruleMoveDown')}
                        onClick={() => moveRule(index, 1)}
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        className={styles.btn}
                        data-rule-delete={rule.id}
                        onClick={() => removeRule(rule.id)}
                      >
                        {t('settings.ruleDelete')}
                      </button>
                    </div>
                  </div>
                  <div className={styles.chips}>
                    <span className={styles.hint}>{t('settings.ruleKinds')}</span>
                    {RULE_KIND_OPTIONS.map((opt) => {
                      const pressed = rule.kinds?.includes(opt.value) === true
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          className={`${styles.chipBtn} ${styles.ruleKindChip}`}
                          data-rule-kind={`${rule.id}:${opt.value}`}
                          aria-pressed={pressed}
                          onClick={() => toggleRuleKind(rule, opt.value)}
                        >
                          {t(opt.label)}
                        </button>
                      )
                    })}
                  </div>
                  <div className={styles.ruleGrid}>
                    <input
                      type="text"
                      className={styles.input}
                      data-rule-cwd={rule.id}
                      value={rule.cwdPattern ?? ''}
                      placeholder={t('settings.ruleCwdPlaceholder')}
                      onChange={(event) => updateRule(rule.id, { cwdPattern: event.target.value })}
                    />
                    <input
                      type="text"
                      className={styles.input}
                      data-rule-keyword={rule.id}
                      value={rule.keywordPattern ?? ''}
                      placeholder={t('settings.ruleKeywordPlaceholder')}
                      onChange={(event) => updateRule(rule.id, { keywordPattern: event.target.value })}
                    />
                    <input
                      type="number"
                      className={`${styles.input} ${styles.numberInput}`}
                      data-rule-min-sec={rule.id}
                      min={0}
                      max={MAX_RULE_DURATION_SECONDS}
                      step={1}
                      value={rule.minDurationSec ?? ''}
                      placeholder={t('settings.ruleMinSec')}
                      onChange={(event) => {
                        const raw = event.target.value
                        updateRule(rule.id, {
                          minDurationSec: raw === '' ? undefined : clampMinDurationSeconds(Number(raw), MAX_RULE_DURATION_SECONDS),
                        })
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </Card>

      <Card title={t('settings.group.watchdog')} disabled={!settings.enabled || !settings.anomaly}>
        <div className={styles.fieldBlock}>
          <div className={styles.fieldTop}>
            <span className={styles.rowText}>
              <label className={styles.label} htmlFor="tn-stall-minutes">{t('settings.stallMinutes')}</label>
              <span className={styles.hint}>{t('settings.stallMinutesHint')}</span>
            </span>
            <input
              id="tn-stall-minutes"
              type="number"
              data-setting="stallMinutes"
              className={`${styles.input} ${styles.numberInput}`}
              min={0}
              max={MAX_STALL_MINUTES}
              step={1}
              value={settings.stallMinutes}
              onChange={(event) => {
                if (event.target.value === '') return
                const parsed = Number(event.target.value)
                if (Number.isFinite(parsed) && parsed >= 0 && parsed <= MAX_STALL_MINUTES) {
                  setSetting('stallMinutes', Math.round(parsed))
                }
              }}
              onBlur={(event) => setSetting('stallMinutes', clampStallMinutes(Number(event.target.value)))}
            />
          </div>
          <div className={styles.fieldTop}>
            <span className={styles.rowText}>
              <label className={styles.label} htmlFor="tn-tool-error-streak">{t('settings.toolErrorStreak')}</label>
              <span className={styles.hint}>{t('settings.toolErrorStreakHint')}</span>
            </span>
            <input
              id="tn-tool-error-streak"
              type="number"
              data-setting="toolErrorStreak"
              className={`${styles.input} ${styles.numberInput}`}
              min={0}
              max={MAX_TOOL_ERROR_STREAK}
              step={1}
              value={settings.toolErrorStreak}
              onChange={(event) => {
                if (event.target.value === '') return
                const parsed = Number(event.target.value)
                if (Number.isFinite(parsed) && parsed >= 0 && parsed <= MAX_TOOL_ERROR_STREAK) {
                  setSetting('toolErrorStreak', Math.round(parsed))
                }
              }}
              onBlur={(event) => setSetting('toolErrorStreak', clampToolErrorStreak(Number(event.target.value)))}
            />
          </div>
          <div className={styles.fieldTop}>
            <span className={styles.rowText}>
              <label className={styles.label} htmlFor="tn-compaction-burst">{t('settings.compactionBurst')}</label>
              <span className={styles.hint}>{t('settings.compactionBurstHint')}</span>
            </span>
            <input
              id="tn-compaction-burst"
              type="number"
              data-setting="compactionBurst"
              className={`${styles.input} ${styles.numberInput}`}
              min={0}
              max={MAX_COMPACTION_BURST}
              step={1}
              value={settings.compactionBurst}
              onChange={(event) => {
                if (event.target.value === '') return
                const parsed = Number(event.target.value)
                if (Number.isFinite(parsed) && parsed >= 0 && parsed <= MAX_COMPACTION_BURST) {
                  setSetting('compactionBurst', Math.round(parsed))
                }
              }}
              onBlur={(event) => setSetting('compactionBurst', clampCompactionBurst(Number(event.target.value)))}
            />
          </div>
          <div className={styles.fieldTop}>
            <span className={styles.rowText}>
              <label className={styles.label} htmlFor="tn-pending-stale">{t('settings.pendingStaleMinutes')}</label>
              <span className={styles.hint}>{t('settings.pendingStaleMinutesHint')}</span>
            </span>
            <input
              id="tn-pending-stale"
              type="number"
              data-setting="pendingStaleMinutes"
              className={`${styles.input} ${styles.numberInput}`}
              min={0}
              max={MAX_PENDING_STALE_MINUTES}
              step={1}
              value={settings.pendingStaleMinutes}
              onChange={(event) => {
                if (event.target.value === '') return
                const parsed = Number(event.target.value)
                if (Number.isFinite(parsed) && parsed >= 0 && parsed <= MAX_PENDING_STALE_MINUTES) {
                  setSetting('pendingStaleMinutes', Math.round(parsed))
                }
              }}
              onBlur={(event) => setSetting('pendingStaleMinutes', clampPendingStaleMinutes(Number(event.target.value)))}
            />
          </div>
        </div>
      </Card>

      <Card title={t('settings.group.escalation')} disabled={!settings.enabled}>
        <SwitchRow
          settingKey="escalationEnabled"
          label={t('settings.escalationEnabled')}
          hint={t('settings.escalationEnabledHint')}
          checked={settings.escalationEnabled}
          onToggle={(on) => setSetting('escalationEnabled', on)}
        />

        {settings.escalationEnabled ? (
          <>
            <div className={`${styles.fieldBlock} ${styles.subRow}`}>
              <div className={styles.fieldTop}>
                <span className={styles.rowText}>
                  <label className={styles.label} htmlFor="tn-escalation-delay">{t('settings.escalationDelayMinutes')}</label>
                  <span className={styles.hint}>{t('settings.escalationDelayMinutesHint')}</span>
                </span>
                <input
                  id="tn-escalation-delay"
                  type="number"
                  data-setting="escalationDelayMinutes"
                  className={`${styles.input} ${styles.numberInput}`}
                  min={ESCALATION_DELAY_MIN_MINUTES}
                  max={ESCALATION_DELAY_MAX_MINUTES}
                  step={1}
                  value={settings.escalationDelayMinutes}
                  onChange={(event) => {
                    if (event.target.value === '') return
                    const parsed = Number(event.target.value)
                    if (Number.isFinite(parsed)) {
                      setSetting('escalationDelayMinutes', clampEscalationDelayMinutes(parsed))
                    }
                  }}
                  onBlur={(event) => setSetting('escalationDelayMinutes', clampEscalationDelayMinutes(Number(event.target.value)))}
                />
              </div>

              <div className={styles.fieldTop}>
                <span className={styles.rowText}>
                  <label className={styles.label} htmlFor="tn-escalation-repeat">{t('settings.escalationRepeatMinutes')}</label>
                  <span className={styles.hint}>{t('settings.escalationRepeatMinutesHint')}</span>
                </span>
                <input
                  id="tn-escalation-repeat"
                  type="number"
                  data-setting="escalationRepeatMinutes"
                  className={`${styles.input} ${styles.numberInput}`}
                  min={ESCALATION_REPEAT_MIN_MINUTES}
                  max={ESCALATION_REPEAT_MAX_MINUTES}
                  step={1}
                  value={settings.escalationRepeatMinutes}
                  onChange={(event) => {
                    if (event.target.value === '') return
                    const parsed = Number(event.target.value)
                    if (Number.isFinite(parsed)) {
                      setSetting('escalationRepeatMinutes', clampEscalationRepeatMinutes(parsed))
                    }
                  }}
                  onBlur={(event) => setSetting('escalationRepeatMinutes', clampEscalationRepeatMinutes(Number(event.target.value)))}
                />
              </div>

              <div className={styles.fieldTop}>
                <span className={styles.rowText}>
                  <label className={styles.label} htmlFor="tn-escalation-max">{t('settings.escalationMaxAttempts')}</label>
                  <span className={styles.hint}>{t('settings.escalationMaxAttemptsHint')}</span>
                </span>
                <input
                  id="tn-escalation-max"
                  type="number"
                  data-setting="escalationMaxAttempts"
                  className={`${styles.input} ${styles.numberInput}`}
                  min={ESCALATION_MAX_ATTEMPTS_MIN}
                  max={ESCALATION_MAX_ATTEMPTS_MAX}
                  step={1}
                  value={settings.escalationMaxAttempts}
                  onChange={(event) => {
                    if (event.target.value === '') return
                    const parsed = Number(event.target.value)
                    if (Number.isFinite(parsed)) {
                      setSetting('escalationMaxAttempts', clampEscalationMaxAttempts(parsed))
                    }
                  }}
                  onBlur={(event) => setSetting('escalationMaxAttempts', clampEscalationMaxAttempts(Number(event.target.value)))}
                />
              </div>

              <div className={styles.fieldTop}>
                <span className={styles.rowText}>
                  <label className={styles.label} htmlFor="tn-escalation-scope">{t('settings.escalationScope')}</label>
                  <span className={styles.hint}>{t('settings.escalationScopeHint')}</span>
                </span>
                <select
                  id="tn-escalation-scope"
                  data-setting="escalationScope"
                  className={styles.select}
                  value={settings.escalationScope}
                  onChange={(event) => setSetting('escalationScope', event.target.value as EscalationScope)}
                >
                  {ESCALATION_SCOPE_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>{t(option.label)}</option>
                  ))}
                </select>
              </div>
            </div>

            <SwitchRow
              settingKey="escalationRepeatLocalOs"
              label={t('settings.escalationRepeatLocalOs')}
              hint={t('settings.escalationRepeatLocalOsHint')}
              checked={settings.escalationRepeatLocalOs}
              sub
              onToggle={(on) => setSetting('escalationRepeatLocalOs', on)}
            />

            <div className={`${styles.fieldBlock} ${styles.subRow}`}>
              <div className={styles.fieldTop}>
                <span className={styles.rowText}>
                  <span className={styles.label}>{t('settings.webhookTitle')}</span>
                  <span className={styles.hint}>{t('settings.webhookHint')}</span>
                </span>
              </div>

              <div className={styles.inboxSummary} data-testid="tn-webhook-status">
                <span className={styles.pill} data-tone={webhookSummary?.configured ? 'ok' : 'muted'}>
                  <span className={styles.pillDot} />
                  {webhookSummary?.configured
                    ? `${t('settings.webhookStatusConfigured')}: ${webhookSummary.maskedUrl}`
                    : t('settings.webhookStatusEmpty')}
                </span>
                {webhookSummary?.hasSecret ? (
                  <span className={styles.pill} data-tone="ok">
                    {t('settings.webhookSecretPresent')}
                  </span>
                ) : null}
              </div>

              <div className={styles.fieldTop}>
                <label className={styles.label} htmlFor="tn-webhook-format">{t('settings.webhookFormat')}</label>
                <select
                  id="tn-webhook-format"
                  data-webhook-field="format"
                  className={styles.select}
                  value={effectiveWebhookFormat}
                  onChange={(event) => setWebhookFormatOverride(event.target.value as WebhookFormat)}
                >
                  {WEBHOOK_FORMAT_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>{t(option.label)}</option>
                  ))}
                </select>
              </div>

              <label className={styles.label} htmlFor="tn-webhook-url">{t('settings.webhookUrlLabel')}</label>
              <input
                id="tn-webhook-url"
                type="url"
                data-webhook-field="url"
                className={styles.input}
                placeholder="https://example.com/webhook"
                value={webhookUrlDraft}
                onChange={(event) => setWebhookUrlDraft(event.target.value)}
              />

              <label className={styles.label} htmlFor="tn-webhook-secret">{t('settings.webhookSecretLabel')}</label>
              <input
                id="tn-webhook-secret"
                type="password"
                data-webhook-field="secret"
                className={styles.input}
                placeholder={t('settings.webhookSecretPlaceholder')}
                value={webhookSecretDraft}
                onChange={(event) => setWebhookSecretDraft(event.target.value)}
              />

              <div className={styles.controlsInline}>
                <button
                  type="button"
                  className={`${styles.btn} ${styles.btnPrimary}`}
                  data-action="webhook-save"
                  onClick={() => {
                    void (async () => {
                      const res = await saveWebhookConfig({
                        ...(webhookUrlDraft.trim() ? { url: webhookUrlDraft.trim() } : {}),
                        ...(webhookSecretDraft.trim() ? { secret: webhookSecretDraft.trim() } : {}),
                        format: effectiveWebhookFormat,
                      })
                      if (res.ok) {
                        setWebhookUrlDraft('')
                        setWebhookSecretDraft('')
                        setWebhookFormatOverride(null)
                        setWebhookFeedback({ tone: 'ok', text: t('settings.webhookSaved') })
                      } else {
                        setWebhookFeedback({ tone: 'error', text: res.error ?? 'Error' })
                      }
                    })()
                  }}
                >
                  {t('settings.webhookSave')}
                </button>
                <button
                  type="button"
                  className={styles.btn}
                  data-action="webhook-test"
                  onClick={() => {
                    void (async () => {
                      const res = await testWebhookDelivery()
                      if (res.ok) {
                        setWebhookFeedback({ tone: 'ok', text: t('settings.webhookTested') })
                      } else {
                        setWebhookFeedback({ tone: 'error', text: res.error ?? 'Error' })
                      }
                    })()
                  }}
                >
                  {t('settings.webhookTest')}
                </button>
                {webhookSummary?.configured ? (
                  <button
                    type="button"
                    className={styles.btn}
                    data-action="webhook-clear"
                    onClick={() => {
                      void (async () => {
                        const res = await saveWebhookConfig({ clearUrl: true, clearSecret: true })
                        if (res.ok) {
                          setWebhookUrlDraft('')
                          setWebhookSecretDraft('')
                          setWebhookFeedback({ tone: 'ok', text: t('settings.webhookCleared') })
                        } else {
                          setWebhookFeedback({ tone: 'error', text: res.error ?? 'Error' })
                        }
                      })()
                    }}
                  >
                    {t('settings.webhookClear')}
                  </button>
                ) : null}
              </div>

              {webhookFeedback !== null ? (
                <div
                  className={styles.statusText}
                  data-tone={webhookFeedback.tone}
                  role={webhookFeedback.tone === 'error' ? 'alert' : 'status'}
                  data-testid="tn-webhook-feedback"
                >
                  {webhookFeedback.text}
                </div>
              ) : null}
            </div>
          </>
        ) : null}
      </Card>

      <Card title={t('settings.group.channels')} disabled={!settings.enabled}>
        {CHANNEL_ROWS.map((row) => (
          <SwitchRow
            key={row.key}
            settingKey={row.key}
            label={t(row.label)}
            hint={t(row.hint)}
            checked={settings[row.key]}
            onToggle={(on) => {
              setSetting(row.key, on)
              if (row.key === 'browser' && on) void requestPermission()
            }}
          />
        ))}

        {settings.browser ? (
          <div className={`${styles.fieldBlock} ${styles.subRow}`}>
            <div className={styles.fieldTop}>
              <span className={styles.rowText}>
                <span className={styles.label}>{t('settings.osChannel')}</span>
                <span className={styles.hint}>{t('settings.osChannelHint')}</span>
              </span>
            </div>
            <div className={styles.segmented} role="group" aria-label={t('settings.osChannel')}>
              {OS_CHANNEL_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className={styles.segBtn}
                  data-os-channel={option.value}
                  aria-pressed={settings.osChannel === option.value}
                  onClick={() => setSetting('osChannel', option.value)}
                >
                  {t(option.label)}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        <div className={styles.fieldBlock}>
          <div className={styles.fieldTop}>
            <span className={styles.rowText}>
              <span className={styles.label}>{t('settings.focusPolicy')}</span>
              <span className={styles.hint}>{t('settings.focusPolicyHint')}</span>
            </span>
          </div>
          <div className={styles.segmented} role="group" aria-label={t('settings.focusPolicy')}>
            {FOCUS_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                className={styles.segBtn}
                data-focus-policy={option.value}
                aria-pressed={settings.focusPolicy === option.value}
                onClick={() => setSetting('focusPolicy', option.value)}
              >
                {t(option.label)}
              </button>
            ))}
          </div>
        </div>

        <div className={styles.fieldBlock}>
          <div className={styles.fieldTop}>
            <span className={styles.rowText}>
              <span className={styles.label}>{t('settings.soundMode')}</span>
              <span className={styles.hint}>{t('settings.soundModeHint')}</span>
            </span>
            <div className={styles.controlsInline}>
              <select
                data-setting="soundMode"
                className={styles.select}
                value={settings.soundMode}
                onChange={(event) => setSetting('soundMode', event.target.value as SoundMode)}
              >
                {SOUND_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>{t(option.label)}</option>
                ))}
              </select>
              {settings.soundMode !== 'off' ? (
                <button
                  type="button"
                  className={styles.btn}
                  data-action="preview-sound"
                  onClick={() => previewSound(settings.soundMode, settings.volume, settings.soundUrl)}
                >
                  {t('settings.previewSound')}
                </button>
              ) : null}
            </div>
          </div>

          {settings.soundMode === 'custom' ? (
            <div className={styles.rowText}>
              <label className={styles.label} htmlFor="tn-sound-url">{t('settings.soundUrl')}</label>
              <span className={styles.hint}>{t('settings.soundUrlHint')}</span>
              <input
                id="tn-sound-url"
                type="url"
                data-setting="soundUrl"
                className={styles.input}
                value={settings.soundUrl}
                placeholder="https://example.com/ding.mp3"
                onChange={(event) => setSetting('soundUrl', event.target.value)}
              />
              {urlUnsafe ? <span className={styles.warnHint}>{t('settings.soundUrlUnsafe')}</span> : null}
            </div>
          ) : null}

          {settings.soundMode !== 'off' ? (
            <div className={styles.fieldTop}>
              <label className={`${styles.label} ${styles.mono}`} htmlFor="tn-volume">
                {`${t('settings.volume')} ${Math.round(settings.volume * 100)}%`}
              </label>
              <input
                id="tn-volume"
                type="range"
                data-setting="volume"
                className={styles.range}
                min={0}
                max={1}
                step={0.05}
                value={settings.volume}
                onChange={(event) => setSetting('volume', Number(event.target.value))}
              />
            </div>
          ) : null}
        </div>
      </Card>

      <Card title={t('settings.group.appearance')} disabled={!settings.enabled}>
        <div className={styles.fieldBlock}>
          <div className={styles.fieldTop}>
            <span className={styles.rowText}>
              <span className={styles.label}>{t('settings.toastPosition')}</span>
              <span className={styles.hint}>{t('settings.toastPositionHint')}</span>
            </span>
            <select
              data-setting="toastPosition"
              className={styles.select}
              value={settings.toastPosition}
              onChange={(event) => setSetting('toastPosition', event.target.value as ToastPosition)}
            >
              {POSITION_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>{t(option.label)}</option>
              ))}
            </select>
          </div>
        </div>

        <div className={styles.fieldBlock}>
          <div className={styles.fieldTop}>
            <span className={styles.rowText}>
              <span className={styles.label}>{t('settings.toastSeconds')}</span>
              <span className={styles.hint}>{t('settings.toastSecondsHint')}</span>
            </span>
            <input
              type="number"
              data-setting="toastSeconds"
              className={`${styles.input} ${styles.numberInput}`}
              min={MIN_SECONDS}
              max={MAX_SECONDS}
              step={1}
              value={settings.toastSeconds}
              onChange={(event) => {
                // Commit only in-range values while typing so an intermediate
                // digit does not snap the field; the blur handler clamps the rest.
                const value = Number(event.target.value)
                if (event.target.value !== '' && value >= MIN_SECONDS && value <= MAX_SECONDS) {
                  setSetting('toastSeconds', Math.round(value))
                }
              }}
              onBlur={(event) => setSetting('toastSeconds', clampSeconds(event.target.value))}
            />
          </div>
        </div>

        <div className={styles.fieldBlock}>
          <label className={styles.label} htmlFor="tn-tpl-title">{t('settings.templateTitle')}</label>
          <span className={styles.hint}>{t('settings.templateHint')}</span>
          <input
            id="tn-tpl-title"
            type="text"
            data-setting="templateTitle"
            className={styles.input}
            value={settings.templateTitle}
            onFocus={() => setActiveTemplateTarget('title')}
            onChange={(event) => setSetting('templateTitle', event.target.value)}
          />
          <label className={styles.label} htmlFor="tn-tpl-body">{t('settings.templateBody')}</label>
          <input
            id="tn-tpl-body"
            type="text"
            data-setting="templateBody"
            className={styles.input}
            value={settings.templateBody}
            onFocus={() => setActiveTemplateTarget('body')}
            onChange={(event) => setSetting('templateBody', event.target.value)}
          />
          <div className={styles.chips}>
            <span className={styles.hint}>{t('settings.placeholderInsert')}</span>
            {PLACEHOLDERS.map((token) => (
              <button
                key={token}
                type="button"
                className={styles.chipBtn}
                data-placeholder={token}
                onClick={() => insertPlaceholder(token)}
              >
                {token}
              </button>
            ))}
          </div>
          <span className={styles.hint}>{t('settings.toastPreview')}</span>
          <div className={styles.previewBox} data-testid="tn-template-preview">
            <div className={styles.rowText}>
              <div className={styles.previewTitle}>{preview.title}</div>
              <div className={styles.previewBody}>{preview.body}</div>
            </div>
          </div>
        </div>
      </Card>

      <Card title={t('settings.group.quiet')} disabled={!settings.enabled}>
        <SwitchRow
          settingKey="quietEnabled"
          label={t('settings.quietEnabled')}
          hint={t('settings.quietEnabledHint')}
          checked={settings.quietEnabled}
          onToggle={(on) => setSetting('quietEnabled', on)}
        />
        {settings.quietEnabled ? (
          <div className={`${styles.fieldBlock} ${styles.subRow}`}>
            <div className={styles.inlineFields}>
              <label className={styles.inlineField}>
                <span className={styles.hint}>{t('settings.quietFrom')}</span>
                <input
                  type="time"
                  data-setting="quietFrom"
                  className={styles.timeInput}
                  value={settings.quietFrom}
                  onChange={(event) => setSetting('quietFrom', event.target.value)}
                />
              </label>
              <label className={styles.inlineField}>
                <span className={styles.hint}>{t('settings.quietTo')}</span>
                <input
                  type="time"
                  data-setting="quietTo"
                  className={styles.timeInput}
                  value={settings.quietTo}
                  onChange={(event) => setSetting('quietTo', event.target.value)}
                />
              </label>
            </div>
          </div>
        ) : null}

        {recentSessions.length > 0 ? (
          <div className={styles.fieldBlock}>
            <span className={styles.label}>{t('settings.recentSessions')}</span>
            <span className={styles.hint}>{t('settings.recentSessionsHint')}</span>
            <div className={styles.chips}>
              {recentSessions.map((row) => {
                const muted = settings.mutedSessions.includes(row.id)
                return (
                  <button
                    key={row.id}
                    type="button"
                    className={styles.chipBtn}
                    data-session-chip={row.id}
                    data-muted={muted ? 'true' : 'false'}
                    onClick={() => toggleMutedSession(row.id)}
                  >
                    <span className={styles.chipLabel}>{row.title}</span>
                    <span>{muted ? t('settings.sessionMuted') : t('settings.sessionActive')}</span>
                  </button>
                )
              })}
            </div>
          </div>
        ) : null}

        <div className={styles.fieldBlock}>
          <label className={styles.label} htmlFor="tn-muted-sessions">{t('settings.mutedSessions')}</label>
          <span className={styles.hint}>{t('settings.mutedSessionsHint')}</span>
          <textarea
            id="tn-muted-sessions"
            data-setting="mutedSessions"
            className={styles.textarea}
            rows={3}
            value={mutedDraft}
            onChange={(event) => {
              setMutedDraft(event.target.value)
              setSetting(
                'mutedSessions',
                event.target.value.split('\n').map((line) => line.trim()).filter((line) => line !== ''),
              )
            }}
          />
        </div>
      </Card>

      <Card title={t('settings.group.config')}>
        <div className={styles.fieldBlock}>
          <div className={styles.fieldTop}>
            <span className={styles.hint}>{t('settings.configHint')}</span>
            <div className={styles.controlsInline}>
              <input
                ref={importInputRef}
                type="file"
                accept=".json,application/json"
                data-testid="tn-import-input"
                style={{ display: 'none' }}
                onChange={(event) => { void handleImportFile(event) }}
              />
              <button type="button" className={styles.btn} data-action="export" onClick={handleExport}>
                {t('settings.export')}
              </button>
              <button
                type="button"
                className={styles.btn}
                data-action="import"
                onClick={() => { importInputRef.current?.click() }}
              >
                {t('settings.import')}
              </button>
              <button type="button" className={styles.btn} data-action="reset" onClick={handleReset}>
                {t('settings.reset')}
              </button>
            </div>
          </div>
          {configFeedback !== null ? (
            <div
              className={styles.statusText}
              data-tone={configFeedback.tone}
              role={configFeedback.tone === 'error' ? 'alert' : 'status'}
              data-testid="tn-config-feedback"
            >
              {configFeedback.text}
            </div>
          ) : null}
        </div>
      </Card>
    </section>
  )
}
