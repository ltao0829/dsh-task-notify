/**
 * Reminder rendering — a self-contained DOM toast (with tone accent, SVG icon,
 * close button, and hover-pausable progress bar) plus optional browser
 * (OS-level) notification and a configurable sound.
 *
 * No React and no slot dependency: the toast mounts directly on document.body
 * so a reminder still works on screens with no Conversation seat (no Session
 * selected, settings panel open, and so on).
 *
 * Every option degrades quietly: a bad template falls back to the built-in
 * copy, a broken or unsafe custom sound falls back to tone/silence, and every
 * rendered string goes through `textContent`, so a template can never inject
 * markup.
 * @module @ltao0829/dsh-task-notify/client/notify
 */
import type { CompletionEvent } from '../detect.ts';
import { type OsChannelMode } from '../shared/bridge.ts';
import { type SoundMode, type ToastPosition } from './settings.ts';
import type { TaskNotifyTranslate } from './locales.ts';
/** Visual severity tone for a reminder toast. */
export type NotifyTone = 'success' | 'info' | 'warning' | 'error';
/** Resolved notification payload shared between live toasts and UI previews. */
export interface ResolvedNotification {
    event: CompletionEvent;
    tone: NotifyTone;
    title: string;
    body: string;
}
/** Notification channels and presentation options the watcher may use. */
export interface NotifyOptions {
    /** Whether to show an in-page toast (`true` unless explicitly `false`). */
    toast?: boolean;
    /** Whether to send an OS-level notification (browser Notification or host native). */
    browser: boolean;
    /** Preferred OS notification channel (`auto` deduplicates host vs browser). */
    osChannel?: OsChannelMode;
    /** Whether the host bridge reported native OS notification support. */
    hostNativeAvailable?: boolean;
    /** Which sound to play (`'off'` plays nothing). */
    sound: SoundMode;
    /** Audio URL for `sound: 'custom'`; an empty or unsafe URL falls back to the built-in two-tone. */
    soundUrl?: string;
    /** Sound volume `0`–`1`; out-of-range or junk values are clamped. */
    volume?: number;
    /** Screen corner the toasts dock to. */
    toastPosition?: ToastPosition;
    /** Seconds a toast stays on screen, clamped to `3`–`15`. */
    toastSeconds?: number;
    /** Title template; empty or blank uses the built-in localized title. */
    templateTitle?: string;
    /** Body template; empty or blank uses the built-in localized body. */
    templateBody?: string;
}
/** Pluggable delivery channel signature. */
export type NotifyChannel = (notification: ResolvedNotification, options: NotifyOptions) => void;
/** Derive visual severity tone from a completion event. */
export declare function toneOf(event: CompletionEvent): NotifyTone;
/** Resolve title, body, and tone for a completion event given user options. */
export declare function resolveNotification(event: CompletionEvent, options: Pick<NotifyOptions, 'templateTitle' | 'templateBody'>, t: TaskNotifyTranslate): ResolvedNotification;
/** Fire every enabled channel for one completion event. */
export declare function notifyEvent(event: CompletionEvent, options: NotifyOptions, t: TaskNotifyTranslate): void;
/** Dismiss all active toasts and remove the toast host container. */
export declare function clearToasts(): void;
/** Whether the current browser page is served from a local loopback host. */
export declare function isCurrentOriginLoopback(): boolean;
/**
 * Whether this browser half should emit a Web `Notification` given channel
 * preference, host native availability, and loopback origin check.
 */
export declare function willUseBrowserNotification(options: Pick<NotifyOptions, 'browser' | 'osChannel' | 'hostNativeAvailable'>): boolean;
/**
 * Request browser-notification permission. Must be called from a user gesture
 * (the settings card's save handler does this when the toggle is enabled).
 * @returns the resulting permission state.
 */
export declare function requestBrowserNotificationPermission(): Promise<NotificationPermission>;
/** Preview a sound directly from the settings UI. */
export declare function previewSound(mode: SoundMode, volume: number, url: string): void;
/** Fire a realistic sample notification so the user can test toast, OS alert, and audio. */
export declare function previewNotification(options: NotifyOptions, t: TaskNotifyTranslate): void;
/**
 * Unlock audio on the first user gesture. Web Audio starts suspended until a
 * gesture, so a reminder that fires before the user has clicked would
 * otherwise be silent even after they enable the sound toggle.
 * @returns a disposer removing the gesture listeners if torn down early.
 */
export declare function ensureAudioUnlock(): () => void;
//# sourceMappingURL=notify.d.ts.map