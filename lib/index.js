import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createHmac } from "node:crypto";
import { spawn } from "node:child_process";
//#region src/shared/rules.ts
/**
* Pure conditional filtering and smart notification routing engine.
*
* Shared between the host backend and browser client (zero DOM, zero Node
* builtins) so duration gating, workspace (`cwd`) filtering, keyword matching,
* and priority routing behave identically everywhere.
* @module @ltao0829/dsh-task-notify/shared/rules
*/
const RULE_EVENT_KINDS = [
	"turn",
	"job",
	"review",
	"failure",
	"anomaly"
];
const RULE_ACTIONS = [
	"silent",
	"toast-only",
	"standard",
	"urgent"
];
const MAX_MIN_DURATION_SECONDS = 3600;
const MAX_RULE_DURATION_SECONDS = 86400;
const MAX_RULE_NAME_CHARS = 80;
const MAX_PATTERN_CHARS = 256;
/** Clamp a numeric threshold into `0..max` integer seconds. */
function clampMinDurationSeconds(value, max = MAX_MIN_DURATION_SECONDS) {
	if (typeof value !== "number" || !Number.isFinite(value)) return 0;
	return Math.min(max, Math.max(0, Math.round(value)));
}
/** Normalize path separators to forward slashes and lowercase for cross-OS matching. */
function normalizePathForMatch(value) {
	return value.replace(/\\/g, "/").trim().toLowerCase();
}
function splitPatternTokens(pattern) {
	return pattern.split(/[,;]+/).map((part) => part.trim()).filter((part) => part !== "");
}
/** Linear-time ordered `*` wildcard match without raw user-supplied RegExp. */
function matchesWildcardToken(normalizedPath, normalizedToken) {
	const segments = normalizedToken.split("*");
	let cursor = 0;
	for (const segment of segments) {
		if (segment === "") continue;
		const foundAt = normalizedPath.indexOf(segment, cursor);
		if (foundAt === -1) return false;
		cursor = foundAt + segment.length;
	}
	return true;
}
/** Match workspace `cwd` against comma/semicolon-separated substrings or `*` globs. */
function matchesCwdPattern(cwd, pattern) {
	if (typeof pattern !== "string" || pattern.trim() === "") return true;
	if (typeof cwd !== "string" || cwd.trim() === "") return false;
	const normalizedCwd = normalizePathForMatch(cwd);
	const tokens = splitPatternTokens(pattern);
	if (tokens.length === 0) return true;
	for (const rawToken of tokens) {
		const token = normalizePathForMatch(rawToken);
		if (token === "") continue;
		if (token.includes("*")) {
			if (matchesWildcardToken(normalizedCwd, token)) return true;
		} else if (normalizedCwd.includes(token)) return true;
	}
	return false;
}
/** Match event title, error message, or job metadata against comma/semicolon-separated keywords. */
function matchesKeywordPattern(event, pattern) {
	if (typeof pattern !== "string" || pattern.trim() === "") return true;
	const tokens = splitPatternTokens(pattern);
	if (tokens.length === 0) return true;
	const haystack = [
		event.title,
		event.message,
		event.jobKind,
		event.jobLabel,
		event.jobStatus
	].filter((part) => typeof part === "string" && part !== "").join("\n").toLowerCase();
	if (haystack === "") return false;
	for (const rawToken of tokens) if (haystack.includes(rawToken.toLowerCase())) return true;
	return false;
}
/** Coerce and sanitize an untrusted array of routing rules. */
function sanitizeRoutingRules(raw) {
	if (!Array.isArray(raw)) return [];
	const seenIds = /* @__PURE__ */ new Set();
	const out = [];
	for (let i = 0; i < raw.length && out.length < 32; i++) {
		const entry = raw[i];
		if (entry === null || typeof entry !== "object" || Array.isArray(entry)) continue;
		const src = entry;
		const rawId = typeof src.id === "string" ? src.id.trim().slice(0, 64) : "";
		let id = rawId === "" ? `rule-${out.length + 1}` : rawId;
		while (seenIds.has(id)) id = `${id}-${out.length + 1}`;
		seenIds.add(id);
		const name = typeof src.name === "string" ? src.name.trim().slice(0, MAX_RULE_NAME_CHARS) : "";
		const enabled = typeof src.enabled === "boolean" ? src.enabled : true;
		const action = RULE_ACTIONS.includes(src.action) ? src.action : "standard";
		let kinds;
		if (Array.isArray(src.kinds)) {
			const seenKinds = /* @__PURE__ */ new Set();
			const validKinds = [];
			for (const k of src.kinds) if (RULE_EVENT_KINDS.includes(k) && !seenKinds.has(k)) {
				seenKinds.add(k);
				validKinds.push(k);
			}
			if (validKinds.length > 0 && validKinds.length < RULE_EVENT_KINDS.length) kinds = validKinds;
		}
		const cwdPattern = typeof src.cwdPattern === "string" ? src.cwdPattern.trim().slice(0, MAX_PATTERN_CHARS) : "";
		const keywordPattern = typeof src.keywordPattern === "string" ? src.keywordPattern.trim().slice(0, MAX_PATTERN_CHARS) : "";
		const minDurationSec = clampMinDurationSeconds(src.minDurationSec, MAX_RULE_DURATION_SECONDS);
		out.push({
			id,
			name,
			enabled,
			...kinds === void 0 ? {} : { kinds },
			...cwdPattern === "" ? {} : { cwdPattern },
			...keywordPattern === "" ? {} : { keywordPattern },
			...minDurationSec > 0 ? { minDurationSec } : {},
			action
		});
	}
	return out;
}
/** Expand a {@link RuleAction} into concrete channel and bypass flags. */
function decisionForAction(action, matchedRuleId, suppressedByMinDuration) {
	return {
		...action === "silent" ? {
			allow: false,
			action,
			priority: "low",
			toast: false,
			os: false,
			sound: false,
			bypassQuiet: false,
			bypassFocus: false
		} : action === "toast-only" ? {
			allow: true,
			action,
			priority: "low",
			toast: true,
			os: false,
			sound: false,
			bypassQuiet: false,
			bypassFocus: false
		} : action === "urgent" ? {
			allow: true,
			action,
			priority: "high",
			toast: true,
			os: true,
			sound: true,
			bypassQuiet: true,
			bypassFocus: true
		} : {
			allow: true,
			action: "standard",
			priority: "normal",
			toast: true,
			os: true,
			sound: true,
			bypassQuiet: false,
			bypassFocus: false
		},
		...matchedRuleId === void 0 ? {} : { matchedRuleId },
		...suppressedByMinDuration ? { suppressedByMinDuration: true } : {}
	};
}
/**
* Evaluate routing rules top-to-bottom, falling back to the global minimum
* turn-duration gate when no explicit rule matched.
*/
function evaluateRules(event, config) {
	for (const rule of config.rules) {
		if (!rule.enabled) continue;
		if (rule.kinds !== void 0 && rule.kinds.length > 0 && !rule.kinds.includes(event.kind)) continue;
		if (!matchesCwdPattern(event.cwd, rule.cwdPattern)) continue;
		if (!matchesKeywordPattern(event, rule.keywordPattern)) continue;
		if (rule.minDurationSec !== void 0 && rule.minDurationSec > 0) {
			if (event.durationMs === void 0 || event.durationMs < rule.minDurationSec * 1e3) continue;
		}
		return decisionForAction(rule.action, rule.id);
	}
	if (event.kind === "turn" && config.minDurationSeconds > 0 && event.durationMs !== void 0 && event.durationMs < config.minDurationSeconds * 1e3) return decisionForAction("silent", void 0, true);
	return decisionForAction("standard");
}
/** Format an elapsed millisecond duration cleanly for templates (`<1s`, `12s`, `2m 5s`, `1h 1m`). */
function formatDuration(durationMs) {
	if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs < 0) return "";
	if (durationMs < 1e3) return "<1s";
	const totalSeconds = Math.floor(durationMs / 1e3);
	if (totalSeconds < 60) return `${totalSeconds}s`;
	const totalMinutes = Math.floor(totalSeconds / 60);
	const seconds = totalSeconds % 60;
	if (totalMinutes < 60) return seconds > 0 ? `${totalMinutes}m ${seconds}s` : `${totalMinutes}m`;
	const hours = Math.floor(totalMinutes / 60);
	const minutes = totalMinutes % 60;
	return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
}
/** Pure cross-platform basename for POSIX `/` and Windows `\` workspace paths. */
function pathBasename(cwd) {
	if (typeof cwd !== "string") return "";
	const trimmed = cwd.trim().replace(/[\\/]+$/, "");
	if (trimmed === "") return "";
	const parts = trimmed.split(/[\\/]/);
	return parts[parts.length - 1] ?? "";
}
//#endregion
//#region src/shared/inbox.ts
/**
* Shared notification inbox model, catch-up digest builder, and burst coalescer.
*
* Strictly pure (zero DOM, zero Node builtins) so both `lib/index.js` and
* `lib/client.js` bundle it without altering the frozen DSH platform externals.
* @module @ltao0829/dsh-task-notify/shared/inbox
*/
const BRIDGE_INBOX_PATH = "/api/task-notify/inbox";
const BRIDGE_INBOX_ACK_PATH = "/api/task-notify/inbox/ack";
const BRIDGE_INBOX_CLEAR_PATH = "/api/task-notify/inbox/clear";
const PRIORITIES = new Set([
	"low",
	"normal",
	"high",
	"critical"
]);
const PRIORITY_RANK = {
	low: 0,
	normal: 1,
	high: 2,
	critical: 3
};
const KIND_SEVERITY_RANK = {
	failure: 4,
	anomaly: 3,
	review: 2,
	job: 1,
	turn: 0
};
/** Clamp burst-coalescing window seconds into `0..30` (0 disables batching). */
function clampCoalesceWindowSeconds(value) {
	if (typeof value !== "number" || !Number.isFinite(value)) return 0;
	return Math.min(30, Math.max(0, Math.round(value)));
}
/** Return the highest severity priority from a non-empty or empty list. */
function highestPriority(priorities) {
	let best = "normal";
	let bestRank = -1;
	for (const p of priorities) {
		const rank = PRIORITY_RANK[p] ?? 1;
		if (rank > bestRank) {
			bestRank = rank;
			best = p;
		}
	}
	return bestRank === -1 ? "normal" : best;
}
/** Coerce, deduplicate, sort newest-first, and cap an untrusted array of inbox entries. */
function sanitizeInboxEntries(raw, maxEntries = 100) {
	if (!Array.isArray(raw)) return [];
	const seen = /* @__PURE__ */ new Set();
	const out = [];
	for (const item of raw) {
		if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
		const src = item;
		if (typeof src.id !== "string" || src.id.trim() === "") continue;
		const id = src.id.trim().slice(0, 128);
		if (seen.has(id)) continue;
		if (!RULE_EVENT_KINDS.includes(src.kind)) continue;
		if (typeof src.sessionId !== "string" || src.sessionId.trim() === "") continue;
		if (typeof src.title !== "string" || typeof src.body !== "string") continue;
		const createdAt = typeof src.createdAt === "number" && Number.isFinite(src.createdAt) ? Math.max(0, Math.round(src.createdAt)) : 0;
		const count = typeof src.count === "number" && Number.isFinite(src.count) ? Math.max(1, Math.round(src.count)) : 1;
		const priority = PRIORITIES.has(src.priority) ? src.priority : "normal";
		const status = src.status === "read" ? "read" : "unread";
		seen.add(id);
		out.push({
			id,
			createdAt,
			kind: src.kind,
			sessionId: src.sessionId.trim().slice(0, 128),
			title: src.title.slice(0, 256),
			body: src.body.slice(0, 1024),
			...typeof src.cwd === "string" && src.cwd !== "" ? { cwd: src.cwd.slice(0, 512) } : {},
			...typeof src.durationMs === "number" && Number.isFinite(src.durationMs) && src.durationMs >= 0 ? { durationMs: Math.round(src.durationMs) } : {},
			priority,
			...typeof src.matchedRuleId === "string" && src.matchedRuleId !== "" ? { matchedRuleId: src.matchedRuleId.slice(0, 64) } : {},
			count,
			status
		});
	}
	out.sort((a, b) => b.createdAt - a.createdAt);
	return out.slice(0, Math.max(1, maxEntries));
}
/** Prepend one entry (replacing same id if present) and cap the bounded inbox. */
function appendInboxEntry(entries, entry, maxEntries = 100) {
	return [entry, ...entries.filter((item) => item.id !== entry.id)].slice(0, Math.max(1, maxEntries));
}
/** Mark matching entries (`ids`, `sessionId`, or all when filter omitted) as `'read'`. */
function markInboxEntriesRead(entries, filter) {
	const idSet = filter?.ids !== void 0 && filter.ids.length > 0 ? new Set(filter.ids) : null;
	const sessionId = typeof filter?.sessionId === "string" && filter.sessionId !== "" ? filter.sessionId : null;
	return entries.map((entry) => {
		if (entry.status === "read") return entry;
		if (idSet !== null && !idSet.has(entry.id)) return entry;
		if (sessionId !== null && entry.sessionId !== sessionId) return entry;
		return {
			...entry,
			status: "read"
		};
	});
}
/** Summarize unread inbox entries into a catch-up digest sorted by severity then recency. */
function buildCatchUpDigest(entries, maxHighlights = 5) {
	const counts = {
		turn: 0,
		job: 0,
		review: 0,
		failure: 0,
		anomaly: 0
	};
	const unread = [];
	const sessions = /* @__PURE__ */ new Set();
	let urgentCount = 0;
	let oldestUnreadAt = null;
	let newestUnreadAt = null;
	for (const entry of entries) {
		if (entry.status !== "unread") continue;
		unread.push(entry);
		counts[entry.kind] += 1;
		sessions.add(entry.sessionId);
		if (entry.priority === "high" || entry.priority === "critical") urgentCount += 1;
		if (oldestUnreadAt === null || entry.createdAt < oldestUnreadAt) oldestUnreadAt = entry.createdAt;
		if (newestUnreadAt === null || entry.createdAt > newestUnreadAt) newestUnreadAt = entry.createdAt;
	}
	const highlights = [...unread].sort((a, b) => {
		const pDiff = (PRIORITY_RANK[b.priority] ?? 1) - (PRIORITY_RANK[a.priority] ?? 1);
		if (pDiff !== 0) return pDiff;
		const kDiff = (KIND_SEVERITY_RANK[b.kind] ?? 0) - (KIND_SEVERITY_RANK[a.kind] ?? 0);
		if (kDiff !== 0) return kDiff;
		return b.createdAt - a.createdAt;
	}).slice(0, Math.max(0, maxHighlights));
	return {
		totalUnread: unread.length,
		counts,
		urgentCount,
		sessionsAffected: sessions.size,
		oldestUnreadAt,
		newestUnreadAt,
		highlights
	};
}
/** Summarize a coalesced burst of 1 or more notification items cleanly. */
function summarizeBurstBatch(items, lang) {
	if (items.length === 0) return {
		title: lang === "zh" ? "任务完成提醒" : "Task notifications",
		body: "",
		priority: "normal"
	};
	if (items.length === 1) return {
		title: items[0].title,
		body: items[0].body,
		priority: items[0].priority
	};
	const counts = {
		turn: 0,
		job: 0,
		review: 0,
		failure: 0,
		anomaly: 0
	};
	const snippets = [];
	const seenLabels = /* @__PURE__ */ new Set();
	for (const item of items) {
		counts[item.kind] += 1;
		const label = item.body.trim() !== "" ? item.body.trim() : item.title.trim();
		if (label !== "" && !seenLabels.has(label)) {
			seenLabels.add(label);
			if (snippets.length < 3) snippets.push(label);
		}
	}
	const parts = [];
	if (counts.failure > 0) parts.push(lang === "zh" ? `${counts.failure} 失败` : `${counts.failure} failed`);
	if (counts.anomaly > 0) parts.push(lang === "zh" ? `${counts.anomaly} 异常` : `${counts.anomaly} anomaly`);
	if (counts.review > 0) parts.push(lang === "zh" ? `${counts.review} 审核` : `${counts.review} review`);
	if (counts.job > 0) parts.push(lang === "zh" ? `${counts.job} 后台` : `${counts.job} job`);
	if (counts.turn > 0) parts.push(lang === "zh" ? `${counts.turn} 完成` : `${counts.turn} turn`);
	const breakdown = parts.join(lang === "zh" ? "、" : ", ");
	const title = lang === "zh" ? `收到 ${items.length} 条任务提醒（${breakdown}）` : `${items.length} task alerts (${breakdown})`;
	const remaining = seenLabels.size - snippets.length;
	const tail = remaining > 0 ? lang === "zh" ? ` 等 ${seenLabels.size} 项` : ` +${remaining} more` : "";
	return {
		title,
		body: `${snippets.join(" · ")}${tail}`,
		priority: highestPriority(items.map((item) => item.priority))
	};
}
/**
* Coalesce bursts within a configurable sliding/fixed time window.
* When `getWindowMs() <= 0`, pushes deliver synchronously; urgent items flush immediately.
*/
function createBurstCoalescer(opts) {
	let queue = [];
	let timer = null;
	const clearTimer = () => {
		if (timer !== null) {
			clearTimeout(timer);
			timer = null;
		}
	};
	const flush = () => {
		clearTimer();
		if (queue.length === 0) return;
		const batch = queue;
		queue = [];
		opts.onFlush(batch);
	};
	const push = (item) => {
		const windowMs = opts.getWindowMs();
		if (windowMs <= 0) {
			if (queue.length > 0) {
				queue.push(item);
				flush();
			} else opts.onFlush([item]);
			return;
		}
		queue.push(item);
		if (opts.isUrgent?.(item)) {
			flush();
			return;
		}
		if (timer === null) timer = setTimeout(flush, windowMs);
	};
	const dispose = () => {
		clearTimer();
		queue = [];
	};
	return {
		push,
		flush,
		pendingCount: () => queue.length,
		dispose
	};
}
//#endregion
//#region src/shared/escalation.ts
const BRIDGE_WEBHOOK_PATH = "/api/task-notify/webhook";
const BRIDGE_WEBHOOK_TEST_PATH = "/api/task-notify/webhook/test";
const BRIDGE_ESCALATION_EVENT_PATH = "/api/task-notify/escalation/event";
const ESCALATION_SCOPES = [
	"urgent-only",
	"important",
	"all"
];
const WEBHOOK_FORMATS = [
	"generic",
	"bark",
	"feishu",
	"dingtalk",
	"wecom",
	"slack"
];
function clampInt(value, min, max, fallback) {
	const num = typeof value === "number" ? value : Number(value);
	if (!Number.isFinite(num)) return fallback;
	return Math.min(max, Math.max(min, Math.round(num)));
}
function clampEscalationDelayMinutes(value) {
	return clampInt(value, 1, 60, 5);
}
function clampEscalationRepeatMinutes(value) {
	return clampInt(value, 0, 120, 15);
}
function clampEscalationMaxAttempts(value) {
	return clampInt(value, 1, 3, 2);
}
function normalizeEscalationScope(value) {
	if (typeof value === "string" && ESCALATION_SCOPES.includes(value)) return value;
	return "important";
}
function normalizeWebhookFormat(value) {
	if (typeof value === "string" && WEBHOOK_FORMATS.includes(value)) return value;
	return "generic";
}
function isEventEligibleForEscalation(entry, scope) {
	if (scope === "all") return true;
	if (scope === "urgent-only") return entry.priority === "critical";
	return entry.priority === "critical" || entry.priority === "high" || entry.kind === "review" || entry.kind === "failure" || entry.kind === "anomaly";
}
function isLoopbackHost(hostname) {
	const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
	return host === "localhost" || host === "127.0.0.1" || host === "::1" || host.startsWith("127.");
}
function isBlockedHost(hostname) {
	const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
	return host === "0.0.0.0" || host === "::" || host === "::ffff:0:0" || host === "::ffff:0.0.0.0" || host.startsWith("169.254.") || host.startsWith("::ffff:a9fe:") || host.startsWith("::ffff:169.254.") || host.startsWith("fe80:") || host === "metadata.google.internal";
}
function validateWebhookUrl(raw) {
	if (typeof raw !== "string") return {
		ok: false,
		reason: "Webhook URL must be a string"
	};
	if (/[\u0000-\u001f\u007f]/.test(raw)) return {
		ok: false,
		reason: "Webhook URL contains invalid control characters"
	};
	const trimmed = raw.trim();
	if (!trimmed) return {
		ok: false,
		reason: "Webhook URL cannot be empty"
	};
	if (trimmed.length > 2048) return {
		ok: false,
		reason: "Webhook URL exceeds maximum length"
	};
	let parsed;
	try {
		parsed = new URL(trimmed);
	} catch {
		return {
			ok: false,
			reason: "Webhook URL is malformed"
		};
	}
	if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return {
		ok: false,
		reason: "Webhook URL must use https or loopback http"
	};
	if (parsed.username || parsed.password) return {
		ok: false,
		reason: "Webhook URL must not embed credentials"
	};
	if (!parsed.hostname || isBlockedHost(parsed.hostname)) return {
		ok: false,
		reason: "Webhook target host is not allowed"
	};
	if (parsed.protocol === "http:" && !isLoopbackHost(parsed.hostname)) return {
		ok: false,
		reason: "Non-loopback webhooks must use HTTPS"
	};
	return {
		ok: true,
		url: parsed.toString()
	};
}
function maskWebhookUrl(raw) {
	if (!raw || typeof raw !== "string") return "";
	try {
		const parsed = new URL(raw.trim());
		const tail = parsed.pathname.length > 5 ? parsed.pathname.slice(-4) : "";
		const maskedPath = parsed.pathname === "/" ? "/" : `/****${tail}`;
		return `${parsed.protocol}//${parsed.host}${maskedPath}`;
	} catch {
		return "****";
	}
}
function formatWebhookPayload(format, event) {
	const summaryText = `${event.title}\n${event.body}`;
	switch (format) {
		case "bark": return {
			title: event.title,
			body: event.body,
			group: "dsh-task-notify",
			level: event.priority === "critical" ? "timeSensitive" : "active"
		};
		case "feishu": return {
			msg_type: "text",
			content: { text: summaryText }
		};
		case "dingtalk": return {
			msgtype: "text",
			text: { content: summaryText }
		};
		case "wecom": return {
			msgtype: "text",
			text: { content: summaryText }
		};
		case "slack": return { text: `*${event.title}*\n${event.body}` };
		default: return {
			source: "dsh-task-notify",
			...event
		};
	}
}
function createEscalationEngine(opts) {
	const nowFn = opts?.now ?? (() => Date.now());
	const tracked = /* @__PURE__ */ new Map();
	return {
		tick(unreadEntries, policy) {
			const now = nowFn();
			const unreadIds = new Set(unreadEntries.map((entry) => entry.id));
			for (const existingId of tracked.keys()) if (!unreadIds.has(existingId)) tracked.delete(existingId);
			if (!policy.enabled) return [];
			const delayMs = clampEscalationDelayMinutes(policy.delayMinutes) * 6e4;
			const repeatMs = clampEscalationRepeatMinutes(policy.repeatMinutes) * 6e4;
			const maxAttempts = clampEscalationMaxAttempts(policy.maxAttempts);
			const scope = normalizeEscalationScope(policy.scope);
			const triggers = [];
			for (const entry of unreadEntries) {
				if (!isEventEligibleForEscalation(entry, scope)) {
					tracked.delete(entry.id);
					continue;
				}
				let state = tracked.get(entry.id);
				if (!state) {
					state = {
						entryId: entry.id,
						kind: entry.kind,
						priority: entry.priority,
						sessionId: entry.sessionId,
						createdAt: entry.createdAt,
						attempts: 0
					};
					tracked.set(entry.id, state);
				}
				if (state.attempts >= maxAttempts) continue;
				if (!(state.attempts === 0 ? now - entry.createdAt >= delayMs : repeatMs > 0 && now - (state.lastEscalatedAt ?? entry.createdAt) >= repeatMs)) continue;
				state.attempts += 1;
				state.lastEscalatedAt = now;
				triggers.push({
					entry,
					attempt: state.attempts,
					maxAttempts,
					escalatedAt: now
				});
			}
			return triggers;
		},
		ack(filter) {
			if (!filter || !filter.ids?.length && !filter.sessionId) {
				tracked.clear();
				return;
			}
			const idSet = filter.ids ? new Set(filter.ids) : null;
			for (const [id, state] of tracked.entries()) if (idSet && idSet.has(id) || filter.sessionId && state.sessionId === filter.sessionId) tracked.delete(id);
		},
		clear() {
			tracked.clear();
		},
		snapshot() {
			return Array.from(tracked.values(), (item) => ({ ...item }));
		}
	};
}
const WATCHDOG_TICK_MS = 15e3;
function clampBoundedInt(value, fallback, max) {
	if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
	return Math.min(max, Math.max(0, Math.round(value)));
}
function clampStallMinutes(value) {
	return clampBoundedInt(value, 10, 120);
}
function clampToolErrorStreak(value) {
	return clampBoundedInt(value, 4, 20);
}
function clampCompactionBurst(value) {
	return clampBoundedInt(value, 3, 10);
}
function clampPendingStaleMinutes(value) {
	return clampBoundedInt(value, 5, 60);
}
/** Create a non-destructive runtime anomaly watchdog across running and pending sessions. */
function createSessionWatchdog(opts) {
	const nowFn = opts.now ?? (() => Date.now());
	const runningSessions = /* @__PURE__ */ new Map();
	const pendingSessions = /* @__PURE__ */ new Map();
	const mergeMeta = (target, meta) => {
		if (meta?.title !== void 0 && meta.title !== "") target.title = meta.title;
		if (meta?.cwd !== void 0 && meta.cwd !== "") target.cwd = meta.cwd;
	};
	const ensureRunning = (sessionId, meta) => {
		const existing = runningSessions.get(sessionId);
		if (existing !== void 0) {
			mergeMeta(existing, meta);
			return existing;
		}
		const ts = nowFn();
		const created = {
			startedAt: ts,
			lastActivityAt: ts,
			stallAlerted: false,
			toolErrorCount: 0,
			toolLoopAlerted: false,
			compactionCount: 0,
			compactionAlerted: false,
			...meta?.title ? { title: meta.title } : {},
			...meta?.cwd ? { cwd: meta.cwd } : {}
		};
		runningSessions.set(sessionId, created);
		return created;
	};
	const markRunning = (sessionId, meta) => {
		ensureRunning(sessionId, meta);
	};
	const recordActivity = (sessionId, meta) => {
		const tracker = ensureRunning(sessionId, meta);
		tracker.lastActivityAt = nowFn();
		tracker.stallAlerted = false;
	};
	const recordToolResult = (sessionId, info) => {
		const tracker = ensureRunning(sessionId, info);
		tracker.lastActivityAt = nowFn();
		tracker.stallAlerted = false;
		if (!info.isError) {
			tracker.toolErrorCount = 0;
			tracker.toolLoopAlerted = false;
			return;
		}
		tracker.toolErrorCount += 1;
		const cfg = opts.getConfig();
		if (cfg.enabled && cfg.toolErrorStreak > 0 && tracker.toolErrorCount >= cfg.toolErrorStreak && !tracker.toolLoopAlerted) {
			tracker.toolLoopAlerted = true;
			const detailParts = [info.toolName, info.reason].filter((part) => typeof part === "string" && part !== "");
			const detail = detailParts.length > 0 ? `: ${detailParts.join(" · ").slice(0, 120)}` : "";
			opts.onAlert({
				anomalyKind: "tool-loop",
				sessionId,
				...tracker.title ? { title: tracker.title } : {},
				...tracker.cwd ? { cwd: tracker.cwd } : {},
				message: `${tracker.toolErrorCount} consecutive tool errors${detail}`,
				fingerprint: `tool-loop:${sessionId}:${tracker.startedAt}`
			});
		}
	};
	const recordCompaction = (sessionId, meta) => {
		const tracker = ensureRunning(sessionId, meta);
		tracker.lastActivityAt = nowFn();
		tracker.stallAlerted = false;
		tracker.compactionCount += 1;
		const cfg = opts.getConfig();
		if (cfg.enabled && cfg.compactionBurst > 0 && tracker.compactionCount >= cfg.compactionBurst && !tracker.compactionAlerted) {
			tracker.compactionAlerted = true;
			opts.onAlert({
				anomalyKind: "compaction-loop",
				sessionId,
				...tracker.title ? { title: tracker.title } : {},
				...tracker.cwd ? { cwd: tracker.cwd } : {},
				message: `${tracker.compactionCount} context compactions in current run`,
				fingerprint: `compaction-loop:${sessionId}:${tracker.startedAt}`
			});
		}
	};
	const markIdle = (sessionId) => {
		runningSessions.delete(sessionId);
	};
	const markPending = (sessionId, key, pendingKind, meta) => {
		const existing = pendingSessions.get(sessionId);
		if (existing !== void 0 && existing.key === key) {
			mergeMeta(existing, meta);
			return;
		}
		pendingSessions.set(sessionId, {
			key,
			pendingKind,
			pendingSince: nowFn(),
			alerted: false,
			...meta?.title ? { title: meta.title } : {},
			...meta?.cwd ? { cwd: meta.cwd } : {}
		});
	};
	const clearPending = (sessionId) => {
		pendingSessions.delete(sessionId);
	};
	const removeSession = (sessionId) => {
		runningSessions.delete(sessionId);
		pendingSessions.delete(sessionId);
	};
	const tick = () => {
		const cfg = opts.getConfig();
		if (!cfg.enabled) return;
		const current = nowFn();
		if (cfg.stallMinutes > 0) {
			const stallMs = cfg.stallMinutes * 6e4;
			for (const [sessionId, tracker] of runningSessions) {
				if (tracker.stallAlerted) continue;
				if (current - tracker.lastActivityAt < stallMs) continue;
				tracker.stallAlerted = true;
				opts.onAlert({
					anomalyKind: "stall",
					sessionId,
					...tracker.title ? { title: tracker.title } : {},
					...tracker.cwd ? { cwd: tracker.cwd } : {},
					message: `No progress for ${cfg.stallMinutes}m`,
					fingerprint: `stall:${sessionId}:${tracker.lastActivityAt}`
				});
			}
		}
		if (cfg.pendingStaleMinutes > 0) {
			const staleMs = cfg.pendingStaleMinutes * 6e4;
			for (const [sessionId, tracker] of pendingSessions) {
				if (tracker.alerted) continue;
				if (current - tracker.pendingSince < staleMs) continue;
				tracker.alerted = true;
				opts.onAlert({
					anomalyKind: "pending-stale",
					sessionId,
					...tracker.title ? { title: tracker.title } : {},
					...tracker.cwd ? { cwd: tracker.cwd } : {},
					message: `Waiting on ${tracker.pendingKind} for ${cfg.pendingStaleMinutes}m`,
					fingerprint: `pending-stale:${sessionId}:${tracker.key}`
				});
			}
		}
	};
	return {
		markRunning,
		recordActivity,
		recordToolResult,
		recordCompaction,
		markIdle,
		markPending,
		clearPending,
		removeSession,
		tick,
		snapshot: () => ({
			trackedRunning: runningSessions.size,
			trackedPending: pendingSessions.size
		}),
		clear: () => {
			runningSessions.clear();
			pendingSessions.clear();
		}
	};
}
//#endregion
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
	anomaly: true,
	browser: true,
	osChannel: "auto",
	allSessions: false,
	ignoreSubagents: true,
	quietEnabled: false,
	quietFrom: "22:00",
	quietTo: "08:00",
	templateTitle: "",
	templateBody: "",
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
	escalationScope: "important",
	escalationRepeatLocalOs: true,
	rules: []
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
		anomaly: bool("anomaly", DEFAULT_HOST_SETTINGS.anomaly),
		browser: bool("browser", DEFAULT_HOST_SETTINGS.browser),
		osChannel,
		allSessions: bool("allSessions", DEFAULT_HOST_SETTINGS.allSessions),
		ignoreSubagents: bool("ignoreSubagents", DEFAULT_HOST_SETTINGS.ignoreSubagents),
		quietEnabled: bool("quietEnabled", DEFAULT_HOST_SETTINGS.quietEnabled),
		quietFrom: clock("quietFrom", DEFAULT_HOST_SETTINGS.quietFrom),
		quietTo: clock("quietTo", DEFAULT_HOST_SETTINGS.quietTo),
		templateTitle: text("templateTitle"),
		templateBody: text("templateBody"),
		mutedSessions,
		minDurationSeconds: clampMinDurationSeconds(src.minDurationSeconds),
		coalesceWindowSeconds: clampCoalesceWindowSeconds(src.coalesceWindowSeconds),
		stallMinutes: clampStallMinutes(src.stallMinutes),
		toolErrorStreak: clampToolErrorStreak(src.toolErrorStreak),
		compactionBurst: clampCompactionBurst(src.compactionBurst),
		pendingStaleMinutes: clampPendingStaleMinutes(src.pendingStaleMinutes),
		escalationEnabled: bool("escalationEnabled", DEFAULT_HOST_SETTINGS.escalationEnabled),
		escalationDelayMinutes: clampEscalationDelayMinutes(src.escalationDelayMinutes),
		escalationRepeatMinutes: clampEscalationRepeatMinutes(src.escalationRepeatMinutes),
		escalationMaxAttempts: clampEscalationMaxAttempts(src.escalationMaxAttempts),
		escalationScope: normalizeEscalationScope(src.escalationScope),
		escalationRepeatLocalOs: bool("escalationRepeatLocalOs", DEFAULT_HOST_SETTINGS.escalationRepeatLocalOs),
		rules: sanitizeRoutingRules(src.rules)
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
		}),
		connection.fetch.register({
			path: BRIDGE_INBOX_PATH,
			methods: ["GET"],
			requestBody: "buffered",
			fetch: async () => jsonResponse({
				ok: true,
				...handlers.getInbox()
			})
		}),
		connection.fetch.register({
			path: BRIDGE_INBOX_ACK_PATH,
			methods: ["POST"],
			requestBody: "buffered",
			fetch: async (request) => {
				const parsed = await readJsonObject(request, true);
				if (!parsed.ok) return parsed.response;
				const payload = parsed.value;
				const ids = Array.isArray(payload.ids) ? payload.ids.filter((item) => typeof item === "string" && item !== "") : void 0;
				const sessionId = typeof payload.sessionId === "string" && payload.sessionId !== "" ? payload.sessionId : void 0;
				return jsonResponse({
					ok: true,
					...handlers.onInboxAck({
						ids,
						sessionId
					})
				});
			}
		}),
		connection.fetch.register({
			path: BRIDGE_INBOX_CLEAR_PATH,
			methods: ["POST"],
			requestBody: "buffered",
			fetch: async () => jsonResponse({
				ok: true,
				...handlers.onInboxClear()
			})
		}),
		connection.fetch.register({
			path: BRIDGE_WEBHOOK_PATH,
			methods: ["GET", "POST"],
			requestBody: "buffered",
			fetch: async (request) => {
				if (request.method === "GET") return jsonResponse({
					ok: true,
					summary: handlers.getWebhookSummary()
				});
				const parsed = await readJsonObject(request, false);
				if (!parsed.ok) return parsed.response;
				const result = handlers.onWebhookConfig(parsed.value);
				if (!result.ok) return jsonResponse({
					ok: false,
					error: result.error ?? "invalid webhook config",
					summary: result.summary
				}, 400);
				return jsonResponse({
					ok: true,
					summary: result.summary
				}, 200);
			}
		}),
		connection.fetch.register({
			path: BRIDGE_WEBHOOK_TEST_PATH,
			methods: ["POST"],
			requestBody: "buffered",
			fetch: async () => {
				const result = await handlers.onWebhookTest();
				const status = result.ok ? 200 : result.error === "Webhook URL is not configured" ? 400 : 502;
				return jsonResponse({
					ok: result.ok,
					...result.status === void 0 ? {} : { status: result.status },
					...result.error === void 0 ? {} : { error: result.error },
					summary: result.summary
				}, status);
			}
		}),
		connection.fetch.register({
			path: BRIDGE_ESCALATION_EVENT_PATH,
			methods: ["POST"],
			requestBody: "buffered",
			fetch: async (request) => {
				const parsed = await readJsonObject(request, false);
				if (!parsed.ok) return parsed.response;
				const result = handlers.onEscalationEvent(parsed.value);
				return jsonResponse(result, result.ok ? 200 : 400);
			}
		})
	];
	return async () => {
		for (const dispose of disposers) await dispose();
	};
}
//#endregion
//#region src/host/inbox-store.ts
/**
* Host-side bounded persistent notification inbox store.
*
* Persists filtered alerts atomically to `<DSH_HOME>/storages/dsh-task-notify/inbox.json`
* (staying in-memory under Vitest unless explicitly configured) so headless/desktop
* runs retain a recoverable catch-up digest across page reloads and restarts.
* @module @ltao0829/dsh-task-notify/host/inbox-store
*/
/** Resolve the host persistence file path, or `null` for in-memory test runs. */
function resolveDefaultInboxPath() {
	const explicit = process.env.DSH_TASK_NOTIFY_INBOX_FILE?.trim();
	if (explicit) return explicit;
	if (process.env.VITEST) return null;
	return join(process.env.DSH_HOME?.trim() || join(homedir(), ".dsh"), "storages", "dsh-task-notify", "inbox.json");
}
function loadEntriesFromDisk(filePath, maxEntries) {
	if (filePath === null || !existsSync(filePath)) return [];
	try {
		const raw = readFileSync(filePath, "utf8");
		const parsed = JSON.parse(raw);
		if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) return sanitizeInboxEntries(parsed.entries, maxEntries);
		return sanitizeInboxEntries(parsed, maxEntries);
	} catch {
		return [];
	}
}
function persistEntriesToDisk(filePath, entries) {
	if (filePath === null) return;
	try {
		mkdirSync(dirname(filePath), { recursive: true });
		const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
		writeFileSync(tmpPath, JSON.stringify({
			version: 1,
			entries
		}, null, 2), "utf8");
		renameSync(tmpPath, filePath);
	} catch {}
}
/** Create a bounded persistent host inbox store. */
function createHostInboxStore(opts) {
	const filePath = opts?.filePath !== void 0 ? opts.filePath : resolveDefaultInboxPath();
	const maxEntries = opts?.maxEntries ?? 100;
	let entries = loadEntriesFromDisk(filePath, maxEntries);
	let seq = 0;
	return {
		list: () => entries,
		digest: () => buildCatchUpDigest(entries),
		add: (input) => {
			const createdAt = input.createdAt ?? Date.now();
			seq += 1;
			const entry = {
				id: input.id ?? `host-${createdAt}-${seq}`,
				createdAt,
				kind: input.kind,
				sessionId: input.sessionId,
				title: input.title.slice(0, 256),
				body: input.body.slice(0, 1024),
				...input.cwd !== void 0 && input.cwd !== "" ? { cwd: input.cwd.slice(0, 512) } : {},
				...input.durationMs !== void 0 && Number.isFinite(input.durationMs) ? { durationMs: Math.max(0, Math.round(input.durationMs)) } : {},
				priority: input.priority,
				...input.matchedRuleId !== void 0 && input.matchedRuleId !== "" ? { matchedRuleId: input.matchedRuleId } : {},
				count: Math.max(1, Math.round(input.count ?? 1)),
				status: input.status ?? "unread"
			};
			entries = appendInboxEntry(entries, entry, maxEntries);
			persistEntriesToDisk(filePath, entries);
			return entry;
		},
		ack: (filter) => {
			entries = markInboxEntriesRead(entries, filter);
			persistEntriesToDisk(filePath, entries);
			return entries;
		},
		clear: () => {
			entries = [];
			persistEntriesToDisk(filePath, entries);
			return entries;
		}
	};
}
//#endregion
//#region src/host/webhook.ts
function resolveDefaultWebhookSecretPath() {
	const override = process.env.DSH_TASK_NOTIFY_WEBHOOK_FILE?.trim();
	if (override) return override;
	if (process.env.VITEST) return null;
	return join(process.env.DSH_HOME?.trim() || join(homedir(), ".dsh"), "storages", "dsh-task-notify", "webhook-secret.json");
}
function signWebhookPayload(secret, timestampSec, rawBody) {
	return `sha256=${createHmac("sha256", secret).update(`${timestampSec}.${rawBody}`).digest("hex")}`;
}
function readPersistedState(filePath) {
	const fallback = { format: "generic" };
	if (!filePath || !existsSync(filePath)) return fallback;
	try {
		const raw = JSON.parse(readFileSync(filePath, "utf8"));
		if (!raw || typeof raw !== "object") return fallback;
		return {
			url: typeof raw.url === "string" && raw.url.trim() ? raw.url.trim() : void 0,
			secret: typeof raw.secret === "string" && raw.secret.trim() ? raw.secret.trim() : void 0,
			format: normalizeWebhookFormat(raw.format),
			updatedAt: typeof raw.updatedAt === "number" ? raw.updatedAt : void 0,
			lastDeliveryAt: typeof raw.lastDeliveryAt === "number" ? raw.lastDeliveryAt : void 0,
			lastError: typeof raw.lastError === "string" ? raw.lastError : void 0
		};
	} catch {
		return fallback;
	}
}
function writePersistedState(filePath, state) {
	if (!filePath) return;
	try {
		mkdirSync(dirname(filePath), { recursive: true });
		const tmp = `${filePath}.${process.pid}.tmp`;
		writeFileSync(tmp, JSON.stringify(state, null, 2), {
			encoding: "utf8",
			mode: 384
		});
		renameSync(tmp, filePath);
		try {
			chmodSync(filePath, 384);
		} catch {}
	} catch {}
}
function createHostWebhookStore(opts) {
	const filePath = opts?.filePath === void 0 ? resolveDefaultWebhookSecretPath() : opts.filePath;
	const fetchFn = opts?.fetchImpl ?? fetch;
	const nowFn = opts?.now ?? (() => Date.now());
	const timeoutMs = opts?.timeoutMs ?? 5e3;
	let state = readPersistedState(filePath);
	const getSummary = () => ({
		configured: Boolean(state.url),
		maskedUrl: maskWebhookUrl(state.url),
		hasSecret: Boolean(state.secret),
		format: state.format,
		updatedAt: state.updatedAt,
		lastDeliveryAt: state.lastDeliveryAt,
		lastError: state.lastError
	});
	return {
		getSummary,
		configure(input) {
			const next = { ...state };
			if (input.clearUrl) {
				next.url = void 0;
				next.lastError = void 0;
			} else if (typeof input.url === "string" && input.url.trim()) {
				const checked = validateWebhookUrl(input.url);
				if (!checked.ok) return {
					ok: false,
					error: checked.reason,
					summary: getSummary()
				};
				next.url = checked.url;
				next.lastError = void 0;
			}
			if (input.clearSecret) next.secret = void 0;
			else if (typeof input.secret === "string" && input.secret.trim()) next.secret = input.secret.trim();
			if (input.format !== void 0) next.format = normalizeWebhookFormat(input.format);
			next.updatedAt = nowFn();
			state = next;
			writePersistedState(filePath, state);
			return {
				ok: true,
				summary: getSummary()
			};
		},
		async deliver(event) {
			if (!state.url) return {
				ok: false,
				error: "Webhook URL is not configured",
				summary: getSummary()
			};
			const checked = validateWebhookUrl(state.url);
			if (!checked.ok) {
				state = {
					...state,
					lastError: checked.reason
				};
				writePersistedState(filePath, state);
				return {
					ok: false,
					error: checked.reason,
					summary: getSummary()
				};
			}
			const payload = formatWebhookPayload(state.format, event);
			const rawBody = JSON.stringify(payload);
			const timestampSec = Math.floor(nowFn() / 1e3);
			const headers = {
				"content-type": "application/json",
				"user-agent": "dsh-task-notify/1.0.0",
				"x-dsh-task-notify-timestamp": String(timestampSec)
			};
			if (state.secret) headers["x-dsh-task-notify-signature"] = signWebhookPayload(state.secret, timestampSec, rawBody);
			const controller = new AbortController();
			const timer = setTimeout(() => controller.abort(), timeoutMs);
			try {
				const response = await fetchFn(checked.url, {
					method: "POST",
					headers,
					body: rawBody,
					signal: controller.signal
				});
				if (!response.ok) {
					const message = `HTTP ${response.status}`;
					state = {
						...state,
						lastError: message
					};
					writePersistedState(filePath, state);
					return {
						ok: false,
						status: response.status,
						error: message,
						summary: getSummary()
					};
				}
				state = {
					...state,
					lastDeliveryAt: nowFn(),
					lastError: void 0
				};
				writePersistedState(filePath, state);
				return {
					ok: true,
					status: response.status,
					summary: getSummary()
				};
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				state = {
					...state,
					lastError: message
				};
				writePersistedState(filePath, state);
				return {
					ok: false,
					error: message,
					summary: getSummary()
				};
			} finally {
				clearTimeout(timer);
			}
		}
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
		anomaly: "运行异常预警",
		anomalyStall: "长时间无响应",
		anomalyToolLoop: "工具连续报错",
		anomalyCompactionLoop: "上下文频繁压缩",
		anomalyPendingStale: "等待审核超时",
		testTitle: "任务完成提醒测试",
		testBody: "DeepSeek Harness 宿主系统通知通道工作正常"
	},
	en: {
		turn: "Turn finished",
		jobCompleted: "Background job finished",
		jobFailed: "Background job failed",
		jobKilled: "Background job was killed",
		failure: "Task failed",
		anomaly: "Runtime anomaly alert",
		anomalyStall: "Task stalled",
		anomalyToolLoop: "Repeated tool errors",
		anomalyCompactionLoop: "Frequent compaction",
		anomalyPendingStale: "Review wait timeout",
		testTitle: "Task notify test",
		testBody: "DeepSeek Harness host OS notification channel is ready"
	}
};
const TEMPLATE_PLACEHOLDER = /\{(title|session|kind|cwd|duration)\}/g;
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
		mutedSessions: [],
		rules: []
	};
	let lang = "en";
	/** Session ids with a live agent turn and start timestamps (no baseline = no completion event). */
	const runningSince = /* @__PURE__ */ new Map();
	const inboxStore = createHostInboxStore();
	const webhookStore = createHostWebhookStore();
	const escalationEngine = createEscalationEngine();
	const coalescer = createBurstCoalescer({
		getWindowMs: () => settings.coalesceWindowSeconds * 1e3,
		isUrgent: (item) => item.priority === "high" || item.priority === "critical",
		onFlush: (batch) => {
			const summary = summarizeBurstBatch(batch, lang);
			sendNativeNotification(summary.title, summary.body, process.platform);
		}
	});
	if (typeof hostCtx.effect === "function") hostCtx.effect(() => () => {
		coalescer.dispose();
	}, "task-notify: burst coalescer");
	const sessionTitleOf = (session) => {
		const titles = hostCtx.get("sessionTitle");
		const snapshot = session === void 0 ? void 0 : titles?.get(session);
		if (snapshot !== void 0 && snapshot.title !== void 0 && snapshot.title !== "") return snapshot.title;
		const base = pathBasename(session?.header?.cwd);
		if (base !== "") return base;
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
		if (event.kind === "anomaly") return t("anomaly");
		return t("failure");
	};
	const anomalyLabelOf = (kind) => {
		if (kind === "tool-loop") return t("anomalyToolLoop");
		if (kind === "compaction-loop") return t("anomalyCompactionLoop");
		if (kind === "pending-stale") return t("anomalyPendingStale");
		return t("anomalyStall");
	};
	const bodyOf = (event) => {
		if (event.kind === "turn") return event.title ?? event.sessionId;
		if (event.kind === "job") return event.job?.label === "" || event.job?.label === void 0 ? event.job?.kind ?? "" : `${event.job.kind}: ${event.job.label}`;
		if (event.kind === "anomaly") {
			const msg = event.message === "" || event.message === void 0 ? "" : ` · ${event.message}`;
			return `${event.title ?? event.sessionId} · ${anomalyLabelOf(event.anomalyKind)}${msg}`;
		}
		const message = event.message === "" || event.message === void 0 ? "" : ` · ${event.message}`;
		return `${event.title ?? event.sessionId}${message}`;
	};
	const templateValue = (part, event) => {
		if (part === "session") return event.sessionId;
		if (part === "kind") return titleOf(event);
		if (part === "cwd") return pathBasename(event.cwd);
		if (part === "duration") return formatDuration(event.durationMs);
		if (event.kind === "job") return event.job?.label === "" || event.job?.label === void 0 ? event.job?.kind ?? "" : event.job.label;
		return event.title ?? event.sessionId;
	};
	const renderTemplate = (template, event) => template.replace(TEMPLATE_PLACEHOLDER, (_match, part) => templateValue(part, event));
	/** Record to the persistent inbox and enqueue OS notification delivery when active. */
	const fire = (event) => {
		if (!settings.enabled) return;
		if (event.kind === "turn" && !settings.turn) return;
		if (event.kind === "failure" && !settings.failure) return;
		if (event.kind === "anomaly" && !settings.anomaly) return;
		if (event.kind === "job") {
			if (event.job?.status === "failed" || event.job?.status === "killed" ? !settings.failure : !settings.job) return;
		}
		if (settings.mutedSessions.includes(event.sessionId)) return;
		const decision = evaluateRules({
			kind: event.kind,
			sessionId: event.sessionId,
			title: event.title,
			cwd: event.cwd,
			message: event.message,
			jobKind: event.job?.kind,
			jobLabel: event.job?.label,
			jobStatus: event.job?.status,
			durationMs: event.durationMs
		}, {
			minDurationSeconds: settings.minDurationSeconds,
			rules: settings.rules
		});
		if (!decision.allow) return;
		const titleTemplate = settings.templateTitle.trim();
		const bodyTemplate = settings.templateBody.trim();
		const title = titleTemplate === "" ? titleOf(event) : renderTemplate(settings.templateTitle, event);
		const body = bodyTemplate === "" ? bodyOf(event) : renderTemplate(settings.templateBody, event);
		inboxStore.add({
			kind: event.kind,
			sessionId: event.sessionId,
			title,
			body,
			cwd: event.cwd,
			durationMs: event.durationMs,
			priority: decision.priority,
			matchedRuleId: decision.matchedRuleId,
			count: 1
		});
		const hostNativeAvailable = isSupportedNativePlatform(process.platform);
		if (!shouldHostSendNativeNotification({
			enabled: settings.enabled,
			browser: settings.browser,
			osChannel: settings.osChannel,
			hostNativeAvailable
		})) return;
		if (!decision.os) return;
		if (isQuietWindow(settings) && !decision.bypassQuiet) return;
		coalescer.push({
			kind: event.kind,
			sessionId: event.sessionId,
			title,
			body,
			priority: decision.priority
		});
	};
	const watchdog = createSessionWatchdog({
		getConfig: () => ({
			enabled: settings.enabled && settings.anomaly,
			stallMinutes: settings.stallMinutes,
			toolErrorStreak: settings.toolErrorStreak,
			compactionBurst: settings.compactionBurst,
			pendingStaleMinutes: settings.pendingStaleMinutes
		}),
		onAlert: (alert) => {
			fire({
				kind: "anomaly",
				sessionId: alert.sessionId,
				title: alert.title,
				cwd: alert.cwd,
				anomalyKind: alert.anomalyKind,
				message: alert.message
			});
		}
	});
	const runEscalationTick = () => {
		const triggers = escalationEngine.tick(inboxStore.list().filter((entry) => entry.status === "unread"), {
			enabled: settings.enabled && settings.escalationEnabled,
			delayMinutes: settings.escalationDelayMinutes,
			repeatMinutes: settings.escalationRepeatMinutes,
			maxAttempts: settings.escalationMaxAttempts,
			scope: settings.escalationScope
		});
		if (triggers.length === 0) return;
		const hostNativeAvailable = isSupportedNativePlatform(process.platform);
		const allowOs = settings.escalationRepeatLocalOs && shouldHostSendNativeNotification({
			enabled: settings.enabled,
			browser: settings.browser,
			osChannel: settings.osChannel,
			hostNativeAvailable
		});
		const quiet = isQuietWindow(settings);
		const webhookConfigured = webhookStore.getSummary().configured;
		for (const trigger of triggers) {
			const escalatedTitle = `[${trigger.attempt}/${trigger.maxAttempts}] ${trigger.entry.title}`;
			if (allowOs && (!quiet || trigger.entry.priority === "critical")) sendNativeNotification(escalatedTitle, trigger.entry.body, process.platform);
			if (webhookConfigured) webhookStore.deliver({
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
				escalatedAt: trigger.escalatedAt
			});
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
	if (typeof hostCtx.effect === "function") hostCtx.effect(startWatchdogTimer, "task-notify: watchdog");
	else startWatchdogTimer();
	hostCtx.on("agent/status", ({ agent, status }) => {
		const id = agent.session?.id;
		if (id === void 0) return;
		const skipSub = settings.ignoreSubagents && isSubagentSession(agent.session);
		if (status === "running") {
			if (!runningSince.has(id)) runningSince.set(id, Date.now());
			if (!skipSub) watchdog.markRunning(id, {
				title: sessionTitleOf(agent.session),
				cwd: agent.session?.header?.cwd
			});
			return;
		}
		if (status === "idle") {
			watchdog.markIdle(id);
			const startedAt = runningSince.get(id);
			if (startedAt === void 0) return;
			runningSince.delete(id);
			if (!skipSub) {
				const durationMs = Math.max(0, Date.now() - startedAt);
				fire({
					kind: "turn",
					sessionId: id,
					title: sessionTitleOf(agent.session),
					cwd: agent.session?.header?.cwd,
					durationMs
				});
			}
		}
	});
	hostCtx.on("agent/disposed", ({ agent }) => {
		const id = agent.session?.id;
		if (id !== void 0) {
			runningSince.delete(id);
			watchdog.removeSession(id);
		}
	});
	hostCtx.on("agent/error", ({ agent, error }) => {
		const id = agent.session?.id;
		if (id === void 0 || settings.ignoreSubagents && isSubagentSession(agent.session)) return;
		fire({
			kind: "failure",
			sessionId: id,
			title: sessionTitleOf(agent.session),
			cwd: agent.session?.header?.cwd,
			message: extractMessage(error).slice(0, 160)
		});
	});
	hostCtx.on("session/event", (session, event) => {
		if (event.type === "job/settled" && event.data !== void 0) {
			if (isSubagentSession(session) && !settings.allSessions) return;
			fire({
				kind: "job",
				sessionId: event.data.owner ?? session.id ?? "",
				title: sessionTitleOf(session),
				cwd: session.header?.cwd,
				job: {
					kind: event.data.kind ?? "",
					label: event.data.label ?? "",
					status: event.data.status ?? "completed"
				}
			});
			return;
		}
		const sessionId = session.id;
		if (sessionId === void 0 || settings.ignoreSubagents && isSubagentSession(session)) return;
		const meta = {
			title: sessionTitleOf(session),
			cwd: session.header?.cwd
		};
		if (event.type === "tool/result") {
			const err = event.data?.error;
			const msg = event.data?.message;
			const isError = err !== void 0 || msg?.isError === true;
			watchdog.recordToolResult(sessionId, {
				...meta,
				isError,
				toolName: err?.name ?? msg?.toolName,
				reason: err?.reason ?? err?.code
			});
		} else if (event.type === "compaction/start") watchdog.recordCompaction(sessionId, meta);
		else watchdog.recordActivity(sessionId, meta);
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
			},
			getInbox: () => ({
				entries: inboxStore.list(),
				digest: inboxStore.digest()
			}),
			onInboxAck: (filter) => {
				escalationEngine.ack(filter);
				return {
					entries: inboxStore.ack(filter),
					digest: inboxStore.digest()
				};
			},
			onInboxClear: () => {
				escalationEngine.clear();
				return {
					entries: inboxStore.clear(),
					digest: inboxStore.digest()
				};
			},
			getWebhookSummary: () => webhookStore.getSummary(),
			onWebhookConfig: (payload) => webhookStore.configure({
				url: typeof payload.url === "string" ? payload.url : void 0,
				secret: typeof payload.secret === "string" ? payload.secret : void 0,
				format: payload.format,
				clearUrl: payload.clearUrl === true,
				clearSecret: payload.clearSecret === true
			}),
			onWebhookTest: () => webhookStore.deliver({
				eventId: `test-${Date.now()}`,
				title: t("testTitle"),
				body: t("testBody"),
				kind: "turn",
				priority: "normal",
				sessionId: "test-session",
				attempt: 1,
				maxAttempts: 1,
				createdAt: Date.now(),
				escalatedAt: Date.now(),
				isTest: true
			}),
			onEscalationEvent: (payload) => {
				const sessionId = typeof payload.sessionId === "string" ? payload.sessionId.trim() : "";
				if (!sessionId) return {
					ok: false,
					error: "missing sessionId"
				};
				const kind = new Set([
					"turn",
					"job",
					"review",
					"failure",
					"anomaly"
				]).has(payload.kind) ? payload.kind : "review";
				const priority = new Set([
					"low",
					"normal",
					"high",
					"critical"
				]).has(payload.priority) ? payload.priority : "high";
				const title = typeof payload.title === "string" && payload.title.trim() ? payload.title : t("turn");
				const body = typeof payload.body === "string" ? payload.body : sessionId;
				return {
					ok: true,
					entry: inboxStore.add({
						kind,
						sessionId,
						title,
						body,
						...typeof payload.cwd === "string" && payload.cwd ? { cwd: payload.cwd } : {},
						priority,
						count: 1
					})
				};
			}
		});
	};
	if (typeof hostCtx.inject === "function") hostCtx.inject(["connection"], (connCtx) => mountBridge(connCtx));
	else if (hostCtx.get("connection") !== void 0) if (typeof hostCtx.effect === "function") hostCtx.effect(() => mountBridge(hostCtx), "task-notify: host bridge");
	else mountBridge(hostCtx);
}
//#endregion
export { apply, inject, name };
