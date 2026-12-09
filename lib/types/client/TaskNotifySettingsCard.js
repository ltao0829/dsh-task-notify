import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
/**
 * The task-notify settings page: Powertools-inspired grouped cards over the
 * localStorage-backed settings store, contributed to the Plugins settings
 * section's `settings.plugins.tab` seat.
 *
 * Uses native controls + CSS Modules styled with DSH 0.2 theme tokens so the
 * client bundle never requires any module outside `build/platform-modules.json`.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { getHostBridgeStatus, subscribeHostBridgeStatus, triggerHostTestNotification, } from "./host-bridge.js";
import { exportSettingsJson, getSettings, importSettingsJson, isQuietTime, isSafeSoundUrl, resetSettings, setSetting, subscribeSettings, } from "./settings.js";
import { previewNotification, previewSound, requestBrowserNotificationPermission, resolveNotification, willUseBrowserNotification, } from "./notify.js";
import styles from './TaskNotifySettingsCard.module.css';
const EVENT_ROWS = [
    { key: 'turn', label: 'settings.turn', hint: 'settings.turnHint' },
    { key: 'job', label: 'settings.job', hint: 'settings.jobHint' },
    { key: 'allSessions', label: 'settings.allSessions', hint: 'settings.allSessionsHint', sub: true },
    { key: 'review', label: 'settings.review', hint: 'settings.reviewHint' },
    { key: 'failure', label: 'settings.failure', hint: 'settings.failureHint' },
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
const PLACEHOLDERS = ['{title}', '{session}', '{kind}'];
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
    // DSH runtime supplies `useSessions` consistently; unit tests without the
    // full DSH provider omit it. The presence check stays invariant per mount.
    const recentSessions = typeof props.useSessions === 'function'
        ? props.useSessions(selectRecentSessions, sameRecentSessions)
        : [];
    const [permission, setPermission] = useState(readPermission);
    const [mutedDraft, setMutedDraft] = useState(() => getSettings().mutedSessions.join('\n'));
    const [activeTemplateTarget, setActiveTemplateTarget] = useState('body');
    const [configFeedback, setConfigFeedback] = useState(null);
    const importInputRef = useRef(null);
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
    const preview = resolveNotification({ kind: 'turn', sessionId: 'sess-demo', title: t('settings.previewSampleTitle') }, { templateTitle: settings.templateTitle, templateBody: settings.templateBody }, t);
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
                                }, children: t('settings.testNotify') })] })] }), _jsx("div", { className: styles.card, children: _jsx("div", { className: styles.cardBody, children: _jsx(SwitchRow, { settingKey: "enabled", label: t('settings.enabled'), hint: t('settings.enabledHint'), checked: settings.enabled, onToggle: (on) => setSetting('enabled', on) }) }) }), _jsx(Card, { title: t('settings.group.events'), disabled: !settings.enabled, children: EVENT_ROWS.map((row) => (_jsx(SwitchRow, { settingKey: row.key, label: t(row.label), hint: t(row.hint), checked: settings[row.key], sub: row.sub, onToggle: (on) => setSetting(row.key, on) }, row.key))) }), _jsxs(Card, { title: t('settings.group.channels'), disabled: !settings.enabled, children: [CHANNEL_ROWS.map((row) => (_jsx(SwitchRow, { settingKey: row.key, label: t(row.label), hint: t(row.hint), checked: settings[row.key], onToggle: (on) => {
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
