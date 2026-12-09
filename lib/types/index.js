/**
 * dsh-task-notify host half: unified cross-platform native notification backend
 * and settings/status bridge.
 *
 * The browser half renders in-page toasts, sound, and fallback web notifications.
 * On Windows, macOS, and Linux, this host half owns native OS notifications so
 * reminders still fire from a headless deployment or closed browser tab while
 * avoiding duplicate OS popups on loopback desktop/web sessions.
 *
 * Scope boundaries:
 * - No audio or urgency control on OS native notifications (sound remains client-side).
 * - Review-kind events (plan approval / question) are surfaced while a tab is open
 *   in this stage; escalation across offline states is planned for later stages.
 * @module @ltao0829/dsh-task-notify
 */
import { registerHostBridge } from "./host/bridge.js";
import { createHostInboxStore } from "./host/inbox-store.js";
import { createHostWebhookStore } from "./host/webhook.js";
import { isSupportedNativePlatform, nativeBackendForPlatform, sendNativeNotification, } from "./host/native-notify.js";
import { BRIDGE_PROTOCOL_VERSION, DEFAULT_HOST_SETTINGS, isQuietWindow, sanitizeHostSettings, shouldHostSendNativeNotification, } from "./shared/bridge.js";
import { createEscalationEngine } from "./shared/escalation.js";
import { createBurstCoalescer, summarizeBurstBatch, } from "./shared/inbox.js";
import { evaluateRules, formatDuration, pathBasename, } from "./shared/rules.js";
import { createSessionWatchdog, WATCHDOG_TICK_MS, } from "./shared/watchdog.js";
/** Stable cordis plugin name (matches the cordis.patch.yml insert id). */
export const name = 'task-notify';
/** No required host services; the bridge mounts whenever `connection` is present. */
export const inject = [];
/** Event text mirroring the client half's `task-notify` locale dictionaries. */
const TEXT = {
    zh: {
        turn: '任务已完成',
        jobCompleted: '后台任务已完成',
        jobFailed: '后台任务失败',
        jobKilled: '后台任务被终止',
        failure: '任务失败',
        anomaly: '运行异常预警',
        anomalyStall: '长时间无响应',
        anomalyToolLoop: '工具连续报错',
        anomalyCompactionLoop: '上下文频繁压缩',
        anomalyPendingStale: '等待审核超时',
        testTitle: '任务完成提醒测试',
        testBody: 'DeepSeek Harness 宿主系统通知通道工作正常',
    },
    en: {
        turn: 'Turn finished',
        jobCompleted: 'Background job finished',
        jobFailed: 'Background job failed',
        jobKilled: 'Background job was killed',
        failure: 'Task failed',
        anomaly: 'Runtime anomaly alert',
        anomalyStall: 'Task stalled',
        anomalyToolLoop: 'Repeated tool errors',
        anomalyCompactionLoop: 'Frequent compaction',
        anomalyPendingStale: 'Review wait timeout',
        testTitle: 'Task notify test',
        testBody: 'DeepSeek Harness host OS notification channel is ready',
    },
};
const TEMPLATE_PLACEHOLDER = /\{(title|session|kind|cwd|duration)\}/g;
/** One-line error message for a notification body. */
function extractMessage(error) {
    if (error instanceof Error)
        return error.message;
    if (typeof error === 'string')
        return error;
    try {
        return String(error);
    }
    catch {
        return '';
    }
}
/**
 * Host entrypoint: unified native OS notification backend and bridge routes.
 * Stays inert when passed a stub context without Cordis hooks.
 * @param ctx - host plugin context.
 */
