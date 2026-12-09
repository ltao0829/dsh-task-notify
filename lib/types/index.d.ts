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
import type { Context } from '@deepseek-ai/cordis';
/** Stable cordis plugin name (matches the cordis.patch.yml insert id). */
export declare const name = "task-notify";
/** No required host services; the bridge mounts whenever `connection` is present. */
export declare const inject: readonly [];
/**
 * Host entrypoint: unified native OS notification backend and bridge routes.
 * Stays inert when passed a stub context without Cordis hooks.
 * @param ctx - host plugin context.
 */
export declare function apply(ctx: Context): void;
//# sourceMappingURL=index.d.ts.map