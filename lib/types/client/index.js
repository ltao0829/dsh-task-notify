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
import { diffCompletions, toSnapshotView } from "../detect.js";
import { buildCatchUpDigest, createBurstCoalescer, summarizeBurstBatch, } from "../shared/inbox.js";
import { evaluateRules } from "../shared/rules.js";
import { createSessionWatchdog, WATCHDOG_TICK_MS } from "../shared/watchdog.js";
import { fetchWebhookSummary, getHostBridgeStatus, mirrorEscalationEvent, probeHostBridge, pushSettingsToHost, } from "./host-bridge.js";
import { getInboxEntries, markInboxRead, recordInboxEntry, syncInboxFromHost } from "./inbox.js";
import { ensureAudioUnlock, notifyEvent, resolveNotification } from "./notify.js";
import { NS, en, zh } from "./locales.js";
import { getSettings, isQuietTime, subscribeSettings } from "./settings.js";
import { TaskNotifySettingsCard } from "./TaskNotifySettingsCard.js";
/** Services required by this plugin. */
export const inject = ['slots', 'locale', 'sessions', 'uiSession', 'jobs'];
/** Window within which a `lastAgentError` failure suppresses the trailing `turn` event. */
const FAILURE_COALESCE_MS = 1500;
/** Presentation options derived from the settings snapshot. */
export function optionsFor(cfg, decision) {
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
    };
}
/** Build a rule-engine event input from a CompletionEvent. */
function toRuleInput(event) {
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
    };
}
/** Whether a reminder is muted for this session. */
function isMutedSession(cfg, sessionId) {
    return cfg.mutedSessions.includes(sessionId);
}
/** Whether the browser window/tab is currently visible and focused. */
function isWindowFocused() {
    if (typeof document === 'undefined')
        return true;
    if (document.visibilityState === 'hidden')
        return false;
    if (typeof document.hasFocus === 'function')
        return document.hasFocus();
    return true;
}
/** Whether the configured focus policy suppresses an alert for this session right now. */
function suppressedByFocus(cfg, isMainView) {
    if (cfg.focusPolicy === 'always')
        return false;
    const focused = isWindowFocused();
    if (cfg.focusPolicy === 'unfocused')
        return focused;
    return focused && isMainView;
}
function stripTitleBadge(value) {
    return value.replace(/^\(\d+\)\s+/, '');
}
/**
 * Register the reminder watcher, title-bar unread badge, and settings page.
 * @param ctx - client root context.
 */
