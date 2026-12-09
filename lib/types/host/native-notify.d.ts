/**
 * Cross-platform native OS notification dispatcher for the host backend:
 * - Linux: `notify-send` with `gdbus` D-Bus fallback on ENOENT
 * - macOS: `osascript` via argv parameters (no shell or AppleScript interpolation)
 * - Windows: WinRT Toast via PowerShell reading `DSH_TN_TITLE`/`DSH_TN_BODY` env vars
 * @module @ltao0829/dsh-task-notify/host/native-notify
 */
import type { NativeNotifyBackend } from '../shared/bridge.ts';
export type SupportedNativePlatform = 'linux' | 'darwin' | 'win32';
/** Whether `platform` has a built-in native notification dispatcher. */
export declare function isSupportedNativePlatform(platform: string): platform is SupportedNativePlatform;
/** Primary native backend identifier for `platform`. */
export declare function nativeBackendForPlatform(platform: string): NativeNotifyBackend;
/**
 * Send one native OS notification using the host platform's built-in channel.
 * Failures degrade silently so host task execution is never disrupted.
 */
export declare function sendNativeNotification(title: string, body: string, platform?: string): {
    ok: boolean;
    backend: NativeNotifyBackend;
};
//# sourceMappingURL=native-notify.d.ts.map