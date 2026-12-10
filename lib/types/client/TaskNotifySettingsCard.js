import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
/**
 * The task-notify settings page: Powertools-inspired grouped cards over the
 * localStorage-backed settings store, contributed to the Plugins settings
 * section's `settings.plugins.tab` seat.
 *
 * Uses native controls + CSS Modules styled with DSH 0.2 theme tokens so the
 * client bundle never requires any module outside `build/platform-modules.json`.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { fetchWebhookSummary, getHostBridgeStatus, getWebhookSummary, saveWebhookConfig, subscribeHostBridgeStatus, subscribeWebhookSummary, testWebhookDelivery, triggerHostTestNotification, } from "./host-bridge.js";
import { buildCatchUpDigest, clampCoalesceWindowSeconds, MAX_COALESCE_WINDOW_SECONDS, } from "../shared/inbox.js";
import { clampMinDurationSeconds, createPresetRule, MAX_MIN_DURATION_SECONDS, MAX_ROUTING_RULES, MAX_RULE_DURATION_SECONDS, pathBasename, } from "../shared/rules.js";
import { clampCompactionBurst, clampPendingStaleMinutes, clampStallMinutes, clampToolErrorStreak, MAX_COMPACTION_BURST, MAX_PENDING_STALE_MINUTES, MAX_STALL_MINUTES, MAX_TOOL_ERROR_STREAK, } from "../shared/watchdog.js";
import { clampEscalationDelayMinutes, clampEscalationMaxAttempts, clampEscalationRepeatMinutes, ESCALATION_DELAY_MAX_MINUTES, ESCALATION_DELAY_MIN_MINUTES, ESCALATION_MAX_ATTEMPTS_MAX, ESCALATION_MAX_ATTEMPTS_MIN, ESCALATION_REPEAT_MAX_MINUTES, ESCALATION_REPEAT_MIN_MINUTES, } from "../shared/escalation.js";
import { clearInbox, getInboxEntries, markInboxRead, subscribeInbox } from "./inbox.js";
import { exportSettingsJson, getSettings, importSettingsJson, isQuietTime, isSafeSoundUrl, resetSettings, setSetting, subscribeSettings, } from "./settings.js";
import { previewNotification, previewSound, requestBrowserNotificationPermission, resolveNotification, willUseBrowserNotification, } from "./notify.js";
import styles from './TaskNotifySettingsCard.module.css';
const EVENT_ROWS = [
    { key: 'turn', label: 'settings.turn', hint: 'settings.turnHint' },
    { key: 'job', label: 'settings.job', hint: 'settings.jobHint' },
    { key: 'allSessions', label: 'settings.allSessions', hint: 'settings.allSessionsHint', sub: true },
    { key: 'review', label: 'settings.review', hint: 'settings.reviewHint' },
    { key: 'failure', label: 'settings.failure', hint: 'settings.failureHint' },
    { key: 'anomaly', label: 'settings.anomaly', hint: 'settings.anomalyHint' },
    { key: 'ignoreSubagents', label: 'settings.ignoreSubagents', hint: 'settings.ignoreSubagentsHint' },
];
const CHANNEL_ROWS = [
    { key: 'browser', label: 'settings.browser', hint: 'settings.browserHint' },
    { key: 'titleBadge', label: 'settings.titleBadge', hint: 'settings.titleBadgeHint' },
];
const SOUND_OPTIONS = [
    { value: 'off', label: 'settings.soundOff' },
    { value: 'single', label: 'settings.soundSingle' },
    { value: 'double', label: 'settings.soundDouble' },
    { value: 'chime', label: 'settings.soundChime' },
    { value: 'custom', label: 'settings.soundCustom' },
];
const POSITION_OPTIONS = [
    { value: 'bottom-right', label: 'settings.toastBottomRight' },
    { value: 'bottom-left', label: 'settings.toastBottomLeft' },
    { value: 'top-right', label: 'settings.toastTopRight' },
    { value: 'top-left', label: 'settings.toastTopLeft' },
];
const FOCUS_OPTIONS = [
    { value: 'always', label: 'settings.focusAlways' },
    { value: 'background-session', label: 'settings.focusBackgroundSession' },
    { value: 'unfocused', label: 'settings.focusUnfocused' },
];
const OS_CHANNEL_OPTIONS = [
    { value: 'auto', label: 'settings.osChannelAuto' },
    { value: 'host', label: 'settings.osChannelHost' },
    { value: 'browser', label: 'settings.osChannelBrowser' },
];
const PLACEHOLDERS = ['{title}', '{session}', '{kind}', '{cwd}', '{duration}'];
const MAX_VISIBLE_INBOX = 12;
const INBOX_FILTERS = [
    { value: 'all', label: 'settings.inboxFilterAll' },
    { value: 'unread', label: 'settings.inboxFilterUnread' },
    { value: 'failure', label: 'settings.inboxFilterFailure' },
    { value: 'anomaly', label: 'settings.inboxFilterAnomaly' },
    { value: 'review', label: 'settings.inboxFilterReview' },
];
const RULE_KIND_OPTIONS = [
    { value: 'turn', label: 'settings.ruleKindTurn' },
    { value: 'job', label: 'settings.ruleKindJob' },
    { value: 'review', label: 'settings.ruleKindReview' },
    { value: 'failure', label: 'settings.ruleKindFailure' },
    { value: 'anomaly', label: 'settings.ruleKindAnomaly' },
];
const RULE_ACTION_OPTIONS = [
    { value: 'silent', label: 'settings.ruleActionSilent' },
    { value: 'toast-only', label: 'settings.ruleActionToastOnly' },
    { value: 'standard', label: 'settings.ruleActionStandard' },
    { value: 'urgent', label: 'settings.ruleActionUrgent' },
];
const ESCALATION_SCOPE_OPTIONS = [
    { value: 'urgent-only', label: 'settings.escalationScopeUrgentOnly' },
    { value: 'important', label: 'settings.escalationScopeImportant' },
    { value: 'all', label: 'settings.escalationScopeAll' },
];
const WEBHOOK_FORMAT_OPTIONS = [
    { value: 'generic', label: 'settings.webhookFormatGeneric' },
    { value: 'bark', label: 'settings.webhookFormatBark' },
    { value: 'feishu', label: 'settings.webhookFormatFeishu' },
    { value: 'dingtalk', label: 'settings.webhookFormatDingtalk' },
    { value: 'wecom', label: 'settings.webhookFormatWecom' },
    { value: 'slack', label: 'settings.webhookFormatSlack' },
];
const MIN_SECONDS = 3;
const MAX_SECONDS = 15;
const MAX_RECENT_SESSION_CHIPS = 8;
function clampSeconds(raw) {
    const value = Number(raw);
    if (raw === '' || !Number.isFinite(value))
        return 5;
    return Math.min(MAX_SECONDS, Math.max(MIN_SECONDS, Math.round(value)));
}
function readPermission() {
    if (typeof Notification === 'undefined')
        return 'unsupported';
    return Notification.permission;
}
function importErrorKey(code) {
    switch (code) {
        case 'empty-file': return 'settings.errEmptyFile';
        case 'too-large': return 'settings.errTooLarge';
        case 'invalid-json': return 'settings.errInvalidJson';
        case 'invalid-data': return 'settings.errInvalidData';
        case 'invalid-format': return 'settings.errInvalidFormat';
        case 'unsupported-version': return 'settings.errUnsupportedVersion';
        case 'missing-settings': return 'settings.errMissingSettings';
    }
}
function Card(props) {
    return (_jsxs("div", { className: styles.card, "data-disabled": props.disabled ? 'true' : undefined, children: [_jsxs("div", { className: styles.cardHead, children: [_jsx("h3", { className: styles.cardTitle, children: props.title }), props.right ?? null] }), _jsx("div", { className: styles.cardBody, children: props.children })] }));
}
function SwitchRow(props) {
    return (_jsxs("label", { className: `${styles.row} ${styles.toggleRow}${props.sub ? ` ${styles.subRow}` : ''}`, children: [_jsxs("span", { className: styles.rowText, children: [_jsx("span", { className: styles.label, children: props.label }), _jsx("span", { className: styles.hint, children: props.hint })] }), _jsx("input", { type: "checkbox", "data-setting": props.settingKey, className: styles.switch, checked: props.checked, onChange: (event) => props.onToggle(event.target.checked) })] }));
}
function sameRecentSessions(left, right) {
    if (left.length !== right.length)
        return false;
    for (let i = 0; i < left.length; i++) {
        if (left[i].id !== right[i].id || left[i].title !== right[i].title)
            return false;
    }
    return true;
}
function selectRecentSessions(list) {
    const out = [];
    for (const id of list.ids) {
        const row = list.byId[id];
        if (row === undefined || row.origin === 'subagent')
            continue;
        out.push({ id: row.id, title: row.displayTitle || row.id });
        if (out.length >= MAX_RECENT_SESSION_CHIPS)
            break;
    }
    return out;
}
/**
 * Render the task-notify settings page.
 * @param props - runtime hooks and locale copy injected by the slot renderer.
 * @returns the settings page body.
 */