export function apply(ctx) {
    ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'task-notify: dictionaries');
    const t = ctx.locale.bind(NS);
    // Seed the host native backend with current settings and probe its platform
    // capability once at startup; later setting edits re-push on their own.
    const localeSnapshot = ctx.locale?.getSnapshot?.();
    const initialLang = localeSnapshot?.active === 'zh' ? 'zh' : 'en';
    pushSettingsToHost(getSettings(), initialLang);
    void probeHostBridge();
    void fetchWebhookSummary();
    void syncInboxFromHost();
    const activeLocaleLang = () => {
        const active = ctx.locale?.getSnapshot?.()?.active;
        return active === 'en' ? 'en' : 'zh';
    };
    ctx.slots.inject('settings.plugins.tab', () => ctx.slots.register({
        name: 'settings.plugins.tab',
        id: NS,
        order: 10,
        label: () => t('settings.title'),
        locale: NS,
    }, TaskNotifySettingsCard));
    const sessions = ctx.sessions;
    const ui = ctx.uiSession;
    const jobs = ctx.jobs;
    // Sessions observed running at least once since this page loaded. Used as the
    // default job-stream target set: a Session that never ran here cannot hold a
    // job whose completion this page is waiting on, and watching every catalog
    // row would open one `job.list` stream per Session.
    const activeSessions = new Set();
    const jobWatchers = new Map();
    /** Open and release job rosters so exactly `targets` are watched. */
    const syncJobWatchers = (targets) => {
        for (const [id, stop] of [...jobWatchers]) {
            if (targets.has(id))
                continue;
            stop();
            jobWatchers.delete(id);
        }
        for (const id of targets) {
            if (jobWatchers.has(id))
                continue;
            jobWatchers.set(id, jobs.watchRows(id));
        }
    };
    const recentFailureAt = new Map();
    const runningSince = new Map();
    const trackedWatchdogIds = new Set();
    const unfocusedFinishedIds = new Set();
    let latestSnapshot = null;
    let titleSyncing = false;
    let appliedTitleBadge = false;
    let awaySince = isWindowFocused() ? null : Date.now();
    const deliveryCoalescer = createBurstCoalescer({
        getWindowMs: () => getSettings().coalesceWindowSeconds * 1000,
        isUrgent: (item) => item.urgent,
        onFlush: (batch) => {
            if (batch.length === 1) {
                const single = batch[0];
                notifyEvent(single.event, single.options, t);
                return;
            }
            const summary = summarizeBurstBatch(batch, activeLocaleLang());
            const representative = batch.find((item) => item.kind === 'failure')
                ?? batch.find((item) => item.kind === 'review')
                ?? batch[0];
            const sound = batch.find((item) => item.options.sound !== 'off')?.options.sound ?? 'off';
            const firstOpts = representative.options;
            notifyEvent(representative.event, {
                ...firstOpts,
                toast: batch.some((item) => item.options.toast !== false),
                browser: batch.some((item) => item.options.browser),
                sound,
                templateTitle: summary.title,
                templateBody: summary.body,
            }, t);
        },
    });
    const dispatchEvent = (event, cfg, decision, isMain) => {
        const focused = isWindowFocused();
        const opts = optionsFor(cfg, decision);
        const resolved = resolveNotification(event, opts, t);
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
        });
        if (focused && isMain) {
            markInboxRead({ sessionId: event.sessionId });
        }
        else if (cfg.escalationEnabled && event.kind === 'review') {
            mirrorEscalationEvent({
                kind: 'review',
                sessionId: event.sessionId,
                title: resolved.title,
                body: resolved.body,
                cwd: event.cwd,
                priority: decision.priority,
            });
        }
        if (!decision.bypassFocus && suppressedByFocus(cfg, isMain))
            return;
        deliveryCoalescer.push({
            event,
            options: opts,
            kind: event.kind,
            sessionId: event.sessionId,
            title: resolved.title,
            body: resolved.body,
            priority: decision.priority,
            urgent: decision.priority === 'high' || decision.priority === 'critical',
        });
    };
    const ackFocusedMainSessions = () => {
        const list = sessions.list.getSnapshot();
        const mainIds = new Set();
        for (const [id, row] of Object.entries(list.byId)) {
            if ((row.retainedBy?.mainView ?? 0) > 0)
                mainIds.add(id);
        }
        if (mainIds.size === 0)
            return;
        const unread = getInboxEntries();
        for (const id of mainIds) {
            if (unread.some((entry) => entry.status === 'unread' && entry.sessionId === id)) {
                markInboxRead({ sessionId: id });
            }
        }
    };
    const watchdog = createSessionWatchdog({
        getConfig: () => {
            const cfg = getSettings();
            return {
                enabled: cfg.enabled && cfg.anomaly,
                stallMinutes: cfg.stallMinutes,
                toolErrorStreak: cfg.toolErrorStreak,
                compactionBurst: cfg.compactionBurst,
                pendingStaleMinutes: cfg.pendingStaleMinutes,
            };
        },
        onAlert: (alert) => {
            const cfg = getSettings();
            if (!cfg.enabled || !cfg.anomaly)
                return;
            if (isMutedSession(cfg, alert.sessionId))
                return;
            const row = sessions.list.getSnapshot().byId[alert.sessionId];
            if (cfg.ignoreSubagents && row?.origin === 'subagent')
                return;
            const anomalyEvent = {
                kind: 'anomaly',
                sessionId: alert.sessionId,
                ...(alert.title === undefined ? {} : { title: alert.title }),
                ...(alert.cwd === undefined ? {} : { cwd: alert.cwd }),
                anomalyKind: alert.anomalyKind,
                message: alert.message,
            };
            const decision = evaluateRules(toRuleInput(anomalyEvent), {
                minDurationSeconds: cfg.minDurationSeconds,
                rules: cfg.rules,
            });
            if (!decision.allow)
                return;
            if (isQuietTime(cfg) && !decision.bypassQuiet)
                return;
            const isMain = (row?.retainedBy?.mainView ?? 0) > 0;
            if (!isWindowFocused()) {
                unfocusedFinishedIds.add(alert.sessionId);
                syncTitleBadge();
            }
            dispatchEvent(anomalyEvent, cfg, decision, isMain);
        },
    });
    const syncTitleBadge = () => {
        if (typeof document === 'undefined')
            return;
        const cfg = getSettings();
        const list = sessions.list.getSnapshot();
        const status = ui.sessionStatus.getSnapshot();
        const focused = isWindowFocused();
        for (const id of [...unfocusedFinishedIds]) {
            const row = list.byId[id];
            if (row === undefined) {
                unfocusedFinishedIds.delete(id);
                continue;
            }
            const isMain = (row.retainedBy?.mainView ?? 0) > 0;
            const liveRunning = status.get(id)?.running ?? row.running;
            if (liveRunning || (focused && isMain)) {
                unfocusedFinishedIds.delete(id);
            }
        }
        let count = 0;
        if (cfg.enabled && cfg.titleBadge) {
            const unread = new Set();
            const skip = (id) => {
                if (cfg.mutedSessions.includes(id))
                    return true;
                const row = list.byId[id];
                return cfg.ignoreSubagents && row?.origin === 'subagent';
            };
            for (const id of unfocusedFinishedIds) {
                if (!skip(id))
                    unread.add(id);
            }
            for (const [id, st] of status) {
                if (skip(id))
                    continue;
                const isMain = (list.byId[id]?.retainedBy?.mainView ?? 0) > 0;
                if (st.completionUnread && !(focused && isMain)) {
                    unread.add(id);
                }
                else if (st.pendingInteraction !== undefined && !(focused && isMain)) {
                    unread.add(id);
                }
            }
            count = unread.size;
        }
        if (typeof document.title === 'string' && document.title !== '') {
            const clean = stripTitleBadge(document.title);
            const nextTitle = count > 0 ? `(${count}) ${clean}` : clean;
            if (document.title !== nextTitle && (count > 0 || appliedTitleBadge)) {
                titleSyncing = true;
                try {
                    document.title = nextTitle;
                }
                finally {
                    titleSyncing = false;
                }
            }
            appliedTitleBadge = count > 0;
        }
    };
    // Turn-failure watcher. `lastAgentError` lives on the Session face, and a
    // face exists only for a retained generation, so this observes exactly the
    // Sessions the workspace already keeps open — the same reach the 0.1.x
    // `sessions.binding(id)?.session` watcher had, and it costs no extra retain.
    const errorSeen = new Map();
    const errorUnsubs = new Map();
    const syncErrorWatchers = () => {
        const list = sessions.list.getSnapshot();
        const ids = new Set(list.ids);
        for (const [id, unsubscribe] of [...errorUnsubs]) {
            if (ids.has(id))
                continue;
            unsubscribe();
            errorUnsubs.delete(id);
            errorSeen.delete(id);
        }
        for (const id of ids) {
            if (errorUnsubs.has(id))
                continue;
            const binding = sessions.binding(id);
            if (binding === undefined)
                continue;
            const face = binding.session;
            const onSnapshot = () => {
                const error = face.getSnapshot().lastAgentError;
                const before = errorSeen.get(id);
                errorSeen.set(id, error);
                if (before === undefined || before !== null || error === null)
                    return;
                recentFailureAt.set(id, Date.now());
                const cfg = getSettings();
                if (!cfg.enabled || !cfg.failure)
                    return;
                const row = sessions.list.getSnapshot().byId[id];
                if (cfg.ignoreSubagents && row?.origin === 'subagent')
                    return;
                if (isMutedSession(cfg, id))
                    return;
                const title = row?.displayTitle ?? id;
                const cwd = row?.cwd;
                const failureEvent = {
                    kind: 'failure',
                    sessionId: id,
                    title,
                    ...(typeof cwd === 'string' && cwd !== '' ? { cwd } : {}),
                    message: error,
                };
                const decision = evaluateRules(toRuleInput(failureEvent), {
                    minDurationSeconds: cfg.minDurationSeconds,
                    rules: cfg.rules,
                });
                if (!decision.allow)
                    return;
                if (isQuietTime(cfg) && !decision.bypassQuiet)
                    return;
                const isMain = (row?.retainedBy?.mainView ?? 0) > 0;
                if (!isWindowFocused()) {
                    unfocusedFinishedIds.add(id);
                    syncTitleBadge();
                }
                dispatchEvent(failureEvent, cfg, decision, isMain);
            };
            errorUnsubs.set(id, face.subscribe(onSnapshot));
            onSnapshot();
        }
    };
    let prev = null;
    let inited = false;
    /** One reconcile pass over the three sources. */
    const reconcileOnce = () => {
        const list = sessions.list.getSnapshot();
        const status = ui.sessionStatus.getSnapshot();
        const cfg = getSettings();
        const inList = new Set(Object.keys(list.byId));
        for (const id of activeSessions)
            if (!inList.has(id))
                activeSessions.delete(id);
        for (const id of runningSince.keys())
            if (!inList.has(id))
                runningSince.delete(id);
        const now = Date.now();
        const statusRunning = new Map();
        for (const [id, value] of status) {
            if (value.running !== undefined)
                statusRunning.set(id, value.running);
        }
        for (const id of inList) {
            const running = statusRunning.get(id) ?? list.byId[id]?.running ?? false;
            if (running) {
                activeSessions.add(id);
                if (!runningSince.has(id))
                    runningSince.set(id, now);
            }
        }
        syncJobWatchers(cfg.allSessions ? inList : activeSessions);
        syncErrorWatchers();
        const next = toSnapshotView(list, status, jobs.state.getSnapshot());
        latestSnapshot = next;
        // Wait for the initial Session list hydration (`phase === 'ready'`) before
        // firing diff events so reconnecting/booting never replays settled turns.
        if (list.phase !== 'ready') {
            prev = next;
            syncTitleBadge();
            return;
        }
        if (!inited) {
            // First ready observation only establishes a baseline — page load never
            // replays history for every already-settled task.
            prev = next;
            inited = true;
            syncTitleBadge();
            return;
        }
        const events = diffCompletions(prev, next);
        prev = next;
        for (const [id, row] of Object.entries(next.sessions)) {
            if (!row.running && events.every((event) => !(event.kind === 'turn' && event.sessionId === id))) {
                runningSince.delete(id);
            }
        }
        // Keep client watchdog aligned with live running & pending-interaction state.
        for (const id of [...trackedWatchdogIds]) {
            if (next.sessions[id] === undefined) {
                trackedWatchdogIds.delete(id);
                watchdog.removeSession(id);
            }
        }
        for (const [id, row] of Object.entries(next.sessions)) {
            if (cfg.ignoreSubagents && row.isSubagent)
                continue;
            trackedWatchdogIds.add(id);
            const meta = { title: row.title, cwd: row.cwd };
            if (row.running)
                watchdog.markRunning(id, meta);
            else
                watchdog.markIdle(id);
            if (row.pending !== undefined) {
                watchdog.markPending(id, row.pending.key, row.pending.kind, meta);
            }
            else {
                watchdog.clearPending(id);
            }
        }
        if (events.length === 0) {
            syncTitleBadge();
            return;
        }
        const focused = isWindowFocused();
        for (const event of events) {
            const row = next.sessions[event.sessionId];
            const isSubagent = row?.isSubagent === true;
            const isMain = row?.isMainView === true;
            if (event.kind === 'turn') {
                const startedAt = runningSince.get(event.sessionId);
                runningSince.delete(event.sessionId);
                if (startedAt !== undefined) {
                    event.durationMs = Math.max(0, now - startedAt);
                }
            }
            if (event.kind !== 'job' && cfg.ignoreSubagents && isSubagent)
                continue;
            if (event.kind === 'turn') {
                const failedRecently = now - (recentFailureAt.get(event.sessionId) ?? -Infinity) <= FAILURE_COALESCE_MS;
                const liveError = sessions.binding(event.sessionId)?.session.getSnapshot().lastAgentError;
                if (failedRecently || (liveError !== undefined && liveError !== null))
                    continue;
            }
            if (!cfg.enabled)
                continue;
            if (event.kind === 'turn' && !cfg.turn)
                continue;
            if (event.kind === 'review' && !cfg.review)
                continue;
            if (event.kind === 'failure' && !cfg.failure)
                continue;
            if (event.kind === 'job') {
                const failed = event.job.status === 'failed' || event.job.status === 'killed';
                if (failed && !cfg.failure)
                    continue;
                if (!failed && !cfg.job)
                    continue;
            }
            if (isMutedSession(cfg, event.sessionId))
                continue;
            const decision = evaluateRules(toRuleInput(event), {
                minDurationSeconds: cfg.minDurationSeconds,
                rules: cfg.rules,
            });
            if (!decision.allow)
                continue;
            if (isQuietTime(cfg) && !decision.bypassQuiet)
                continue;
            if (!focused && (event.kind === 'turn' || event.kind === 'review')) {
                unfocusedFinishedIds.add(event.sessionId);
            }
            dispatchEvent(event, cfg, decision, isMain);
        }
        syncTitleBadge();
    };
    // One subscription can make another fire (opening a job stream publishes a
    // roster). Collapse that cascade into a bounded re-run instead of recursing.
    let reconciling = false;
    let queued = false;
    const reconcile = () => {
        if (reconciling) {
            queued = true;
            return;
        }
        reconciling = true;
        try {
            reconcileOnce();
        }
        finally {
            reconciling = false;
        }
        if (queued) {
            queued = false;
            reconcile();
        }
    };
    ctx.effect(() => {
        // Unlock Web Audio and request OS notification permission on first gesture.
        const disposeAudioUnlock = ensureAudioUnlock();
        const unsubscribers = [
            sessions.list.subscribe(reconcile),
            ui.sessionStatus.subscribe(reconcile),
            jobs.state.subscribe(reconcile),
            subscribeSettings(() => {
                reconcile();
                syncTitleBadge();
            }),
        ];
        const onWindowFocusChange = () => {
            syncTitleBadge();
            const focused = isWindowFocused();
            if (!focused) {
                if (awaySince === null)
                    awaySince = Date.now();
                return;
            }
            ackFocusedMainSessions();
            if (awaySince === null)
                return;
            const leftAt = awaySince;
            awaySince = null;
            const cfg = getSettings();
            if (!cfg.enabled)
                return;
            const awayEntries = getInboxEntries().filter((entry) => entry.status === 'unread' && entry.createdAt >= leftAt);
            if (awayEntries.length < 2)
                return;
            const digest = buildCatchUpDigest(awayEntries, 3);
            const lang = activeLocaleLang();
            const parts = [];
            if (digest.counts.failure > 0)
                parts.push(lang === 'zh' ? `${digest.counts.failure} 失败` : `${digest.counts.failure} failed`);
            if (digest.counts.anomaly > 0)
                parts.push(lang === 'zh' ? `${digest.counts.anomaly} 异常` : `${digest.counts.anomaly} anomaly`);
            if (digest.counts.review > 0)
                parts.push(lang === 'zh' ? `${digest.counts.review} 审核` : `${digest.counts.review} review`);
            if (digest.counts.job > 0)
                parts.push(lang === 'zh' ? `${digest.counts.job} 后台` : `${digest.counts.job} job`);
            if (digest.counts.turn > 0)
                parts.push(lang === 'zh' ? `${digest.counts.turn} 完成` : `${digest.counts.turn} turn`);
            const highlightsText = digest.highlights
                .map((item) => item.body || item.title)
                .filter((item) => item !== '')
                .slice(0, 3)
                .join(' · ');
            const countPrefix = lang === 'zh'
                ? `${digest.totalUnread} 条未读`
                : `${digest.totalUnread} unread`;
            const summaryLine = parts.length > 0
                ? `${countPrefix}（${parts.join(lang === 'zh' ? '、' : ', ')}）`
                : countPrefix;
            const bodyText = highlightsText !== '' ? `${summaryLine} — ${highlightsText}` : summaryLine;
            const digestTitle = t('settings.digestAwayTitle');
            const digestSessionId = digest.highlights[0]?.sessionId ?? 'digest';
            const digestEvent = digest.counts.failure > 0
                ? { kind: 'failure', sessionId: digestSessionId, title: digestTitle, message: bodyText }
                : { kind: 'turn', sessionId: digestSessionId, title: digestTitle };
            notifyEvent(digestEvent, {
                ...optionsFor(cfg),
                toast: true,
                browser: false,
                sound: 'off',
                templateTitle: digestTitle,
                templateBody: bodyText,
            }, t);
        };
        const hasWindow = typeof window !== 'undefined' && typeof window.addEventListener === 'function';
        const hasDoc = typeof document !== 'undefined' && typeof document.addEventListener === 'function';
        if (hasWindow) {
            window.addEventListener('focus', onWindowFocusChange);
            window.addEventListener('blur', onWindowFocusChange);
        }
        if (hasDoc) {
            document.addEventListener('visibilitychange', onWindowFocusChange);
        }
        const titleEl = typeof document !== 'undefined' ? document.querySelector('title') : null;
        const titleObserver = titleEl !== null && typeof MutationObserver === 'function'
            ? new MutationObserver(() => {
                if (!titleSyncing && latestSnapshot !== null)
                    syncTitleBadge();
            })
            : null;
        if (titleObserver !== null && titleEl !== null) {
            titleObserver.observe(titleEl, { childList: true, characterData: true, subtree: true });
        }
        const watchdogTimer = setInterval(() => watchdog.tick(), WATCHDOG_TICK_MS);
        reconcile();
        return () => {
            clearInterval(watchdogTimer);
            watchdog.clear();
            trackedWatchdogIds.clear();
            disposeAudioUnlock();
            for (const unsubscribe of unsubscribers)
                unsubscribe();
            if (hasWindow) {
                window.removeEventListener('focus', onWindowFocusChange);
                window.removeEventListener('blur', onWindowFocusChange);
            }
            if (hasDoc) {
                document.removeEventListener('visibilitychange', onWindowFocusChange);
            }
            titleObserver?.disconnect();
            if (appliedTitleBadge && typeof document !== 'undefined' && typeof document.title === 'string') {
                const clean = stripTitleBadge(document.title);
                if (document.title !== clean) {
                    titleSyncing = true;
                    try {
                        document.title = clean;
                    }
                    finally {
                        titleSyncing = false;
                    }
                }
                appliedTitleBadge = false;
            }
            for (const stop of jobWatchers.values())
                stop();
            jobWatchers.clear();
            for (const unsubscribe of errorUnsubs.values())
                unsubscribe();
            errorUnsubs.clear();
            errorSeen.clear();
            unfocusedFinishedIds.clear();
            recentFailureAt.clear();
            runningSince.clear();
            deliveryCoalescer.dispose();
        };
    }, 'task-notify: watcher');
}
