window.__ModuleLoader__.load({
	id: "@ltao0829/dsh-task-notify",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		let react_jsx_runtime = require("react/jsx-runtime");
		//#region src/detect.ts
		/** Job states that count as "finished". */
		const SETTLED = new Set([
			"completed",
			"killed",
			"failed"
		]);
		/** Re-key the branded status map so plain session-id strings can read it. */
		function statusByStringKey(status) {
			const out = /* @__PURE__ */ new Map();
			for (const [id, value] of status) {
				const pending = value.pendingInteraction;
				out.set(id, {
					...value.running === void 0 ? {} : { running: value.running },
					...pending === void 0 ? {} : { pending: {
						key: pending.key,
						kind: pending.kind
					} },
					...value.completionUnread ? { completionUnread: true } : {}
				});
			}
			return out;
		}
		/**
		* Map the three runtime sources into the minimal detector view.
		*
		* `SessionStatus` wins over the list row wherever it has an opinion: it is the
		* live Client projection, while `SessionSummary.running` is the Host baseline
		* that status events update.
		* @param list - the Session Controller list snapshot.
		* @param status - the `uiSession.sessionStatus` snapshot.
		* @param jobs - the job-controller roster snapshot.
		* @returns the plain view.
		*/
		function toSnapshotView(list, status, jobs) {
			const live = statusByStringKey(status);
			const sessions = {};
			for (const [id, row] of Object.entries(list.byId)) {
				const observed = live.get(id);
				const pending = observed?.pending;
				const isSubagent = row.origin === "subagent";
				const isMainView = (row.retainedBy?.mainView ?? 0) > 0;
				sessions[id] = {
					running: observed?.running ?? row.running,
					...row.displayTitle === void 0 ? {} : { title: row.displayTitle },
					...typeof row.cwd === "string" && row.cwd !== "" ? { cwd: row.cwd } : {},
					...pending === void 0 ? {} : { pending },
					...isSubagent ? { isSubagent: true } : {},
					...isMainView ? { isMainView: true } : {},
					...observed?.completionUnread ? { completionUnread: true } : {}
				};
			}
			const jobsBySession = {};
			for (const [sessionId, rows] of Object.entries(jobs.rows)) jobsBySession[sessionId] = rows.map((job) => ({
				id: job.id,
				kind: job.kind,
				label: job.label,
				status: job.status
			}));
			return {
				sessions,
				jobs: jobsBySession
			};
		}
		/**
		* Diff two snapshots into the events that happened between them.
		*
		* A null previous snapshot (the first observation) yields nothing, so a page
		* load never fires reminders for every historically-settled task. A session or
		* job first seen in `next` is likewise treated as pre-existing and silent.
		* @param prev - the previous snapshot, or null on the first observation.
		* @param next - the latest snapshot.
		* @returns newly-settled turns, jobs, and pending reviews.
		*/
		function diffCompletions(prev, next) {
			if (prev === null) return [];
			const events = [];
			for (const [sessionId, row] of Object.entries(next.sessions)) {
				const before = prev.sessions[sessionId];
				if (before === void 0) continue;
				if (before.running && !row.running) events.push({
					kind: "turn",
					sessionId,
					...row.title === void 0 ? {} : { title: row.title },
					...row.cwd === void 0 ? {} : { cwd: row.cwd }
				});
				const pending = row.pending;
				if (pending !== void 0 && pending.key !== before.pending?.key) events.push({
					kind: "review",
					sessionId,
					pending: pending.kind,
					...row.title === void 0 ? {} : { title: row.title },
					...row.cwd === void 0 ? {} : { cwd: row.cwd }
				});
			}
			for (const [sessionId, jobs] of Object.entries(next.jobs)) {
				const prevById = new Map((prev.jobs[sessionId] ?? []).map((job) => [job.id, job]));
				const cwd = next.sessions[sessionId]?.cwd;
				for (const job of jobs) {
					const before = prevById.get(job.id);
					if (before !== void 0 && !SETTLED.has(before.status) && SETTLED.has(job.status)) events.push({
						kind: "job",
						sessionId,
						...cwd === void 0 ? {} : { cwd },
						job
					});
				}
			}
			return events;
		}
		//#endregion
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
		function uniqueRuleId(prefix, existingIds) {
			const existing = new Set(existingIds);
			if (!existing.has(prefix)) return prefix;
			let n = 2;
			while (existing.has(`${prefix}-${n}`)) n++;
			return `${prefix}-${n}`;
		}
		/** Build one ready-to-use preset rule with a unique identifier. */
		function createPresetRule(preset, existingIds, customLabel) {
			if (preset === "urgent-failure") return {
				id: uniqueRuleId("urgent-failure", existingIds),
				name: customLabel ?? "Urgent Failures & Reviews",
				enabled: true,
				kinds: ["failure", "review"],
				action: "urgent"
			};
			if (preset === "error-keywords") return {
				id: uniqueRuleId("error-keywords", existingIds),
				name: customLabel ?? "Critical Keywords",
				enabled: true,
				kinds: [
					"turn",
					"job",
					"failure"
				],
				keywordPattern: "error,failed,exception,timeout,panic",
				action: "urgent"
			};
			return {
				id: uniqueRuleId("quiet-sandbox", existingIds),
				name: customLabel ?? "Quiet Sandbox",
				enabled: true,
				cwdPattern: "*/sandbox/*,*/tmp/*",
				action: "silent"
			};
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
		//#endregion
		//#region src/shared/bridge.ts
		/** Exact `/api/*` endpoints mounted by the host bridge on `connection.fetch`. */
		const BRIDGE_STATUS_PATH = "/api/task-notify/status";
		const BRIDGE_SETTINGS_PATH = "/api/task-notify/settings";
		const BRIDGE_TEST_PATH = "/api/task-notify/test";
		const OS_CHANNEL_MODES = [
			"auto",
			"host",
			"browser"
		];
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
		/** Whether a hostname refers to the local loopback interface. */
		function isLoopbackHost(hostname) {
			const normalized = hostname.trim().toLowerCase();
			return normalized === "localhost" || normalized === "127.0.0.1" || normalized === "::1" || normalized === "[::1]" || normalized.endsWith(".localhost");
		}
		/**
		* Decide whether the browser half should fire a Web `Notification`.
		*
		* In `'auto'` mode, browser OS notifications stay silent whenever the host
		* already owns native OS notifications on a local loopback session (or on a
		* Linux desktop fallback), preventing duplicate OS popups while still allowing
		* remote web sessions to receive notifications in the operator's browser.
		*/
		function shouldClientSendBrowserNotification(opts) {
			if (!opts.browser) return false;
			if (opts.osChannel === "browser") return true;
			if (opts.osChannel === "host") return false;
			if ((opts.hostNativeAvailable || opts.isLinuxDesktopFallback) && opts.isLoopback) return false;
			return true;
		}
		//#endregion
		//#region src/client/host-bridge.ts
		/**
		* Client-side interface to the host HTTP bridge (`/api/task-notify/*`).
		* Keeps host capability state synchronized cleanly with React settings UI and
		* the notification dispatcher while degrading silently when headless/absent.
		* @module @ltao0829/dsh-task-notify/client/host-bridge
		*/
		const VALID_BACKENDS = new Set([
			"notify-send",
			"gdbus",
			"osascript",
			"powershell",
			"unsupported"
		]);
		let hostStatus = null;
		const statusListeners = /* @__PURE__ */ new Set();
		let webhookSummary = null;
		const webhookListeners = /* @__PURE__ */ new Set();
		function emitStatus() {
			for (const listener of [...statusListeners]) listener();
		}
		function emitWebhook() {
			for (const listener of [...webhookListeners]) listener();
		}
		function parseWebhookSummary(raw) {
			if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
			const rec = raw;
			if (typeof rec.configured !== "boolean") return null;
			if (typeof rec.maskedUrl !== "string") return null;
			if (typeof rec.hasSecret !== "boolean") return null;
			return {
				configured: rec.configured,
				maskedUrl: rec.maskedUrl,
				hasSecret: rec.hasSecret,
				format: normalizeWebhookFormat(rec.format),
				...typeof rec.updatedAt === "number" ? { updatedAt: rec.updatedAt } : {},
				...typeof rec.lastDeliveryAt === "number" ? { lastDeliveryAt: rec.lastDeliveryAt } : {},
				...typeof rec.lastError === "string" ? { lastError: rec.lastError } : {}
			};
		}
		function parseHostStatus(raw) {
			if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
			const rec = raw;
			if (rec.ok !== true) return null;
			if (typeof rec.protocolVersion !== "number" || !Number.isFinite(rec.protocolVersion)) return null;
			if (typeof rec.platform !== "string" || rec.platform === "") return null;
			if (typeof rec.hostNativeAvailable !== "boolean") return null;
			if (!VALID_BACKENDS.has(rec.backend)) return null;
			return {
				ok: true,
				protocolVersion: rec.protocolVersion,
				platform: rec.platform,
				hostNativeAvailable: rec.hostNativeAvailable,
				backend: rec.backend
			};
		}
		/** Current cached host bridge capability snapshot, or `null` if unavailable/unprobed. */
		function getHostBridgeStatus() {
			return hostStatus;
		}
		/** Subscribe to host bridge capability updates; returns the disposer. */
		function subscribeHostBridgeStatus(listener) {
			statusListeners.add(listener);
			return () => {
				statusListeners.delete(listener);
			};
		}
		/** Current cached host-only webhook summary, or `null` if unavailable/unprobed. */
		function getWebhookSummary() {
			return webhookSummary;
		}
		/** Subscribe to host-only webhook summary updates; returns the disposer. */
		function subscribeWebhookSummary(listener) {
			webhookListeners.add(listener);
			return () => {
				webhookListeners.delete(listener);
			};
		}
		/** Probe `/api/task-notify/status` once and update the cached host capability snapshot. */
		async function probeHostBridge() {
			if (typeof fetch !== "function") return null;
			try {
				const response = await fetch(BRIDGE_STATUS_PATH, { method: "GET" });
				if (!response.ok) return null;
				const parsed = parseHostStatus(await response.json());
				if (parsed === null) return null;
				hostStatus = parsed;
				emitStatus();
				return parsed;
			} catch {
				return null;
			}
		}
		/** Best-effort push of the current settings (and optional UI language) to the host bridge. */
		function pushSettingsToHost(settings, lang) {
			if (typeof fetch !== "function") return;
			try {
				Promise.resolve(fetch(BRIDGE_SETTINGS_PATH, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({
						settings,
						...lang === void 0 ? {} : { lang }
					})
				})).catch(() => {});
			} catch {}
		}
		/** Trigger a test native OS notification via `/api/task-notify/test`. */
		async function triggerHostTestNotification(payload) {
			if (typeof fetch !== "function") return { ok: false };
			try {
				const response = await fetch(BRIDGE_TEST_PATH, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(payload ?? {})
				});
				if (!response.ok) return { ok: false };
				const data = await response.json();
				return {
					ok: data.ok === true,
					...VALID_BACKENDS.has(data.backend) ? { backend: data.backend } : {}
				};
			} catch {
				return { ok: false };
			}
		}
		/** Fetch host-only webhook status & masked metadata from `GET /api/task-notify/webhook`. */
		async function fetchWebhookSummary() {
			if (typeof fetch !== "function") return null;
			try {
				const response = await fetch(BRIDGE_WEBHOOK_PATH, { method: "GET" });
				if (!response.ok) return null;
				const parsed = parseWebhookSummary((await response.json()).summary);
				if (parsed === null) return null;
				webhookSummary = parsed;
				emitWebhook();
				return parsed;
			} catch {
				return null;
			}
		}
		/** Persist webhook config directly to Host storage (`POST /api/task-notify/webhook`). */
		async function saveWebhookConfig(input) {
			if (typeof fetch !== "function") return {
				ok: false,
				error: "fetch unavailable"
			};
			try {
				const response = await fetch(BRIDGE_WEBHOOK_PATH, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(input)
				});
				const data = await response.json();
				const summary = parseWebhookSummary(data.summary);
				if (summary !== null) {
					webhookSummary = summary;
					emitWebhook();
				}
				return {
					ok: response.ok && data.ok === true,
					...typeof data.error === "string" ? { error: data.error } : {},
					...summary === null ? {} : { summary }
				};
			} catch (err) {
				return {
					ok: false,
					error: err instanceof Error ? err.message : "network error"
				};
			}
		}
		/** Deliver a test webhook payload from Host (`POST /api/task-notify/webhook/test`). */
		async function testWebhookDelivery() {
			if (typeof fetch !== "function") return {
				ok: false,
				error: "fetch unavailable"
			};
			try {
				const response = await fetch(BRIDGE_WEBHOOK_TEST_PATH, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({})
				});
				const data = await response.json();
				const summary = parseWebhookSummary(data.summary);
				if (summary !== null) {
					webhookSummary = summary;
					emitWebhook();
				}
				return {
					ok: response.ok && data.ok === true,
					...typeof data.status === "number" ? { status: data.status } : {},
					...typeof data.error === "string" ? { error: data.error } : {},
					...summary === null ? {} : { summary }
				};
			} catch (err) {
				return {
					ok: false,
					error: err instanceof Error ? err.message : "network error"
				};
			}
		}
		/** Mirror a client-only event (e.g. pending review) to Host inbox for escalation tracking. */
		function mirrorEscalationEvent(payload) {
			if (typeof fetch !== "function") return;
			try {
				Promise.resolve(fetch(BRIDGE_ESCALATION_EVENT_PATH, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(payload)
				})).catch(() => {});
			} catch {}
		}
		//#endregion
		//#region src/client/inbox.ts
		/**
		* Client-side reactive notification inbox store backed by localStorage and
		* synchronized best-effort with the host bridge (`/api/task-notify/inbox*`).
		* @module @ltao0829/dsh-task-notify/client/inbox
		*/
		const INBOX_STORAGE_KEY = "dsh.taskNotify.inbox.v1";
		const MERGE_DEDUP_WINDOW_MS = 3e3;
		function load$1() {
			if (typeof localStorage === "undefined") return [];
			try {
				const raw = localStorage.getItem(INBOX_STORAGE_KEY);
				if (raw === null) return [];
				return sanitizeInboxEntries(JSON.parse(raw), 100);
			} catch {
				return [];
			}
		}
		let entries = load$1();
		let seq = 0;
		const listeners$1 = /* @__PURE__ */ new Set();
		function emit$1() {
			for (const listener of [...listeners$1]) listener();
		}
		function persist$1() {
			if (typeof localStorage === "undefined") return;
			try {
				localStorage.setItem(INBOX_STORAGE_KEY, JSON.stringify(entries));
			} catch {}
		}
		if (typeof window !== "undefined" && typeof window.addEventListener === "function") window.addEventListener("storage", (event) => {
			if (event.key !== null && event.key !== INBOX_STORAGE_KEY) return;
			entries = load$1();
			emit$1();
		});
		/** Read the current bounded inbox entries (newest-first). */
		function getInboxEntries() {
			return entries;
		}
		/** Subscribe to inbox changes; returns the disposer. */
		function subscribeInbox(listener) {
			listeners$1.add(listener);
			return () => {
				listeners$1.delete(listener);
			};
		}
		/** Record one notification event into the local inbox store. */
		function recordInboxEntry(input) {
			const createdAt = input.createdAt ?? Date.now();
			seq += 1;
			const entry = {
				id: input.id ?? `cli-${createdAt}-${seq}`,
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
			entries = appendInboxEntry(entries, entry, 100);
			persist$1();
			emit$1();
			return entry;
		}
		function postInboxAction(path, body) {
			if (typeof fetch !== "function") return;
			try {
				Promise.resolve(fetch(path, {
					method: "POST",
					headers: { "content-type": "application/json" },
					...body === void 0 ? {} : { body: JSON.stringify(body) }
				})).catch(() => {});
			} catch {}
		}
		/** Mark matching inbox entries (`ids`, `sessionId`, or all when omitted) as read and sync to host. */
		function markInboxRead(filter) {
			const next = markInboxEntriesRead(entries, filter);
			if (next.some((item, index) => item !== entries[index])) {
				entries = next;
				persist$1();
				emit$1();
			}
			postInboxAction(BRIDGE_INBOX_ACK_PATH, filter ?? {});
		}
		/** Clear all inbox entries locally and on the host bridge. */
		function clearInbox() {
			if (entries.length > 0) {
				entries = [];
				persist$1();
				emit$1();
			}
			postInboxAction(BRIDGE_INBOX_CLEAR_PATH, {});
		}
		function mergeHostAndLocal(hostEntries, localEntries) {
			const merged = [...hostEntries];
			for (const local of localEntries) {
				const duplicate = hostEntries.find((host) => host.id === local.id || host.sessionId === local.sessionId && host.kind === local.kind && Math.abs(host.createdAt - local.createdAt) <= MERGE_DEDUP_WINDOW_MS);
				if (duplicate === void 0) merged.push(local);
				else if (local.status === "read" && duplicate.status === "unread") {
					const idx = merged.indexOf(duplicate);
					if (idx !== -1) merged[idx] = {
						...duplicate,
						status: "read"
					};
				}
			}
			merged.sort((a, b) => b.createdAt - a.createdAt);
			return merged.slice(0, 100);
		}
		/** Pull host inbox entries on startup and merge cleanly with client-side entries. */
		async function syncInboxFromHost() {
			if (typeof fetch !== "function") return null;
			try {
				const response = await fetch(BRIDGE_INBOX_PATH, { method: "GET" });
				if (!response.ok) return null;
				const data = await response.json();
				if (data?.ok !== true) return null;
				entries = mergeHostAndLocal(sanitizeInboxEntries(data.entries, 100), entries);
				persist$1();
				emit$1();
				return entries;
			} catch {
				return null;
			}
		}
		//#endregion
		//#region src/client/settings.ts
		/**
		* Client-side settings store backed by localStorage. The reminder page and the
		* watcher read/write here instead of a host settings namespace, so the page
		* always renders and its values survive independently of the host config.
		* @module @ltao0829/dsh-task-notify/client/settings
		*/
		const DEFAULTS = {
			enabled: true,
			turn: true,
			job: true,
			allSessions: false,
			review: true,
			failure: true,
			anomaly: true,
			ignoreSubagents: true,
			browser: true,
			osChannel: "auto",
			titleBadge: true,
			focusPolicy: "always",
			soundMode: "off",
			soundUrl: "",
			volume: 1,
			toastPosition: "bottom-right",
			toastSeconds: 5,
			templateTitle: "",
			templateBody: "",
			quietEnabled: false,
			quietFrom: "22:00",
			quietTo: "08:00",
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
		/** Return a fresh copy of the default settings snapshot. */
		function defaultSettings() {
			return {
				...DEFAULTS,
				mutedSessions: [],
				rules: []
			};
		}
		/** Current storage key — the record shape is defined by {@link TaskNotifySettings}. */
		const STORAGE_KEY = "dsh.taskNotify.v3";
		/**
		* Retired v2 record: the eight booleans with the same names and semantics as
		* today. Read once for the v2 → v3 migration, then removed.
		*/
		const LEGACY_KEY = "dsh.taskNotify.v2";
		const SETTINGS_EXPORT_FORMAT = "dsh-task-notify-settings";
		const SOUND_MODES = [
			"off",
			"single",
			"double",
			"chime",
			"custom"
		];
		const TOAST_POSITIONS = [
			"bottom-right",
			"bottom-left",
			"top-right",
			"top-left"
		];
		const FOCUS_POLICIES = [
			"always",
			"background-session",
			"unfocused"
		];
		const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;
		const MAX_SOUND_URL_LENGTH = 2048;
		/**
		* Validate whether a custom audio URL is safe to hand to `<audio>`.
		* Empty/whitespace strings are treated as valid (they fall back to two-tone).
		*/
		function isSafeSoundUrl(url) {
			if (typeof url !== "string") return false;
			const trimmed = url.trim();
			if (trimmed === "") return true;
			if (trimmed.length > MAX_SOUND_URL_LENGTH || CONTROL_CHARS_RE.test(trimmed)) return false;
			if (trimmed.startsWith("//")) return false;
			if (/^data:audio\//i.test(trimmed)) return true;
			if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) try {
				const parsed = new URL(trimmed);
				return parsed.protocol === "https:" || parsed.protocol === "http:" || parsed.protocol === "blob:";
			} catch {
				return false;
			}
			return true;
		}
		/** Coerce a stored boolean, falling back to the default for non-boolean junk. */
		function bool(value, fallback) {
			return typeof value === "boolean" ? value : fallback;
		}
		/** Coerce a stored string, falling back to the default for non-string junk. */
		function str(value, fallback) {
			return typeof value === "string" ? value : fallback;
		}
		/** Clamp a stored number into `min`–`max`, falling back when absent or junk. */
		function num(value, fallback, min, max) {
			return Math.min(max, Math.max(min, typeof value === "number" && Number.isFinite(value) ? value : fallback));
		}
		function whitelist(value, allowed, fallback) {
			return allowed.includes(value) ? value : fallback;
		}
		/** Trim, drop blanks, and deduplicate session id arrays while preserving order. */
		function normalizeMutedSessions(value) {
			if (!Array.isArray(value)) return [];
			const seen = /* @__PURE__ */ new Set();
			const out = [];
			for (const item of value) {
				if (typeof item !== "string") continue;
				const trimmed = item.trim();
				if (trimmed === "" || seen.has(trimmed)) continue;
				seen.add(trimmed);
				out.push(trimmed);
			}
			return out;
		}
		/**
		* Force a parsed record into a fully-typed settings object.
		*
		* Every field is checked instead of trusted: localStorage can be hand-edited
		* or carry an older shape, and a bad value must degrade to the default rather
		* than break the reminder page or the watcher.
		*/
		function sanitize(parsed) {
			return {
				enabled: bool(parsed.enabled, DEFAULTS.enabled),
				turn: bool(parsed.turn, DEFAULTS.turn),
				job: bool(parsed.job, DEFAULTS.job),
				allSessions: bool(parsed.allSessions, DEFAULTS.allSessions),
				review: bool(parsed.review, DEFAULTS.review),
				failure: bool(parsed.failure, DEFAULTS.failure),
				anomaly: bool(parsed.anomaly, DEFAULTS.anomaly),
				ignoreSubagents: bool(parsed.ignoreSubagents, DEFAULTS.ignoreSubagents),
				browser: bool(parsed.browser, DEFAULTS.browser),
				osChannel: whitelist(parsed.osChannel, OS_CHANNEL_MODES, DEFAULTS.osChannel),
				titleBadge: bool(parsed.titleBadge, DEFAULTS.titleBadge),
				focusPolicy: whitelist(parsed.focusPolicy, FOCUS_POLICIES, DEFAULTS.focusPolicy),
				soundMode: whitelist(parsed.soundMode, SOUND_MODES, DEFAULTS.soundMode),
				soundUrl: str(parsed.soundUrl, DEFAULTS.soundUrl),
				volume: num(parsed.volume, DEFAULTS.volume, 0, 1),
				toastPosition: whitelist(parsed.toastPosition, TOAST_POSITIONS, DEFAULTS.toastPosition),
				toastSeconds: num(parsed.toastSeconds, DEFAULTS.toastSeconds, 3, 15),
				templateTitle: str(parsed.templateTitle, DEFAULTS.templateTitle),
				templateBody: str(parsed.templateBody, DEFAULTS.templateBody),
				quietEnabled: bool(parsed.quietEnabled, DEFAULTS.quietEnabled),
				quietFrom: str(parsed.quietFrom, DEFAULTS.quietFrom),
				quietTo: str(parsed.quietTo, DEFAULTS.quietTo),
				mutedSessions: normalizeMutedSessions(parsed.mutedSessions),
				minDurationSeconds: clampMinDurationSeconds(parsed.minDurationSeconds),
				coalesceWindowSeconds: clampCoalesceWindowSeconds(parsed.coalesceWindowSeconds),
				stallMinutes: clampStallMinutes(parsed.stallMinutes),
				toolErrorStreak: clampToolErrorStreak(parsed.toolErrorStreak),
				compactionBurst: clampCompactionBurst(parsed.compactionBurst),
				pendingStaleMinutes: clampPendingStaleMinutes(parsed.pendingStaleMinutes),
				escalationEnabled: bool(parsed.escalationEnabled, DEFAULTS.escalationEnabled),
				escalationDelayMinutes: clampEscalationDelayMinutes(parsed.escalationDelayMinutes),
				escalationRepeatMinutes: clampEscalationRepeatMinutes(parsed.escalationRepeatMinutes),
				escalationMaxAttempts: clampEscalationMaxAttempts(parsed.escalationMaxAttempts),
				escalationScope: normalizeEscalationScope(parsed.escalationScope),
				escalationRepeatLocalOs: bool(parsed.escalationRepeatLocalOs, DEFAULTS.escalationRepeatLocalOs),
				rules: sanitizeRoutingRules(parsed.rules)
			};
		}
		/** Map the retired v2 record onto the v3 shape: the boolean sound toggle becomes its mode. */
		function migrateV2(parsed) {
			return sanitize({
				...parsed,
				soundMode: parsed.sound === true ? "double" : "off"
			});
		}
		function parse(raw, legacy) {
			if (raw === null) return defaultSettings();
			try {
				const parsed = JSON.parse(raw);
				if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return defaultSettings();
				return legacy ? migrateV2(parsed) : sanitize(parsed);
			} catch {
				return defaultSettings();
			}
		}
		function load() {
			if (typeof localStorage === "undefined") return defaultSettings();
			try {
				const raw = localStorage.getItem(STORAGE_KEY);
				if (raw !== null) return parse(raw, false);
				const legacy = localStorage.getItem(LEGACY_KEY);
				if (legacy === null) return defaultSettings();
				const migrated = parse(legacy, true);
				try {
					localStorage.setItem(STORAGE_KEY, JSON.stringify(migrated));
					localStorage.removeItem(LEGACY_KEY);
				} catch {}
				return migrated;
			} catch {
				return defaultSettings();
			}
		}
		let current = load();
		const listeners = /* @__PURE__ */ new Set();
		function emit() {
			for (const listener of [...listeners]) listener();
		}
		function persist() {
			if (typeof localStorage === "undefined") return;
			try {
				localStorage.setItem(STORAGE_KEY, JSON.stringify(current));
			} catch {}
		}
		if (typeof window !== "undefined" && typeof window.addEventListener === "function") window.addEventListener("storage", (event) => {
			if (event.key !== null && event.key !== STORAGE_KEY) return;
			current = load();
			emit();
		});
		/** Read the current settings snapshot (stable reference until a change). */
		function getSettings() {
			return current;
		}
		/** Set one field, sanitize, persist, sync to native host if present, and notify subscribers. */
		function setSetting(key, value) {
			current = sanitize({
				...current,
				[key]: value
			});
			persist();
			pushSettingsToHost(current);
			emit();
		}
		/** Restore every setting to its documented default. */
		function resetSettings() {
			current = defaultSettings();
			persist();
			pushSettingsToHost(current);
			emit();
		}
		/** Export the current settings as a formatted JSON envelope (matches Powertools transfer style). */
		function exportSettingsJson() {
			return `${JSON.stringify({
				format: SETTINGS_EXPORT_FORMAT,
				schemaVersion: 1,
				exportedAt: (/* @__PURE__ */ new Date()).toISOString(),
				settings: current
			}, null, 2)}\n`;
		}
		/** Validate and import a JSON settings backup, returning structured error codes on failure. */
		function importSettingsJson(rawText) {
			if (typeof rawText !== "string" || rawText.trim() === "") return {
				ok: false,
				code: "empty-file"
			};
			if ((typeof TextEncoder === "function" ? new TextEncoder().encode(rawText).length : rawText.length) > 131072) return {
				ok: false,
				code: "too-large"
			};
			let parsed;
			try {
				parsed = JSON.parse(rawText);
			} catch {
				return {
					ok: false,
					code: "invalid-json"
				};
			}
			if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return {
				ok: false,
				code: "invalid-data"
			};
			const envelope = parsed;
			if (envelope.format !== "dsh-task-notify-settings") return {
				ok: false,
				code: "invalid-format"
			};
			if (envelope.schemaVersion !== 1) return {
				ok: false,
				code: "unsupported-version"
			};
			const rawSettings = envelope.settings;
			if (rawSettings === null || typeof rawSettings !== "object" || Array.isArray(rawSettings)) return {
				ok: false,
				code: "missing-settings"
			};
			const next = sanitize(rawSettings);
			current = next;
			persist();
			pushSettingsToHost(current);
			emit();
			return {
				ok: true,
				settings: next
			};
		}
		/** Subscribe to settings changes; returns the disposer. */
		function subscribeSettings(listener) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		}
		/**
		* Whether `now` (local time) falls inside the settings' quiet window.
		*
		* A disabled, malformed, or zero-length window is never quiet — a broken
		* clock string degrades to "reminders on" instead of silencing them.
		* A window whose start is after its end (e.g. `22:00`–`08:00`) crosses
		* midnight and matches either side.
		* @param settings - settings snapshot supplying the quiet window.
		* @param now - injection point for tests; defaults to the current time.
		* @returns true when reminders should be suppressed.
		*/
		function isQuietTime(settings, now = /* @__PURE__ */ new Date()) {
			return isQuietWindow(settings, now);
		}
		//#endregion
		//#region \0dsh-css:C:\Users\22717\Desktop\Harness\dsh-task-notify\src\client\notify.module.css.mjs
		const css$1 = "._2KiZPa_host{z-index:2147483000;pointer-events:none;flex-direction:column;gap:10px;max-width:calc(100vw - 32px);display:flex;position:fixed}._2KiZPa_toast{--tn-accent:#3b82f6;--tn-duration:5s;pointer-events:auto;box-sizing:border-box;border:1px solid var(--dsw-alias-border-l2,#30363d);border-left:3px solid var(--tn-accent);background:var(--dsw-alias-bg-overlay,#161b22);min-width:260px;max-width:360px;color:var(--dsw-alias-label-primary,#e6edf3);border-radius:10px;align-items:flex-start;gap:10px;padding:11px 12px 13px 14px;font:13px/18px system-ui,-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;animation:.18s cubic-bezier(.22,1,.36,1) both _2KiZPa_toastEnter;display:flex;position:relative;overflow:hidden;box-shadow:0 10px 28px #00000052,0 1px 2px #0003}._2KiZPa_toast[data-tone=success]{--tn-accent:#10b981}._2KiZPa_toast[data-tone=info]{--tn-accent:#3b82f6}._2KiZPa_toast[data-tone=warning]{--tn-accent:#f59e0b}._2KiZPa_toast[data-tone=error]{--tn-accent:#ef4444}._2KiZPa_icon{width:18px;height:18px;color:var(--tn-accent);flex:none;place-items:center;margin-top:1px;display:inline-grid}._2KiZPa_content{flex-direction:column;flex:1;gap:2px;min-width:0;display:flex}._2KiZPa_title{color:var(--dsw-alias-label-primary,#e6edf3);text-overflow:ellipsis;white-space:nowrap;font-size:13px;font-weight:600;line-height:18px;overflow:hidden}._2KiZPa_body{color:var(--dsw-alias-label-secondary,#e6edf3cc);-webkit-line-clamp:2;overflow-wrap:anywhere;-webkit-box-orient:vertical;font-size:12px;line-height:17px;display:-webkit-box;overflow:hidden}._2KiZPa_close{width:22px;height:22px;color:var(--dsw-alias-label-secondary,#e6edf3b8);cursor:pointer;background:0 0;border:0;border-radius:6px;flex:none;place-items:center;margin:-2px -4px 0 0;padding:0;font-size:15px;line-height:1;transition:background-color .12s,color .12s;display:inline-grid}._2KiZPa_close:hover{background:var(--dsw-alias-interactive-bg-hover,#ffffff14);color:var(--dsw-alias-label-primary,#e6edf3)}._2KiZPa_close:focus-visible{outline:2px solid var(--tn-accent);outline-offset:-1px}._2KiZPa_progress{background:var(--tn-accent);opacity:.72;transform-origin:0;height:2px;animation:_2KiZPa_toastProgress var(--tn-duration) linear forwards;position:absolute;bottom:0;left:0;right:0}._2KiZPa_toast:hover ._2KiZPa_progress{animation-play-state:paused}@keyframes _2KiZPa_toastEnter{0%{opacity:0;transform:translateY(8px)scale(.98)}to{opacity:1;transform:translate(0,0)scale(1)}}@keyframes _2KiZPa_toastProgress{0%{transform:scaleX(1)}to{transform:scaleX(0)}}@media (prefers-reduced-motion:reduce){._2KiZPa_toast,._2KiZPa_progress{animation:none}}";
		const tagId$1 = "@ltao0829/dsh-task-notify/notify.module.css";
		if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=" + JSON.stringify(tagId$1) + "]") === null) {
			const tag = document.createElement("style");
			tag.dataset.plugin = "@ltao0829/dsh-task-notify";
			tag.dataset.pluginCss = tagId$1;
			tag.textContent = css$1;
			document.head.appendChild(tag);
		}
		var notify_module_css_default = {
			"body": "_2KiZPa_body",
			"close": "_2KiZPa_close",
			"content": "_2KiZPa_content",
			"host": "_2KiZPa_host",
			"icon": "_2KiZPa_icon",
			"progress": "_2KiZPa_progress",
			"title": "_2KiZPa_title",
			"toast": "_2KiZPa_toast",
			"toastEnter": "_2KiZPa_toastEnter",
			"toastProgress": "_2KiZPa_toastProgress"
		};
		//#endregion
		//#region src/client/notify.ts
		/** How long a toast stays on screen when no (or an invalid) duration is set. */
		const DEFAULT_TOAST_SECONDS = 5;
		const MIN_TOAST_SECONDS = 3;
		const MAX_TOAST_SECONDS = 15;
		/** Maximum stacked toasts before the oldest is dropped. */
		const MAX_TOASTS = 4;
		/** Placeholders a custom template may use; anything else stays literal. */
		const TEMPLATE_PLACEHOLDER = /\{(title|session|kind|cwd|duration)\}/g;
		const SVG_NS = "http://www.w3.org/2000/svg";
		let toastHost = null;
		let audio = null;
		const activeTimers = /* @__PURE__ */ new Map();
		/** Dock the fixed toast column to one screen corner while clearing opposite edges. */
		function applyHostPosition(host, position) {
			host.style.top = position.startsWith("top-") ? "16px" : "";
			host.style.bottom = position.startsWith("bottom-") ? "16px" : "";
			host.style.left = position.endsWith("-left") ? "16px" : "";
			host.style.right = position.endsWith("-right") ? "16px" : "";
		}
		/** Locate or create the fixed toast column appended to document.body, docked to `position`. */
		function ensureToastHost(position) {
			if (toastHost !== null && document.body.contains(toastHost)) {
				toastHost.className = notify_module_css_default.host;
				applyHostPosition(toastHost, position);
				return toastHost;
			}
			const host = document.createElement("div");
			host.setAttribute("data-task-notify-toasts", "");
			host.className = notify_module_css_default.host;
			applyHostPosition(host, position);
			document.body.appendChild(host);
			toastHost = host;
			return host;
		}
		/** Derive visual severity tone from a completion event. */
		function toneOf(event) {
			if (event.kind === "turn") return "success";
			if (event.kind === "review") return "warning";
			if (event.kind === "anomaly") return event.anomalyKind === "tool-loop" ? "error" : "warning";
			if (event.kind === "failure") return "error";
			if (event.job.status === "failed" || event.job.status === "killed") return "error";
			return "info";
		}
		/** Human label for a runtime anomaly kind. */
		function anomalyKindLabel(kind, t) {
			if (kind === "tool-loop") return t("anomaly.toolLoop");
			if (kind === "compaction-loop") return t("anomaly.compactionLoop");
			if (kind === "pending-stale") return t("anomaly.pendingStale");
			return t("anomaly.stall");
		}
		/** Human title for one completion or anomaly event. */
		function titleOf(event, t) {
			if (event.kind === "turn") return t("event.turn");
			if (event.kind === "job") {
				if (event.job.status === "failed") return t("event.jobFailed");
				if (event.job.status === "killed") return t("event.jobKilled");
				return t("event.jobCompleted");
			}
			if (event.kind === "review") return t("event.review");
			if (event.kind === "anomaly") return t("event.anomaly");
			return t("event.failure");
		}
		/** Human body for one completion or anomaly event. */
		function bodyOf(event, t) {
			if (event.kind === "turn") return event.title ?? event.sessionId;
			if (event.kind === "job") return event.job.label === "" ? event.job.kind : event.job.kind + ": " + event.job.label;
			if (event.kind === "review") return (event.title ?? event.sessionId) + " · " + reviewKindLabel(event.pending, t);
			if (event.kind === "anomaly") {
				const detail = event.message === "" ? "" : " · " + event.message;
				return (event.title ?? event.sessionId) + " · " + anomalyKindLabel(event.anomalyKind, t) + detail;
			}
			return (event.title ?? event.sessionId) + (event.message === "" ? "" : " · " + event.message);
		}
		/**
		* The value one template placeholder expands to.
		*
		* `{kind}` is the localized event label ("任务已完成" and friends), `{title}`
		* the most human-readable task label the event carries, `{session}` the raw
		* session id.
		*/
		function templateValue(part, event, t) {
			if (part === "session") return event.sessionId;
			if (part === "kind") return titleOf(event, t);
			if (part === "cwd") return pathBasename(event.cwd);
			if (part === "duration") return event.kind === "turn" ? formatDuration(event.durationMs) : "";
			if (event.kind === "job") return event.job.label === "" ? event.job.kind : event.job.label;
			return event.title ?? event.sessionId;
		}
		/**
		* Expand a custom template. Produces a plain string — the toast renders it
		* with `textContent`, so no template can inject markup. Unknown placeholders
		* (`{bogus}`) are left as written rather than silently dropped.
		*/
		function renderTemplate(template, event, t) {
			return template.replace(TEMPLATE_PLACEHOLDER, (_, part) => templateValue(part, event, t));
		}
		/** Human label for a pending-interaction kind. */
		function reviewKindLabel(kind, t) {
			if (kind === "approval") return t("review.approval");
			if (kind === "plan-review") return t("review.planReview");
			if (kind === "question") return t("review.question");
			return kind;
		}
		/** Resolve title, body, and tone for a completion event given user options. */
		function resolveNotification(event, options, t) {
			const titleTemplate = options.templateTitle ?? "";
			const bodyTemplate = options.templateBody ?? "";
			const title = titleTemplate.trim() === "" ? titleOf(event, t) : renderTemplate(titleTemplate, event, t);
			const body = bodyTemplate.trim() === "" ? bodyOf(event, t) : renderTemplate(bodyTemplate, event, t);
			return {
				event,
				tone: toneOf(event),
				title,
				body
			};
		}
		/** Fire every enabled channel for one completion event. */
		function notifyEvent(event, options, t) {
			const resolved = resolveNotification(event, options, t);
			if (options.toast !== false) showToast(resolved, options.toastSeconds, options.toastPosition ?? "bottom-right", t("toast.close"));
			if (options.browser) showBrowserNotification(resolved, options);
			if (options.sound !== "off") playSound(options.sound, options.volume ?? 1, options.soundUrl ?? "");
		}
		/** Clamp a configured toast duration into the supported range. */
		function toastMs(seconds) {
			if (typeof seconds !== "number" || !Number.isFinite(seconds)) return DEFAULT_TOAST_SECONDS * 1e3;
			return Math.min(MAX_TOAST_SECONDS, Math.max(MIN_TOAST_SECONDS, Math.round(seconds))) * 1e3;
		}
		/** Build a small tone-matched SVG icon using DOM primitives (no innerHTML). */
		function createToneIcon(tone) {
			const svg = document.createElementNS(SVG_NS, "svg");
			svg.setAttribute("viewBox", "0 0 20 20");
			svg.setAttribute("width", "18");
			svg.setAttribute("height", "18");
			svg.setAttribute("fill", "none");
			svg.setAttribute("stroke", "currentColor");
			svg.setAttribute("stroke-width", "1.8");
			svg.setAttribute("stroke-linecap", "round");
			svg.setAttribute("stroke-linejoin", "round");
			svg.setAttribute("aria-hidden", "true");
			const circle = document.createElementNS(SVG_NS, "circle");
			circle.setAttribute("cx", "10");
			circle.setAttribute("cy", "10");
			circle.setAttribute("r", "8");
			svg.appendChild(circle);
			const path = document.createElementNS(SVG_NS, "path");
			if (tone === "success") path.setAttribute("d", "M6.8 10.2 9 12.4l4.4-4.6");
			else if (tone === "warning") path.setAttribute("d", "M10 6.3v4.4M10 13.5h.01");
			else if (tone === "error") path.setAttribute("d", "M7.5 7.5l5 5M12.5 7.5l-5 5");
			else path.setAttribute("d", "M10 9v4.2M10 6.5h.01");
			svg.appendChild(path);
			return svg;
		}
		function disposeToastNode(node) {
			const cleanup = activeTimers.get(node);
			if (cleanup !== void 0) {
				activeTimers.delete(node);
				cleanup();
			}
			node.remove();
		}
		/** Append one auto-dismissing toast card with close button and hover-to-pause timer. */
		function showToast(notification, seconds, position, closeLabel) {
			const host = ensureToastHost(position);
			while (host.children.length >= MAX_TOASTS) {
				const first = host.firstElementChild;
				if (first === null) break;
				disposeToastNode(first);
			}
			const duration = toastMs(seconds);
			const toast = document.createElement("div");
			toast.setAttribute("role", "status");
			toast.setAttribute("data-tone", notification.tone);
			toast.className = notify_module_css_default.toast;
			toast.style.setProperty("--tn-duration", `${duration}ms`);
			const iconWrap = document.createElement("span");
			iconWrap.className = notify_module_css_default.icon;
			iconWrap.appendChild(createToneIcon(notification.tone));
			const content = document.createElement("div");
			content.className = notify_module_css_default.content;
			const titleEl = document.createElement("div");
			titleEl.className = notify_module_css_default.title;
			titleEl.textContent = notification.title;
			const bodyEl = document.createElement("div");
			bodyEl.className = notify_module_css_default.body;
			bodyEl.textContent = notification.body;
			content.appendChild(titleEl);
			content.appendChild(bodyEl);
			const closeBtn = document.createElement("button");
			closeBtn.type = "button";
			closeBtn.className = notify_module_css_default.close;
			closeBtn.setAttribute("aria-label", closeLabel);
			closeBtn.textContent = "×";
			const progress = document.createElement("div");
			progress.className = notify_module_css_default.progress;
			toast.appendChild(iconWrap);
			toast.appendChild(content);
			toast.appendChild(closeBtn);
			toast.appendChild(progress);
			host.appendChild(toast);
			let remainingMs = duration;
			let startedAt = Date.now();
			let timerId = null;
			const remove = () => {
				disposeToastNode(toast);
			};
			const startTimer = () => {
				if (timerId !== null) return;
				startedAt = Date.now();
				timerId = window.setTimeout(remove, remainingMs);
			};
			const stopTimer = () => {
				if (timerId !== null) {
					window.clearTimeout(timerId);
					timerId = null;
				}
			};
			const onEnter = () => {
				if (timerId === null) return;
				remainingMs = Math.max(0, remainingMs - (Date.now() - startedAt));
				stopTimer();
			};
			const onLeave = () => {
				if (!toast.isConnected || timerId !== null) return;
				startTimer();
			};
			toast.addEventListener("mouseenter", onEnter);
			toast.addEventListener("mouseleave", onLeave);
			closeBtn.addEventListener("click", remove);
			activeTimers.set(toast, () => {
				stopTimer();
				toast.removeEventListener("mouseenter", onEnter);
				toast.removeEventListener("mouseleave", onLeave);
			});
			startTimer();
		}
		/**
		* True when running on a Linux desktop browser. There the host half owns the
		* OS-notification channel via `notify-send`/D-Bus, so the browser notification
		* stays silent to prevent duplicate popups while keeping toast and sound active.
		*/
		function isNativeLinuxDesktop() {
			if (typeof navigator === "undefined") return false;
			const nav = navigator;
			const platform = nav.userAgentData?.platform ?? nav.platform ?? "";
			return /linux/i.test(platform) && !/android/i.test(nav.userAgent ?? "");
		}
		/** Whether the current browser page is served from a local loopback host. */
		function isCurrentOriginLoopback() {
			if (typeof window === "undefined") return true;
			const hostname = window.location?.hostname;
			if (typeof hostname !== "string" || hostname === "") return true;
			return isLoopbackHost(hostname);
		}
		/**
		* Whether this browser half should emit a Web `Notification` given channel
		* preference, host native availability, and loopback origin check.
		*/
		function willUseBrowserNotification(options) {
			return shouldClientSendBrowserNotification({
				browser: options.browser,
				osChannel: options.osChannel ?? "auto",
				hostNativeAvailable: options.hostNativeAvailable === true,
				isLoopback: isCurrentOriginLoopback(),
				isLinuxDesktopFallback: isNativeLinuxDesktop()
			});
		}
		/** Send an OS-level browser notification when permitted and not handled by the host. */
		function showBrowserNotification(notification, options) {
			if (!willUseBrowserNotification(options)) return;
			if (typeof Notification === "undefined") return;
			if (Notification.permission !== "granted") return;
			try {
				const instance = new Notification(notification.title, {
					body: notification.body,
					tag: `dsh-task-notify:${notification.event.sessionId}:${notification.event.kind}`
				});
				instance.onclick = () => {
					try {
						window.focus();
					} catch {}
					try {
						instance.close();
					} catch {}
				};
			} catch {}
		}
		/**
		* Request browser-notification permission. Must be called from a user gesture
		* (the settings card's save handler does this when the toggle is enabled).
		* @returns the resulting permission state.
		*/
		function requestBrowserNotificationPermission() {
			if (typeof Notification === "undefined") return Promise.resolve("denied");
			if (Notification.permission !== "default") return Promise.resolve(Notification.permission);
			return Notification.requestPermission();
		}
		/** Clamp a configured volume into the `0`–`1` range Web Audio and `<audio>` accept. */
		function clampVolume(volume) {
			return Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 1;
		}
		/**
		* Play a custom audio file. An empty or unsafe URL falls back to the built-in
		* two-tone; an unloadable URL or an autoplay refusal degrades to silence — the
		* toast is already showing either way.
		*/
		function playCustomSound(url, volume) {
			const trimmed = url.trim();
			if (trimmed === "" || !isSafeSoundUrl(trimmed)) {
				playTone("double", volume);
				return;
			}
			try {
				const audioEl = new Audio(trimmed);
				audioEl.volume = clampVolume(volume);
				const played = audioEl.play();
				if (played !== void 0) played.catch(() => {});
			} catch {}
		}
		const TONE_SCHEDULES = {
			single: {
				notes: [[0, 880]],
				noteDuration: .16,
				envelopeDuration: .24
			},
			double: {
				notes: [[0, 880], [.12, 1174.66]],
				noteDuration: .16,
				envelopeDuration: .3
			},
			chime: {
				notes: [
					[0, 523.25],
					[.09, 659.25],
					[.18, 783.99]
				],
				noteDuration: .18,
				envelopeDuration: .42
			}
		};
		/**
		* Play the built-in tone through the Web Audio API: a single 880 Hz tone,
		* the classic two-tone (880 Hz then 1174.66 Hz), or a gentle C5-E5-G5 triad chime.
		*/
		function playTone(mode, volume) {
			try {
				const Ctor = window.AudioContext ?? window.webkitAudioContext;
				if (Ctor === void 0) return;
				if (audio === null) audio = new Ctor();
				const ctx = audio;
				const peak = Math.max(1e-4, .16 * clampVolume(volume));
				const spec = TONE_SCHEDULES[mode];
				ctx.resume().then(() => {
					if (ctx.state !== "running") return;
					const now = ctx.currentTime;
					const gain = ctx.createGain();
					gain.gain.setValueAtTime(1e-4, now);
					gain.gain.exponentialRampToValueAtTime(peak, now + .02);
					gain.gain.exponentialRampToValueAtTime(1e-4, now + spec.envelopeDuration);
					gain.connect(ctx.destination);
					for (const [delay, freq] of spec.notes) {
						const osc = ctx.createOscillator();
						osc.type = "sine";
						osc.frequency.value = freq;
						osc.connect(gain);
						osc.start(now + delay);
						osc.stop(now + delay + spec.noteDuration);
					}
				});
			} catch {}
		}
		/** Play the configured sound; `'off'` never reaches the audio paths. */
		function playSound(mode, volume, url) {
			if (mode === "off") return;
			if (mode === "custom") {
				playCustomSound(url, volume);
				return;
			}
			playTone(mode, volume);
		}
		/** Preview a sound directly from the settings UI. */
		function previewSound(mode, volume, url) {
			playSound(mode, volume, url);
		}
		/** Fire a realistic sample notification so the user can test toast, OS alert, and audio. */
		function previewNotification(options, t) {
			notifyEvent({
				kind: "turn",
				sessionId: "session-preview",
				title: t("settings.previewSampleTitle")
			}, options, t);
		}
		/**
		* Unlock audio on the first user gesture. Web Audio starts suspended until a
		* gesture, so a reminder that fires before the user has clicked would
		* otherwise be silent even after they enable the sound toggle.
		* @returns a disposer removing the gesture listeners if torn down early.
		*/
		function ensureAudioUnlock() {
			if (typeof document === "undefined") return () => {};
			const unlock = () => {
				if (typeof Notification !== "undefined" && Notification.permission === "default") try {
					Notification.requestPermission();
				} catch {}
				try {
					const Ctor = window.AudioContext ?? window.webkitAudioContext;
					if (Ctor !== void 0) {
						if (audio === null) audio = new Ctor();
						audio.resume();
					}
				} catch {}
				document.removeEventListener("pointerdown", unlock);
				document.removeEventListener("keydown", unlock);
			};
			document.addEventListener("pointerdown", unlock);
			document.addEventListener("keydown", unlock);
			return () => {
				document.removeEventListener("pointerdown", unlock);
				document.removeEventListener("keydown", unlock);
			};
		}
		//#endregion
		//#region src/client/locales.ts
		/**
		* The `task-notify` namespace dictionaries: copy for the reminder channels and
		* the plugin settings page.
		*
		* DSH 0.2 types a slot's `t` seat from the namespace its registration declares,
		* so this module also owns the `LocaleNamespaceMap` merge that makes the key
		* union below the compile-time contract of every `t(...)` call site.
		*/
		/** Simplified Chinese dictionary (the key-set source of truth). */
		const zh = {
			"settings.title": "任务完成提醒",
			"settings.description": "任务、后台作业完成或等待人工审核时弹出提醒。",
			"settings.group.events": "触发事件",
			"settings.group.inbox": "通知收件箱与离席简报",
			"settings.group.rules": "条件过滤与路由规则",
			"settings.group.watchdog": "运行异常看门狗（只告警不强停）",
			"settings.group.escalation": "超时升级与外部 Webhook（仅宿主存储）",
			"settings.group.channels": "提醒通道与专注策略",
			"settings.group.appearance": "弹窗样式与文案模板",
			"settings.group.quiet": "免打扰与静音会话",
			"settings.group.config": "配置备份与重置",
			"settings.enabled": "启用提醒",
			"settings.enabledHint": "关闭后不弹出任何完成提醒。",
			"settings.turn": "对话任务完成提醒",
			"settings.turnHint": "助手一轮任务（思考或工具调用结束）完成时提醒。",
			"settings.job": "后台任务完成提醒",
			"settings.jobHint": "后台命令或子代理作业结束时提醒。",
			"settings.allSessions": "监听全部会话的后台任务",
			"settings.allSessionsHint": "默认只监听本页面打开后活跃过的会话；开启后为会话列表中每个会话各开一条后台任务流，提醒更全但连接更多。",
			"settings.review": "需要审核时提醒",
			"settings.reviewHint": "任务运行中等待你审批 / 评审计划 / 回答提问时提醒。",
			"settings.failure": "失败时提醒",
			"settings.failureHint": "对话任务报错或后台任务失败 / 被终止时提醒。",
			"settings.anomaly": "过程异常预警",
			"settings.anomalyHint": "在长任务卡死、工具连续报错空转、频繁压缩或等待审核超时时提前预警。",
			"settings.ignoreSubagents": "忽略子代理会话提醒",
			"settings.ignoreSubagentsHint": "子代理生命周期通常已由父会话后台作业反映，开启后避免重复打扰。",
			"settings.minDuration": "最短耗时门槛（秒）",
			"settings.minDurationHint": "对话耗时低于该秒数时静默跳过（0 表示不限）；失败、审核和命中上方加急规则的事件不受此限制。",
			"settings.coalesceWindow": "防风暴聚合窗口（秒）",
			"settings.coalesceWindowHint": "密集任务在指定秒数内合并为一条汇总提醒（0 表示立即发送；加急事件始终直达）。",
			"settings.rulesTitle": "智能路由规则",
			"settings.rulesHint": "自上而下按第一条命中的启用规则执行，支持按工作区路径、关键词与耗时分级路由。",
			"settings.rulesEmpty": "暂未配置路由规则，可使用下方预设快速添加或新增自定义规则。",
			"settings.ruleAdd": "+ 新增规则",
			"settings.rulePresetUrgentFailure": "+ 失败/审核加急",
			"settings.rulePresetErrorKeywords": "+ 异常关键词加急",
			"settings.rulePresetQuietSandbox": "+ 沙箱目录静默",
			"settings.ruleNamePlaceholder": "规则名称（如 生产仓库加急）",
			"settings.ruleKinds": "事件类型（全不选=全部）",
			"settings.ruleKindTurn": "完成",
			"settings.ruleKindJob": "后台",
			"settings.ruleKindReview": "审核",
			"settings.ruleKindFailure": "失败",
			"settings.ruleKindAnomaly": "异常",
			"settings.ruleCwdPlaceholder": "工作区路径过滤（支持 * 通配符，逗号分隔）",
			"settings.ruleKeywordPlaceholder": "关键词过滤（标题/报错，逗号分隔）",
			"settings.ruleMinSec": "最低秒数",
			"settings.ruleAction": "路由动作",
			"settings.ruleActionSilent": "静默拦截",
			"settings.ruleActionToastOnly": "仅页内弹窗",
			"settings.ruleActionStandard": "标准提醒",
			"settings.ruleActionUrgent": "加急强提醒（穿透免打扰/专注）",
			"settings.ruleMoveUp": "上移",
			"settings.ruleMoveDown": "下移",
			"settings.ruleDelete": "删除",
			"settings.inboxUnread": "未读",
			"settings.inboxSessions": "涉及会话",
			"settings.inboxUrgent": "加急",
			"settings.inboxEmpty": "暂无通知记录，后续经规则过滤后的重要提醒都会集中留存在这里。",
			"settings.inboxAllRead": "全部通知均已处理。",
			"settings.inboxMarkAllRead": "全部已读",
			"settings.inboxClear": "清空记录",
			"settings.inboxFilterAll": "全部",
			"settings.inboxFilterUnread": "未读",
			"settings.inboxFilterFailure": "失败",
			"settings.inboxFilterAnomaly": "异常",
			"settings.inboxFilterReview": "待审核",
			"settings.inboxMarkRead": "标为已读",
			"settings.digestAwayTitle": "离席期间任务简报",
			"settings.stallMinutes": "流式静默卡死阈值（分钟）",
			"settings.stallMinutesHint": "任务运行中超过该分钟数未产生任何进度时发出预警（0 表示关闭）。",
			"settings.toolErrorStreak": "连续工具报错阈值（次）",
			"settings.toolErrorStreakHint": "同一轮任务连续工具调用报错达到此次数时发出空转预警（0 表示关闭）。",
			"settings.compactionBurst": "频繁上下文压缩阈值（次）",
			"settings.compactionBurstHint": "单轮内上下文压缩触发达到此次数时发出提示（0 表示关闭）。",
			"settings.pendingStaleMinutes": "审核/提问等待超时（分钟）",
			"settings.pendingStaleMinutesHint": "等待人工审批或提问超过该分钟数仍未处理时再次提醒（0 表示关闭）。",
			"settings.escalationEnabled": "启用未读重要提醒升级",
			"settings.escalationEnabledHint": "当重要或失败事件长时间未读确认时，自动触发重复本地系统提醒或安全推送到外部 Webhook；一旦已读即自动取消升级。",
			"settings.escalationDelayMinutes": "首次升级延迟（分钟）",
			"settings.escalationDelayMinutesHint": "重要事件保持未读超过该分钟数后触发首次升级（1–60 分钟）。",
			"settings.escalationRepeatMinutes": "后续重复间隔（分钟）",
			"settings.escalationRepeatMinutesHint": "首次升级后每隔多少分钟再次升级提醒（0 表示仅升级一次，最大 120 分钟）。",
			"settings.escalationMaxAttempts": "最大升级次数",
			"settings.escalationMaxAttemptsHint": "单条未读通知最多连续升级提醒的次数（1–3 次）。",
			"settings.escalationScope": "触发升级范围",
			"settings.escalationScopeHint": "决定哪些优先级的未读事件参与无人值守升级。",
			"settings.escalationScopeUrgentOnly": "仅加急（Critical）",
			"settings.escalationScopeImportant": "重要（失败 / 异常 / 审核 / 高优）",
			"settings.escalationScopeAll": "全部未读事件",
			"settings.escalationRepeatLocalOs": "升级时重复发送本机系统通知",
			"settings.escalationRepeatLocalOsHint": "开启后，每次升级除推送 Webhook 外，也会在本机重发一次带次数前缀的系统通知。",
			"settings.webhookTitle": "安全外部 Webhook（仅存宿主磁盘）",
			"settings.webhookHint": "Webhook 地址与 HMAC 签名密钥仅保存在宿主持久化目录中，绝不写入浏览器存储或导出 JSON，仅允许 HTTPS 或本机回环地址。",
			"settings.webhookStatusConfigured": "宿主已配置",
			"settings.webhookStatusEmpty": "未配置",
			"settings.webhookSecretPresent": "已配置 HMAC 密钥",
			"settings.webhookFormat": "Payload 模板格式",
			"settings.webhookFormatGeneric": "通用 JSON（含 HMAC 头）",
			"settings.webhookFormatBark": "Bark 推送",
			"settings.webhookFormatFeishu": "飞书机器人（Feishu）",
			"settings.webhookFormatDingtalk": "钉钉机器人（DingTalk）",
			"settings.webhookFormatWecom": "企业微信（WeCom）",
			"settings.webhookFormatSlack": "Slack Webhook",
			"settings.webhookUrlLabel": "Webhook URL（留空保留宿主已保存地址）",
			"settings.webhookSecretLabel": "HMAC-SHA256 签名密钥（可选，仅写宿主）",
			"settings.webhookSecretPlaceholder": "输入新密钥覆盖，留空保留现有密钥",
			"settings.webhookSave": "保存到宿主",
			"settings.webhookTest": "发送 Webhook 测试",
			"settings.webhookClear": "清除宿主配置",
			"settings.webhookSaved": "Webhook 配置已安全保存至宿主",
			"settings.webhookCleared": "已清除宿主中的 Webhook 配置",
			"settings.webhookTested": "测试 Payload 已成功送达",
			"settings.browser": "操作系统通知",
			"settings.browserHint": "任务完成时发送桌面系统通知（优先使用宿主原生通知并自动去重）。",
			"settings.osChannel": "系统通知通道",
			"settings.osChannelHint": "自动模式在本机访问时由宿主发系统通知，远程访问或宿主不可用时回退浏览器通知。",
			"settings.osChannelAuto": "自动去重",
			"settings.osChannelHost": "仅宿主原生",
			"settings.osChannelBrowser": "仅浏览器",
			"settings.hostConnected": "宿主通知已就绪",
			"settings.hostUnavailable": "仅浏览器通道",
			"settings.titleBadge": "窗口标题未读计数",
			"settings.titleBadgeHint": "后台会话完成或等待审核时，在窗口标题前显示 (N) 未读标记。",
			"settings.focusPolicy": "打扰时机",
			"settings.focusPolicyHint": "控制当前窗口聚焦或正在查看目标会话时是否抑制提醒。",
			"settings.focusAlways": "始终提醒",
			"settings.focusBackgroundSession": "仅后台会话或失焦时",
			"settings.focusUnfocused": "仅窗口失焦时",
			"settings.soundMode": "提示音",
			"settings.soundModeHint": "选择完成提醒的提示音样式。",
			"settings.soundOff": "无",
			"settings.soundSingle": "单音",
			"settings.soundDouble": "双音",
			"settings.soundChime": "三音和弦",
			"settings.soundCustom": "自定义音频",
			"settings.soundUrl": "音频 URL",
			"settings.soundUrlHint": "提示音为\"自定义音频\"时播放的地址；留空或加载失败时回退为双音。",
			"settings.soundUrlUnsafe": "当前 URL 协议不受支持或格式不安全，播放时将回退为内置双音。",
			"settings.volume": "音量",
			"settings.toastPosition": "弹窗位置",
			"settings.toastPositionHint": "页面内提醒弹窗停靠的屏幕角落。",
			"settings.toastBottomRight": "右下",
			"settings.toastBottomLeft": "左下",
			"settings.toastTopRight": "右上",
			"settings.toastTopLeft": "左上",
			"settings.toastSeconds": "停留时长（秒）",
			"settings.toastSecondsHint": "弹窗显示 3–15 秒后自动消失，鼠标悬停时暂停计时。",
			"settings.templateTitle": "自定义标题模板",
			"settings.templateBody": "自定义正文模板",
			"settings.templateHint": "留空使用内置文案。支持占位符：{title}（任务标题）、{session}（会话 ID）、{kind}（事件类型）、{cwd}（工作区目录名）、{duration}（耗时）。",
			"settings.placeholderInsert": "点击插入占位符：",
			"settings.toastPreview": "实时弹窗预览",
			"settings.previewSampleTitle": "重构登录模块并补充测试",
			"settings.quietEnabled": "免打扰时段",
			"settings.quietEnabledHint": "该时间段内不触发任何提醒；支持跨零点的时段（如 22:00 到 08:00）。",
			"settings.quietFrom": "开始",
			"settings.quietTo": "结束",
			"settings.recentSessions": "快速静音会话",
			"settings.recentSessionsHint": "点击以下会话即可切换静音状态（自动同步到下方列表）。",
			"settings.sessionMuted": "已静音",
			"settings.sessionActive": "正常",
			"settings.mutedSessions": "静音的会话",
			"settings.mutedSessionsHint": "每行一个会话 ID；这些会话不触发任何提醒。",
			"settings.statusActive": "监听中",
			"settings.statusPaused": "已暂停",
			"settings.statusQuietNow": "免打扰中",
			"settings.permGranted": "系统通知已授权",
			"settings.permDefault": "系统通知待授权",
			"settings.permDenied": "系统通知被拒绝",
			"settings.permUnsupported": "不支持系统通知",
			"settings.permRequest": "点击授权",
			"settings.testNotify": "发送测试提醒",
			"settings.previewSound": "试听提示音",
			"settings.configHint": "导出或导入 JSON 配置文件，或一键恢复所有默认设置。",
			"settings.export": "导出配置",
			"settings.import": "导入配置",
			"settings.reset": "恢复默认",
			"settings.statusExported": "已导出配置文件",
			"settings.statusImported": "已导入并应用配置",
			"settings.statusReset": "已恢复默认设置",
			"settings.statusImportError": "导入失败",
			"settings.errEmptyFile": "配置文件内容为空",
			"settings.errTooLarge": "配置文件过大（最大支持 128 KB）",
			"settings.errInvalidJson": "JSON 格式无效",
			"settings.errInvalidData": "配置数据格式无效",
			"settings.errInvalidFormat": "不是有效的 dsh-task-notify 配置文件",
			"settings.errUnsupportedVersion": "不支持的配置文件版本",
			"settings.errMissingSettings": "配置文件缺少 settings 对象",
			"event.turn": "任务已完成",
			"event.jobCompleted": "后台任务已完成",
			"event.jobFailed": "后台任务失败",
			"event.jobKilled": "后台任务被终止",
			"event.review": "需要你的审核",
			"event.failure": "任务失败",
			"event.anomaly": "运行异常预警",
			"anomaly.stall": "长时间无响应",
			"anomaly.toolLoop": "工具连续报错",
			"anomaly.compactionLoop": "上下文频繁压缩",
			"anomaly.pendingStale": "等待审核超时",
			"review.approval": "操作审批",
			"review.planReview": "计划评审",
			"review.question": "提问",
			"toast.close": "关闭提醒"
		};
		/** English dictionary, checked complete against the zh key set. */
		const en = {
			"settings.title": "Task completion reminder",
			"settings.description": "Pop up a reminder when a task or background job settles, or waits for review.",
			"settings.group.events": "Events",
			"settings.group.inbox": "Notification inbox & catch-up digest",
			"settings.group.rules": "Filtering & routing rules",
			"settings.group.watchdog": "Runtime anomaly watchdog (alert-only)",
			"settings.group.escalation": "Escalation & outbound webhook (host-only)",
			"settings.group.channels": "Channels & focus",
			"settings.group.appearance": "Toast & templates",
			"settings.group.quiet": "Quiet hours & muted sessions",
			"settings.group.config": "Config backup & reset",
			"settings.enabled": "Enable reminders",
			"settings.enabledHint": "When off, no completion reminder is shown.",
			"settings.turn": "Turn completion reminder",
			"settings.turnHint": "Remind when an agent turn (thinking or tool use) finishes.",
			"settings.job": "Background job reminder",
			"settings.jobHint": "Remind when a background command or subagent job settles.",
			"settings.allSessions": "Watch background jobs in every session",
			"settings.allSessionsHint": "By default only sessions active since this page opened are watched; enabling this opens one job stream per session in the list — broader coverage, more connections.",
			"settings.review": "Review-needed reminder",
			"settings.reviewHint": "Remind when a running task waits for approval, plan review, or a question answer.",
			"settings.failure": "Failure reminder",
			"settings.failureHint": "Remind when an agent turn errors or a background job fails or is killed.",
			"settings.anomaly": "Runtime anomaly alerts",
			"settings.anomalyHint": "Warn early on task stalls, consecutive tool error loops, frequent compactions, or stale approvals.",
			"settings.ignoreSubagents": "Ignore child subagent sessions",
			"settings.ignoreSubagentsHint": "Subagent lifecycles are usually reflected by parent background jobs; skip duplicate child alerts.",
			"settings.minDuration": "Minimum turn duration (sec)",
			"settings.minDurationHint": "Suppress quick turns shorter than this threshold (0 disables); failures, reviews, and matched rules bypass this filter.",
			"settings.coalesceWindow": "Burst coalescing window (sec)",
			"settings.coalesceWindowHint": "Batch dense completions inside this window into one summary alert (0 delivers immediately; urgent alerts always bypass).",
			"settings.rulesTitle": "Smart routing rules",
			"settings.rulesHint": "Evaluated top-to-bottom (first enabled match wins) across workspace path, keywords, and duration.",
			"settings.rulesEmpty": "No routing rules configured yet. Start from a preset below or add a custom rule.",
			"settings.ruleAdd": "+ Add rule",
			"settings.rulePresetUrgentFailure": "+ Urgent Failures",
			"settings.rulePresetErrorKeywords": "+ Error Keywords",
			"settings.rulePresetQuietSandbox": "+ Quiet Sandbox",
			"settings.ruleNamePlaceholder": "Rule name (e.g. Prod Repo Urgent)",
			"settings.ruleKinds": "Event kinds (none = all)",
			"settings.ruleKindTurn": "Turn",
			"settings.ruleKindJob": "Job",
			"settings.ruleKindReview": "Review",
			"settings.ruleKindFailure": "Failure",
			"settings.ruleKindAnomaly": "Anomaly",
			"settings.ruleCwdPlaceholder": "Workspace cwd pattern (* wildcard, comma-separated)",
			"settings.ruleKeywordPlaceholder": "Keyword pattern (title/error, comma-separated)",
			"settings.ruleMinSec": "Min sec",
			"settings.ruleAction": "Action",
			"settings.ruleActionSilent": "Silent",
			"settings.ruleActionToastOnly": "Toast only",
			"settings.ruleActionStandard": "Standard",
			"settings.ruleActionUrgent": "Urgent (bypass quiet & focus)",
			"settings.ruleMoveUp": "Move up",
			"settings.ruleMoveDown": "Move down",
			"settings.ruleDelete": "Delete",
			"settings.inboxUnread": "unread",
			"settings.inboxSessions": "sessions",
			"settings.inboxUrgent": "urgent",
			"settings.inboxEmpty": "No notifications captured yet. Filtered alerts will appear here for quick catch-up.",
			"settings.inboxAllRead": "All caught up.",
			"settings.inboxMarkAllRead": "Mark all read",
			"settings.inboxClear": "Clear",
			"settings.inboxFilterAll": "All",
			"settings.inboxFilterUnread": "Unread",
			"settings.inboxFilterFailure": "Failures",
			"settings.inboxFilterAnomaly": "Anomalies",
			"settings.inboxFilterReview": "Reviews",
			"settings.inboxMarkRead": "Mark read",
			"settings.digestAwayTitle": "Catch-up digest while away",
			"settings.stallMinutes": "Stall silence threshold (minutes)",
			"settings.stallMinutesHint": "Alert when a running task produces no progress for this many minutes (0 disables).",
			"settings.toolErrorStreak": "Consecutive tool error threshold",
			"settings.toolErrorStreakHint": "Alert when sequential tool invocations error this many times in a row (0 disables).",
			"settings.compactionBurst": "Context compaction burst threshold",
			"settings.compactionBurstHint": "Alert when context compaction runs this many times in one turn (0 disables).",
			"settings.pendingStaleMinutes": "Stale pending wait threshold (minutes)",
			"settings.pendingStaleMinutesHint": "Remind again if an approval or question waits unanswered this long (0 disables).",
			"settings.escalationEnabled": "Enable unattended alert escalation",
			"settings.escalationEnabledHint": "Repeat local OS alerts or push signed notifications when unread alerts stay unattended; auto-cancels once marked read.",
			"settings.escalationDelayMinutes": "Initial escalation delay (minutes)",
			"settings.escalationDelayMinutesHint": "Minutes an eligible unread alert waits before the first escalation triggers (1–60).",
			"settings.escalationRepeatMinutes": "Repeat interval (minutes)",
			"settings.escalationRepeatMinutesHint": "Minutes between follow-up escalations after the first tier (0 triggers once; max 120).",
			"settings.escalationMaxAttempts": "Maximum escalation attempts",
			"settings.escalationMaxAttemptsHint": "Cap total escalation alerts per unread notification (1–3 attempts).",
			"settings.escalationScope": "Escalation scope",
			"settings.escalationScopeHint": "Choose which unread alerts qualify for unattended escalation.",
			"settings.escalationScopeUrgentOnly": "Critical only",
			"settings.escalationScopeImportant": "Important (failures / anomalies / reviews / high)",
			"settings.escalationScopeAll": "All unread events",
			"settings.escalationRepeatLocalOs": "Repeat host OS notification on escalation",
			"settings.escalationRepeatLocalOsHint": "Also re-send a host OS popup prefixed with [attempt/max] on each escalation tier.",
			"settings.webhookTitle": "Host-only outbound webhook",
			"settings.webhookHint": "URL and HMAC secret live strictly in host storage (never in localStorage or exported JSON). Requires HTTPS or loopback HTTP.",
			"settings.webhookStatusConfigured": "Configured on host",
			"settings.webhookStatusEmpty": "Not configured",
			"settings.webhookSecretPresent": "HMAC secret set",
			"settings.webhookFormat": "Payload format",
			"settings.webhookFormatGeneric": "Generic JSON (with HMAC)",
			"settings.webhookFormatBark": "Bark",
			"settings.webhookFormatFeishu": "Feishu bot",
			"settings.webhookFormatDingtalk": "DingTalk bot",
			"settings.webhookFormatWecom": "WeCom bot",
			"settings.webhookFormatSlack": "Slack Webhook",
			"settings.webhookUrlLabel": "Webhook URL (leave blank to keep saved URL)",
			"settings.webhookSecretLabel": "HMAC-SHA256 secret (optional, host-only)",
			"settings.webhookSecretPlaceholder": "Enter secret to set/rotate; blank keeps existing",
			"settings.webhookSave": "Save to host",
			"settings.webhookTest": "Test webhook",
			"settings.webhookClear": "Clear webhook",
			"settings.webhookSaved": "Webhook config saved to host storage",
			"settings.webhookCleared": "Cleared host webhook configuration",
			"settings.webhookTested": "Test webhook payload delivered",
			"settings.browser": "OS notifications",
			"settings.browserHint": "Send desktop OS notifications when tasks settle (deduplicated with host).",
			"settings.osChannel": "OS notification channel",
			"settings.osChannelHint": "Auto uses host native alerts on loopback and falls back to browser alerts remotely.",
			"settings.osChannelAuto": "Auto (dedup)",
			"settings.osChannelHost": "Host native",
			"settings.osChannelBrowser": "Browser only",
			"settings.hostConnected": "Host native ready",
			"settings.hostUnavailable": "Browser-only",
			"settings.titleBadge": "Window title unread badge",
			"settings.titleBadgeHint": "Prefix the window title with (N) when background sessions finish or await review.",
			"settings.focusPolicy": "When to remind",
			"settings.focusPolicyHint": "Control whether active window focus or viewing the target session suppresses alerts.",
			"settings.focusAlways": "Always",
			"settings.focusBackgroundSession": "Background or unfocused",
			"settings.focusUnfocused": "Unfocused window only",
			"settings.soundMode": "Sound",
			"settings.soundModeHint": "Choose the sound a completion reminder plays.",
			"settings.soundOff": "None",
			"settings.soundSingle": "Single tone",
			"settings.soundDouble": "Two-tone",
			"settings.soundChime": "Chime triad",
			"settings.soundCustom": "Custom audio",
			"settings.soundUrl": "Audio URL",
			"settings.soundUrlHint": "Played when the sound mode is \"custom audio\"; an empty or unloadable URL falls back to the two-tone.",
			"settings.soundUrlUnsafe": "Unsupported or unsafe URL protocol; playback will fall back to the built-in two-tone.",
			"settings.volume": "Volume",
			"settings.toastPosition": "Toast position",
			"settings.toastPositionHint": "Which screen corner in-page reminder toasts dock to.",
			"settings.toastBottomRight": "Bottom right",
			"settings.toastBottomLeft": "Bottom left",
			"settings.toastTopRight": "Top right",
			"settings.toastTopLeft": "Top left",
			"settings.toastSeconds": "Duration (seconds)",
			"settings.toastSecondsHint": "Toasts auto-dismiss after 3–15 seconds and pause on hover.",
			"settings.templateTitle": "Custom title template",
			"settings.templateBody": "Custom body template",
			"settings.templateHint": "Leave empty for the built-in copy. Placeholders: {title} (task title), {session} (session ID), {kind} (event type), {cwd} (workspace folder), {duration} (elapsed duration).",
			"settings.placeholderInsert": "Click to insert:",
			"settings.toastPreview": "Live toast preview",
			"settings.previewSampleTitle": "Refactor auth module and add tests",
			"settings.quietEnabled": "Quiet hours",
			"settings.quietEnabledHint": "No reminders fire inside this time window; windows may cross midnight (e.g. 22:00 to 08:00).",
			"settings.quietFrom": "Start",
			"settings.quietTo": "End",
			"settings.recentSessions": "Quick-mute sessions",
			"settings.recentSessionsHint": "Click a session below to toggle mute (syncs with the list below).",
			"settings.sessionMuted": "Muted",
			"settings.sessionActive": "Active",
			"settings.mutedSessions": "Muted sessions",
			"settings.mutedSessionsHint": "One session ID per line; these sessions never trigger a reminder.",
			"settings.statusActive": "Active",
			"settings.statusPaused": "Paused",
			"settings.statusQuietNow": "Quiet now",
			"settings.permGranted": "OS permission granted",
			"settings.permDefault": "Permission needed",
			"settings.permDenied": "OS permission denied",
			"settings.permUnsupported": "OS notification unsupported",
			"settings.permRequest": "Allow",
			"settings.testNotify": "Test reminder",
			"settings.previewSound": "Preview sound",
			"settings.configHint": "Export or import a JSON settings file, or restore all defaults.",
			"settings.export": "Export",
			"settings.import": "Import",
			"settings.reset": "Reset defaults",
			"settings.statusExported": "Settings exported",
			"settings.statusImported": "Settings imported and applied",
			"settings.statusReset": "Restored default settings",
			"settings.statusImportError": "Import failed",
			"settings.errEmptyFile": "Settings file is empty",
			"settings.errTooLarge": "Settings file is too large (max 128 KB)",
			"settings.errInvalidJson": "Invalid JSON in settings file",
			"settings.errInvalidData": "Invalid settings data format",
			"settings.errInvalidFormat": "Not a valid dsh-task-notify settings file",
			"settings.errUnsupportedVersion": "Unsupported settings file version",
			"settings.errMissingSettings": "Settings file is missing a valid settings object",
			"event.turn": "Turn finished",
			"event.jobCompleted": "Background job finished",
			"event.jobFailed": "Background job failed",
			"event.jobKilled": "Background job was killed",
			"event.review": "Your review is needed",
			"event.failure": "Task failed",
			"event.anomaly": "Runtime anomaly alert",
			"anomaly.stall": "Task stalled",
			"anomaly.toolLoop": "Repeated tool errors",
			"anomaly.compactionLoop": "Frequent compaction",
			"anomaly.pendingStale": "Review wait timeout",
			"review.approval": "Approval",
			"review.planReview": "Plan review",
			"review.question": "Question",
			"toast.close": "Dismiss notification"
		};
		/** Dictionary namespace owned by this plugin. */
		const NS = "task-notify";
		//#endregion
		//#region \0dsh-css:C:\Users\22717\Desktop\Harness\dsh-task-notify\src\client\TaskNotifySettingsCard.module.css.mjs
		const css = "._62iFqW_page{min-width:0;max-width:680px;color:var(--dsw-alias-label-primary,#e6edf3);flex-direction:column;gap:14px;display:flex}._62iFqW_header{flex-wrap:wrap;justify-content:space-between;align-items:flex-start;gap:12px;display:flex}._62iFqW_headerText{flex-direction:column;flex:260px;gap:4px;min-width:0;display:flex}._62iFqW_title{color:var(--dsw-alias-label-primary,#e6edf3);font-size:15px;font-weight:600;line-height:1.35}._62iFqW_desc{color:var(--dsw-alias-label-secondary,#8b949e);font-size:12px;line-height:1.45}._62iFqW_headerActions{flex-wrap:wrap;align-items:center;gap:8px;display:flex}._62iFqW_pill{border:1px solid var(--dsw-alias-border-l2,#30363d);background:var(--dsw-alias-bg-module-platform,var(--dsw-alias-bg-overlay,#161b22));height:26px;color:var(--dsw-alias-label-secondary,#8b949e);white-space:nowrap;border-radius:9999px;align-items:center;gap:6px;padding:0 10px;font-size:11.5px;font-weight:500;line-height:1;display:inline-flex}._62iFqW_pill[data-tone=ok]{color:#34d399;background:#10b9811f;border-color:#10b9815c}._62iFqW_pill[data-tone=warn]{color:#fbbf24;background:#f59e0b1f;border-color:#f59e0b5c}._62iFqW_pill[data-tone=error]{color:#f87171;background:#ef44441f;border-color:#ef44445c}._62iFqW_pillDot{background:currentColor;border-radius:9999px;flex:none;width:6px;height:6px}._62iFqW_pillAction{color:inherit;font:inherit;text-underline-offset:2px;cursor:pointer;background:0 0;border:0;padding:0 2px;font-weight:600;text-decoration:underline}._62iFqW_card{border:1px solid var(--dsw-alias-border-l2,#30363d);background:var(--dsw-alias-bg-module-platform,var(--dsw-alias-bg-overlay,#161b22));border-radius:12px;transition:opacity .14s;overflow:hidden}._62iFqW_card[data-disabled=true]{opacity:.56}._62iFqW_cardHead{border-bottom:.5px solid var(--dsw-alias-border-l2,#30363d);justify-content:space-between;align-items:center;gap:10px;padding:11px 16px 8px;display:flex}._62iFqW_cardTitle{color:var(--dsw-alias-label-primary,#e6edf3);margin:0;font-size:13px;font-weight:600;line-height:1.35}._62iFqW_cardBody{flex-direction:column;display:flex}._62iFqW_row{border-bottom:.5px solid var(--dsw-alias-border-l2,#30363d);justify-content:space-between;align-items:center;gap:14px;min-width:0;padding:11px 16px;display:flex}._62iFqW_row:last-child{border-bottom:0}._62iFqW_toggleRow{cursor:pointer}._62iFqW_subRow{padding-left:28px}._62iFqW_rowText{flex-direction:column;flex:1;gap:2px;min-width:0;display:flex}._62iFqW_label{color:var(--dsw-alias-label-primary,#e6edf3);font-size:13px;font-weight:500;line-height:1.4}._62iFqW_hint{color:var(--dsw-alias-label-secondary,#8b949e);font-size:12px;line-height:1.45}._62iFqW_warnHint{color:#fbbf24;font-size:11.5px;line-height:1.4}._62iFqW_switch{-webkit-appearance:none;appearance:none;border:1px solid var(--dsw-alias-border-l2,#30363d);background:var(--dsw-alias-bg-overlay,#21262d);cursor:pointer;border-radius:9999px;flex:none;width:36px;height:20px;margin:0;transition:background-color .14s,border-color .14s;position:relative}._62iFqW_switch:after{content:\"\";background:var(--dsw-alias-label-primary,#e6edf3);border-radius:9999px;width:14px;height:14px;transition:transform .14s;position:absolute;top:2px;left:2px}._62iFqW_switch:checked{background:#10b981;border-color:#10b981}._62iFqW_switch:checked:after{background:#fff;transform:translate(16px)}._62iFqW_switch:focus-visible{outline-offset:2px;outline:2px solid #3b82f6}._62iFqW_fieldBlock{border-bottom:.5px solid var(--dsw-alias-border-l2,#30363d);flex-direction:column;gap:8px;min-width:0;padding:11px 16px;display:flex}._62iFqW_fieldBlock:last-child{border-bottom:0}._62iFqW_fieldTop{flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;display:flex}._62iFqW_controlsInline{flex-wrap:wrap;align-items:center;gap:8px;display:flex}._62iFqW_input,._62iFqW_select,._62iFqW_textarea,._62iFqW_timeInput{box-sizing:border-box;font:inherit;color:var(--dsw-alias-label-primary,#e6edf3);background:var(--dsw-alias-bg-overlay,#0d1117);border:1px solid var(--dsw-alias-border-l2,#30363d);border-radius:var(--dsw-radius-md,8px);font-size:13px;transition:border-color .12s,background-color .12s}._62iFqW_input,._62iFqW_select,._62iFqW_timeInput{height:32px;padding:0 10px}._62iFqW_select{cursor:pointer;min-width:150px}._62iFqW_input{width:100%;max-width:340px}._62iFqW_numberInput{font-variant-numeric:tabular-nums;width:96px}._62iFqW_textarea{resize:vertical;width:100%;padding:8px 10px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;line-height:1.45}._62iFqW_input:focus-visible,._62iFqW_select:focus-visible,._62iFqW_textarea:focus-visible,._62iFqW_timeInput:focus-visible{outline-offset:-1px;outline:2px solid #3b82f6}._62iFqW_range{accent-color:#10b981;cursor:pointer;width:180px}._62iFqW_segmented{border:1px solid var(--dsw-alias-border-l2,#30363d);background:var(--dsw-alias-bg-overlay,#0d1117);border-radius:9999px;flex-wrap:wrap;align-items:center;gap:2px;padding:2px;display:inline-flex}._62iFqW_segBtn{height:26px;color:var(--dsw-alias-label-secondary,#8b949e);font:inherit;cursor:pointer;white-space:nowrap;background:0 0;border:0;border-radius:9999px;padding:0 11px;font-size:12px;line-height:1;transition:background-color .12s,color .12s}._62iFqW_segBtn:hover:not([aria-pressed=true]){background:var(--dsw-alias-interactive-bg-hover,#ffffff0f);color:var(--dsw-alias-label-primary,#e6edf3)}._62iFqW_segBtn[aria-pressed=true]{background:var(--dsw-alias-bg-module-platform,#21262d);color:var(--dsw-alias-label-primary,#e6edf3);font-weight:600}._62iFqW_segBtn:focus-visible{outline-offset:-1px;outline:2px solid #3b82f6}._62iFqW_btn{border-radius:var(--dsw-radius-md,8px);border:1px solid var(--dsw-alias-border-l2,#30363d);background:var(--dsw-alias-bg-overlay,#161b22);height:30px;color:var(--dsw-alias-label-primary,#e6edf3);font:inherit;cursor:pointer;white-space:nowrap;justify-content:center;align-items:center;gap:6px;padding:0 12px;font-size:12.5px;font-weight:500;line-height:1;transition:background-color .12s,border-color .12s;display:inline-flex}._62iFqW_btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,#ffffff14)}._62iFqW_btn:disabled{opacity:.45;cursor:not-allowed}._62iFqW_btn:focus-visible{outline-offset:-1px;outline:2px solid #3b82f6}._62iFqW_btnPrimary{color:#34d399;background:#10b98129;border-color:#10b98173}._62iFqW_btnPrimary:hover:not(:disabled){background:#10b9813d}._62iFqW_chips{flex-wrap:wrap;align-items:center;gap:6px;display:flex}._62iFqW_chipBtn{border:1px solid var(--dsw-alias-border-l2,#30363d);background:var(--dsw-alias-bg-overlay,#0d1117);max-width:240px;height:24px;color:var(--dsw-alias-label-secondary,#8b949e);font:inherit;cursor:pointer;border-radius:9999px;align-items:center;gap:6px;padding:0 9px;font-size:11.5px;transition:background-color .12s,border-color .12s,color .12s;display:inline-flex}._62iFqW_chipBtn:hover{background:var(--dsw-alias-interactive-bg-hover,#ffffff14);color:var(--dsw-alias-label-primary,#e6edf3)}._62iFqW_chipBtn[data-muted=true]{color:#fbbf24;background:#f59e0b24;border-color:#f59e0b73}._62iFqW_chipLabel{text-overflow:ellipsis;white-space:nowrap;overflow:hidden}._62iFqW_previewBox{border:1px solid var(--dsw-alias-border-l2,#30363d);background:var(--dsw-alias-bg-overlay,#0d1117);border-left:3px solid #10b981;border-radius:10px;align-items:flex-start;gap:10px;padding:10px 12px;display:flex}._62iFqW_previewTitle{color:var(--dsw-alias-label-primary,#e6edf3);font-size:13px;font-weight:600}._62iFqW_previewBody{color:var(--dsw-alias-label-secondary,#8b949e);overflow-wrap:anywhere;font-size:12px}._62iFqW_inlineFields{flex-wrap:wrap;gap:12px;display:flex}._62iFqW_inlineField{flex-direction:column;gap:3px;display:flex}._62iFqW_statusText{color:var(--dsw-alias-label-secondary,#8b949e);font-size:12px;line-height:1.45}._62iFqW_statusText[data-tone=error]{color:#f87171}._62iFqW_statusText[data-tone=ok]{color:#34d399}._62iFqW_mono{font-variant-numeric:tabular-nums}._62iFqW_ruleList{flex-direction:column;gap:10px;display:flex}._62iFqW_ruleItem{border:1px solid var(--dsw-alias-border-l2,#30363d);background:var(--dsw-alias-bg-overlay,#0d1117);border-radius:10px;flex-direction:column;gap:8px;padding:10px 12px;display:flex}._62iFqW_ruleHead{flex-wrap:wrap;align-items:center;gap:8px;display:flex}._62iFqW_ruleName{flex:160px;min-width:120px}._62iFqW_ruleGrid{grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:8px;display:grid}._62iFqW_ruleActions{align-items:center;gap:4px;display:flex}._62iFqW_ruleKindChip[aria-pressed=true]{border-color:var(--dsw-alias-interactive-border,#3b82f68c);background:var(--dsw-alias-interactive-bg,#3b82f624);color:var(--dsw-alias-label-primary,#e6edf3)}._62iFqW_inboxSummary{flex-wrap:wrap;align-items:center;gap:8px;display:flex}._62iFqW_inboxList{flex-direction:column;gap:6px;max-height:280px;display:flex;overflow-y:auto}._62iFqW_inboxItem{border:1px solid var(--dsw-alias-border-l2,#30363d);background:var(--dsw-alias-bg-overlay,#0d1117);border-left:3px solid var(--dsw-alias-border-l2,#30363d);border-radius:8px;justify-content:space-between;align-items:flex-start;gap:10px;padding:8px 10px;display:flex}._62iFqW_inboxItemUnread{background:#3b82f614;border-left-color:#3b82f6}._62iFqW_inboxItem[data-severity=failure]{border-left-color:#ef4444}._62iFqW_inboxItem[data-severity=anomaly],._62iFqW_inboxItem[data-severity=review]{border-left-color:#f59e0b}._62iFqW_inboxItem[data-severity=turn]{border-left-color:#10b981}._62iFqW_inboxMeta{color:var(--dsw-alias-label-secondary,#8b949e);flex-wrap:wrap;align-items:center;gap:8px;font-size:11px;display:flex}@media (prefers-reduced-motion:reduce){._62iFqW_card,._62iFqW_switch,._62iFqW_switch:after,._62iFqW_segBtn,._62iFqW_btn,._62iFqW_chipBtn{transition:none}}";
		const tagId = "@ltao0829/dsh-task-notify/TaskNotifySettingsCard.module.css";
		if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=" + JSON.stringify(tagId) + "]") === null) {
			const tag = document.createElement("style");
			tag.dataset.plugin = "@ltao0829/dsh-task-notify";
			tag.dataset.pluginCss = tagId;
			tag.textContent = css;
			document.head.appendChild(tag);
		}
		var TaskNotifySettingsCard_module_css_default = {
			"btn": "_62iFqW_btn",
			"btnPrimary": "_62iFqW_btnPrimary",
			"card": "_62iFqW_card",
			"cardBody": "_62iFqW_cardBody",
			"cardHead": "_62iFqW_cardHead",
			"cardTitle": "_62iFqW_cardTitle",
			"chipBtn": "_62iFqW_chipBtn",
			"chipLabel": "_62iFqW_chipLabel",
			"chips": "_62iFqW_chips",
			"controlsInline": "_62iFqW_controlsInline",
			"desc": "_62iFqW_desc",
			"fieldBlock": "_62iFqW_fieldBlock",
			"fieldTop": "_62iFqW_fieldTop",
			"header": "_62iFqW_header",
			"headerActions": "_62iFqW_headerActions",
			"headerText": "_62iFqW_headerText",
			"hint": "_62iFqW_hint",
			"inboxItem": "_62iFqW_inboxItem",
			"inboxItemUnread": "_62iFqW_inboxItemUnread",
			"inboxList": "_62iFqW_inboxList",
			"inboxMeta": "_62iFqW_inboxMeta",
			"inboxSummary": "_62iFqW_inboxSummary",
			"inlineField": "_62iFqW_inlineField",
			"inlineFields": "_62iFqW_inlineFields",
			"input": "_62iFqW_input",
			"label": "_62iFqW_label",
			"mono": "_62iFqW_mono",
			"numberInput": "_62iFqW_numberInput",
			"page": "_62iFqW_page",
			"pill": "_62iFqW_pill",
			"pillAction": "_62iFqW_pillAction",
			"pillDot": "_62iFqW_pillDot",
			"previewBody": "_62iFqW_previewBody",
			"previewBox": "_62iFqW_previewBox",
			"previewTitle": "_62iFqW_previewTitle",
			"range": "_62iFqW_range",
			"row": "_62iFqW_row",
			"rowText": "_62iFqW_rowText",
			"ruleActions": "_62iFqW_ruleActions",
			"ruleGrid": "_62iFqW_ruleGrid",
			"ruleHead": "_62iFqW_ruleHead",
			"ruleItem": "_62iFqW_ruleItem",
			"ruleKindChip": "_62iFqW_ruleKindChip",
			"ruleList": "_62iFqW_ruleList",
			"ruleName": "_62iFqW_ruleName",
			"segBtn": "_62iFqW_segBtn",
			"segmented": "_62iFqW_segmented",
			"select": "_62iFqW_select",
			"statusText": "_62iFqW_statusText",
			"subRow": "_62iFqW_subRow",
			"switch": "_62iFqW_switch",
			"textarea": "_62iFqW_textarea",
			"timeInput": "_62iFqW_timeInput",
			"title": "_62iFqW_title",
			"toggleRow": "_62iFqW_toggleRow",
			"warnHint": "_62iFqW_warnHint"
		};
		//#endregion
		//#region src/client/TaskNotifySettingsCard.tsx
		/**
		* The task-notify settings page: Powertools-inspired grouped cards over the
		* localStorage-backed settings store, contributed to the Plugins settings
		* section's `settings.plugins.tab` seat.
		*
		* Uses native controls + CSS Modules styled with DSH 0.2 theme tokens so the
		* client bundle never requires any module outside `build/platform-modules.json`.
		*/
		const EVENT_ROWS = [
			{
				key: "turn",
				label: "settings.turn",
				hint: "settings.turnHint"
			},
			{
				key: "job",
				label: "settings.job",
				hint: "settings.jobHint"
			},
			{
				key: "allSessions",
				label: "settings.allSessions",
				hint: "settings.allSessionsHint",
				sub: true
			},
			{
				key: "review",
				label: "settings.review",
				hint: "settings.reviewHint"
			},
			{
				key: "failure",
				label: "settings.failure",
				hint: "settings.failureHint"
			},
			{
				key: "anomaly",
				label: "settings.anomaly",
				hint: "settings.anomalyHint"
			},
			{
				key: "ignoreSubagents",
				label: "settings.ignoreSubagents",
				hint: "settings.ignoreSubagentsHint"
			}
		];
		const CHANNEL_ROWS = [{
			key: "browser",
			label: "settings.browser",
			hint: "settings.browserHint"
		}, {
			key: "titleBadge",
			label: "settings.titleBadge",
			hint: "settings.titleBadgeHint"
		}];
		const SOUND_OPTIONS = [
			{
				value: "off",
				label: "settings.soundOff"
			},
			{
				value: "single",
				label: "settings.soundSingle"
			},
			{
				value: "double",
				label: "settings.soundDouble"
			},
			{
				value: "chime",
				label: "settings.soundChime"
			},
			{
				value: "custom",
				label: "settings.soundCustom"
			}
		];
		const POSITION_OPTIONS = [
			{
				value: "bottom-right",
				label: "settings.toastBottomRight"
			},
			{
				value: "bottom-left",
				label: "settings.toastBottomLeft"
			},
			{
				value: "top-right",
				label: "settings.toastTopRight"
			},
			{
				value: "top-left",
				label: "settings.toastTopLeft"
			}
		];
		const FOCUS_OPTIONS = [
			{
				value: "always",
				label: "settings.focusAlways"
			},
			{
				value: "background-session",
				label: "settings.focusBackgroundSession"
			},
			{
				value: "unfocused",
				label: "settings.focusUnfocused"
			}
		];
		const OS_CHANNEL_OPTIONS = [
			{
				value: "auto",
				label: "settings.osChannelAuto"
			},
			{
				value: "host",
				label: "settings.osChannelHost"
			},
			{
				value: "browser",
				label: "settings.osChannelBrowser"
			}
		];
		const PLACEHOLDERS = [
			"{title}",
			"{session}",
			"{kind}",
			"{cwd}",
			"{duration}"
		];
		const MAX_VISIBLE_INBOX = 12;
		const INBOX_FILTERS = [
			{
				value: "all",
				label: "settings.inboxFilterAll"
			},
			{
				value: "unread",
				label: "settings.inboxFilterUnread"
			},
			{
				value: "failure",
				label: "settings.inboxFilterFailure"
			},
			{
				value: "anomaly",
				label: "settings.inboxFilterAnomaly"
			},
			{
				value: "review",
				label: "settings.inboxFilterReview"
			}
		];
		const RULE_KIND_OPTIONS = [
			{
				value: "turn",
				label: "settings.ruleKindTurn"
			},
			{
				value: "job",
				label: "settings.ruleKindJob"
			},
			{
				value: "review",
				label: "settings.ruleKindReview"
			},
			{
				value: "failure",
				label: "settings.ruleKindFailure"
			},
			{
				value: "anomaly",
				label: "settings.ruleKindAnomaly"
			}
		];
		const RULE_ACTION_OPTIONS = [
			{
				value: "silent",
				label: "settings.ruleActionSilent"
			},
			{
				value: "toast-only",
				label: "settings.ruleActionToastOnly"
			},
			{
				value: "standard",
				label: "settings.ruleActionStandard"
			},
			{
				value: "urgent",
				label: "settings.ruleActionUrgent"
			}
		];
		const ESCALATION_SCOPE_OPTIONS = [
			{
				value: "urgent-only",
				label: "settings.escalationScopeUrgentOnly"
			},
			{
				value: "important",
				label: "settings.escalationScopeImportant"
			},
			{
				value: "all",
				label: "settings.escalationScopeAll"
			}
		];
		const WEBHOOK_FORMAT_OPTIONS = [
			{
				value: "generic",
				label: "settings.webhookFormatGeneric"
			},
			{
				value: "bark",
				label: "settings.webhookFormatBark"
			},
			{
				value: "feishu",
				label: "settings.webhookFormatFeishu"
			},
			{
				value: "dingtalk",
				label: "settings.webhookFormatDingtalk"
			},
			{
				value: "wecom",
				label: "settings.webhookFormatWecom"
			},
			{
				value: "slack",
				label: "settings.webhookFormatSlack"
			}
		];
		const MIN_SECONDS = 3;
		const MAX_SECONDS = 15;
		const MAX_RECENT_SESSION_CHIPS = 8;
		function clampSeconds(raw) {
			const value = Number(raw);
			if (raw === "" || !Number.isFinite(value)) return 5;
			return Math.min(MAX_SECONDS, Math.max(MIN_SECONDS, Math.round(value)));
		}
		function readPermission() {
			if (typeof Notification === "undefined") return "unsupported";
			return Notification.permission;
		}
		function importErrorKey(code) {
			switch (code) {
				case "empty-file": return "settings.errEmptyFile";
				case "too-large": return "settings.errTooLarge";
				case "invalid-json": return "settings.errInvalidJson";
				case "invalid-data": return "settings.errInvalidData";
				case "invalid-format": return "settings.errInvalidFormat";
				case "unsupported-version": return "settings.errUnsupportedVersion";
				case "missing-settings": return "settings.errMissingSettings";
			}
		}
		function Card(props) {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: TaskNotifySettingsCard_module_css_default.card,
				"data-disabled": props.disabled ? "true" : void 0,
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: TaskNotifySettingsCard_module_css_default.cardHead,
					children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h3", {
						className: TaskNotifySettingsCard_module_css_default.cardTitle,
						children: props.title
					}), props.right ?? null]
				}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
					className: TaskNotifySettingsCard_module_css_default.cardBody,
					children: props.children
				})]
			});
		}
		function SwitchRow(props) {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
				className: `${TaskNotifySettingsCard_module_css_default.row} ${TaskNotifySettingsCard_module_css_default.toggleRow}${props.sub ? ` ${TaskNotifySettingsCard_module_css_default.subRow}` : ""}`,
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
					className: TaskNotifySettingsCard_module_css_default.rowText,
					children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						className: TaskNotifySettingsCard_module_css_default.label,
						children: props.label
					}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						className: TaskNotifySettingsCard_module_css_default.hint,
						children: props.hint
					})]
				}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
					type: "checkbox",
					"data-setting": props.settingKey,
					className: TaskNotifySettingsCard_module_css_default.switch,
					checked: props.checked,
					onChange: (event) => props.onToggle(event.target.checked)
				})]
			});
		}
		function sameRecentSessions(left, right) {
			if (left.length !== right.length) return false;
			for (let i = 0; i < left.length; i++) if (left[i].id !== right[i].id || left[i].title !== right[i].title) return false;
			return true;
		}
		function selectRecentSessions(list) {
			const out = [];
			for (const id of list.ids) {
				const row = list.byId[id];
				if (row === void 0 || row.origin === "subagent") continue;
				out.push({
					id: row.id,
					title: row.displayTitle || row.id
				});
				if (out.length >= MAX_RECENT_SESSION_CHIPS) break;
			}
			return out;
		}
		/**
		* Render the task-notify settings page.
		* @param props - runtime hooks and locale copy injected by the slot renderer.
		* @returns the settings page body.
		*/
		function TaskNotifySettingsCard(props) {
			const t = props.t;
			const settings = (0, react.useSyncExternalStore)(subscribeSettings, getSettings);
			const hostStatus = (0, react.useSyncExternalStore)(subscribeHostBridgeStatus, getHostBridgeStatus);
			const webhookSummary = (0, react.useSyncExternalStore)(subscribeWebhookSummary, getWebhookSummary);
			const inboxEntries = (0, react.useSyncExternalStore)(subscribeInbox, getInboxEntries);
			const recentSessions = typeof props.useSessions === "function" ? props.useSessions(selectRecentSessions, sameRecentSessions) : [];
			const [permission, setPermission] = (0, react.useState)(readPermission);
			const [mutedDraft, setMutedDraft] = (0, react.useState)(() => getSettings().mutedSessions.join("\n"));
			const [activeTemplateTarget, setActiveTemplateTarget] = (0, react.useState)("body");
			const [inboxFilter, setInboxFilter] = (0, react.useState)("all");
			const [configFeedback, setConfigFeedback] = (0, react.useState)(null);
			const [webhookUrlDraft, setWebhookUrlDraft] = (0, react.useState)("");
			const [webhookSecretDraft, setWebhookSecretDraft] = (0, react.useState)("");
			const [webhookFormatOverride, setWebhookFormatOverride] = (0, react.useState)(null);
			const [webhookFeedback, setWebhookFeedback] = (0, react.useState)(null);
			const importInputRef = (0, react.useRef)(null);
			const effectiveWebhookFormat = webhookFormatOverride ?? webhookSummary?.format ?? "generic";
			(0, react.useEffect)(() => {
				if (webhookSummary === null) fetchWebhookSummary();
			}, []);
			const digest = buildCatchUpDigest(inboxEntries);
			const visibleInbox = inboxEntries.filter((entry) => {
				if (inboxFilter === "unread") return entry.status === "unread";
				if (inboxFilter === "failure") return entry.kind === "failure";
				if (inboxFilter === "anomaly") return entry.kind === "anomaly";
				if (inboxFilter === "review") return entry.kind === "review";
				return true;
			}).slice(0, MAX_VISIBLE_INBOX);
			(0, react.useEffect)(() => {
				const draftIds = mutedDraft.split("\n").map((line) => line.trim()).filter((line) => line !== "");
				if (!(draftIds.length === settings.mutedSessions.length && draftIds.every((id, index) => id === settings.mutedSessions[index]))) setMutedDraft(settings.mutedSessions.join("\n"));
			}, [settings.mutedSessions]);
			const quietActive = isQuietTime(settings);
			const statusPill = !settings.enabled ? {
				tone: "muted",
				label: t("settings.statusPaused")
			} : quietActive ? {
				tone: "warn",
				label: t("settings.statusQuietNow")
			} : {
				tone: "ok",
				label: t("settings.statusActive")
			};
			const permPill = permission === "granted" ? {
				tone: "ok",
				label: t("settings.permGranted")
			} : permission === "denied" ? {
				tone: "error",
				label: t("settings.permDenied")
			} : permission === "default" ? {
				tone: "warn",
				label: t("settings.permDefault")
			} : {
				tone: "muted",
				label: t("settings.permUnsupported")
			};
			const preview = resolveNotification({
				kind: "turn",
				sessionId: "sess-demo",
				title: t("settings.previewSampleTitle"),
				cwd: "/workspace/dsh-app",
				durationMs: 42e3
			}, {
				templateTitle: settings.templateTitle,
				templateBody: settings.templateBody
			}, t);
			const requestPermission = async () => {
				setPermission(await requestBrowserNotificationPermission());
			};
			const toggleMutedSession = (id) => {
				const next = settings.mutedSessions.includes(id) ? settings.mutedSessions.filter((item) => item !== id) : [...settings.mutedSessions, id];
				setSetting("mutedSessions", next);
				setMutedDraft(next.join("\n"));
			};
			const updateRule = (id, patch) => {
				setSetting("rules", settings.rules.map((rule) => rule.id === id ? {
					...rule,
					...patch
				} : rule));
			};
			const toggleRuleKind = (rule, kind) => {
				const current = rule.kinds ?? [];
				const next = current.includes(kind) ? current.filter((item) => item !== kind) : [...current, kind];
				updateRule(rule.id, { kinds: next.length === 0 || next.length === RULE_KIND_OPTIONS.length ? void 0 : next });
			};
			const moveRule = (index, delta) => {
				const target = index + delta;
				if (target < 0 || target >= settings.rules.length) return;
				const next = [...settings.rules];
				const [item] = next.splice(index, 1);
				if (item === void 0) return;
				next.splice(target, 0, item);
				setSetting("rules", next);
			};
			const removeRule = (id) => {
				setSetting("rules", settings.rules.filter((rule) => rule.id !== id));
			};
			const addCustomRule = () => {
				if (settings.rules.length >= 32) return;
				const existing = new Set(settings.rules.map((r) => r.id));
				let seq = settings.rules.length + 1;
				while (existing.has(`rule-${seq}`)) seq++;
				setSetting("rules", [...settings.rules, {
					id: `rule-${seq}`,
					name: "",
					enabled: true,
					action: "standard"
				}]);
			};
			const addPresetRule = (preset) => {
				if (settings.rules.length >= 32) return;
				const label = t(preset === "urgent-failure" ? "settings.rulePresetUrgentFailure" : preset === "error-keywords" ? "settings.rulePresetErrorKeywords" : "settings.rulePresetQuietSandbox").replace(/^\+\s*/, "");
				setSetting("rules", [...settings.rules, createPresetRule(preset, settings.rules.map((r) => r.id), label)]);
			};
			const insertPlaceholder = (token) => {
				if (activeTemplateTarget === "title") setSetting("templateTitle", `${settings.templateTitle}${token}`);
				else setSetting("templateBody", `${settings.templateBody}${token}`);
			};
			const handleExport = () => {
				const json = exportSettingsJson();
				const url = typeof Blob === "function" && typeof URL?.createObjectURL === "function" ? URL.createObjectURL(new Blob([json], { type: "application/json;charset=utf-8" })) : `data:application/json;charset=utf-8,${encodeURIComponent(json)}`;
				const link = document.createElement("a");
				link.href = url;
				link.download = "dsh-task-notify-settings.json";
				link.style.display = "none";
				document.body.appendChild(link);
				link.click();
				link.remove();
				if (url.startsWith("blob:")) window.setTimeout(() => {
					try {
						URL.revokeObjectURL(url);
					} catch {}
				}, 1500);
				setConfigFeedback({
					tone: "ok",
					text: t("settings.statusExported")
				});
			};
			const handleImportFile = async (event) => {
				const input = event.target;
				const file = input.files?.[0];
				try {
					input.value = "";
				} catch {}
				if (file === void 0) return;
				const result = importSettingsJson(typeof file.text === "function" ? await file.text() : await new Promise((resolve, reject) => {
					const reader = new FileReader();
					reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
					reader.onerror = () => reject(reader.error ?? /* @__PURE__ */ new Error("Read failed"));
					reader.readAsText(file);
				}));
				if (result.ok) {
					setMutedDraft(result.settings.mutedSessions.join("\n"));
					setConfigFeedback({
						tone: "ok",
						text: t("settings.statusImported")
					});
				} else setConfigFeedback({
					tone: "error",
					text: `${t("settings.statusImportError")}: ${t(importErrorKey(result.code))}`
				});
			};
			const handleReset = () => {
				resetSettings();
				setMutedDraft("");
				setConfigFeedback({
					tone: "ok",
					text: t("settings.statusReset")
				});
			};
			const urlUnsafe = settings.soundMode === "custom" && !isSafeSoundUrl(settings.soundUrl);
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
				className: TaskNotifySettingsCard_module_css_default.page,
				"aria-label": t("settings.title"),
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: TaskNotifySettingsCard_module_css_default.header,
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: TaskNotifySettingsCard_module_css_default.headerText,
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								className: TaskNotifySettingsCard_module_css_default.title,
								children: t("settings.title")
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								className: TaskNotifySettingsCard_module_css_default.desc,
								children: t("settings.description")
							})]
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: TaskNotifySettingsCard_module_css_default.headerActions,
							children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
									className: TaskNotifySettingsCard_module_css_default.pill,
									"data-tone": statusPill.tone,
									"data-testid": "tn-status-pill",
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { className: TaskNotifySettingsCard_module_css_default.pillDot }), statusPill.label]
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
									className: TaskNotifySettingsCard_module_css_default.pill,
									"data-tone": permPill.tone,
									"data-testid": "tn-perm-pill",
									children: [
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { className: TaskNotifySettingsCard_module_css_default.pillDot }),
										permPill.label,
										permission === "default" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											type: "button",
											className: TaskNotifySettingsCard_module_css_default.pillAction,
											"data-action": "request-permission",
											onClick: () => {
												requestPermission();
											},
											children: t("settings.permRequest")
										}) : null
									]
								}),
								hostStatus?.hostNativeAvailable ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
									className: TaskNotifySettingsCard_module_css_default.pill,
									"data-tone": "ok",
									"data-testid": "tn-host-pill",
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { className: TaskNotifySettingsCard_module_css_default.pillDot }), `${t("settings.hostConnected")} (${hostStatus.platform})`]
								}) : null,
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
									type: "button",
									className: `${TaskNotifySettingsCard_module_css_default.btn} ${TaskNotifySettingsCard_module_css_default.btnPrimary}`,
									"data-action": "test-notify",
									onClick: () => {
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
											templateBody: settings.templateBody
										};
										previewNotification(previewOptions, t);
										if (settings.browser && hostNativeAvailable && settings.osChannel !== "browser" && !willUseBrowserNotification(previewOptions)) triggerHostTestNotification({
											title: preview.title,
											body: preview.body
										});
									},
									children: t("settings.testNotify")
								})
							]
						})]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: TaskNotifySettingsCard_module_css_default.card,
						children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: TaskNotifySettingsCard_module_css_default.cardBody,
							children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)(SwitchRow, {
								settingKey: "enabled",
								label: t("settings.enabled"),
								hint: t("settings.enabledHint"),
								checked: settings.enabled,
								onToggle: (on) => setSetting("enabled", on)
							})
						})
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)(Card, {
						title: t("settings.group.inbox"),
						right: inboxEntries.length > 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: TaskNotifySettingsCard_module_css_default.controlsInline,
							children: [digest.totalUnread > 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: TaskNotifySettingsCard_module_css_default.btn,
								"data-action": "inbox-mark-all",
								onClick: () => markInboxRead(),
								children: t("settings.inboxMarkAllRead")
							}) : null, /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: TaskNotifySettingsCard_module_css_default.btn,
								"data-action": "inbox-clear",
								onClick: () => clearInbox(),
								children: t("settings.inboxClear")
							})]
						}) : void 0,
						children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: TaskNotifySettingsCard_module_css_default.fieldBlock,
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								className: TaskNotifySettingsCard_module_css_default.inboxSummary,
								"data-testid": "tn-inbox-digest",
								children: digest.totalUnread > 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [
									/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
										className: TaskNotifySettingsCard_module_css_default.pill,
										"data-tone": "warn",
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { className: TaskNotifySettingsCard_module_css_default.pillDot }), `${digest.totalUnread} ${t("settings.inboxUnread")}`]
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
										className: TaskNotifySettingsCard_module_css_default.pill,
										children: `${digest.sessionsAffected} ${t("settings.inboxSessions")}`
									}),
									digest.counts.failure > 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
										className: TaskNotifySettingsCard_module_css_default.pill,
										"data-tone": "error",
										children: `${digest.counts.failure} ${t("settings.inboxFilterFailure")}`
									}) : null,
									digest.counts.anomaly > 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
										className: TaskNotifySettingsCard_module_css_default.pill,
										"data-tone": "warn",
										children: `${digest.counts.anomaly} ${t("settings.inboxFilterAnomaly")}`
									}) : null,
									digest.counts.review > 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
										className: TaskNotifySettingsCard_module_css_default.pill,
										"data-tone": "warn",
										children: `${digest.counts.review} ${t("settings.inboxFilterReview")}`
									}) : null,
									digest.urgentCount > 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
										className: TaskNotifySettingsCard_module_css_default.pill,
										"data-tone": "error",
										children: `${digest.urgentCount} ${t("settings.inboxUrgent")}`
									}) : null
								] }) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									className: TaskNotifySettingsCard_module_css_default.hint,
									children: inboxEntries.length === 0 ? t("settings.inboxEmpty") : t("settings.inboxAllRead")
								})
							}), inboxEntries.length > 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								className: TaskNotifySettingsCard_module_css_default.chips,
								children: INBOX_FILTERS.map((opt) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
									type: "button",
									className: `${TaskNotifySettingsCard_module_css_default.chipBtn} ${TaskNotifySettingsCard_module_css_default.ruleKindChip}`,
									"data-inbox-filter": opt.value,
									"aria-pressed": inboxFilter === opt.value,
									onClick: () => setInboxFilter(opt.value),
									children: t(opt.label)
								}, opt.value))
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								className: TaskNotifySettingsCard_module_css_default.inboxList,
								"data-testid": "tn-inbox-list",
								children: visibleInbox.map((entry) => {
									const cwdTag = pathBasename(entry.cwd);
									const clock = new Date(entry.createdAt).toLocaleTimeString([], {
										hour: "2-digit",
										minute: "2-digit"
									});
									return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: `${TaskNotifySettingsCard_module_css_default.inboxItem}${entry.status === "unread" ? ` ${TaskNotifySettingsCard_module_css_default.inboxItemUnread}` : ""}`,
										"data-inbox-item": entry.id,
										"data-severity": entry.kind,
										"data-status": entry.status,
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: TaskNotifySettingsCard_module_css_default.rowText,
											children: [
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
													className: TaskNotifySettingsCard_module_css_default.previewTitle,
													children: entry.title
												}),
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
													className: TaskNotifySettingsCard_module_css_default.previewBody,
													children: entry.body
												}),
												/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
													className: TaskNotifySettingsCard_module_css_default.inboxMeta,
													children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: clock }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: cwdTag || entry.sessionId })]
												})
											]
										}), entry.status === "unread" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											type: "button",
											className: TaskNotifySettingsCard_module_css_default.btn,
											"data-inbox-read": entry.id,
											onClick: () => markInboxRead({ ids: [entry.id] }),
											children: t("settings.inboxMarkRead")
										}) : null]
									}, entry.id);
								})
							})] }) : null]
						})
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)(Card, {
						title: t("settings.group.events"),
						disabled: !settings.enabled,
						children: EVENT_ROWS.map((row) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)(SwitchRow, {
							settingKey: row.key,
							label: t(row.label),
							hint: t(row.hint),
							checked: settings[row.key],
							sub: row.sub,
							onToggle: (on) => setSetting(row.key, on)
						}, row.key))
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)(Card, {
						title: t("settings.group.rules"),
						disabled: !settings.enabled,
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: TaskNotifySettingsCard_module_css_default.fieldBlock,
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: TaskNotifySettingsCard_module_css_default.fieldTop,
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
									className: TaskNotifySettingsCard_module_css_default.rowText,
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", {
										className: TaskNotifySettingsCard_module_css_default.label,
										htmlFor: "tn-min-duration",
										children: t("settings.minDuration")
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
										className: TaskNotifySettingsCard_module_css_default.hint,
										children: t("settings.minDurationHint")
									})]
								}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
									id: "tn-min-duration",
									type: "number",
									"data-setting": "minDurationSeconds",
									className: `${TaskNotifySettingsCard_module_css_default.input} ${TaskNotifySettingsCard_module_css_default.numberInput}`,
									min: 0,
									max: MAX_MIN_DURATION_SECONDS,
									step: 1,
									value: settings.minDurationSeconds,
									onChange: (event) => {
										if (event.target.value === "") return;
										const parsed = Number(event.target.value);
										if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 3600) setSetting("minDurationSeconds", Math.round(parsed));
									},
									onBlur: (event) => setSetting("minDurationSeconds", clampMinDurationSeconds(Number(event.target.value)))
								})]
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: TaskNotifySettingsCard_module_css_default.fieldTop,
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
									className: TaskNotifySettingsCard_module_css_default.rowText,
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", {
										className: TaskNotifySettingsCard_module_css_default.label,
										htmlFor: "tn-coalesce-window",
										children: t("settings.coalesceWindow")
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
										className: TaskNotifySettingsCard_module_css_default.hint,
										children: t("settings.coalesceWindowHint")
									})]
								}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
									id: "tn-coalesce-window",
									type: "number",
									"data-setting": "coalesceWindowSeconds",
									className: `${TaskNotifySettingsCard_module_css_default.input} ${TaskNotifySettingsCard_module_css_default.numberInput}`,
									min: 0,
									max: 30,
									step: 1,
									value: settings.coalesceWindowSeconds,
									onChange: (event) => {
										if (event.target.value === "") return;
										const parsed = Number(event.target.value);
										if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 30) setSetting("coalesceWindowSeconds", Math.round(parsed));
									},
									onBlur: (event) => setSetting("coalesceWindowSeconds", clampCoalesceWindowSeconds(Number(event.target.value)))
								})]
							})]
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: TaskNotifySettingsCard_module_css_default.fieldBlock,
							children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
									className: TaskNotifySettingsCard_module_css_default.fieldTop,
									children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
										className: TaskNotifySettingsCard_module_css_default.rowText,
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: TaskNotifySettingsCard_module_css_default.label,
											children: t("settings.rulesTitle")
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: TaskNotifySettingsCard_module_css_default.hint,
											children: t("settings.rulesHint")
										})]
									})
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: TaskNotifySettingsCard_module_css_default.chips,
									children: [
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											type: "button",
											className: TaskNotifySettingsCard_module_css_default.btn,
											"data-action": "add-rule",
											onClick: addCustomRule,
											children: t("settings.ruleAdd")
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											type: "button",
											className: TaskNotifySettingsCard_module_css_default.chipBtn,
											"data-rule-preset": "urgent-failure",
											onClick: () => addPresetRule("urgent-failure"),
											children: t("settings.rulePresetUrgentFailure")
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											type: "button",
											className: TaskNotifySettingsCard_module_css_default.chipBtn,
											"data-rule-preset": "error-keywords",
											onClick: () => addPresetRule("error-keywords"),
											children: t("settings.rulePresetErrorKeywords")
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											type: "button",
											className: TaskNotifySettingsCard_module_css_default.chipBtn,
											"data-rule-preset": "quiet-sandbox",
											onClick: () => addPresetRule("quiet-sandbox"),
											children: t("settings.rulePresetQuietSandbox")
										})
									]
								}),
								settings.rules.length === 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									className: TaskNotifySettingsCard_module_css_default.hint,
									"data-testid": "tn-rules-empty",
									children: t("settings.rulesEmpty")
								}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
									className: TaskNotifySettingsCard_module_css_default.ruleList,
									"data-testid": "tn-rule-list",
									children: settings.rules.map((rule, index) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: TaskNotifySettingsCard_module_css_default.ruleItem,
										"data-rule-item": rule.id,
										children: [
											/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
												className: TaskNotifySettingsCard_module_css_default.ruleHead,
												children: [
													/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
														type: "checkbox",
														className: TaskNotifySettingsCard_module_css_default.switch,
														"data-rule-toggle": rule.id,
														"aria-label": rule.name || rule.id,
														checked: rule.enabled,
														onChange: (event) => updateRule(rule.id, { enabled: event.target.checked })
													}),
													/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
														type: "text",
														className: `${TaskNotifySettingsCard_module_css_default.input} ${TaskNotifySettingsCard_module_css_default.ruleName}`,
														"data-rule-name": rule.id,
														value: rule.name,
														placeholder: t("settings.ruleNamePlaceholder"),
														onChange: (event) => updateRule(rule.id, { name: event.target.value })
													}),
													/* @__PURE__ */ (0, react_jsx_runtime.jsx)("select", {
														className: TaskNotifySettingsCard_module_css_default.select,
														"data-rule-action": rule.id,
														"aria-label": t("settings.ruleAction"),
														value: rule.action,
														onChange: (event) => updateRule(rule.id, { action: event.target.value }),
														children: RULE_ACTION_OPTIONS.map((opt) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
															value: opt.value,
															children: t(opt.label)
														}, opt.value))
													}),
													/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
														className: TaskNotifySettingsCard_module_css_default.ruleActions,
														children: [
															/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
																type: "button",
																className: TaskNotifySettingsCard_module_css_default.btn,
																"data-rule-up": rule.id,
																disabled: index === 0,
																"aria-label": t("settings.ruleMoveUp"),
																onClick: () => moveRule(index, -1),
																children: "↑"
															}),
															/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
																type: "button",
																className: TaskNotifySettingsCard_module_css_default.btn,
																"data-rule-down": rule.id,
																disabled: index === settings.rules.length - 1,
																"aria-label": t("settings.ruleMoveDown"),
																onClick: () => moveRule(index, 1),
																children: "↓"
															}),
															/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
																type: "button",
																className: TaskNotifySettingsCard_module_css_default.btn,
																"data-rule-delete": rule.id,
																onClick: () => removeRule(rule.id),
																children: t("settings.ruleDelete")
															})
														]
													})
												]
											}),
											/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
												className: TaskNotifySettingsCard_module_css_default.chips,
												children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
													className: TaskNotifySettingsCard_module_css_default.hint,
													children: t("settings.ruleKinds")
												}), RULE_KIND_OPTIONS.map((opt) => {
													const pressed = rule.kinds?.includes(opt.value) === true;
													return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
														type: "button",
														className: `${TaskNotifySettingsCard_module_css_default.chipBtn} ${TaskNotifySettingsCard_module_css_default.ruleKindChip}`,
														"data-rule-kind": `${rule.id}:${opt.value}`,
														"aria-pressed": pressed,
														onClick: () => toggleRuleKind(rule, opt.value),
														children: t(opt.label)
													}, opt.value);
												})]
											}),
											/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
												className: TaskNotifySettingsCard_module_css_default.ruleGrid,
												children: [
													/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
														type: "text",
														className: TaskNotifySettingsCard_module_css_default.input,
														"data-rule-cwd": rule.id,
														value: rule.cwdPattern ?? "",
														placeholder: t("settings.ruleCwdPlaceholder"),
														onChange: (event) => updateRule(rule.id, { cwdPattern: event.target.value })
													}),
													/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
														type: "text",
														className: TaskNotifySettingsCard_module_css_default.input,
														"data-rule-keyword": rule.id,
														value: rule.keywordPattern ?? "",
														placeholder: t("settings.ruleKeywordPlaceholder"),
														onChange: (event) => updateRule(rule.id, { keywordPattern: event.target.value })
													}),
													/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
														type: "number",
														className: `${TaskNotifySettingsCard_module_css_default.input} ${TaskNotifySettingsCard_module_css_default.numberInput}`,
														"data-rule-min-sec": rule.id,
														min: 0,
														max: MAX_RULE_DURATION_SECONDS,
														step: 1,
														value: rule.minDurationSec ?? "",
														placeholder: t("settings.ruleMinSec"),
														onChange: (event) => {
															const raw = event.target.value;
															updateRule(rule.id, { minDurationSec: raw === "" ? void 0 : clampMinDurationSeconds(Number(raw), MAX_RULE_DURATION_SECONDS) });
														}
													})
												]
											})
										]
									}, rule.id))
								})
							]
						})]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)(Card, {
						title: t("settings.group.watchdog"),
						disabled: !settings.enabled || !settings.anomaly,
						children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: TaskNotifySettingsCard_module_css_default.fieldBlock,
							children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: TaskNotifySettingsCard_module_css_default.fieldTop,
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
										className: TaskNotifySettingsCard_module_css_default.rowText,
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", {
											className: TaskNotifySettingsCard_module_css_default.label,
											htmlFor: "tn-stall-minutes",
											children: t("settings.stallMinutes")
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: TaskNotifySettingsCard_module_css_default.hint,
											children: t("settings.stallMinutesHint")
										})]
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
										id: "tn-stall-minutes",
										type: "number",
										"data-setting": "stallMinutes",
										className: `${TaskNotifySettingsCard_module_css_default.input} ${TaskNotifySettingsCard_module_css_default.numberInput}`,
										min: 0,
										max: 120,
										step: 1,
										value: settings.stallMinutes,
										onChange: (event) => {
											if (event.target.value === "") return;
											const parsed = Number(event.target.value);
											if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 120) setSetting("stallMinutes", Math.round(parsed));
										},
										onBlur: (event) => setSetting("stallMinutes", clampStallMinutes(Number(event.target.value)))
									})]
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: TaskNotifySettingsCard_module_css_default.fieldTop,
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
										className: TaskNotifySettingsCard_module_css_default.rowText,
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", {
											className: TaskNotifySettingsCard_module_css_default.label,
											htmlFor: "tn-tool-error-streak",
											children: t("settings.toolErrorStreak")
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: TaskNotifySettingsCard_module_css_default.hint,
											children: t("settings.toolErrorStreakHint")
										})]
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
										id: "tn-tool-error-streak",
										type: "number",
										"data-setting": "toolErrorStreak",
										className: `${TaskNotifySettingsCard_module_css_default.input} ${TaskNotifySettingsCard_module_css_default.numberInput}`,
										min: 0,
										max: 20,
										step: 1,
										value: settings.toolErrorStreak,
										onChange: (event) => {
											if (event.target.value === "") return;
											const parsed = Number(event.target.value);
											if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 20) setSetting("toolErrorStreak", Math.round(parsed));
										},
										onBlur: (event) => setSetting("toolErrorStreak", clampToolErrorStreak(Number(event.target.value)))
									})]
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: TaskNotifySettingsCard_module_css_default.fieldTop,
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
										className: TaskNotifySettingsCard_module_css_default.rowText,
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", {
											className: TaskNotifySettingsCard_module_css_default.label,
											htmlFor: "tn-compaction-burst",
											children: t("settings.compactionBurst")
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: TaskNotifySettingsCard_module_css_default.hint,
											children: t("settings.compactionBurstHint")
										})]
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
										id: "tn-compaction-burst",
										type: "number",
										"data-setting": "compactionBurst",
										className: `${TaskNotifySettingsCard_module_css_default.input} ${TaskNotifySettingsCard_module_css_default.numberInput}`,
										min: 0,
										max: 10,
										step: 1,
										value: settings.compactionBurst,
										onChange: (event) => {
											if (event.target.value === "") return;
											const parsed = Number(event.target.value);
											if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 10) setSetting("compactionBurst", Math.round(parsed));
										},
										onBlur: (event) => setSetting("compactionBurst", clampCompactionBurst(Number(event.target.value)))
									})]
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: TaskNotifySettingsCard_module_css_default.fieldTop,
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
										className: TaskNotifySettingsCard_module_css_default.rowText,
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", {
											className: TaskNotifySettingsCard_module_css_default.label,
											htmlFor: "tn-pending-stale",
											children: t("settings.pendingStaleMinutes")
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: TaskNotifySettingsCard_module_css_default.hint,
											children: t("settings.pendingStaleMinutesHint")
										})]
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
										id: "tn-pending-stale",
										type: "number",
										"data-setting": "pendingStaleMinutes",
										className: `${TaskNotifySettingsCard_module_css_default.input} ${TaskNotifySettingsCard_module_css_default.numberInput}`,
										min: 0,
										max: 60,
										step: 1,
										value: settings.pendingStaleMinutes,
										onChange: (event) => {
											if (event.target.value === "") return;
											const parsed = Number(event.target.value);
											if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 60) setSetting("pendingStaleMinutes", Math.round(parsed));
										},
										onBlur: (event) => setSetting("pendingStaleMinutes", clampPendingStaleMinutes(Number(event.target.value)))
									})]
								})
							]
						})
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)(Card, {
						title: t("settings.group.escalation"),
						disabled: !settings.enabled,
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)(SwitchRow, {
							settingKey: "escalationEnabled",
							label: t("settings.escalationEnabled"),
							hint: t("settings.escalationEnabledHint"),
							checked: settings.escalationEnabled,
							onToggle: (on) => setSetting("escalationEnabled", on)
						}), settings.escalationEnabled ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: `${TaskNotifySettingsCard_module_css_default.fieldBlock} ${TaskNotifySettingsCard_module_css_default.subRow}`,
								children: [
									/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: TaskNotifySettingsCard_module_css_default.fieldTop,
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
											className: TaskNotifySettingsCard_module_css_default.rowText,
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", {
												className: TaskNotifySettingsCard_module_css_default.label,
												htmlFor: "tn-escalation-delay",
												children: t("settings.escalationDelayMinutes")
											}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
												className: TaskNotifySettingsCard_module_css_default.hint,
												children: t("settings.escalationDelayMinutesHint")
											})]
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
											id: "tn-escalation-delay",
											type: "number",
											"data-setting": "escalationDelayMinutes",
											className: `${TaskNotifySettingsCard_module_css_default.input} ${TaskNotifySettingsCard_module_css_default.numberInput}`,
											min: 1,
											max: 60,
											step: 1,
											value: settings.escalationDelayMinutes,
											onChange: (event) => {
												if (event.target.value === "") return;
												const parsed = Number(event.target.value);
												if (Number.isFinite(parsed)) setSetting("escalationDelayMinutes", clampEscalationDelayMinutes(parsed));
											},
											onBlur: (event) => setSetting("escalationDelayMinutes", clampEscalationDelayMinutes(Number(event.target.value)))
										})]
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: TaskNotifySettingsCard_module_css_default.fieldTop,
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
											className: TaskNotifySettingsCard_module_css_default.rowText,
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", {
												className: TaskNotifySettingsCard_module_css_default.label,
												htmlFor: "tn-escalation-repeat",
												children: t("settings.escalationRepeatMinutes")
											}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
												className: TaskNotifySettingsCard_module_css_default.hint,
												children: t("settings.escalationRepeatMinutesHint")
											})]
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
											id: "tn-escalation-repeat",
											type: "number",
											"data-setting": "escalationRepeatMinutes",
											className: `${TaskNotifySettingsCard_module_css_default.input} ${TaskNotifySettingsCard_module_css_default.numberInput}`,
											min: 0,
											max: 120,
											step: 1,
											value: settings.escalationRepeatMinutes,
											onChange: (event) => {
												if (event.target.value === "") return;
												const parsed = Number(event.target.value);
												if (Number.isFinite(parsed)) setSetting("escalationRepeatMinutes", clampEscalationRepeatMinutes(parsed));
											},
											onBlur: (event) => setSetting("escalationRepeatMinutes", clampEscalationRepeatMinutes(Number(event.target.value)))
										})]
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: TaskNotifySettingsCard_module_css_default.fieldTop,
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
											className: TaskNotifySettingsCard_module_css_default.rowText,
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", {
												className: TaskNotifySettingsCard_module_css_default.label,
												htmlFor: "tn-escalation-max",
												children: t("settings.escalationMaxAttempts")
											}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
												className: TaskNotifySettingsCard_module_css_default.hint,
												children: t("settings.escalationMaxAttemptsHint")
											})]
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
											id: "tn-escalation-max",
											type: "number",
											"data-setting": "escalationMaxAttempts",
											className: `${TaskNotifySettingsCard_module_css_default.input} ${TaskNotifySettingsCard_module_css_default.numberInput}`,
											min: 1,
											max: 3,
											step: 1,
											value: settings.escalationMaxAttempts,
											onChange: (event) => {
												if (event.target.value === "") return;
												const parsed = Number(event.target.value);
												if (Number.isFinite(parsed)) setSetting("escalationMaxAttempts", clampEscalationMaxAttempts(parsed));
											},
											onBlur: (event) => setSetting("escalationMaxAttempts", clampEscalationMaxAttempts(Number(event.target.value)))
										})]
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: TaskNotifySettingsCard_module_css_default.fieldTop,
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
											className: TaskNotifySettingsCard_module_css_default.rowText,
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", {
												className: TaskNotifySettingsCard_module_css_default.label,
												htmlFor: "tn-escalation-scope",
												children: t("settings.escalationScope")
											}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
												className: TaskNotifySettingsCard_module_css_default.hint,
												children: t("settings.escalationScopeHint")
											})]
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("select", {
											id: "tn-escalation-scope",
											"data-setting": "escalationScope",
											className: TaskNotifySettingsCard_module_css_default.select,
											value: settings.escalationScope,
											onChange: (event) => setSetting("escalationScope", event.target.value),
											children: ESCALATION_SCOPE_OPTIONS.map((option) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
												value: option.value,
												children: t(option.label)
											}, option.value))
										})]
									})
								]
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)(SwitchRow, {
								settingKey: "escalationRepeatLocalOs",
								label: t("settings.escalationRepeatLocalOs"),
								hint: t("settings.escalationRepeatLocalOsHint"),
								checked: settings.escalationRepeatLocalOs,
								sub: true,
								onToggle: (on) => setSetting("escalationRepeatLocalOs", on)
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: `${TaskNotifySettingsCard_module_css_default.fieldBlock} ${TaskNotifySettingsCard_module_css_default.subRow}`,
								children: [
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: TaskNotifySettingsCard_module_css_default.fieldTop,
										children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
											className: TaskNotifySettingsCard_module_css_default.rowText,
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
												className: TaskNotifySettingsCard_module_css_default.label,
												children: t("settings.webhookTitle")
											}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
												className: TaskNotifySettingsCard_module_css_default.hint,
												children: t("settings.webhookHint")
											})]
										})
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: TaskNotifySettingsCard_module_css_default.inboxSummary,
										"data-testid": "tn-webhook-status",
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
											className: TaskNotifySettingsCard_module_css_default.pill,
											"data-tone": webhookSummary?.configured ? "ok" : "muted",
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { className: TaskNotifySettingsCard_module_css_default.pillDot }), webhookSummary?.configured ? `${t("settings.webhookStatusConfigured")}: ${webhookSummary.maskedUrl}` : t("settings.webhookStatusEmpty")]
										}), webhookSummary?.hasSecret ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: TaskNotifySettingsCard_module_css_default.pill,
											"data-tone": "ok",
											children: t("settings.webhookSecretPresent")
										}) : null]
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: TaskNotifySettingsCard_module_css_default.fieldTop,
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", {
											className: TaskNotifySettingsCard_module_css_default.label,
											htmlFor: "tn-webhook-format",
											children: t("settings.webhookFormat")
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("select", {
											id: "tn-webhook-format",
											"data-webhook-field": "format",
											className: TaskNotifySettingsCard_module_css_default.select,
											value: effectiveWebhookFormat,
											onChange: (event) => setWebhookFormatOverride(event.target.value),
											children: WEBHOOK_FORMAT_OPTIONS.map((option) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
												value: option.value,
												children: t(option.label)
											}, option.value))
										})]
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", {
										className: TaskNotifySettingsCard_module_css_default.label,
										htmlFor: "tn-webhook-url",
										children: t("settings.webhookUrlLabel")
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
										id: "tn-webhook-url",
										type: "url",
										"data-webhook-field": "url",
										className: TaskNotifySettingsCard_module_css_default.input,
										placeholder: "https://example.com/webhook",
										value: webhookUrlDraft,
										onChange: (event) => setWebhookUrlDraft(event.target.value)
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", {
										className: TaskNotifySettingsCard_module_css_default.label,
										htmlFor: "tn-webhook-secret",
										children: t("settings.webhookSecretLabel")
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
										id: "tn-webhook-secret",
										type: "password",
										"data-webhook-field": "secret",
										className: TaskNotifySettingsCard_module_css_default.input,
										placeholder: t("settings.webhookSecretPlaceholder"),
										value: webhookSecretDraft,
										onChange: (event) => setWebhookSecretDraft(event.target.value)
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: TaskNotifySettingsCard_module_css_default.controlsInline,
										children: [
											/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
												type: "button",
												className: `${TaskNotifySettingsCard_module_css_default.btn} ${TaskNotifySettingsCard_module_css_default.btnPrimary}`,
												"data-action": "webhook-save",
												onClick: () => {
													(async () => {
														const res = await saveWebhookConfig({
															...webhookUrlDraft.trim() ? { url: webhookUrlDraft.trim() } : {},
															...webhookSecretDraft.trim() ? { secret: webhookSecretDraft.trim() } : {},
															format: effectiveWebhookFormat
														});
														if (res.ok) {
															setWebhookUrlDraft("");
															setWebhookSecretDraft("");
															setWebhookFormatOverride(null);
															setWebhookFeedback({
																tone: "ok",
																text: t("settings.webhookSaved")
															});
														} else setWebhookFeedback({
															tone: "error",
															text: res.error ?? "Error"
														});
													})();
												},
												children: t("settings.webhookSave")
											}),
											/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
												type: "button",
												className: TaskNotifySettingsCard_module_css_default.btn,
												"data-action": "webhook-test",
												onClick: () => {
													(async () => {
														const res = await testWebhookDelivery();
														if (res.ok) setWebhookFeedback({
															tone: "ok",
															text: t("settings.webhookTested")
														});
														else setWebhookFeedback({
															tone: "error",
															text: res.error ?? "Error"
														});
													})();
												},
												children: t("settings.webhookTest")
											}),
											webhookSummary?.configured ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
												type: "button",
												className: TaskNotifySettingsCard_module_css_default.btn,
												"data-action": "webhook-clear",
												onClick: () => {
													(async () => {
														const res = await saveWebhookConfig({
															clearUrl: true,
															clearSecret: true
														});
														if (res.ok) {
															setWebhookUrlDraft("");
															setWebhookSecretDraft("");
															setWebhookFeedback({
																tone: "ok",
																text: t("settings.webhookCleared")
															});
														} else setWebhookFeedback({
															tone: "error",
															text: res.error ?? "Error"
														});
													})();
												},
												children: t("settings.webhookClear")
											}) : null
										]
									}),
									webhookFeedback !== null ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: TaskNotifySettingsCard_module_css_default.statusText,
										"data-tone": webhookFeedback.tone,
										role: webhookFeedback.tone === "error" ? "alert" : "status",
										"data-testid": "tn-webhook-feedback",
										children: webhookFeedback.text
									}) : null
								]
							})
						] }) : null]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)(Card, {
						title: t("settings.group.channels"),
						disabled: !settings.enabled,
						children: [
							CHANNEL_ROWS.map((row) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)(SwitchRow, {
								settingKey: row.key,
								label: t(row.label),
								hint: t(row.hint),
								checked: settings[row.key],
								onToggle: (on) => {
									setSetting(row.key, on);
									if (row.key === "browser" && on) requestPermission();
								}
							}, row.key)),
							settings.browser ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: `${TaskNotifySettingsCard_module_css_default.fieldBlock} ${TaskNotifySettingsCard_module_css_default.subRow}`,
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
									className: TaskNotifySettingsCard_module_css_default.fieldTop,
									children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
										className: TaskNotifySettingsCard_module_css_default.rowText,
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: TaskNotifySettingsCard_module_css_default.label,
											children: t("settings.osChannel")
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: TaskNotifySettingsCard_module_css_default.hint,
											children: t("settings.osChannelHint")
										})]
									})
								}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
									className: TaskNotifySettingsCard_module_css_default.segmented,
									role: "group",
									"aria-label": t("settings.osChannel"),
									children: OS_CHANNEL_OPTIONS.map((option) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										type: "button",
										className: TaskNotifySettingsCard_module_css_default.segBtn,
										"data-os-channel": option.value,
										"aria-pressed": settings.osChannel === option.value,
										onClick: () => setSetting("osChannel", option.value),
										children: t(option.label)
									}, option.value))
								})]
							}) : null,
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: TaskNotifySettingsCard_module_css_default.fieldBlock,
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
									className: TaskNotifySettingsCard_module_css_default.fieldTop,
									children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
										className: TaskNotifySettingsCard_module_css_default.rowText,
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: TaskNotifySettingsCard_module_css_default.label,
											children: t("settings.focusPolicy")
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: TaskNotifySettingsCard_module_css_default.hint,
											children: t("settings.focusPolicyHint")
										})]
									})
								}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
									className: TaskNotifySettingsCard_module_css_default.segmented,
									role: "group",
									"aria-label": t("settings.focusPolicy"),
									children: FOCUS_OPTIONS.map((option) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										type: "button",
										className: TaskNotifySettingsCard_module_css_default.segBtn,
										"data-focus-policy": option.value,
										"aria-pressed": settings.focusPolicy === option.value,
										onClick: () => setSetting("focusPolicy", option.value),
										children: t(option.label)
									}, option.value))
								})]
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: TaskNotifySettingsCard_module_css_default.fieldBlock,
								children: [
									/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: TaskNotifySettingsCard_module_css_default.fieldTop,
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
											className: TaskNotifySettingsCard_module_css_default.rowText,
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
												className: TaskNotifySettingsCard_module_css_default.label,
												children: t("settings.soundMode")
											}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
												className: TaskNotifySettingsCard_module_css_default.hint,
												children: t("settings.soundModeHint")
											})]
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: TaskNotifySettingsCard_module_css_default.controlsInline,
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("select", {
												"data-setting": "soundMode",
												className: TaskNotifySettingsCard_module_css_default.select,
												value: settings.soundMode,
												onChange: (event) => setSetting("soundMode", event.target.value),
												children: SOUND_OPTIONS.map((option) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
													value: option.value,
													children: t(option.label)
												}, option.value))
											}), settings.soundMode !== "off" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
												type: "button",
												className: TaskNotifySettingsCard_module_css_default.btn,
												"data-action": "preview-sound",
												onClick: () => previewSound(settings.soundMode, settings.volume, settings.soundUrl),
												children: t("settings.previewSound")
											}) : null]
										})]
									}),
									settings.soundMode === "custom" ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: TaskNotifySettingsCard_module_css_default.rowText,
										children: [
											/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", {
												className: TaskNotifySettingsCard_module_css_default.label,
												htmlFor: "tn-sound-url",
												children: t("settings.soundUrl")
											}),
											/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
												className: TaskNotifySettingsCard_module_css_default.hint,
												children: t("settings.soundUrlHint")
											}),
											/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
												id: "tn-sound-url",
												type: "url",
												"data-setting": "soundUrl",
												className: TaskNotifySettingsCard_module_css_default.input,
												value: settings.soundUrl,
												placeholder: "https://example.com/ding.mp3",
												onChange: (event) => setSetting("soundUrl", event.target.value)
											}),
											urlUnsafe ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
												className: TaskNotifySettingsCard_module_css_default.warnHint,
												children: t("settings.soundUrlUnsafe")
											}) : null
										]
									}) : null,
									settings.soundMode !== "off" ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: TaskNotifySettingsCard_module_css_default.fieldTop,
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", {
											className: `${TaskNotifySettingsCard_module_css_default.label} ${TaskNotifySettingsCard_module_css_default.mono}`,
											htmlFor: "tn-volume",
											children: `${t("settings.volume")} ${Math.round(settings.volume * 100)}%`
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
											id: "tn-volume",
											type: "range",
											"data-setting": "volume",
											className: TaskNotifySettingsCard_module_css_default.range,
											min: 0,
											max: 1,
											step: .05,
											value: settings.volume,
											onChange: (event) => setSetting("volume", Number(event.target.value))
										})]
									}) : null
								]
							})
						]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)(Card, {
						title: t("settings.group.appearance"),
						disabled: !settings.enabled,
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								className: TaskNotifySettingsCard_module_css_default.fieldBlock,
								children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: TaskNotifySettingsCard_module_css_default.fieldTop,
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
										className: TaskNotifySettingsCard_module_css_default.rowText,
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: TaskNotifySettingsCard_module_css_default.label,
											children: t("settings.toastPosition")
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: TaskNotifySettingsCard_module_css_default.hint,
											children: t("settings.toastPositionHint")
										})]
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("select", {
										"data-setting": "toastPosition",
										className: TaskNotifySettingsCard_module_css_default.select,
										value: settings.toastPosition,
										onChange: (event) => setSetting("toastPosition", event.target.value),
										children: POSITION_OPTIONS.map((option) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
											value: option.value,
											children: t(option.label)
										}, option.value))
									})]
								})
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								className: TaskNotifySettingsCard_module_css_default.fieldBlock,
								children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: TaskNotifySettingsCard_module_css_default.fieldTop,
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
										className: TaskNotifySettingsCard_module_css_default.rowText,
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: TaskNotifySettingsCard_module_css_default.label,
											children: t("settings.toastSeconds")
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: TaskNotifySettingsCard_module_css_default.hint,
											children: t("settings.toastSecondsHint")
										})]
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
										type: "number",
										"data-setting": "toastSeconds",
										className: `${TaskNotifySettingsCard_module_css_default.input} ${TaskNotifySettingsCard_module_css_default.numberInput}`,
										min: MIN_SECONDS,
										max: MAX_SECONDS,
										step: 1,
										value: settings.toastSeconds,
										onChange: (event) => {
											const value = Number(event.target.value);
											if (event.target.value !== "" && value >= MIN_SECONDS && value <= MAX_SECONDS) setSetting("toastSeconds", Math.round(value));
										},
										onBlur: (event) => setSetting("toastSeconds", clampSeconds(event.target.value))
									})]
								})
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: TaskNotifySettingsCard_module_css_default.fieldBlock,
								children: [
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", {
										className: TaskNotifySettingsCard_module_css_default.label,
										htmlFor: "tn-tpl-title",
										children: t("settings.templateTitle")
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
										className: TaskNotifySettingsCard_module_css_default.hint,
										children: t("settings.templateHint")
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
										id: "tn-tpl-title",
										type: "text",
										"data-setting": "templateTitle",
										className: TaskNotifySettingsCard_module_css_default.input,
										value: settings.templateTitle,
										onFocus: () => setActiveTemplateTarget("title"),
										onChange: (event) => setSetting("templateTitle", event.target.value)
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", {
										className: TaskNotifySettingsCard_module_css_default.label,
										htmlFor: "tn-tpl-body",
										children: t("settings.templateBody")
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
										id: "tn-tpl-body",
										type: "text",
										"data-setting": "templateBody",
										className: TaskNotifySettingsCard_module_css_default.input,
										value: settings.templateBody,
										onFocus: () => setActiveTemplateTarget("body"),
										onChange: (event) => setSetting("templateBody", event.target.value)
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: TaskNotifySettingsCard_module_css_default.chips,
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: TaskNotifySettingsCard_module_css_default.hint,
											children: t("settings.placeholderInsert")
										}), PLACEHOLDERS.map((token) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											type: "button",
											className: TaskNotifySettingsCard_module_css_default.chipBtn,
											"data-placeholder": token,
											onClick: () => insertPlaceholder(token),
											children: token
										}, token))]
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
										className: TaskNotifySettingsCard_module_css_default.hint,
										children: t("settings.toastPreview")
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: TaskNotifySettingsCard_module_css_default.previewBox,
										"data-testid": "tn-template-preview",
										children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: TaskNotifySettingsCard_module_css_default.rowText,
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
												className: TaskNotifySettingsCard_module_css_default.previewTitle,
												children: preview.title
											}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
												className: TaskNotifySettingsCard_module_css_default.previewBody,
												children: preview.body
											})]
										})
									})
								]
							})
						]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)(Card, {
						title: t("settings.group.quiet"),
						disabled: !settings.enabled,
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)(SwitchRow, {
								settingKey: "quietEnabled",
								label: t("settings.quietEnabled"),
								hint: t("settings.quietEnabledHint"),
								checked: settings.quietEnabled,
								onToggle: (on) => setSetting("quietEnabled", on)
							}),
							settings.quietEnabled ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								className: `${TaskNotifySettingsCard_module_css_default.fieldBlock} ${TaskNotifySettingsCard_module_css_default.subRow}`,
								children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: TaskNotifySettingsCard_module_css_default.inlineFields,
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
										className: TaskNotifySettingsCard_module_css_default.inlineField,
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: TaskNotifySettingsCard_module_css_default.hint,
											children: t("settings.quietFrom")
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
											type: "time",
											"data-setting": "quietFrom",
											className: TaskNotifySettingsCard_module_css_default.timeInput,
											value: settings.quietFrom,
											onChange: (event) => setSetting("quietFrom", event.target.value)
										})]
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
										className: TaskNotifySettingsCard_module_css_default.inlineField,
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: TaskNotifySettingsCard_module_css_default.hint,
											children: t("settings.quietTo")
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
											type: "time",
											"data-setting": "quietTo",
											className: TaskNotifySettingsCard_module_css_default.timeInput,
											value: settings.quietTo,
											onChange: (event) => setSetting("quietTo", event.target.value)
										})]
									})]
								})
							}) : null,
							recentSessions.length > 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: TaskNotifySettingsCard_module_css_default.fieldBlock,
								children: [
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
										className: TaskNotifySettingsCard_module_css_default.label,
										children: t("settings.recentSessions")
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
										className: TaskNotifySettingsCard_module_css_default.hint,
										children: t("settings.recentSessionsHint")
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: TaskNotifySettingsCard_module_css_default.chips,
										children: recentSessions.map((row) => {
											const muted = settings.mutedSessions.includes(row.id);
											return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
												type: "button",
												className: TaskNotifySettingsCard_module_css_default.chipBtn,
												"data-session-chip": row.id,
												"data-muted": muted ? "true" : "false",
												onClick: () => toggleMutedSession(row.id),
												children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
													className: TaskNotifySettingsCard_module_css_default.chipLabel,
													children: row.title
												}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: muted ? t("settings.sessionMuted") : t("settings.sessionActive") })]
											}, row.id);
										})
									})
								]
							}) : null,
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: TaskNotifySettingsCard_module_css_default.fieldBlock,
								children: [
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", {
										className: TaskNotifySettingsCard_module_css_default.label,
										htmlFor: "tn-muted-sessions",
										children: t("settings.mutedSessions")
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
										className: TaskNotifySettingsCard_module_css_default.hint,
										children: t("settings.mutedSessionsHint")
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("textarea", {
										id: "tn-muted-sessions",
										"data-setting": "mutedSessions",
										className: TaskNotifySettingsCard_module_css_default.textarea,
										rows: 3,
										value: mutedDraft,
										onChange: (event) => {
											setMutedDraft(event.target.value);
											setSetting("mutedSessions", event.target.value.split("\n").map((line) => line.trim()).filter((line) => line !== ""));
										}
									})
								]
							})
						]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)(Card, {
						title: t("settings.group.config"),
						children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: TaskNotifySettingsCard_module_css_default.fieldBlock,
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: TaskNotifySettingsCard_module_css_default.fieldTop,
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									className: TaskNotifySettingsCard_module_css_default.hint,
									children: t("settings.configHint")
								}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: TaskNotifySettingsCard_module_css_default.controlsInline,
									children: [
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
											ref: importInputRef,
											type: "file",
											accept: ".json,application/json",
											"data-testid": "tn-import-input",
											style: { display: "none" },
											onChange: (event) => {
												handleImportFile(event);
											}
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											type: "button",
											className: TaskNotifySettingsCard_module_css_default.btn,
											"data-action": "export",
											onClick: handleExport,
											children: t("settings.export")
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											type: "button",
											className: TaskNotifySettingsCard_module_css_default.btn,
											"data-action": "import",
											onClick: () => {
												importInputRef.current?.click();
											},
											children: t("settings.import")
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											type: "button",
											className: TaskNotifySettingsCard_module_css_default.btn,
											"data-action": "reset",
											onClick: handleReset,
											children: t("settings.reset")
										})
									]
								})]
							}), configFeedback !== null ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								className: TaskNotifySettingsCard_module_css_default.statusText,
								"data-tone": configFeedback.tone,
								role: configFeedback.tone === "error" ? "alert" : "status",
								"data-testid": "tn-config-feedback",
								children: configFeedback.text
							}) : null]
						})
					})
				]
			});
		}
		//#endregion
		//#region src/client/index.ts
		/** Services required by this plugin. */
		const inject = [
			"slots",
			"locale",
			"sessions",
			"uiSession",
			"jobs"
		];
		/** Window within which a `lastAgentError` failure suppresses the trailing `turn` event. */
		const FAILURE_COALESCE_MS = 1500;
		/** Presentation options derived from the settings snapshot. */
		function optionsFor(cfg, decision) {
			return {
				toast: decision?.toast ?? true,
				browser: cfg.browser && (decision?.os ?? true),
				osChannel: cfg.osChannel,
				hostNativeAvailable: getHostBridgeStatus()?.hostNativeAvailable === true,
				sound: decision?.sound ?? true ? cfg.soundMode : "off",
				soundUrl: cfg.soundUrl,
				volume: cfg.volume,
				toastPosition: cfg.toastPosition,
				toastSeconds: cfg.toastSeconds,
				templateTitle: cfg.templateTitle,
				templateBody: cfg.templateBody
			};
		}
		/** Build a rule-engine event input from a CompletionEvent. */
		function toRuleInput(event) {
			return {
				kind: event.kind,
				sessionId: event.sessionId,
				title: event.kind === "job" ? void 0 : event.title,
				cwd: event.cwd,
				message: event.kind === "failure" || event.kind === "anomaly" ? event.message : void 0,
				jobKind: event.kind === "job" ? event.job.kind : void 0,
				jobLabel: event.kind === "job" ? event.job.label : void 0,
				jobStatus: event.kind === "job" ? event.job.status : void 0,
				durationMs: event.kind === "turn" ? event.durationMs : void 0
			};
		}
		/** Whether a reminder is muted for this session. */
		function isMutedSession(cfg, sessionId) {
			return cfg.mutedSessions.includes(sessionId);
		}
		/** Whether the browser window/tab is currently visible and focused. */
		function isWindowFocused() {
			if (typeof document === "undefined") return true;
			if (document.visibilityState === "hidden") return false;
			if (typeof document.hasFocus === "function") return document.hasFocus();
			return true;
		}
		/** Whether the configured focus policy suppresses an alert for this session right now. */
		function suppressedByFocus(cfg, isMainView) {
			if (cfg.focusPolicy === "always") return false;
			const focused = isWindowFocused();
			if (cfg.focusPolicy === "unfocused") return focused;
			return focused && isMainView;
		}
		function stripTitleBadge(value) {
			return value.replace(/^\(\d+\)\s+/, "");
		}
		/**
		* Register the reminder watcher, title-bar unread badge, and settings page.
		* @param ctx - client root context.
		*/
		function apply(ctx) {
			ctx.effect(() => ctx.locale.register(NS, {
				zh,
				en
			}), "task-notify: dictionaries");
			const t = ctx.locale.bind(NS);
			const initialLang = (ctx.locale?.getSnapshot?.())?.active === "zh" ? "zh" : "en";
			pushSettingsToHost(getSettings(), initialLang);
			probeHostBridge();
			fetchWebhookSummary();
			syncInboxFromHost();
			const activeLocaleLang = () => {
				return ctx.locale?.getSnapshot?.()?.active === "en" ? "en" : "zh";
			};
			ctx.slots.inject("settings.plugins.tab", () => ctx.slots.register({
				name: "settings.plugins.tab",
				id: NS,
				order: 10,
				label: () => t("settings.title"),
				locale: NS
			}, TaskNotifySettingsCard));
			const sessions = ctx.sessions;
			const ui = ctx.uiSession;
			const jobs = ctx.jobs;
			const activeSessions = /* @__PURE__ */ new Set();
			const jobWatchers = /* @__PURE__ */ new Map();
			/** Open and release job rosters so exactly `targets` are watched. */
			const syncJobWatchers = (targets) => {
				for (const [id, stop] of [...jobWatchers]) {
					if (targets.has(id)) continue;
					stop();
					jobWatchers.delete(id);
				}
				for (const id of targets) {
					if (jobWatchers.has(id)) continue;
					jobWatchers.set(id, jobs.watchRows(id));
				}
			};
			const recentFailureAt = /* @__PURE__ */ new Map();
			const runningSince = /* @__PURE__ */ new Map();
			const trackedWatchdogIds = /* @__PURE__ */ new Set();
			const unfocusedFinishedIds = /* @__PURE__ */ new Set();
			let latestSnapshot = null;
			let titleSyncing = false;
			let appliedTitleBadge = false;
			let awaySince = isWindowFocused() ? null : Date.now();
			const deliveryCoalescer = createBurstCoalescer({
				getWindowMs: () => getSettings().coalesceWindowSeconds * 1e3,
				isUrgent: (item) => item.urgent,
				onFlush: (batch) => {
					if (batch.length === 1) {
						const single = batch[0];
						notifyEvent(single.event, single.options, t);
						return;
					}
					const summary = summarizeBurstBatch(batch, activeLocaleLang());
					const representative = batch.find((item) => item.kind === "failure") ?? batch.find((item) => item.kind === "review") ?? batch[0];
					const sound = batch.find((item) => item.options.sound !== "off")?.options.sound ?? "off";
					const firstOpts = representative.options;
					notifyEvent(representative.event, {
						...firstOpts,
						toast: batch.some((item) => item.options.toast !== false),
						browser: batch.some((item) => item.options.browser),
						sound,
						templateTitle: summary.title,
						templateBody: summary.body
					}, t);
				}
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
					durationMs: event.kind === "turn" ? event.durationMs : void 0,
					priority: decision.priority,
					matchedRuleId: decision.matchedRuleId,
					status: focused && isMain ? "read" : "unread"
				});
				if (focused && isMain) markInboxRead({ sessionId: event.sessionId });
				else if (cfg.escalationEnabled && event.kind === "review") mirrorEscalationEvent({
					kind: "review",
					sessionId: event.sessionId,
					title: resolved.title,
					body: resolved.body,
					cwd: event.cwd,
					priority: decision.priority
				});
				if (!decision.bypassFocus && suppressedByFocus(cfg, isMain)) return;
				deliveryCoalescer.push({
					event,
					options: opts,
					kind: event.kind,
					sessionId: event.sessionId,
					title: resolved.title,
					body: resolved.body,
					priority: decision.priority,
					urgent: decision.priority === "high" || decision.priority === "critical"
				});
			};
			const ackFocusedMainSessions = () => {
				const list = sessions.list.getSnapshot();
				const mainIds = /* @__PURE__ */ new Set();
				for (const [id, row] of Object.entries(list.byId)) if ((row.retainedBy?.mainView ?? 0) > 0) mainIds.add(id);
				if (mainIds.size === 0) return;
				const unread = getInboxEntries();
				for (const id of mainIds) if (unread.some((entry) => entry.status === "unread" && entry.sessionId === id)) markInboxRead({ sessionId: id });
			};
			const watchdog = createSessionWatchdog({
				getConfig: () => {
					const cfg = getSettings();
					return {
						enabled: cfg.enabled && cfg.anomaly,
						stallMinutes: cfg.stallMinutes,
						toolErrorStreak: cfg.toolErrorStreak,
						compactionBurst: cfg.compactionBurst,
						pendingStaleMinutes: cfg.pendingStaleMinutes
					};
				},
				onAlert: (alert) => {
					const cfg = getSettings();
					if (!cfg.enabled || !cfg.anomaly) return;
					if (isMutedSession(cfg, alert.sessionId)) return;
					const row = sessions.list.getSnapshot().byId[alert.sessionId];
					if (cfg.ignoreSubagents && row?.origin === "subagent") return;
					const anomalyEvent = {
						kind: "anomaly",
						sessionId: alert.sessionId,
						...alert.title === void 0 ? {} : { title: alert.title },
						...alert.cwd === void 0 ? {} : { cwd: alert.cwd },
						anomalyKind: alert.anomalyKind,
						message: alert.message
					};
					const decision = evaluateRules(toRuleInput(anomalyEvent), {
						minDurationSeconds: cfg.minDurationSeconds,
						rules: cfg.rules
					});
					if (!decision.allow) return;
					if (isQuietTime(cfg) && !decision.bypassQuiet) return;
					const isMain = (row?.retainedBy?.mainView ?? 0) > 0;
					if (!isWindowFocused()) {
						unfocusedFinishedIds.add(alert.sessionId);
						syncTitleBadge();
					}
					dispatchEvent(anomalyEvent, cfg, decision, isMain);
				}
			});
			const syncTitleBadge = () => {
				if (typeof document === "undefined") return;
				const cfg = getSettings();
				const list = sessions.list.getSnapshot();
				const status = ui.sessionStatus.getSnapshot();
				const focused = isWindowFocused();
				for (const id of [...unfocusedFinishedIds]) {
					const row = list.byId[id];
					if (row === void 0) {
						unfocusedFinishedIds.delete(id);
						continue;
					}
					const isMain = (row.retainedBy?.mainView ?? 0) > 0;
					if ((status.get(id)?.running ?? row.running) || focused && isMain) unfocusedFinishedIds.delete(id);
				}
				let count = 0;
				if (cfg.enabled && cfg.titleBadge) {
					const unread = /* @__PURE__ */ new Set();
					const skip = (id) => {
						if (cfg.mutedSessions.includes(id)) return true;
						const row = list.byId[id];
						return cfg.ignoreSubagents && row?.origin === "subagent";
					};
					for (const id of unfocusedFinishedIds) if (!skip(id)) unread.add(id);
					for (const [id, st] of status) {
						if (skip(id)) continue;
						const isMain = (list.byId[id]?.retainedBy?.mainView ?? 0) > 0;
						if (st.completionUnread && !(focused && isMain)) unread.add(id);
						else if (st.pendingInteraction !== void 0 && !(focused && isMain)) unread.add(id);
					}
					count = unread.size;
				}
				if (typeof document.title === "string" && document.title !== "") {
					const clean = stripTitleBadge(document.title);
					const nextTitle = count > 0 ? `(${count}) ${clean}` : clean;
					if (document.title !== nextTitle && (count > 0 || appliedTitleBadge)) {
						titleSyncing = true;
						try {
							document.title = nextTitle;
						} finally {
							titleSyncing = false;
						}
					}
					appliedTitleBadge = count > 0;
				}
			};
			const errorSeen = /* @__PURE__ */ new Map();
			const errorUnsubs = /* @__PURE__ */ new Map();
			const syncErrorWatchers = () => {
				const list = sessions.list.getSnapshot();
				const ids = new Set(list.ids);
				for (const [id, unsubscribe] of [...errorUnsubs]) {
					if (ids.has(id)) continue;
					unsubscribe();
					errorUnsubs.delete(id);
					errorSeen.delete(id);
				}
				for (const id of ids) {
					if (errorUnsubs.has(id)) continue;
					const binding = sessions.binding(id);
					if (binding === void 0) continue;
					const face = binding.session;
					const onSnapshot = () => {
						const error = face.getSnapshot().lastAgentError;
						const before = errorSeen.get(id);
						errorSeen.set(id, error);
						if (before === void 0 || before !== null || error === null) return;
						recentFailureAt.set(id, Date.now());
						const cfg = getSettings();
						if (!cfg.enabled || !cfg.failure) return;
						const row = sessions.list.getSnapshot().byId[id];
						if (cfg.ignoreSubagents && row?.origin === "subagent") return;
						if (isMutedSession(cfg, id)) return;
						const title = row?.displayTitle ?? id;
						const cwd = row?.cwd;
						const failureEvent = {
							kind: "failure",
							sessionId: id,
							title,
							...typeof cwd === "string" && cwd !== "" ? { cwd } : {},
							message: error
						};
						const decision = evaluateRules(toRuleInput(failureEvent), {
							minDurationSeconds: cfg.minDurationSeconds,
							rules: cfg.rules
						});
						if (!decision.allow) return;
						if (isQuietTime(cfg) && !decision.bypassQuiet) return;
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
				for (const id of activeSessions) if (!inList.has(id)) activeSessions.delete(id);
				for (const id of runningSince.keys()) if (!inList.has(id)) runningSince.delete(id);
				const now = Date.now();
				const statusRunning = /* @__PURE__ */ new Map();
				for (const [id, value] of status) if (value.running !== void 0) statusRunning.set(id, value.running);
				for (const id of inList) if (statusRunning.get(id) ?? list.byId[id]?.running ?? false) {
					activeSessions.add(id);
					if (!runningSince.has(id)) runningSince.set(id, now);
				}
				syncJobWatchers(cfg.allSessions ? inList : activeSessions);
				syncErrorWatchers();
				const next = toSnapshotView(list, status, jobs.state.getSnapshot());
				latestSnapshot = next;
				if (list.phase !== "ready") {
					prev = next;
					syncTitleBadge();
					return;
				}
				if (!inited) {
					prev = next;
					inited = true;
					syncTitleBadge();
					return;
				}
				const events = diffCompletions(prev, next);
				prev = next;
				for (const [id, row] of Object.entries(next.sessions)) if (!row.running && events.every((event) => !(event.kind === "turn" && event.sessionId === id))) runningSince.delete(id);
				for (const id of [...trackedWatchdogIds]) if (next.sessions[id] === void 0) {
					trackedWatchdogIds.delete(id);
					watchdog.removeSession(id);
				}
				for (const [id, row] of Object.entries(next.sessions)) {
					if (cfg.ignoreSubagents && row.isSubagent) continue;
					trackedWatchdogIds.add(id);
					const meta = {
						title: row.title,
						cwd: row.cwd
					};
					if (row.running) watchdog.markRunning(id, meta);
					else watchdog.markIdle(id);
					if (row.pending !== void 0) watchdog.markPending(id, row.pending.key, row.pending.kind, meta);
					else watchdog.clearPending(id);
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
					if (event.kind === "turn") {
						const startedAt = runningSince.get(event.sessionId);
						runningSince.delete(event.sessionId);
						if (startedAt !== void 0) event.durationMs = Math.max(0, now - startedAt);
					}
					if (event.kind !== "job" && cfg.ignoreSubagents && isSubagent) continue;
					if (event.kind === "turn") {
						const failedRecently = now - (recentFailureAt.get(event.sessionId) ?? -Infinity) <= FAILURE_COALESCE_MS;
						const liveError = sessions.binding(event.sessionId)?.session.getSnapshot().lastAgentError;
						if (failedRecently || liveError !== void 0 && liveError !== null) continue;
					}
					if (!cfg.enabled) continue;
					if (event.kind === "turn" && !cfg.turn) continue;
					if (event.kind === "review" && !cfg.review) continue;
					if (event.kind === "failure" && !cfg.failure) continue;
					if (event.kind === "job") {
						const failed = event.job.status === "failed" || event.job.status === "killed";
						if (failed && !cfg.failure) continue;
						if (!failed && !cfg.job) continue;
					}
					if (isMutedSession(cfg, event.sessionId)) continue;
					const decision = evaluateRules(toRuleInput(event), {
						minDurationSeconds: cfg.minDurationSeconds,
						rules: cfg.rules
					});
					if (!decision.allow) continue;
					if (isQuietTime(cfg) && !decision.bypassQuiet) continue;
					if (!focused && (event.kind === "turn" || event.kind === "review")) unfocusedFinishedIds.add(event.sessionId);
					dispatchEvent(event, cfg, decision, isMain);
				}
				syncTitleBadge();
			};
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
				} finally {
					reconciling = false;
				}
				if (queued) {
					queued = false;
					reconcile();
				}
			};
			ctx.effect(() => {
				const disposeAudioUnlock = ensureAudioUnlock();
				const unsubscribers = [
					sessions.list.subscribe(reconcile),
					ui.sessionStatus.subscribe(reconcile),
					jobs.state.subscribe(reconcile),
					subscribeSettings(() => {
						reconcile();
						syncTitleBadge();
					})
				];
				const onWindowFocusChange = () => {
					syncTitleBadge();
					if (!isWindowFocused()) {
						if (awaySince === null) awaySince = Date.now();
						return;
					}
					ackFocusedMainSessions();
					if (awaySince === null) return;
					const leftAt = awaySince;
					awaySince = null;
					const cfg = getSettings();
					if (!cfg.enabled) return;
					const awayEntries = getInboxEntries().filter((entry) => entry.status === "unread" && entry.createdAt >= leftAt);
					if (awayEntries.length < 2) return;
					const digest = buildCatchUpDigest(awayEntries, 3);
					const lang = activeLocaleLang();
					const parts = [];
					if (digest.counts.failure > 0) parts.push(lang === "zh" ? `${digest.counts.failure} 失败` : `${digest.counts.failure} failed`);
					if (digest.counts.anomaly > 0) parts.push(lang === "zh" ? `${digest.counts.anomaly} 异常` : `${digest.counts.anomaly} anomaly`);
					if (digest.counts.review > 0) parts.push(lang === "zh" ? `${digest.counts.review} 审核` : `${digest.counts.review} review`);
					if (digest.counts.job > 0) parts.push(lang === "zh" ? `${digest.counts.job} 后台` : `${digest.counts.job} job`);
					if (digest.counts.turn > 0) parts.push(lang === "zh" ? `${digest.counts.turn} 完成` : `${digest.counts.turn} turn`);
					const highlightsText = digest.highlights.map((item) => item.body || item.title).filter((item) => item !== "").slice(0, 3).join(" · ");
					const countPrefix = lang === "zh" ? `${digest.totalUnread} 条未读` : `${digest.totalUnread} unread`;
					const summaryLine = parts.length > 0 ? `${countPrefix}（${parts.join(lang === "zh" ? "、" : ", ")}）` : countPrefix;
					const bodyText = highlightsText !== "" ? `${summaryLine} — ${highlightsText}` : summaryLine;
					const digestTitle = t("settings.digestAwayTitle");
					const digestSessionId = digest.highlights[0]?.sessionId ?? "digest";
					notifyEvent(digest.counts.failure > 0 ? {
						kind: "failure",
						sessionId: digestSessionId,
						title: digestTitle,
						message: bodyText
					} : {
						kind: "turn",
						sessionId: digestSessionId,
						title: digestTitle
					}, {
						...optionsFor(cfg),
						toast: true,
						browser: false,
						sound: "off",
						templateTitle: digestTitle,
						templateBody: bodyText
					}, t);
				};
				const hasWindow = typeof window !== "undefined" && typeof window.addEventListener === "function";
				const hasDoc = typeof document !== "undefined" && typeof document.addEventListener === "function";
				if (hasWindow) {
					window.addEventListener("focus", onWindowFocusChange);
					window.addEventListener("blur", onWindowFocusChange);
				}
				if (hasDoc) document.addEventListener("visibilitychange", onWindowFocusChange);
				const titleEl = typeof document !== "undefined" ? document.querySelector("title") : null;
				const titleObserver = titleEl !== null && typeof MutationObserver === "function" ? new MutationObserver(() => {
					if (!titleSyncing && latestSnapshot !== null) syncTitleBadge();
				}) : null;
				if (titleObserver !== null && titleEl !== null) titleObserver.observe(titleEl, {
					childList: true,
					characterData: true,
					subtree: true
				});
				const watchdogTimer = setInterval(() => watchdog.tick(), WATCHDOG_TICK_MS);
				reconcile();
				return () => {
					clearInterval(watchdogTimer);
					watchdog.clear();
					trackedWatchdogIds.clear();
					disposeAudioUnlock();
					for (const unsubscribe of unsubscribers) unsubscribe();
					if (hasWindow) {
						window.removeEventListener("focus", onWindowFocusChange);
						window.removeEventListener("blur", onWindowFocusChange);
					}
					if (hasDoc) document.removeEventListener("visibilitychange", onWindowFocusChange);
					titleObserver?.disconnect();
					if (appliedTitleBadge && typeof document !== "undefined" && typeof document.title === "string") {
						const clean = stripTitleBadge(document.title);
						if (document.title !== clean) {
							titleSyncing = true;
							try {
								document.title = clean;
							} finally {
								titleSyncing = false;
							}
						}
						appliedTitleBadge = false;
					}
					for (const stop of jobWatchers.values()) stop();
					jobWatchers.clear();
					for (const unsubscribe of errorUnsubs.values()) unsubscribe();
					errorUnsubs.clear();
					errorSeen.clear();
					unfocusedFinishedIds.clear();
					recentFailureAt.clear();
					runningSince.clear();
					deliveryCoalescer.dispose();
				};
			}, "task-notify: watcher");
		}
		//#endregion
		exports.apply = apply;
		exports.inject = inject;
		exports.optionsFor = optionsFor;
		return module.exports;
	}
});

//# sourceMappingURL=client.js.map