export function TaskNotifySettingsCard(props) {
    const t = props.t;
    const settings = useSyncExternalStore(subscribeSettings, getSettings);
    const hostStatus = useSyncExternalStore(subscribeHostBridgeStatus, getHostBridgeStatus);
    const webhookSummary = useSyncExternalStore(subscribeWebhookSummary, getWebhookSummary);
    const inboxEntries = useSyncExternalStore(subscribeInbox, getInboxEntries);
    // DSH runtime supplies `useSessions` consistently; unit tests without the
    // full DSH provider omit it. The presence check stays invariant per mount.
    const recentSessions = typeof props.useSessions === 'function'
        ? props.useSessions(selectRecentSessions, sameRecentSessions)
        : [];
    const [permission, setPermission] = useState(readPermission);
    const [mutedDraft, setMutedDraft] = useState(() => getSettings().mutedSessions.join('\n'));
    const [activeTemplateTarget, setActiveTemplateTarget] = useState('body');
    const [inboxFilter, setInboxFilter] = useState('all');
    const [configFeedback, setConfigFeedback] = useState(null);
    const [webhookUrlDraft, setWebhookUrlDraft] = useState('');
    const [webhookSecretDraft, setWebhookSecretDraft] = useState('');
    const [webhookFormatOverride, setWebhookFormatOverride] = useState(null);
    const [webhookFeedback, setWebhookFeedback] = useState(null);
    const importInputRef = useRef(null);
    const effectiveWebhookFormat = webhookFormatOverride ?? webhookSummary?.format ?? 'generic';
    useEffect(() => {
        if (webhookSummary === null)
            void fetchWebhookSummary();
    }, []);
    const digest = buildCatchUpDigest(inboxEntries);
    const visibleInbox = inboxEntries
        .filter((entry) => {
        if (inboxFilter === 'unread')
            return entry.status === 'unread';
        if (inboxFilter === 'failure')
            return entry.kind === 'failure';
        if (inboxFilter === 'anomaly')
            return entry.kind === 'anomaly';
        if (inboxFilter === 'review')
            return entry.kind === 'review';
        return true;
    })
        .slice(0, MAX_VISIBLE_INBOX);
    useEffect(() => {
        // Keep textarea draft aligned when `mutedSessions` changes externally
        // (via session chips, import, reset, or cross-tab sync), while preserving
        // trailing newlines mid-typing when the normalized ID lists still match.
        const draftIds = mutedDraft.split('\n').map((line) => line.trim()).filter((line) => line !== '');
        const same = draftIds.length === settings.mutedSessions.length &&
            draftIds.every((id, index) => id === settings.mutedSessions[index]);
        if (!same) {
            setMutedDraft(settings.mutedSessions.join('\n'));
        }
    }, [settings.mutedSessions]);
    const quietActive = isQuietTime(settings);
    const statusPill = !settings.enabled
        ? { tone: 'muted', label: t('settings.statusPaused') }
        : quietActive
            ? { tone: 'warn', label: t('settings.statusQuietNow') }
            : { tone: 'ok', label: t('settings.statusActive') };
    const permPill = permission === 'granted'
        ? { tone: 'ok', label: t('settings.permGranted') }
        : permission === 'denied'
            ? { tone: 'error', label: t('settings.permDenied') }
            : permission === 'default'
                ? { tone: 'warn', label: t('settings.permDefault') }
                : { tone: 'muted', label: t('settings.permUnsupported') };
    const preview = resolveNotification({
        kind: 'turn',
        sessionId: 'sess-demo',
        title: t('settings.previewSampleTitle'),
        cwd: '/workspace/dsh-app',
        durationMs: 42_000,
    }, { templateTitle: settings.templateTitle, templateBody: settings.templateBody }, t);
    const requestPermission = async () => {
        const next = await requestBrowserNotificationPermission();
        setPermission(next);
    };
    const toggleMutedSession = (id) => {
        const exists = settings.mutedSessions.includes(id);
        const next = exists
            ? settings.mutedSessions.filter((item) => item !== id)
            : [...settings.mutedSessions, id];
        setSetting('mutedSessions', next);
        setMutedDraft(next.join('\n'));
    };
    const updateRule = (id, patch) => {
        setSetting('rules', settings.rules.map((rule) => (rule.id === id ? { ...rule, ...patch } : rule)));
    };
    const toggleRuleKind = (rule, kind) => {
        const current = rule.kinds ?? [];
        const next = current.includes(kind)
            ? current.filter((item) => item !== kind)
            : [...current, kind];
        updateRule(rule.id, { kinds: next.length === 0 || next.length === RULE_KIND_OPTIONS.length ? undefined : next });
    };
    const moveRule = (index, delta) => {
        const target = index + delta;
        if (target < 0 || target >= settings.rules.length)
            return;
        const next = [...settings.rules];
        const [item] = next.splice(index, 1);
        if (item === undefined)
            return;
        next.splice(target, 0, item);
        setSetting('rules', next);
    };
    const removeRule = (id) => {
        setSetting('rules', settings.rules.filter((rule) => rule.id !== id));
    };
    const addCustomRule = () => {
        if (settings.rules.length >= MAX_ROUTING_RULES)
            return;
        const existing = new Set(settings.rules.map((r) => r.id));
        let seq = settings.rules.length + 1;
        while (existing.has(`rule-${seq}`))
            seq++;
        setSetting('rules', [
            ...settings.rules,
            { id: `rule-${seq}`, name: '', enabled: true, action: 'standard' },
        ]);
    };
    const addPresetRule = (preset) => {
        if (settings.rules.length >= MAX_ROUTING_RULES)
            return;
        const labelKey = preset === 'urgent-failure'
            ? 'settings.rulePresetUrgentFailure'
            : preset === 'error-keywords'
                ? 'settings.rulePresetErrorKeywords'
                : 'settings.rulePresetQuietSandbox';
        const label = t(labelKey).replace(/^\+\s*/, '');
        setSetting('rules', [
            ...settings.rules,
            createPresetRule(preset, settings.rules.map((r) => r.id), label),
        ]);
    };
    const insertPlaceholder = (token) => {
        if (activeTemplateTarget === 'title') {
            setSetting('templateTitle', `${settings.templateTitle}${token}`);
        }
        else {
            setSetting('templateBody', `${settings.templateBody}${token}`);
        }
    };
    const handleExport = () => {
        const json = exportSettingsJson();
        const hasBlob = typeof Blob === 'function' && typeof URL?.createObjectURL === 'function';
        const url = hasBlob
            ? URL.createObjectURL(new Blob([json], { type: 'application/json;charset=utf-8' }))
            : `data:application/json;charset=utf-8,${encodeURIComponent(json)}`;
        const link = document.createElement('a');
        link.href = url;
        link.download = 'dsh-task-notify-settings.json';
        link.style.display = 'none';
        document.body.appendChild(link);
        link.click();
        link.remove();
        if (url.startsWith('blob:')) {
            window.setTimeout(() => {
                try {
                    URL.revokeObjectURL(url);
                }
                catch {
                    // ignore
                }
            }, 1500);
        }
        setConfigFeedback({ tone: 'ok', text: t('settings.statusExported') });
    };
    const handleImportFile = async (event) => {
        const input = event.target;
        const file = input.files?.[0];
        try {
            input.value = '';
        }
        catch {
            // ignore in mocked inputs
        }
        if (file === undefined)
            return;
        const rawText = typeof file.text === 'function'
            ? await file.text()
            : await new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
                reader.onerror = () => reject(reader.error ?? new Error('Read failed'));
                reader.readAsText(file);
            });
        const result = importSettingsJson(rawText);
        if (result.ok) {
            setMutedDraft(result.settings.mutedSessions.join('\n'));
            setConfigFeedback({ tone: 'ok', text: t('settings.statusImported') });
        }
        else {
            setConfigFeedback({
                tone: 'error',
                text: `${t('settings.statusImportError')}: ${t(importErrorKey(result.code))}`,
            });
        }
    };
    const handleReset = () => {
        resetSettings();
        setMutedDraft('');
        setConfigFeedback({ tone: 'ok', text: t('settings.statusReset') });
    };
    const urlUnsafe = settings.soundMode === 'custom' && !isSafeSoundUrl(settings.soundUrl);
    return (_jsxs("section", { className: styles.page, "aria-label": t('settings.title'), children: [_jsxs("div", { className: styles.header, children: [_jsxs("div", { className: styles.headerText, children: [_jsx("div", { className: styles.title, children: t('settings.title') }), _jsx("div", { className: styles.desc, children: t('settings.description') })] }), _jsxs("div", { className: styles.headerActions, children: [_jsxs("span", { className: styles.pill, "data-tone": statusPill.tone, "data-testid": "tn-status-pill", children: [_jsx("span", { className: styles.pillDot }), statusPill.label] }), _jsxs("span", { className: styles.pill, "data-tone": permPill.tone, "data-testid": "tn-perm-pill", children: [_jsx("span", { className: styles.pillDot }), permPill.label, permission === 'default' ? (_jsx("button", { type: "button", className: styles.pillAction, "data-action": "request-permission", onClick: () => { void requestPermission(); }, children: t('settings.permRequest') })) : null] }), hostStatus?.hostNativeAvailable ? (_jsxs("span", { className: styles.pill, "data-tone": "ok", "data-testid": "tn-host-pill", children: [_jsx("span", { className: styles.pillDot }), `${t('settings.hostConnected')} (${hostStatus.platform})`] })) : null, _jsx("button", { type: "button", className: `${styles.btn} ${styles.btnPrimary}`, "data-action": "test-notify", onClick: () => {
                                    const hostNativeAvailable = hostStatus?.hostNativeAvailable === true;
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
                                    };
                                    previewNotification(previewOptions, t);
                                    if (settings.browser
                                        && hostNativeAvailable
                                        && settings.osChannel !== 'browser'
                                        && !willUseBrowserNotification(previewOptions)) {
                                        void triggerHostTestNotification({ title: preview.title, body: preview.body });
                                    }
                                }, children: t('settings.testNotify') })] })] }), _jsx("div", { className: styles.card, children: _jsx("div", { className: styles.cardBody, children: _jsx(SwitchRow, { settingKey: "enabled", label: t('settings.enabled'), hint: t('settings.enabledHint'), checked: settings.enabled, onToggle: (on) => setSetting('enabled', on) }) }) }), _jsx(Card, { title: t('settings.group.inbox'), right: inboxEntries.length > 0 ? (_jsxs("div", { className: styles.controlsInline, children: [digest.totalUnread > 0 ? (_jsx("button", { type: "button", className: styles.btn, "data-action": "inbox-mark-all", onClick: () => markInboxRead(), children: t('settings.inboxMarkAllRead') })) : null, _jsx("button", { type: "button", className: styles.btn, "data-action": "inbox-clear", onClick: () => clearInbox(), children: t('settings.inboxClear') })] })) : undefined, children: _jsxs("div", { className: styles.fieldBlock, children: [_jsx("div", { className: styles.inboxSummary, "data-testid": "tn-inbox-digest", children: digest.totalUnread > 0 ? (_jsxs(_Fragment, { children: [_jsxs("span", { className: styles.pill, "data-tone": "warn", children: [_jsx("span", { className: styles.pillDot }), `${digest.totalUnread} ${t('settings.inboxUnread')}`] }), _jsx("span", { className: styles.pill, children: `${digest.sessionsAffected} ${t('settings.inboxSessions')}` }), digest.counts.failure > 0 ? (_jsx("span", { className: styles.pill, "data-tone": "error", children: `${digest.counts.failure} ${t('settings.inboxFilterFailure')}` })) : null, digest.counts.anomaly > 0 ? (_jsx("span", { className: styles.pill, "data-tone": "warn", children: `${digest.counts.anomaly} ${t('settings.inboxFilterAnomaly')}` })) : null, digest.counts.review > 0 ? (_jsx("span", { className: styles.pill, "data-tone": "warn", children: `${digest.counts.review} ${t('settings.inboxFilterReview')}` })) : null, digest.urgentCount > 0 ? (_jsx("span", { className: styles.pill, "data-tone": "error", children: `${digest.urgentCount} ${t('settings.inboxUrgent')}` })) : null] })) : (_jsx("span", { className: styles.hint, children: inboxEntries.length === 0 ? t('settings.inboxEmpty') : t('settings.inboxAllRead') })) }), inboxEntries.length > 0 ? (_jsxs(_Fragment, { children: [_jsx("div", { className: styles.chips, children: INBOX_FILTERS.map((opt) => (_jsx("button", { type: "button", className: `${styles.chipBtn} ${styles.ruleKindChip}`, "data-inbox-filter": opt.value, "aria-pressed": inboxFilter === opt.value, onClick: () => setInboxFilter(opt.value), children: t(opt.label) }, opt.value))) }), _jsx("div", { className: styles.inboxList, "data-testid": "tn-inbox-list", children: visibleInbox.map((entry) => {
                                        const cwdTag = pathBasename(entry.cwd);
                                        const clock = new Date(entry.createdAt).toLocaleTimeString([], {
                                            hour: '2-digit',
                                            minute: '2-digit',
                                        });
                                        return (_jsxs("div", { className: `${styles.inboxItem}${entry.status === 'unread' ? ` ${styles.inboxItemUnread}` : ''}`, "data-inbox-item": entry.id, "data-severity": entry.kind, "data-status": entry.status, children: [_jsxs("div", { className: styles.rowText, children: [_jsx("div", { className: styles.previewTitle, children: entry.title }), _jsx("div", { className: styles.previewBody, children: entry.body }), _jsxs("div", { className: styles.inboxMeta, children: [_jsx("span", { children: clock }), _jsx("span", { children: cwdTag || entry.sessionId })] })] }), entry.status === 'unread' ? (_jsx("button", { type: "button", className: styles.btn, "data-inbox-read": entry.id, onClick: () => markInboxRead({ ids: [entry.id] }), children: t('settings.inboxMarkRead') })) : null] }, entry.id));
                                    }) })] })) : null] }) }), _jsx(Card, { title: t('settings.group.events'), disabled: !settings.enabled, children: EVENT_ROWS.map((row) => (_jsx(SwitchRow, { settingKey: row.key, label: t(row.label), hint: t(row.hint), checked: settings[row.key], sub: row.sub, onToggle: (on) => setSetting(row.key, on) }, row.key))) }), _jsxs(Card, { title: t('settings.group.rules'), disabled: !settings.enabled, children: [_jsxs("div", { className: styles.fieldBlock, children: [_jsxs("div", { className: styles.fieldTop, children: [_jsxs("span", { className: styles.rowText, children: [_jsx("label", { className: styles.label, htmlFor: "tn-min-duration", children: t('settings.minDuration') }), _jsx("span", { className: styles.hint, children: t('settings.minDurationHint') })] }), _jsx("input", { id: "tn-min-duration", type: "number", "data-setting": "minDurationSeconds", className: `${styles.input} ${styles.numberInput}`, min: 0, max: MAX_MIN_DURATION_SECONDS, step: 1, value: settings.minDurationSeconds, onChange: (event) => {
                                            if (event.target.value === '')
                                                return;
                                            const parsed = Number(event.target.value);
                                            if (Number.isFinite(parsed) && parsed >= 0 && parsed <= MAX_MIN_DURATION_SECONDS) {
                                                setSetting('minDurationSeconds', Math.round(parsed));
                                            }
                                        }, onBlur: (event) => setSetting('minDurationSeconds', clampMinDurationSeconds(Number(event.target.value))) })] }), _jsxs("div", { className: styles.fieldTop, children: [_jsxs("span", { className: styles.rowText, children: [_jsx("label", { className: styles.label, htmlFor: "tn-coalesce-window", children: t('settings.coalesceWindow') }), _jsx("span", { className: styles.hint, children: t('settings.coalesceWindowHint') })] }), _jsx("input", { id: "tn-coalesce-window", type: "number", "data-setting": "coalesceWindowSeconds", className: `${styles.input} ${styles.numberInput}`, min: 0, max: MAX_COALESCE_WINDOW_SECONDS, step: 1, value: settings.coalesceWindowSeconds, onChange: (event) => {
                                            if (event.target.value === '')
                                                return;
                                            const parsed = Number(event.target.value);
                                            if (Number.isFinite(parsed) && parsed >= 0 && parsed <= MAX_COALESCE_WINDOW_SECONDS) {
                                                setSetting('coalesceWindowSeconds', Math.round(parsed));
                                            }
                                        }, onBlur: (event) => setSetting('coalesceWindowSeconds', clampCoalesceWindowSeconds(Number(event.target.value))) })] })] }), _jsxs("div", { className: styles.fieldBlock, children: [_jsx("div", { className: styles.fieldTop, children: _jsxs("span", { className: styles.rowText, children: [_jsx("span", { className: styles.label, children: t('settings.rulesTitle') }), _jsx("span", { className: styles.hint, children: t('settings.rulesHint') })] }) }), _jsxs("div", { className: styles.chips, children: [_jsx("button", { type: "button", className: styles.btn, "data-action": "add-rule", onClick: addCustomRule, children: t('settings.ruleAdd') }), _jsx("button", { type: "button", className: styles.chipBtn, "data-rule-preset": "urgent-failure", onClick: () => addPresetRule('urgent-failure'), children: t('settings.rulePresetUrgentFailure') }), _jsx("button", { type: "button", className: styles.chipBtn, "data-rule-preset": "error-keywords", onClick: () => addPresetRule('error-keywords'), children: t('settings.rulePresetErrorKeywords') }), _jsx("button", { type: "button", className: styles.chipBtn, "data-rule-preset": "quiet-sandbox", onClick: () => addPresetRule('quiet-sandbox'), children: t('settings.rulePresetQuietSandbox') })] }), settings.rules.length === 0 ? (_jsx("span", { className: styles.hint, "data-testid": "tn-rules-empty", children: t('settings.rulesEmpty') })) : (_jsx("div", { className: styles.ruleList, "data-testid": "tn-rule-list", children: settings.rules.map((rule, index) => (_jsxs("div", { className: styles.ruleItem, "data-rule-item": rule.id, children: [_jsxs("div", { className: styles.ruleHead, children: [_jsx("input", { type: "checkbox", className: styles.switch, "data-rule-toggle": rule.id, "aria-label": rule.name || rule.id, checked: rule.enabled, onChange: (event) => updateRule(rule.id, { enabled: event.target.checked }) }), _jsx("input", { type: "text", className: `${styles.input} ${styles.ruleName}`, "data-rule-name": rule.id, value: rule.name, placeholder: t('settings.ruleNamePlaceholder'), onChange: (event) => updateRule(rule.id, { name: event.target.value }) }), _jsx("select", { className: styles.select, "data-rule-action": rule.id, "aria-label": t('settings.ruleAction'), value: rule.action, onChange: (event) => updateRule(rule.id, { action: event.target.value }), children: RULE_ACTION_OPTIONS.map((opt) => (_jsx("option", { value: opt.value, children: t(opt.label) }, opt.value))) }), _jsxs("div", { className: styles.ruleActions, children: [_jsx("button", { type: "button", className: styles.btn, "data-rule-up": rule.id, disabled: index === 0, "aria-label": t('settings.ruleMoveUp'), onClick: () => moveRule(index, -1), children: "\u2191" }), _jsx("button", { type: "button", className: styles.btn, "data-rule-down": rule.id, disabled: index === settings.rules.length - 1, "aria-label": t('settings.ruleMoveDown'), onClick: () => moveRule(index, 1), children: "\u2193" }), _jsx("button", { type: "button", className: styles.btn, "data-rule-delete": rule.id, onClick: () => removeRule(rule.id), children: t('settings.ruleDelete') })] })] }), _jsxs("div", { className: styles.chips, children: [_jsx("span", { className: styles.hint, children: t('settings.ruleKinds') }), RULE_KIND_OPTIONS.map((opt) => {
                                                    const pressed = rule.kinds?.includes(opt.value) === true;
                                                    return (_jsx("button", { type: "button", className: `${styles.chipBtn} ${styles.ruleKindChip}`, "data-rule-kind": `${rule.id}:${opt.value}`, "aria-pressed": pressed, onClick: () => toggleRuleKind(rule, opt.value), children: t(opt.label) }, opt.value));
                                                })] }), _jsxs("div", { className: styles.ruleGrid, children: [_jsx("input", { type: "text", className: styles.input, "data-rule-cwd": rule.id, value: rule.cwdPattern ?? '', placeholder: t('settings.ruleCwdPlaceholder'), onChange: (event) => updateRule(rule.id, { cwdPattern: event.target.value }) }), _jsx("input", { type: "text", className: styles.input, "data-rule-keyword": rule.id, value: rule.keywordPattern ?? '', placeholder: t('settings.ruleKeywordPlaceholder'), onChange: (event) => updateRule(rule.id, { keywordPattern: event.target.value }) }), _jsx("input", { type: "number", className: `${styles.input} ${styles.numberInput}`, "data-rule-min-sec": rule.id, min: 0, max: MAX_RULE_DURATION_SECONDS, step: 1, value: rule.minDurationSec ?? '', placeholder: t('settings.ruleMinSec'), onChange: (event) => {
                                                        const raw = event.target.value;
                                                        updateRule(rule.id, {
                                                            minDurationSec: raw === '' ? undefined : clampMinDurationSeconds(Number(raw), MAX_RULE_DURATION_SECONDS),
                                                        });
                                                    } })] })] }, rule.id))) }))] })] }), _jsx(Card, { title: t('settings.group.watchdog'), disabled: !settings.enabled || !settings.anomaly, children: _jsxs("div", { className: styles.fieldBlock, children: [_jsxs("div", { className: styles.fieldTop, children: [_jsxs("span", { className: styles.rowText, children: [_jsx("label", { className: styles.label, htmlFor: "tn-stall-minutes", children: t('settings.stallMinutes') }), _jsx("span", { className: styles.hint, children: t('settings.stallMinutesHint') })] }), _jsx("input", { id: "tn-stall-minutes", type: "number", "data-setting": "stallMinutes", className: `${styles.input} ${styles.numberInput}`, min: 0, max: MAX_STALL_MINUTES, step: 1, value: settings.stallMinutes, onChange: (event) => {
                                        if (event.target.value === '')
                                            return;
                                        const parsed = Number(event.target.value);
                                        if (Number.isFinite(parsed) && parsed >= 0 && parsed <= MAX_STALL_MINUTES) {
                                            setSetting('stallMinutes', Math.round(parsed));
                                        }
                                    }, onBlur: (event) => setSetting('stallMinutes', clampStallMinutes(Number(event.target.value))) })] }), _jsxs("div", { className: styles.fieldTop, children: [_jsxs("span", { className: styles.rowText, children: [_jsx("label", { className: styles.label, htmlFor: "tn-tool-error-streak", children: t('settings.toolErrorStreak') }), _jsx("span", { className: styles.hint, children: t('settings.toolErrorStreakHint') })] }), _jsx("input", { id: "tn-tool-error-streak", type: "number", "data-setting": "toolErrorStreak", className: `${styles.input} ${styles.numberInput}`, min: 0, max: MAX_TOOL_ERROR_STREAK, step: 1, value: settings.toolErrorStreak, onChange: (event) => {
                                        if (event.target.value === '')
                                            return;
                                        const parsed = Number(event.target.value);
                                        if (Number.isFinite(parsed) && parsed >= 0 && parsed <= MAX_TOOL_ERROR_STREAK) {
                                            setSetting('toolErrorStreak', Math.round(parsed));
                                        }
                                    }, onBlur: (event) => setSetting('toolErrorStreak', clampToolErrorStreak(Number(event.target.value))) })] }), _jsxs("div", { className: styles.fieldTop, children: [_jsxs("span", { className: styles.rowText, children: [_jsx("label", { className: styles.label, htmlFor: "tn-compaction-burst", children: t('settings.compactionBurst') }), _jsx("span", { className: styles.hint, children: t('settings.compactionBurstHint') })] }), _jsx("input", { id: "tn-compaction-burst", type: "number", "data-setting": "compactionBurst", className: `${styles.input} ${styles.numberInput}`, min: 0, max: MAX_COMPACTION_BURST, step: 1, value: settings.compactionBurst, onChange: (event) => {
                                        if (event.target.value === '')
                                            return;
                                        const parsed = Number(event.target.value);
                                        if (Number.isFinite(parsed) && parsed >= 0 && parsed <= MAX_COMPACTION_BURST) {
                                            setSetting('compactionBurst', Math.round(parsed));
                                        }
                                    }, onBlur: (event) => setSetting('compactionBurst', clampCompactionBurst(Number(event.target.value))) })] }), _jsxs("div", { className: styles.fieldTop, children: [_jsxs("span", { className: styles.rowText, children: [_jsx("label", { className: styles.label, htmlFor: "tn-pending-stale", children: t('settings.pendingStaleMinutes') }), _jsx("span", { className: styles.hint, children: t('settings.pendingStaleMinutesHint') })] }), _jsx("input", { id: "tn-pending-stale", type: "number", "data-setting": "pendingStaleMinutes", className: `${styles.input} ${styles.numberInput}`, min: 0, max: MAX_PENDING_STALE_MINUTES, step: 1, value: settings.pendingStaleMinutes, onChange: (event) => {
                                        if (event.target.value === '')
                                            return;
                                        const parsed = Number(event.target.value);
                                        if (Number.isFinite(parsed) && parsed >= 0 && parsed <= MAX_PENDING_STALE_MINUTES) {
                                            setSetting('pendingStaleMinutes', Math.round(parsed));
                                        }
                                    }, onBlur: (event) => setSetting('pendingStaleMinutes', clampPendingStaleMinutes(Number(event.target.value))) })] })] }) }), _jsxs(Card, { title: t('settings.group.escalation'), disabled: !settings.enabled, children: [_jsx(SwitchRow, { settingKey: "escalationEnabled", label: t('settings.escalationEnabled'), hint: t('settings.escalationEnabledHint'), checked: settings.escalationEnabled, onToggle: (on) => setSetting('escalationEnabled', on) }), settings.escalationEnabled ? (_jsxs(_Fragment, { children: [_jsxs("div", { className: `${styles.fieldBlock} ${styles.subRow}`, children: [_jsxs("div", { className: styles.fieldTop, children: [_jsxs("span", { className: styles.rowText, children: [_jsx("label", { className: styles.label, htmlFor: "tn-escalation-delay", children: t('settings.escalationDelayMinutes') }), _jsx("span", { className: styles.hint, children: t('settings.escalationDelayMinutesHint') })] }), _jsx("input", { id: "tn-escalation-delay", type: "number", "data-setting": "escalationDelayMinutes", className: `${styles.input} ${styles.numberInput}`, min: ESCALATION_DELAY_MIN_MINUTES, max: ESCALATION_DELAY_MAX_MINUTES, step: 1, value: settings.escalationDelayMinutes, onChange: (event) => {
                                                    if (event.target.value === '')
                                                        return;
                                                    const parsed = Number(event.target.value);
                                                    if (Number.isFinite(parsed)) {
                                                        setSetting('escalationDelayMinutes', clampEscalationDelayMinutes(parsed));
                                                    }
                                                }, onBlur: (event) => setSetting('escalationDelayMinutes', clampEscalationDelayMinutes(Number(event.target.value))) })] }), _jsxs("div", { className: styles.fieldTop, children: [_jsxs("span", { className: styles.rowText, children: [_jsx("label", { className: styles.label, htmlFor: "tn-escalation-repeat", children: t('settings.escalationRepeatMinutes') }), _jsx("span", { className: styles.hint, children: t('settings.escalationRepeatMinutesHint') })] }), _jsx("input", { id: "tn-escalation-repeat", type: "number", "data-setting": "escalationRepeatMinutes", className: `${styles.input} ${styles.numberInput}`, min: ESCALATION_REPEAT_MIN_MINUTES, max: ESCALATION_REPEAT_MAX_MINUTES, step: 1, value: settings.escalationRepeatMinutes, onChange: (event) => {
                                                    if (event.target.value === '')
                                                        return;
                                                    const parsed = Number(event.target.value);
                                                    if (Number.isFinite(parsed)) {
                                                        setSetting('escalationRepeatMinutes', clampEscalationRepeatMinutes(parsed));
                                                    }
                                                }, onBlur: (event) => setSetting('escalationRepeatMinutes', clampEscalationRepeatMinutes(Number(event.target.value))) })] }), _jsxs("div", { className: styles.fieldTop, children: [_jsxs("span", { className: styles.rowText, children: [_jsx("label", { className: styles.label, htmlFor: "tn-escalation-max", children: t('settings.escalationMaxAttempts') }), _jsx("span", { className: styles.hint, children: t('settings.escalationMaxAttemptsHint') })] }), _jsx("input", { id: "tn-escalation-max", type: "number", "data-setting": "escalationMaxAttempts", className: `${styles.input} ${styles.numberInput}`, min: ESCALATION_MAX_ATTEMPTS_MIN, max: ESCALATION_MAX_ATTEMPTS_MAX, step: 1, value: settings.escalationMaxAttempts, onChange: (event) => {
                                                    if (event.target.value === '')
                                                        return;
                                                    const parsed = Number(event.target.value);
                                                    if (Number.isFinite(parsed)) {
                                                        setSetting('escalationMaxAttempts', clampEscalationMaxAttempts(parsed));
                                                    }
                                                }, onBlur: (event) => setSetting('escalationMaxAttempts', clampEscalationMaxAttempts(Number(event.target.value))) })] }), _jsxs("div", { className: styles.fieldTop, children: [_jsxs("span", { className: styles.rowText, children: [_jsx("label", { className: styles.label, htmlFor: "tn-escalation-scope", children: t('settings.escalationScope') }), _jsx("span", { className: styles.hint, children: t('settings.escalationScopeHint') })] }), _jsx("select", { id: "tn-escalation-scope", "data-setting": "escalationScope", className: styles.select, value: settings.escalationScope, onChange: (event) => setSetting('escalationScope', event.target.value), children: ESCALATION_SCOPE_OPTIONS.map((option) => (_jsx("option", { value: option.value, children: t(option.label) }, option.value))) })] })] }), _jsx(SwitchRow, { settingKey: "escalationRepeatLocalOs", label: t('settings.escalationRepeatLocalOs'), hint: t('settings.escalationRepeatLocalOsHint'), checked: settings.escalationRepeatLocalOs, sub: true, onToggle: (on) => setSetting('escalationRepeatLocalOs', on) }), _jsxs("div", { className: `${styles.fieldBlock} ${styles.subRow}`, children: [_jsx("div", { className: styles.fieldTop, children: _jsxs("span", { className: styles.rowText, children: [_jsx("span", { className: styles.label, children: t('settings.webhookTitle') }), _jsx("span", { className: styles.hint, children: t('settings.webhookHint') })] }) }), _jsxs("div", { className: styles.inboxSummary, "data-testid": "tn-webhook-status", children: [_jsxs("span", { className: styles.pill, "data-tone": webhookSummary?.configured ? 'ok' : 'muted', children: [_jsx("span", { className: styles.pillDot }), webhookSummary?.configured
                                                        ? `${t('settings.webhookStatusConfigured')}: ${webhookSummary.maskedUrl}`
                                                        : t('settings.webhookStatusEmpty')] }), webhookSummary?.hasSecret ? (_jsx("span", { className: styles.pill, "data-tone": "ok", children: t('settings.webhookSecretPresent') })) : null] }), _jsxs("div", { className: styles.fieldTop, children: [_jsx("label", { className: styles.label, htmlFor: "tn-webhook-format", children: t('settings.webhookFormat') }), _jsx("select", { id: "tn-webhook-format", "data-webhook-field": "format", className: styles.select, value: effectiveWebhookFormat, onChange: (event) => setWebhookFormatOverride(event.target.value), children: WEBHOOK_FORMAT_OPTIONS.map((option) => (_jsx("option", { value: option.value, children: t(option.label) }, option.value))) })] }), _jsx("label", { className: styles.label, htmlFor: "tn-webhook-url", children: t('settings.webhookUrlLabel') }), _jsx("input", { id: "tn-webhook-url", type: "url", "data-webhook-field": "url", className: styles.input, placeholder: "https://example.com/webhook", value: webhookUrlDraft, onChange: (event) => setWebhookUrlDraft(event.target.value) }), _jsx("label", { className: styles.label, htmlFor: "tn-webhook-secret", children: t('settings.webhookSecretLabel') }), _jsx("input", { id: "tn-webhook-secret", type: "password", "data-webhook-field": "secret", className: styles.input, placeholder: t('settings.webhookSecretPlaceholder'), value: webhookSecretDraft, onChange: (event) => setWebhookSecretDraft(event.target.value) }), _jsxs("div", { className: styles.controlsInline, children: [_jsx("button", { type: "button", className: `${styles.btn} ${styles.btnPrimary}`, "data-action": "webhook-save", onClick: () => {
                                                    void (async () => {
                                                        const res = await saveWebhookConfig({
                                                            ...(webhookUrlDraft.trim() ? { url: webhookUrlDraft.trim() } : {}),
                                                            ...(webhookSecretDraft.trim() ? { secret: webhookSecretDraft.trim() } : {}),
                                                            format: effectiveWebhookFormat,
                                                        });
                                                        if (res.ok) {
                                                            setWebhookUrlDraft('');
                                                            setWebhookSecretDraft('');
                                                            setWebhookFormatOverride(null);
                                                            setWebhookFeedback({ tone: 'ok', text: t('settings.webhookSaved') });
                                                        }
                                                        else {
                                                            setWebhookFeedback({ tone: 'error', text: res.error ?? 'Error' });
                                                        }
                                                    })();
                                                }, children: t('settings.webhookSave') }), _jsx("button", { type: "button", className: styles.btn, "data-action": "webhook-test", onClick: () => {
                                                    void (async () => {
                                                        const res = await testWebhookDelivery();
                                                        if (res.ok) {
                                                            setWebhookFeedback({ tone: 'ok', text: t('settings.webhookTested') });
                                                        }
                                                        else {
                                                            setWebhookFeedback({ tone: 'error', text: res.error ?? 'Error' });
                                                        }
                                                    })();
                                                }, children: t('settings.webhookTest') }), webhookSummary?.configured ? (_jsx("button", { type: "button", className: styles.btn, "data-action": "webhook-clear", onClick: () => {
                                                    void (async () => {
                                                        const res = await saveWebhookConfig({ clearUrl: true, clearSecret: true });
                                                        if (res.ok) {
                                                            setWebhookUrlDraft('');
                                                            setWebhookSecretDraft('');
                                                            setWebhookFeedback({ tone: 'ok', text: t('settings.webhookCleared') });
                                                        }
                                                        else {
                                                            setWebhookFeedback({ tone: 'error', text: res.error ?? 'Error' });
                                                        }
                                                    })();
                                                }, children: t('settings.webhookClear') })) : null] }), webhookFeedback !== null ? (_jsx("div", { className: styles.statusText, "data-tone": webhookFeedback.tone, role: webhookFeedback.tone === 'error' ? 'alert' : 'status', "data-testid": "tn-webhook-feedback", children: webhookFeedback.text })) : null] })] })) : null] }), _jsxs(Card, { title: t('settings.group.channels'), disabled: !settings.enabled, children: [CHANNEL_ROWS.map((row) => (_jsx(SwitchRow, { settingKey: row.key, label: t(row.label), hint: t(row.hint), checked: settings[row.key], onToggle: (on) => {
                            setSetting(row.key, on);
                            if (row.key === 'browser' && on)
                                void requestPermission();
                        } }, row.key))), settings.browser ? (_jsxs("div", { className: `${styles.fieldBlock} ${styles.subRow}`, children: [_jsx("div", { className: styles.fieldTop, children: _jsxs("span", { className: styles.rowText, children: [_jsx("span", { className: styles.label, children: t('settings.osChannel') }), _jsx("span", { className: styles.hint, children: t('settings.osChannelHint') })] }) }), _jsx("div", { className: styles.segmented, role: "group", "aria-label": t('settings.osChannel'), children: OS_CHANNEL_OPTIONS.map((option) => (_jsx("button", { type: "button", className: styles.segBtn, "data-os-channel": option.value, "aria-pressed": settings.osChannel === option.value, onClick: () => setSetting('osChannel', option.value), children: t(option.label) }, option.value))) })] })) : null, _jsxs("div", { className: styles.fieldBlock, children: [_jsx("div", { className: styles.fieldTop, children: _jsxs("span", { className: styles.rowText, children: [_jsx("span", { className: styles.label, children: t('settings.focusPolicy') }), _jsx("span", { className: styles.hint, children: t('settings.focusPolicyHint') })] }) }), _jsx("div", { className: styles.segmented, role: "group", "aria-label": t('settings.focusPolicy'), children: FOCUS_OPTIONS.map((option) => (_jsx("button", { type: "button", className: styles.segBtn, "data-focus-policy": option.value, "aria-pressed": settings.focusPolicy === option.value, onClick: () => setSetting('focusPolicy', option.value), children: t(option.label) }, option.value))) })] }), _jsxs("div", { className: styles.fieldBlock, children: [_jsxs("div", { className: styles.fieldTop, children: [_jsxs("span", { className: styles.rowText, children: [_jsx("span", { className: styles.label, children: t('settings.soundMode') }), _jsx("span", { className: styles.hint, children: t('settings.soundModeHint') })] }), _jsxs("div", { className: styles.controlsInline, children: [_jsx("select", { "data-setting": "soundMode", className: styles.select, value: settings.soundMode, onChange: (event) => setSetting('soundMode', event.target.value), children: SOUND_OPTIONS.map((option) => (_jsx("option", { value: option.value, children: t(option.label) }, option.value))) }), settings.soundMode !== 'off' ? (_jsx("button", { type: "button", className: styles.btn, "data-action": "preview-sound", onClick: () => previewSound(settings.soundMode, settings.volume, settings.soundUrl), children: t('settings.previewSound') })) : null] })] }), settings.soundMode === 'custom' ? (_jsxs("div", { className: styles.rowText, children: [_jsx("label", { className: styles.label, htmlFor: "tn-sound-url", children: t('settings.soundUrl') }), _jsx("span", { className: styles.hint, children: t('settings.soundUrlHint') }), _jsx("input", { id: "tn-sound-url", type: "url", "data-setting": "soundUrl", className: styles.input, value: settings.soundUrl, placeholder: "https://example.com/ding.mp3", onChange: (event) => setSetting('soundUrl', event.target.value) }), urlUnsafe ? _jsx("span", { className: styles.warnHint, children: t('settings.soundUrlUnsafe') }) : null] })) : null, settings.soundMode !== 'off' ? (_jsxs("div", { className: styles.fieldTop, children: [_jsx("label", { className: `${styles.label} ${styles.mono}`, htmlFor: "tn-volume", children: `${t('settings.volume')} ${Math.round(settings.volume * 100)}%` }), _jsx("input", { id: "tn-volume", type: "range", "data-setting": "volume", className: styles.range, min: 0, max: 1, step: 0.05, value: settings.volume, onChange: (event) => setSetting('volume', Number(event.target.value)) })] })) : null] })] }), _jsxs(Card, { title: t('settings.group.appearance'), disabled: !settings.enabled, children: [_jsx("div", { className: styles.fieldBlock, children: _jsxs("div", { className: styles.fieldTop, children: [_jsxs("span", { className: styles.rowText, children: [_jsx("span", { className: styles.label, children: t('settings.toastPosition') }), _jsx("span", { className: styles.hint, children: t('settings.toastPositionHint') })] }), _jsx("select", { "data-setting": "toastPosition", className: styles.select, value: settings.toastPosition, onChange: (event) => setSetting('toastPosition', event.target.value), children: POSITION_OPTIONS.map((option) => (_jsx("option", { value: option.value, children: t(option.label) }, option.value))) })] }) }), _jsx("div", { className: styles.fieldBlock, children: _jsxs("div", { className: styles.fieldTop, children: [_jsxs("span", { className: styles.rowText, children: [_jsx("span", { className: styles.label, children: t('settings.toastSeconds') }), _jsx("span", { className: styles.hint, children: t('settings.toastSecondsHint') })] }), _jsx("input", { type: "number", "data-setting": "toastSeconds", className: `${styles.input} ${styles.numberInput}`, min: MIN_SECONDS, max: MAX_SECONDS, step: 1, value: settings.toastSeconds, onChange: (event) => {
                                        // Commit only in-range values while typing so an intermediate
                                        // digit does not snap the field; the blur handler clamps the rest.
                                        const value = Number(event.target.value);
                                        if (event.target.value !== '' && value >= MIN_SECONDS && value <= MAX_SECONDS) {
                                            setSetting('toastSeconds', Math.round(value));
                                        }
                                    }, onBlur: (event) => setSetting('toastSeconds', clampSeconds(event.target.value)) })] }) }), _jsxs("div", { className: styles.fieldBlock, children: [_jsx("label", { className: styles.label, htmlFor: "tn-tpl-title", children: t('settings.templateTitle') }), _jsx("span", { className: styles.hint, children: t('settings.templateHint') }), _jsx("input", { id: "tn-tpl-title", type: "text", "data-setting": "templateTitle", className: styles.input, value: settings.templateTitle, onFocus: () => setActiveTemplateTarget('title'), onChange: (event) => setSetting('templateTitle', event.target.value) }), _jsx("label", { className: styles.label, htmlFor: "tn-tpl-body", children: t('settings.templateBody') }), _jsx("input", { id: "tn-tpl-body", type: "text", "data-setting": "templateBody", className: styles.input, value: settings.templateBody, onFocus: () => setActiveTemplateTarget('body'), onChange: (event) => setSetting('templateBody', event.target.value) }), _jsxs("div", { className: styles.chips, children: [_jsx("span", { className: styles.hint, children: t('settings.placeholderInsert') }), PLACEHOLDERS.map((token) => (_jsx("button", { type: "button", className: styles.chipBtn, "data-placeholder": token, onClick: () => insertPlaceholder(token), children: token }, token)))] }), _jsx("span", { className: styles.hint, children: t('settings.toastPreview') }), _jsx("div", { className: styles.previewBox, "data-testid": "tn-template-preview", children: _jsxs("div", { className: styles.rowText, children: [_jsx("div", { className: styles.previewTitle, children: preview.title }), _jsx("div", { className: styles.previewBody, children: preview.body })] }) })] })] }), _jsxs(Card, { title: t('settings.group.quiet'), disabled: !settings.enabled, children: [_jsx(SwitchRow, { settingKey: "quietEnabled", label: t('settings.quietEnabled'), hint: t('settings.quietEnabledHint'), checked: settings.quietEnabled, onToggle: (on) => setSetting('quietEnabled', on) }), settings.quietEnabled ? (_jsx("div", { className: `${styles.fieldBlock} ${styles.subRow}`, children: _jsxs("div", { className: styles.inlineFields, children: [_jsxs("label", { className: styles.inlineField, children: [_jsx("span", { className: styles.hint, children: t('settings.quietFrom') }), _jsx("input", { type: "time", "data-setting": "quietFrom", className: styles.timeInput, value: settings.quietFrom, onChange: (event) => setSetting('quietFrom', event.target.value) })] }), _jsxs("label", { className: styles.inlineField, children: [_jsx("span", { className: styles.hint, children: t('settings.quietTo') }), _jsx("input", { type: "time", "data-setting": "quietTo", className: styles.timeInput, value: settings.quietTo, onChange: (event) => setSetting('quietTo', event.target.value) })] })] }) })) : null, recentSessions.length > 0 ? (_jsxs("div", { className: styles.fieldBlock, children: [_jsx("span", { className: styles.label, children: t('settings.recentSessions') }), _jsx("span", { className: styles.hint, children: t('settings.recentSessionsHint') }), _jsx("div", { className: styles.chips, children: recentSessions.map((row) => {
                                    const muted = settings.mutedSessions.includes(row.id);
                                    return (_jsxs("button", { type: "button", className: styles.chipBtn, "data-session-chip": row.id, "data-muted": muted ? 'true' : 'false', onClick: () => toggleMutedSession(row.id), children: [_jsx("span", { className: styles.chipLabel, children: row.title }), _jsx("span", { children: muted ? t('settings.sessionMuted') : t('settings.sessionActive') })] }, row.id));
                                }) })] })) : null, _jsxs("div", { className: styles.fieldBlock, children: [_jsx("label", { className: styles.label, htmlFor: "tn-muted-sessions", children: t('settings.mutedSessions') }), _jsx("span", { className: styles.hint, children: t('settings.mutedSessionsHint') }), _jsx("textarea", { id: "tn-muted-sessions", "data-setting": "mutedSessions", className: styles.textarea, rows: 3, value: mutedDraft, onChange: (event) => {
                                    setMutedDraft(event.target.value);
                                    setSetting('mutedSessions', event.target.value.split('\n').map((line) => line.trim()).filter((line) => line !== ''));
                                } })] })] }), _jsx(Card, { title: t('settings.group.config'), children: _jsxs("div", { className: styles.fieldBlock, children: [_jsxs("div", { className: styles.fieldTop, children: [_jsx("span", { className: styles.hint, children: t('settings.configHint') }), _jsxs("div", { className: styles.controlsInline, children: [_jsx("input", { ref: importInputRef, type: "file", accept: ".json,application/json", "data-testid": "tn-import-input", style: { display: 'none' }, onChange: (event) => { void handleImportFile(event); } }), _jsx("button", { type: "button", className: styles.btn, "data-action": "export", onClick: handleExport, children: t('settings.export') }), _jsx("button", { type: "button", className: styles.btn, "data-action": "import", onClick: () => { importInputRef.current?.click(); }, children: t('settings.import') }), _jsx("button", { type: "button", className: styles.btn, "data-action": "reset", onClick: handleReset, children: t('settings.reset') })] })] }), configFeedback !== null ? (_jsx("div", { className: styles.statusText, "data-tone": configFeedback.tone, role: configFeedback.tone === 'error' ? 'alert' : 'status', "data-testid": "tn-config-feedback", children: configFeedback.text })) : null] }) })] }));
}
