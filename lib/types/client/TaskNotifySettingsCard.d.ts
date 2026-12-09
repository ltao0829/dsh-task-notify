/**
 * The task-notify settings page: Powertools-inspired grouped cards over the
 * localStorage-backed settings store, contributed to the Plugins settings
 * section's `settings.plugins.tab` seat.
 *
 * Uses native controls + CSS Modules styled with DSH 0.2 theme tokens so the
 * client bundle never requires any module outside `build/platform-modules.json`.
 */
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import { type TaskNotifySettings } from './settings.ts';
export type { TaskNotifySettings };
/** Props the renderer binds for the task-notify settings page. */
export type TaskNotifySettingsCardProps = PropsRuntime<'settings.plugins.tab'> & PropsLocale<'task-notify'>;
export interface RecentSessionItem {
    id: string;
    title: string;
}
/**
 * Render the task-notify settings page.
 * @param props - runtime hooks and locale copy injected by the slot renderer.
 * @returns the settings page body.
 */
export declare function TaskNotifySettingsCard(props: TaskNotifySettingsCardProps): import("react").JSX.Element;
//# sourceMappingURL=TaskNotifySettingsCard.d.ts.map