export function apply(ctx) {
    if (ctx === null
        || typeof ctx !== 'object'
        || typeof ctx.on !== 'function'
        || typeof ctx.get !== 'function') {
        return;
    }
    const hostCtx = ctx;
    let settings = { ...DEFAULT_HOST_SETTINGS, mutedSessions: [], rules: [] };
    let lang = 'en';
    /** Session ids with a live agent turn and start timestamps (no baseline = no completion event). */
    const runningSince = new Map();
    const inboxStore = createHostInboxStore();
    const webhookStore = createHostWebhookStore();
    const escalationEngine = createEscalationEngine();
    const coalescer = createBurstCoalescer({
        getWindowMs: () => settings.coalesceWindowSeconds * 1000,
        isUrgent: (item) => item.priority === 'high' || item.priority === 'critical',
        onFlush: (batch) => {
            const summary = summarizeBurstBatch(batch, lang);
            sendNativeNotification(summary.title, summary.body, process.platform);
        },
    });
    if (typeof hostCtx.effect === 'function') {
        hostCtx.effect(() => () => { coalescer.dispose(); }, 'task-notify: burst coalescer');
    }
    const sessionTitleOf = (session) => {
        const titles = hostCtx.get('sessionTitle');
        const snapshot = session === undefined ? undefined : titles?.get(session);
        if (snapshot !== undefined && snapshot.title !== undefined && snapshot.title !== '')
            return snapshot.title;
        const base = pathBasename(session?.header?.cwd);
        if (base !== '')
            return base;
        return session?.id ?? '';
    };
    const isSubagentSession = (session) => session?.header?.origin === 'subagent';
    const t = (key, overrideLang) => TEXT[overrideLang ?? lang][key];
    const titleOf = (event) => {
        if (event.kind === 'turn')
            return t('turn');
        if (event.kind === 'job') {
            if (event.job?.status === 'failed')
                return t('jobFailed');
            if (event.job?.status === 'killed')
                return t('jobKilled');
            return t('jobCompleted');
        }
        if (event.kind === 'anomaly')
            return t('anomaly');
        return t('failure');
    };
    const anomalyLabelOf = (kind) => {
        if (kind === 'tool-loop')
            return t('anomalyToolLoop');
        if (kind === 'compaction-loop')
            return t('anomalyCompactionLoop');
        if (kind === 'pending-stale')
            return t('anomalyPendingStale');
        return t('anomalyStall');
    };
    const bodyOf = (event) => {
        if (event.kind === 'turn')
            return event.title ?? event.sessionId;
        if (event.kind === 'job') {
            return event.job?.label === '' || event.job?.label === undefined
                ? (event.job?.kind ?? '')
                : `${event.job.kind}: ${event.job.label}`;
        }
        if (event.kind === 'anomaly') {
            const msg = event.message === '' || event.message === undefined ? '' : ` · ${event.message}`;
            return `${event.title ?? event.sessionId} · ${anomalyLabelOf(event.anomalyKind)}${msg}`;
        }
        const message = event.message === '' || event.message === undefined ? '' : ` · ${event.message}`;
        return `${event.title ?? event.sessionId}${message}`;
    };
    const templateValue = (part, event) => {
        if (part === 'session')
            return event.sessionId;
        if (part === 'kind')
            return titleOf(event);
        if (part === 'cwd')
            return pathBasename(event.cwd);
        if (part === 'duration')
            return formatDuration(event.durationMs);
        if (event.kind === 'job') {
            return event.job?.label === '' || event.job?.label === undefined
                ? (event.job?.kind ?? '')
                : event.job.label;
        }
        return event.title ?? event.sessionId;
    };
    const renderTemplate = (template, event) => template.replace(TEMPLATE_PLACEHOLDER, (_match, part) => templateValue(part, event));
    /** Record to the persistent inbox and enqueue OS notification delivery when active. */
    const fire = (event) => {
        if (!settings.enabled)
            return;
        if (event.kind === 'turn' && !settings.turn)
            return;
        if (event.kind === 'failure' && !settings.failure)
            return;
        if (event.kind === 'anomaly' && !settings.anomaly)
            return;
        if (event.kind === 'job') {
            const failed = event.job?.status === 'failed' || event.job?.status === 'killed';
            if (failed ? !settings.failure : !settings.job)
                return;
        }
        if (settings.mutedSessions.includes(event.sessionId))
            return;
        const decision = evaluateRules({
            kind: event.kind,
            sessionId: event.sessionId,
            title: event.title,
            cwd: event.cwd,
            message: event.message,
            jobKind: event.job?.kind,
            jobLabel: event.job?.label,
            jobStatus: event.job?.status,
            durationMs: event.durationMs,
        }, {
            minDurationSeconds: settings.minDurationSeconds,
            rules: settings.rules,
        });
        if (!decision.allow)
            return;
        const titleTemplate = settings.templateTitle.trim();
        const bodyTemplate = settings.templateBody.trim();
        const title = titleTemplate === '' ? titleOf(event) : renderTemplate(settings.templateTitle, event);
        const body = bodyTemplate === '' ? bodyOf(event) : renderTemplate(settings.templateBody, event);
        inboxStore.add({
            kind: event.kind,
            sessionId: event.sessionId,
            title,
            body,
            cwd: event.cwd,
            durationMs: event.durationMs,
            priority: decision.priority,
            matchedRuleId: decision.matchedRuleId,
            count: 1,
        });
        const hostNativeAvailable = isSupportedNativePlatform(process.platform);
        if (!shouldHostSendNativeNotification({
            enabled: settings.enabled,
            browser: settings.browser,
            osChannel: settings.osChannel,
            hostNativeAvailable,
        })) {
            return;
        }
        if (!decision.os)
            return;
        if (isQuietWindow(settings) && !decision.bypassQuiet)
            return;
        coalescer.push({
            kind: event.kind,
            sessionId: event.sessionId,
            title,
            body,
            priority: decision.priority,
        });
    };
    const watchdog = createSessionWatchdog({
        getConfig: () => ({
            enabled: settings.enabled && settings.anomaly,
            stallMinutes: settings.stallMinutes,
            toolErrorStreak: settings.toolErrorStreak,
            compactionBurst: settings.compactionBurst,
            pendingStaleMinutes: settings.pendingStaleMinutes,
        }),
        onAlert: (alert) => {
            fire({
                kind: 'anomaly',
                sessionId: alert.sessionId,
                title: alert.title,
                cwd: alert.cwd,
                anomalyKind: alert.anomalyKind,
                message: alert.message,
            });
        },
    });
    const runEscalationTick = () => {
        const triggers = escalationEngine.tick(inboxStore.list().filter((entry) => entry.status === 'unread'), {
            enabled: settings.enabled && settings.escalationEnabled,
            delayMinutes: settings.escalationDelayMinutes,
            repeatMinutes: settings.escalationRepeatMinutes,
            maxAttempts: settings.escalationMaxAttempts,
            scope: settings.escalationScope,
        });
        if (triggers.length === 0)
            return;
        const hostNativeAvailable = isSupportedNativePlatform(process.platform);
        const allowOs = settings.escalationRepeatLocalOs && shouldHostSendNativeNotification({
            enabled: settings.enabled,
            browser: settings.browser,
            osChannel: settings.osChannel,
            hostNativeAvailable,
        });
        const quiet = isQuietWindow(settings);
        const webhookConfigured = webhookStore.getSummary().configured;
        for (const trigger of triggers) {
            const escalatedTitle = `[${trigger.attempt}/${trigger.maxAttempts}] ${trigger.entry.title}`;
            if (allowOs && (!quiet || trigger.entry.priority === 'critical')) {
                sendNativeNotification(escalatedTitle, trigger.entry.body, process.platform);
            }
            if (webhookConfigured) {
                void webhookStore.deliver({
                    eventId: trigger.entry.id,
                    title: escalatedTitle,
                    body: trigger.entry.body,
                    kind: trigger.entry.kind,
                    priority: trigger.entry.priority,
                    sessionId: trigger.entry.sessionId,
                    cwd: trigger.entry.cwd,
                    attempt: trigger.attempt,
                    maxAttempts: trigger.maxAttempts,
                    createdAt: trigger.entry.createdAt,
                    escalatedAt: trigger.escalatedAt,
                });
            }
        }
    };
    const startWatchdogTimer = () => {
        const timer = setInterval(() => {
            watchdog.tick();
            runEscalationTick();
        }, WATCHDOG_TICK_MS);
        timer.unref?.();
        return () => {
            clearInterval(timer);
            watchdog.clear();
            escalationEngine.clear();
        };
    };
    if (typeof hostCtx.effect === 'function') {
        hostCtx.effect(startWatchdogTimer, 'task-notify: watchdog');
    }
    else {
        startWatchdogTimer();
    }
    hostCtx.on('agent/status', ({ agent, status }) => {
        const id = agent.session?.id;
        if (id === undefined)
            return;
        const skipSub = settings.ignoreSubagents && isSubagentSession(agent.session);
        if (status === 'running') {
            if (!runningSince.has(id))
                runningSince.set(id, Date.now());
            if (!skipSub) {
                watchdog.markRunning(id, {
                    title: sessionTitleOf(agent.session),
                    cwd: agent.session?.header?.cwd,
                });
            }
            return;
        }
        if (status === 'idle') {
            watchdog.markIdle(id);
            const startedAt = runningSince.get(id);
            if (startedAt === undefined)
                return;
            runningSince.delete(id);
            if (!skipSub) {
                const durationMs = Math.max(0, Date.now() - startedAt);
                fire({
                    kind: 'turn',
                    sessionId: id,
                    title: sessionTitleOf(agent.session),
                    cwd: agent.session?.header?.cwd,
                    durationMs,
                });
            }
        }
    });
    hostCtx.on('agent/disposed', ({ agent }) => {
        const id = agent.session?.id;
        if (id !== undefined) {
            runningSince.delete(id);
            watchdog.removeSession(id);
        }
    });
    hostCtx.on('agent/error', ({ agent, error }) => {
        const id = agent.session?.id;
        if (id === undefined || (settings.ignoreSubagents && isSubagentSession(agent.session)))
            return;
        fire({
            kind: 'failure',
            sessionId: id,
            title: sessionTitleOf(agent.session),
            cwd: agent.session?.header?.cwd,
            message: extractMessage(error).slice(0, 160),
        });
    });
    hostCtx.on('session/event', (session, event) => {
        if (event.type === 'job/settled' && event.data !== undefined) {
            if (isSubagentSession(session) && !settings.allSessions)
                return;
            fire({
                kind: 'job',
                sessionId: event.data.owner ?? session.id ?? '',
                title: sessionTitleOf(session),
                cwd: session.header?.cwd,
                job: {
                    kind: event.data.kind ?? '',
                    label: event.data.label ?? '',
                    status: event.data.status ?? 'completed',
                },
            });
            return;
        }
        const sessionId = session.id;
        if (sessionId === undefined || (settings.ignoreSubagents && isSubagentSession(session)))
            return;
        const meta = { title: sessionTitleOf(session), cwd: session.header?.cwd };
        if (event.type === 'tool/result') {
            const err = event.data?.error;
            const msg = event.data?.message;
            const isError = err !== undefined || msg?.isError === true;
            watchdog.recordToolResult(sessionId, {
                ...meta,
                isError,
                toolName: err?.name ?? msg?.toolName,
                reason: err?.reason ?? err?.code,
            });
        }
        else if (event.type === 'compaction/start') {
            watchdog.recordCompaction(sessionId, meta);
        }
        else {
            watchdog.recordActivity(sessionId, meta);
        }
    });
    const mountBridge = (targetCtx) => {
        const connection = targetCtx.get('connection');
        if (connection === undefined)
            return undefined;
        return registerHostBridge(connection, {
            getStatus: () => ({
                ok: true,
                protocolVersion: BRIDGE_PROTOCOL_VERSION,
                platform: process.platform,
                hostNativeAvailable: isSupportedNativePlatform(process.platform),
                backend: nativeBackendForPlatform(process.platform),
            }),
            onSettings: (payload) => {
                if (payload.lang === 'zh' || payload.lang === 'en')
                    lang = payload.lang;
                const next = sanitizeHostSettings(payload.settings);
                if (next !== undefined)
                    settings = next;
            },
            onTest: ({ title, body, lang: overrideLang }) => {
                const effectiveLang = overrideLang ?? lang;
                const resolvedTitle = title !== undefined && title.trim() !== '' ? title : t('testTitle', effectiveLang);
                const resolvedBody = body !== undefined && body.trim() !== '' ? body : t('testBody', effectiveLang);
                return sendNativeNotification(resolvedTitle, resolvedBody, process.platform);
            },
            getInbox: () => ({ entries: inboxStore.list(), digest: inboxStore.digest() }),
            onInboxAck: (filter) => {
                escalationEngine.ack(filter);
                const entries = inboxStore.ack(filter);
                return { entries, digest: inboxStore.digest() };
            },
            onInboxClear: () => {
                escalationEngine.clear();
                const entries = inboxStore.clear();
                return { entries, digest: inboxStore.digest() };
            },
            getWebhookSummary: () => webhookStore.getSummary(),
            onWebhookConfig: (payload) => webhookStore.configure({
                url: typeof payload.url === 'string' ? payload.url : undefined,
                secret: typeof payload.secret === 'string' ? payload.secret : undefined,
                format: payload.format,
                clearUrl: payload.clearUrl === true,
                clearSecret: payload.clearSecret === true,
            }),
            onWebhookTest: () => webhookStore.deliver({
                eventId: `test-${Date.now()}`,
                title: t('testTitle'),
                body: t('testBody'),
                kind: 'turn',
                priority: 'normal',
                sessionId: 'test-session',
                attempt: 1,
                maxAttempts: 1,
                createdAt: Date.now(),
                escalatedAt: Date.now(),
                isTest: true,
            }),
            onEscalationEvent: (payload) => {
                const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId.trim() : '';
                if (!sessionId)
                    return { ok: false, error: 'missing sessionId' };
                const validKinds = new Set(['turn', 'job', 'review', 'failure', 'anomaly']);
                const kind = validKinds.has(payload.kind)
                    ? payload.kind
                    : 'review';
                const validPriorities = new Set(['low', 'normal', 'high', 'critical']);
                const priority = validPriorities.has(payload.priority)
                    ? payload.priority
                    : 'high';
                const title = typeof payload.title === 'string' && payload.title.trim() ? payload.title : t('turn');
                const body = typeof payload.body === 'string' ? payload.body : sessionId;
                const entry = inboxStore.add({
                    kind,
                    sessionId,
                    title,
                    body,
                    ...(typeof payload.cwd === 'string' && payload.cwd ? { cwd: payload.cwd } : {}),
                    priority,
                    count: 1,
                });
                return { ok: true, entry };
            },
        });
    };
    // `connection` starts asynchronously after `webStartup` in `dsh web`, so wait
    // via `ctx.inject(['connection'], ...)` when available (preserving headless
    // runs where `connection` never appears), falling back to direct lookup in tests.
    if (typeof hostCtx.inject === 'function') {
        hostCtx.inject(['connection'], (connCtx) => mountBridge(connCtx));
    }
    else if (hostCtx.get('connection') !== undefined) {
        if (typeof hostCtx.effect === 'function') {
            hostCtx.effect(() => mountBridge(hostCtx), 'task-notify: host bridge');
        }
        else {
            mountBridge(hostCtx);
        }
    }
}
