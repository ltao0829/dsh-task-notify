import { basename } from "node:path";
import { spawn } from "node:child_process";
//#region src/shared/bridge.ts
/**
* Shared contract between the host backend and the browser client: route paths,
* settings schema, OS notification channel negotiation, and clock/loopback helpers.
*
* Kept strictly pure (no DOM, no Node builtins) so both `lib/index.js` and
* `lib/client.js` bundle it without introducing extra runtime externals.
* @module @ltao0829/dsh-task-notify/shared/bridge
*/
/** Exact `/api/*` endpoints mounted by the host bridge on `connection.fetch`. */
const BRIDGE_STATUS_PATH = "/api/task-notify/status";
const BRIDGE_SETTINGS_PATH = "/api/task-notify/settings";
const BRIDGE_TEST_PATH = "/api/task-notify/test";
const OS_CHANNEL_MODES = [
	"auto",
	"host",
	"browser"
];
const DEFAULT_HOST_SETTINGS = {
	enabled: true,
	turn: true,
	job: true,
	failure: true,
	browser: true,
	osChannel: "auto",
	allSessions: false,
	ignoreSubagents: true,
	quietEnabled: false,
	quietFrom: "22:00",
	quietTo: "08:00",
	templateTitle: "",
	templateBody: "",
	mutedSessions: []
};
const HH_MM = /^([01]\d|2[0-3]):([0-5]\d)$/;
/** Parse a `HH:MM` clock string into minutes since midnight, or `null` when malformed. */
function parseClockMinutes(value) {
	const match = HH_MM.exec(value);
	if (match === null) return null;
	return Number(match[1]) * 60 + Number(match[2]);
}
/**
* Whether `now` (local time) falls inside the configured quiet window.
*
* A disabled, malformed, or zero-length window is never quiet; overnight windows
* wrap cleanly across midnight.
*/
function isQuietWindow(settings, now = /* @__PURE__ */ new Date()) {
	if (!settings.quietEnabled) return false;
	const from = parseClockMinutes(settings.quietFrom);
	const to = parseClockMinutes(settings.quietTo);
	if (from === null || to === null || from === to) return false;
	const current = now.getHours() * 60 + now.getMinutes();
	return from < to ? current >= from && current < to : current >= from || current < to;
}
/**
* Coerce a wire settings object into a full {@link HostBridgeSettings} snapshot.
* Returns `undefined` when `raw` is not a plain object so callers keep existing state.
*/
function sanitizeHostSettings(raw) {
	if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return void 0;
	const src = raw;
	const bool = (key, fallback) => typeof src[key] === "boolean" ? src[key] : fallback;
	const clock = (key, fallback) => {
		const value = src[key];
		return typeof value === "string" && HH_MM.test(value) ? value : fallback;
	};
	const text = (key) => typeof src[key] === "string" ? src[key] : "";
	const osChannel = OS_CHANNEL_MODES.includes(src.osChannel) ? src.osChannel : DEFAULT_HOST_SETTINGS.osChannel;
	const seen = /* @__PURE__ */ new Set();
	const mutedSessions = [];
	if (Array.isArray(src.mutedSessions)) for (const item of src.mutedSessions) {
		if (typeof item !== "string") continue;
		const trimmed = item.trim();
		if (trimmed === "" || seen.has(trimmed)) continue;
		seen.add(trimmed);
		mutedSessions.push(trimmed);
	}
	return {
		enabled: bool("enabled", DEFAULT_HOST_SETTINGS.enabled),
		turn: bool("turn", DEFAULT_HOST_SETTINGS.turn),
		job: bool("job", DEFAULT_HOST_SETTINGS.job),
		failure: bool("failure", DEFAULT_HOST_SETTINGS.failure),
		browser: bool("browser", DEFAULT_HOST_SETTINGS.browser),
		osChannel,
		allSessions: bool("allSessions", DEFAULT_HOST_SETTINGS.allSessions),
		ignoreSubagents: bool("ignoreSubagents", DEFAULT_HOST_SETTINGS.ignoreSubagents),
		quietEnabled: bool("quietEnabled", DEFAULT_HOST_SETTINGS.quietEnabled),
		quietFrom: clock("quietFrom", DEFAULT_HOST_SETTINGS.quietFrom),
		quietTo: clock("quietTo", DEFAULT_HOST_SETTINGS.quietTo),
		templateTitle: text("templateTitle"),
		templateBody: text("templateBody"),
		mutedSessions
	};
}
/** Decide whether the host backend should dispatch a native OS notification. */
function shouldHostSendNativeNotification(opts) {
	return opts.enabled && opts.browser && opts.hostNativeAvailable && opts.osChannel !== "browser";
}
//#endregion
//#region src/host/bridge.ts
/**
* Host HTTP bridge mounted through DSH's `connection.fetch.register`, inheriting
* DSH's Browser-Trust fence and operator authentication automatically.
* @module @ltao0829/dsh-task-notify/host/bridge
*/
function jsonResponse(payload, status = 200) {
	return new Response(JSON.stringify(payload), {
		status,
		headers: {
			"content-type": "application/json; charset=utf-8",
			"cache-control": "no-store"
		}
	});
}
async function readJsonObject(request, allowEmpty) {
	let raw = "";
	try {
		raw = await request.text();
	} catch {
		return {
			ok: false,
			response: new Response("invalid body", { status: 400 })
		};
	}
	if (Buffer.byteLength(raw, "utf8") > 65536) return {
		ok: false,
		response: new Response("payload too large", { status: 413 })
	};
	if (raw.trim() === "") return allowEmpty ? {
		ok: true,
		value: {}
	} : {
		ok: false,
		response: new Response("invalid body", { status: 400 })
	};
	let parsed;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return {
			ok: false,
			response: new Response("invalid body", { status: 400 })
		};
	}
	if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return {
		ok: false,
		response: new Response("invalid body", { status: 400 })
	};
	return {
		ok: true,
		value: parsed
	};
}
/**
* Register `/api/task-notify/status`, `/api/task-notify/settings`, and
* `/api/task-notify/test` on DSH's host connection service.
*/
function registerHostBridge(connection, handlers) {
	const disposers = [
		connection.fetch.register({
			path: BRIDGE_STATUS_PATH,
			methods: ["GET"],
			requestBody: "buffered",
			fetch: async () => jsonResponse(handlers.getStatus())
		}),
		connection.fetch.register({
			path: BRIDGE_SETTINGS_PATH,
			methods: ["POST"],
			requestBody: "buffered",
			fetch: async (request) => {
				const parsed = await readJsonObject(request, false);
				if (!parsed.ok) return parsed.response;
				handlers.onSettings(parsed.value);
				return new Response("ok", { status: 200 });
			}
		}),
		connection.fetch.register({
			path: BRIDGE_TEST_PATH,
			methods: ["POST"],
			requestBody: "buffered",
			fetch: async (request) => {
				const parsed = await readJsonObject(request, true);
				if (!parsed.ok) return parsed.response;
				const payload = parsed.value;
				const title = typeof payload.title === "string" ? payload.title : void 0;
				const body = typeof payload.body === "string" ? payload.body : void 0;
				const lang = payload.lang === "zh" || payload.lang === "en" ? payload.lang : void 0;
				const result = handlers.onTest({
					title,
					body,
					lang
				});
				if (!result.ok && result.backend === "unsupported") return jsonResponse({
					ok: false,
					backend: result.backend
				}, 501);
				return jsonResponse({
					ok: result.ok,
					backend: result.backend
				}, result.ok ? 200 : 500);
			}
		})
	];
	return async () => {
		for (const dispose of disposers) await dispose();
	};
}
//#endregion
//#region src/host/native-notify.ts
/**
* Cross-platform native OS notification dispatcher for the host backend:
* - Linux: `notify-send` with `gdbus` D-Bus fallback on ENOENT
* - macOS: `osascript` via argv parameters (no shell or AppleScript interpolation)
* - Windows: WinRT Toast via PowerShell reading `DSH_TN_TITLE`/`DSH_TN_BODY` env vars
* @module @ltao0829/dsh-task-notify/host/native-notify
*/
const TITLE_MAX_CHARS = 256;
const BODY_MAX_CHARS = 1024;
const MACOS_SCRIPT = [
	"on run argv",
	"  display notification (item 2 of argv) with title (item 1 of argv)",
	"end run"
].join("\n");
const WIN32_TOAST_SCRIPT = [
	"$ErrorActionPreference = \"Stop\"",
	"try {",
	"  $title = [System.Security.SecurityElement]::Escape([string]$env:DSH_TN_TITLE)",
	"  $body = [System.Security.SecurityElement]::Escape([string]$env:DSH_TN_BODY)",
	"  [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null",
	"  [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null",
	"  $xml = New-Object Windows.Data.Xml.Dom.XmlDocument",
	"  $xml.LoadXml(\"<toast><visual><binding template=`\"ToastGeneric`\"><text>$title</text><text>$body</text></binding></visual></toast>\")",
	"  $toast = New-Object Windows.UI.Notifications.ToastNotification $xml",
	"  try {",
	"    [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier(\"DeepSeek Harness\").Show($toast)",
	"  } catch {",
	"    [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier(\"{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe\").Show($toast)",
	"  }",
	"} catch {}"
].join("; ");
/** Strip NUL bytes and bound string length before handing text to OS notification APIs. */
function sanitizeNotificationText(value, maxChars) {
	return value.replace(/\u0000/g, "").slice(0, maxChars);
}
/** Whether `platform` has a built-in native notification dispatcher. */
function isSupportedNativePlatform(platform) {
	return platform === "linux" || platform === "darwin" || platform === "win32";
}
/** Primary native backend identifier for `platform`. */
function nativeBackendForPlatform(platform) {
	if (platform === "linux") return "notify-send";
	if (platform === "darwin") return "osascript";
	if (platform === "win32") return "powershell";
	return "unsupported";
}
/** Dispatch a Linux desktop notification via D-Bus when `notify-send` is absent. */
function sendDbusNotification(title, body) {
	try {
		spawn("gdbus", [
			"call",
			"--session",
			"--dest",
			"org.freedesktop.Notifications",
			"--object-path",
			"/org/freedesktop/Notifications",
			"--method",
			"org.freedesktop.Notifications.Notify",
			"dsh",
			"0",
			"",
			title,
			body,
			"[]",
			"{}",
			"6000"
		], { stdio: "ignore" }).on("error", () => {});
	} catch {}
}
function sendLinuxNotification(title, body) {
	try {
		spawn("notify-send", [
			"-a",
			"dsh",
			"-t",
			"6000",
			title,
			body
		], { stdio: "ignore" }).on("error", (err) => {
			if (err.code === "ENOENT") sendDbusNotification(title, body);
		});
		return {
			ok: true,
			backend: "notify-send"
		};
	} catch (err) {
		if (err.code === "ENOENT") {
			sendDbusNotification(title, body);
			return {
				ok: true,
				backend: "gdbus"
			};
		}
		return {
			ok: false,
			backend: "notify-send"
		};
	}
}
function sendMacNotification(title, body) {
	try {
		spawn("osascript", [
			"-e",
			MACOS_SCRIPT,
			"--",
			title,
			body
		], { stdio: "ignore" }).on("error", () => {});
		return {
			ok: true,
			backend: "osascript"
		};
	} catch {
		return {
			ok: false,
			backend: "osascript"
		};
	}
}
function sendWindowsNotification(title, body) {
	try {
		spawn("powershell.exe", [
			"-NoProfile",
			"-NonInteractive",
			"-WindowStyle",
			"Hidden",
			"-Command",
			WIN32_TOAST_SCRIPT
		], {
			stdio: "ignore",
			windowsHide: true,
			env: {
				...process.env,
				DSH_TN_TITLE: title,
				DSH_TN_BODY: body
			}
		}).on("error", () => {});
		return {
			ok: true,
			backend: "powershell"
		};
	} catch {
		return {
			ok: false,
			backend: "powershell"
		};
	}
}
/**
* Send one native OS notification using the host platform's built-in channel.
* Failures degrade silently so host task execution is never disrupted.
*/
function sendNativeNotification(title, body, platform = process.platform) {
	const safeTitle = sanitizeNotificationText(title, TITLE_MAX_CHARS);
	const safeBody = sanitizeNotificationText(body, BODY_MAX_CHARS);
	if (platform === "linux") return sendLinuxNotification(safeTitle, safeBody);
	if (platform === "darwin") return sendMacNotification(safeTitle, safeBody);
	if (platform === "win32") return sendWindowsNotification(safeTitle, safeBody);
	return {
		ok: false,
		backend: "unsupported"
	};
}
//#endregion
//#region src/index.ts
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
/** Stable cordis plugin name (matches the cordis.patch.yml insert id). */
const name = "task-notify";
/** No required host services; the bridge mounts whenever `connection` is present. */
const inject = [];
/** Event text mirroring the client half's `task-notify` locale dictionaries. */
const TEXT = {
	zh: {
		turn: "任务已完成",
		jobCompleted: "后台任务已完成",
		jobFailed: "后台任务失败",
		jobKilled: "后台任务被终止",
		failure: "任务失败",
		testTitle: "任务完成提醒测试",
		testBody: "DeepSeek Harness 宿主系统通知通道工作正常"
	},
	en: {
		turn: "Turn finished",
		jobCompleted: "Background job finished",
		jobFailed: "Background job failed",
		jobKilled: "Background job was killed",
		failure: "Task failed",
		testTitle: "Task notify test",
		testBody: "DeepSeek Harness host OS notification channel is ready"
	}
};
const TEMPLATE_PLACEHOLDER = /\{(title|session|kind)\}/g;
/** One-line error message for a notification body. */
function extractMessage(error) {
	if (error instanceof Error) return error.message;
	if (typeof error === "string") return error;
	try {
		return String(error);
	} catch {
		return "";
	}
}
/**
* Host entrypoint: unified native OS notification backend and bridge routes.
* Stays inert when passed a stub context without Cordis hooks.
* @param ctx - host plugin context.
*/
function apply(ctx) {
	if (ctx === null || typeof ctx !== "object" || typeof ctx.on !== "function" || typeof ctx.get !== "function") return;
	const hostCtx = ctx;
	let settings = {
		...DEFAULT_HOST_SETTINGS,
		mutedSessions: []
	};
	let lang = "en";
	/** Session ids with a live agent turn (no baseline = no completion event). */
	const running = /* @__PURE__ */ new Set();
	const sessionTitleOf = (session) => {
		const titles = hostCtx.get("sessionTitle");
		const snapshot = session === void 0 ? void 0 : titles?.get(session);
		if (snapshot !== void 0 && snapshot.title !== void 0 && snapshot.title !== "") return snapshot.title;
		const cwd = session?.header?.cwd;
		if (typeof cwd === "string" && cwd !== "") {
			const base = basename(cwd);
			if (base !== "") return base;
		}
		return session?.id ?? "";
	};
	const isSubagentSession = (session) => session?.header?.origin === "subagent";
	const t = (key, overrideLang) => TEXT[overrideLang ?? lang][key];
	const titleOf = (event) => {
		if (event.kind === "turn") return t("turn");
		if (event.kind === "job") {
			if (event.job?.status === "failed") return t("jobFailed");
			if (event.job?.status === "killed") return t("jobKilled");
			return t("jobCompleted");
		}
		return t("failure");
	};
	const bodyOf = (event) => {
		if (event.kind === "turn") return event.title ?? event.sessionId;
		if (event.kind === "job") return event.job?.label === "" || event.job?.label === void 0 ? event.job?.kind ?? "" : `${event.job.kind}: ${event.job.label}`;
		const message = event.message === "" || event.message === void 0 ? "" : ` · ${event.message}`;
		return `${event.title ?? event.sessionId}${message}`;
	};
	const templateValue = (part, event) => {
		if (part === "session") return event.sessionId;
		if (part === "kind") return titleOf(event);
		if (event.kind === "job") return event.job?.label === "" || event.job?.label === void 0 ? event.job?.kind ?? "" : event.job.label;
		return event.title ?? event.sessionId;
	};
	const renderTemplate = (template, event) => template.replace(TEMPLATE_PLACEHOLDER, (_match, part) => templateValue(part, event));
	/** Fire one native notification when host OS delivery is active; failures degrade silently. */
	const fire = (event) => {
		const hostNativeAvailable = isSupportedNativePlatform(process.platform);
		if (!shouldHostSendNativeNotification({
			enabled: settings.enabled,
			browser: settings.browser,
			osChannel: settings.osChannel,
			hostNativeAvailable
		})) return;
		if (event.kind === "turn" && !settings.turn) return;
		if (event.kind === "failure" && !settings.failure) return;
		if (event.kind === "job") {
			if (event.job?.status === "failed" || event.job?.status === "killed" ? !settings.failure : !settings.job) return;
		}
		if (isQuietWindow(settings) || settings.mutedSessions.includes(event.sessionId)) return;
		const titleTemplate = settings.templateTitle.trim();
		const bodyTemplate = settings.templateBody.trim();
		sendNativeNotification(titleTemplate === "" ? titleOf(event) : renderTemplate(settings.templateTitle, event), bodyTemplate === "" ? bodyOf(event) : renderTemplate(settings.templateBody, event), process.platform);
	};
	hostCtx.on("agent/status", ({ agent, status }) => {
		const id = agent.session?.id;
		if (id === void 0) return;
		if (status === "running") {
			running.add(id);
			return;
		}
		if (status === "idle" && running.delete(id) && !(settings.ignoreSubagents && isSubagentSession(agent.session))) fire({
			kind: "turn",
			sessionId: id,
			title: sessionTitleOf(agent.session)
		});
	});
	hostCtx.on("agent/disposed", ({ agent }) => {
		const id = agent.session?.id;
		if (id !== void 0) running.delete(id);
	});
	hostCtx.on("agent/error", ({ agent, error }) => {
		const id = agent.session?.id;
		if (id === void 0 || settings.ignoreSubagents && isSubagentSession(agent.session)) return;
		fire({
			kind: "failure",
			sessionId: id,
			title: sessionTitleOf(agent.session),
			message: extractMessage(error).slice(0, 160)
		});
	});
	hostCtx.on("session/event", (session, event) => {
		if (event.type !== "job/settled" || event.data === void 0) return;
		if (isSubagentSession(session) && !settings.allSessions) return;
		fire({
			kind: "job",
			sessionId: event.data.owner ?? session.id ?? "",
			title: sessionTitleOf(session),
			job: {
				kind: event.data.kind ?? "",
				label: event.data.label ?? "",
				status: event.data.status ?? "completed"
			}
		});
	});
	const mountBridge = (targetCtx) => {
		const connection = targetCtx.get("connection");
		if (connection === void 0) return void 0;
		return registerHostBridge(connection, {
			getStatus: () => ({
				ok: true,
				protocolVersion: 1,
				platform: process.platform,
				hostNativeAvailable: isSupportedNativePlatform(process.platform),
				backend: nativeBackendForPlatform(process.platform)
			}),
			onSettings: (payload) => {
				if (payload.lang === "zh" || payload.lang === "en") lang = payload.lang;
				const next = sanitizeHostSettings(payload.settings);
				if (next !== void 0) settings = next;
			},
			onTest: ({ title, body, lang: overrideLang }) => {
				const effectiveLang = overrideLang ?? lang;
				return sendNativeNotification(title !== void 0 && title.trim() !== "" ? title : t("testTitle", effectiveLang), body !== void 0 && body.trim() !== "" ? body : t("testBody", effectiveLang), process.platform);
			}
		});
	};
	if (typeof hostCtx.inject === "function") hostCtx.inject(["connection"], (connCtx) => mountBridge(connCtx));
	else if (hostCtx.get("connection") !== void 0) if (typeof hostCtx.effect === "function") hostCtx.effect(() => mountBridge(hostCtx), "task-notify: host bridge");
	else mountBridge(hostCtx);
}
//#endregion
export { apply, inject, name };
