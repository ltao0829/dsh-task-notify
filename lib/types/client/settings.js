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
    ignoreSubagents: true,
    browser: true,
    titleBadge: true,
    focusPolicy: 'always',
    soundMode: 'off',
    soundUrl: '',
    volume: 1,
    toastPosition: 'bottom-right',
    toastSeconds: 5,
    templateTitle: '',
    templateBody: '',
    quietEnabled: false,
    quietFrom: '22:00',
    quietTo: '08:00',
    mutedSessions: [],
};
/** Return a fresh copy of the default settings snapshot. */
export function defaultSettings() {
    return { ...DEFAULTS, mutedSessions: [] };
}
/** Current storage key — the record shape is defined by {@link TaskNotifySettings}. */
const STORAGE_KEY = 'dsh.taskNotify.v3';
/**
 * Retired v2 record: the eight booleans with the same names and semantics as
 * today. Read once for the v2 → v3 migration, then removed.
 */
const LEGACY_KEY = 'dsh.taskNotify.v2';
export const SETTINGS_EXPORT_FORMAT = 'dsh-task-notify-settings';
export const SETTINGS_EXPORT_SCHEMA_VERSION = 1;
export const SETTINGS_IMPORT_MAX_BYTES = 128 * 1024;
const SOUND_MODES = ['off', 'single', 'double', 'chime', 'custom'];
const TOAST_POSITIONS = ['bottom-right', 'bottom-left', 'top-right', 'top-left'];
const FOCUS_POLICIES = ['always', 'background-session', 'unfocused'];
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;
const MAX_SOUND_URL_LENGTH = 2048;
/**
 * Validate whether a custom audio URL is safe to hand to `<audio>`.
 * Empty/whitespace strings are treated as valid (they fall back to two-tone).
 */
