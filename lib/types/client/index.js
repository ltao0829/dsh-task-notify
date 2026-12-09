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
import { ensureAudioUnlock, notifyEvent } from "./notify.js";
import { NS, en, zh } from "./locales.js";
import { getSettings, isQuietTime, subscribeSettings } from "./settings.js";
import { TaskNotifySettingsCard } from "./TaskNotifySettingsCard.js";
/** Services required by this plugin. */
export const inject = ['slots', 'locale', 'sessions', 'uiSession', 'jobs'];
/** Window within which a `lastAgentError` failure suppresses the trailing `turn` event. */
const FAILURE_COALESCE_MS = 1500;
/** Presentation options derived from the settings snapshot. */
export function optionsFor(cfg) {
    return {
        browser: cfg.browser,
        sound: cfg.soundMode,
        soundUrl: cfg.soundUrl,
        volume: cfg.volume,
        toastPosition: cfg.toastPosition,
        toastSeconds: cfg.toastSeconds,
        templateTitle: cfg.templateTitle,
        templateBody: cfg.templateBody,
    };
}
/** Whether a reminder for this session is suppressed by quiet hours or session mute. */
function suppressed(cfg, sessionId) {
    return isQuietTime(cfg) || cfg.mutedSessions.includes(sessionId);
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
    // Seed the host native backend with the current settings and UI language
    // once at startup; every later settings change re-pushes on its own.
    if (typeof fetch === 'function') {
        try {
            const localeSnapshot = ctx.locale?.getSnapshot?.();
            void Promise.resolve(fetch('/api/task-notify/settings', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                    settings: getSettings(),
                    lang: localeSnapshot?.active === 'zh' ? 'zh' : 'en',
                }),
            })).catch(() => { });
        }
        catch {
            // No bridge (headless host) or transient failure; local behavior continues.
        }
    }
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
    const unfocusedFinishedIds = new Set();
    let latestSnapshot = null;
    let titleSyncing = false;
    let appliedTitleBadge = false;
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
                if (suppressed(cfg, id))
                    return;
                const isMain = (row?.retainedBy?.mainView ?? 0) > 0;
                if (!isWindowFocused()) {
                    unfocusedFinishedIds.add(id);
                    syncTitleBadge();
                }
                if (suppressedByFocus(cfg, isMain))
                    return;
                const title = row?.displayTitle ?? id;
                notifyEvent({ kind: 'failure', sessionId: id, title, message: error }, optionsFor(cfg), t);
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
        const statusRunning = new Map();
        for (const [id, value] of status) {
            if (value.running !== undefined)
                statusRunning.set(id, value.running);
        }
        for (const id of inList) {
            const running = statusRunning.get(id) ?? list.byId[id]?.running ?? false;
            if (running)
                activeSessions.add(id);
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
        if (events.length === 0) {
            syncTitleBadge();
            return;
        }
        const focused = isWindowFocused();
        const now = Date.now();
        for (const event of events) {
            const row = next.sessions[event.sessionId];
            const isSubagent = row?.isSubagent === true;
            const isMain = row?.isMainView === true;
            if (event.kind !== 'job' && cfg.ignoreSubagents && isSubagent)
                continue;
            if (event.kind === 'turn') {
                const failedRecently = now - (recentFailureAt.get(event.sessionId) ?? -Infinity) <= FAILURE_COALESCE_MS;
                const liveError = sessions.binding(event.sessionId)?.session.getSnapshot().lastAgentError;
                if (failedRecently || (liveError !== undefined && liveError !== null))
                    continue;
            }
            if (!focused && !suppressed(cfg, event.sessionId) && (event.kind === 'turn' || event.kind === 'review')) {
                unfocusedFinishedIds.add(event.sessionId);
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
            if (suppressed(cfg, event.sessionId))
                continue;
            if (suppressedByFocus(cfg, isMain))
                continue;
            notifyEvent(event, optionsFor(cfg), t);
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
        const onWindowFocusChange = () => { syncTitleBadge(); };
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
        reconcile();
        return () => {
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
        };
    }, 'task-notify: watcher');
}