export function isSafeSoundUrl(url) {
    if (typeof url !== 'string')
        return false;
    const trimmed = url.trim();
    if (trimmed === '')
        return true;
    if (trimmed.length > MAX_SOUND_URL_LENGTH || CONTROL_CHARS_RE.test(trimmed))
        return false;
    if (trimmed.startsWith('//'))
        return false;
    if (/^data:audio\//i.test(trimmed))
        return true;
    if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
        try {
            const parsed = new URL(trimmed);
            return parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'blob:';
        }
        catch {
            return false;
        }
    }
    return true;
}
/** Coerce a stored boolean, falling back to the default for non-boolean junk. */
function bool(value, fallback) {
    return typeof value === 'boolean' ? value : fallback;
}
/** Coerce a stored string, falling back to the default for non-string junk. */
function str(value, fallback) {
    return typeof value === 'string' ? value : fallback;
}
/** Clamp a stored number into `min`–`max`, falling back when absent or junk. */
function num(value, fallback, min, max) {
    const parsed = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
    return Math.min(max, Math.max(min, parsed));
}
function whitelist(value, allowed, fallback) {
    return allowed.includes(value) ? value : fallback;
}
/** Trim, drop blanks, and deduplicate session id arrays while preserving order. */
function normalizeMutedSessions(value) {
    if (!Array.isArray(value))
        return [];
    const seen = new Set();
    const out = [];
    for (const item of value) {
        if (typeof item !== 'string')
            continue;
        const trimmed = item.trim();
        if (trimmed === '' || seen.has(trimmed))
            continue;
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
        ignoreSubagents: bool(parsed.ignoreSubagents, DEFAULTS.ignoreSubagents),
        browser: bool(parsed.browser, DEFAULTS.browser),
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
    };
}
/** Map the retired v2 record onto the v3 shape: the boolean sound toggle becomes its mode. */
function migrateV2(parsed) {
    return sanitize({ ...parsed, soundMode: parsed.sound === true ? 'double' : 'off' });
}
function parse(raw, legacy) {
    if (raw === null)
        return defaultSettings();
    try {
        const parsed = JSON.parse(raw);
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
            return defaultSettings();
        return legacy ? migrateV2(parsed) : sanitize(parsed);
    }
    catch {
        return defaultSettings();
    }
}
function load() {
    if (typeof localStorage === 'undefined')
        return defaultSettings();
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw !== null)
            return parse(raw, false);
        // First run on v3: carry a v2 record over (toggles preserved, the sound
        // boolean becomes its mode), then retire the old key.
        const legacy = localStorage.getItem(LEGACY_KEY);
        if (legacy === null)
            return defaultSettings();
        const migrated = parse(legacy, true);
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(migrated));
            localStorage.removeItem(LEGACY_KEY);
        }
        catch {
            // Migration is best-effort; the in-memory value still works this session.
        }
        return migrated;
    }
    catch {
        return defaultSettings();
    }
}
let current = load();
const listeners = new Set();
function emit() {
    for (const listener of [...listeners])
        listener();
}
function persist() {
    if (typeof localStorage === 'undefined')
        return;
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(current));
    }
    catch {
        // Best effort; the in-memory value still works for this session.
    }
}
// Keep multiple open browser tabs/windows in sync when settings change elsewhere.
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('storage', (event) => {
        if (event.key !== null && event.key !== STORAGE_KEY)
            return;
        current = load();
        emit();
    });
}
/** Read the current settings snapshot (stable reference until a change). */
export function getSettings() {
    return current;
}
/** POST target of the host native backend's settings bridge. */
const NATIVE_BRIDGE_PATH = '/api/task-notify/settings';
/** Best-effort push of the current settings to the host native backend. */
function pushSettingsToNative(settings) {
    if (typeof fetch !== 'function')
        return;
    try {
        void Promise.resolve(fetch(NATIVE_BRIDGE_PATH, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ settings }),
        })).catch(() => { });
    }
    catch {
        // No bridge (headless host) or transient failure; local behavior continues.
    }
}
/** Set one field, sanitize, persist, sync to native host if present, and notify subscribers. */
export function setSetting(key, value) {
    current = sanitize({ ...current, [key]: value });
    persist();
    pushSettingsToNative(current);
    emit();
}
/** Apply a partial settings patch atomically, sanitize, persist, sync to native host if present, and notify once. */
export function setSettings(patch) {
    current = sanitize({ ...current, ...patch });
    persist();
    pushSettingsToNative(current);
    emit();
}
/** Restore every setting to its documented default. */
export function resetSettings() {
    current = defaultSettings();
    persist();
    pushSettingsToNative(current);
    emit();
}
/** Export the current settings as a formatted JSON envelope (matches Powertools transfer style). */
export function exportSettingsJson() {
    return `${JSON.stringify({
        format: SETTINGS_EXPORT_FORMAT,
        schemaVersion: SETTINGS_EXPORT_SCHEMA_VERSION,
        exportedAt: new Date().toISOString(),
        settings: current,
    }, null, 2)}\n`;
}
/** Validate and import a JSON settings backup, returning structured error codes on failure. */
export function importSettingsJson(rawText) {
    if (typeof rawText !== 'string' || rawText.trim() === '') {
        return { ok: false, code: 'empty-file' };
    }
    const bytes = typeof TextEncoder === 'function'
        ? new TextEncoder().encode(rawText).length
        : rawText.length;
    if (bytes > SETTINGS_IMPORT_MAX_BYTES) {
        return { ok: false, code: 'too-large' };
    }
    let parsed;
    try {
        parsed = JSON.parse(rawText);
    }
    catch {
        return { ok: false, code: 'invalid-json' };
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ok: false, code: 'invalid-data' };
    }
    const envelope = parsed;
    if (envelope.format !== SETTINGS_EXPORT_FORMAT) {
        return { ok: false, code: 'invalid-format' };
    }
    if (envelope.schemaVersion !== SETTINGS_EXPORT_SCHEMA_VERSION) {
        return { ok: false, code: 'unsupported-version' };
    }
    const rawSettings = envelope.settings;
    if (rawSettings === null || typeof rawSettings !== 'object' || Array.isArray(rawSettings)) {
        return { ok: false, code: 'missing-settings' };
    }
    const next = sanitize(rawSettings);
    current = next;
    persist();
    pushSettingsToNative(current);
    emit();
    return { ok: true, settings: next };
}
/** Subscribe to settings changes; returns the disposer. */
export function subscribeSettings(listener) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}
/** `HH:MM` → minutes since midnight, or `null` when malformed. */
function parseClock(value) {
    const match = /^(\d{2}):(\d{2})$/.exec(value);
    if (match === null)
        return null;
    const hours = Number(match[1]);
    const minutes = Number(match[2]);
    if (hours > 23 || minutes > 59)
        return null;
    return hours * 60 + minutes;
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
export function isQuietTime(settings, now = new Date()) {
    if (!settings.quietEnabled)
        return false;
    const from = parseClock(settings.quietFrom);
    const to = parseClock(settings.quietTo);
    if (from === null || to === null || from === to)
        return false;
    const minutes = now.getHours() * 60 + now.getMinutes();
    return from < to ? minutes >= from && minutes < to : minutes >= from || minutes < to;
}
