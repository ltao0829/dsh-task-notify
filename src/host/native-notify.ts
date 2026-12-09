/**
 * Cross-platform native OS notification dispatcher for the host backend:
 * - Linux: `notify-send` with `gdbus` D-Bus fallback on ENOENT
 * - macOS: `osascript` via argv parameters (no shell or AppleScript interpolation)
 * - Windows: WinRT Toast via PowerShell reading `DSH_TN_TITLE`/`DSH_TN_BODY` env vars
 * @module @ltao0829/dsh-task-notify/host/native-notify
 */

import { spawn } from 'node:child_process'
import type { NativeNotifyBackend } from '../shared/bridge.ts'

export type SupportedNativePlatform = 'linux' | 'darwin' | 'win32'

const TITLE_MAX_CHARS = 256
const BODY_MAX_CHARS = 1024

const MACOS_SCRIPT = [
  'on run argv',
  '  display notification (item 2 of argv) with title (item 1 of argv)',
  'end run',
].join('\n')

const WIN32_TOAST_SCRIPT = [
  '$ErrorActionPreference = "Stop"',
  'try {',
  '  $title = [System.Security.SecurityElement]::Escape([string]$env:DSH_TN_TITLE)',
  '  $body = [System.Security.SecurityElement]::Escape([string]$env:DSH_TN_BODY)',
  '  [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null',
  '  [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null',
  '  $xml = New-Object Windows.Data.Xml.Dom.XmlDocument',
  '  $xml.LoadXml("<toast><visual><binding template=`"ToastGeneric`"><text>$title</text><text>$body</text></binding></visual></toast>")',
  '  $toast = New-Object Windows.UI.Notifications.ToastNotification $xml',
  '  try {',
  '    [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier("DeepSeek Harness").Show($toast)',
  '  } catch {',
  '    [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier("{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe").Show($toast)',
  '  }',
  '} catch {}',
].join('; ')

/** Strip NUL bytes and bound string length before handing text to OS notification APIs. */
function sanitizeNotificationText(value: string, maxChars: number): string {
  return value.replace(/\u0000/g, '').slice(0, maxChars)
}

/** Whether `platform` has a built-in native notification dispatcher. */
export function isSupportedNativePlatform(platform: string): platform is SupportedNativePlatform {
  return platform === 'linux' || platform === 'darwin' || platform === 'win32'
}

/** Primary native backend identifier for `platform`. */
export function nativeBackendForPlatform(platform: string): NativeNotifyBackend {
  if (platform === 'linux') return 'notify-send'
  if (platform === 'darwin') return 'osascript'
  if (platform === 'win32') return 'powershell'
  return 'unsupported'
}

/** Dispatch a Linux desktop notification via D-Bus when `notify-send` is absent. */
function sendDbusNotification(title: string, body: string): void {
  try {
    const child = spawn(
      'gdbus',
      [
        'call',
        '--session',
        '--dest',
        'org.freedesktop.Notifications',
        '--object-path',
        '/org/freedesktop/Notifications',
        '--method',
        'org.freedesktop.Notifications.Notify',
        'dsh',
        '0',
        '',
        title,
        body,
        '[]',
        '{}',
        '6000',
      ],
      { stdio: 'ignore' },
    )
    child.on('error', () => {})
  } catch {
    // Missing gdbus or session bus: degrade silently.
  }
}

function sendLinuxNotification(title: string, body: string): { ok: boolean; backend: NativeNotifyBackend } {
  try {
    const child = spawn('notify-send', ['-a', 'dsh', '-t', '6000', title, body], { stdio: 'ignore' })
    child.on('error', (err) => {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        sendDbusNotification(title, body)
      }
    })
    return { ok: true, backend: 'notify-send' }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      sendDbusNotification(title, body)
      return { ok: true, backend: 'gdbus' }
    }
    return { ok: false, backend: 'notify-send' }
  }
}

function sendMacNotification(title: string, body: string): { ok: boolean; backend: NativeNotifyBackend } {
  try {
    const child = spawn('osascript', ['-e', MACOS_SCRIPT, '--', title, body], { stdio: 'ignore' })
    child.on('error', () => {})
    return { ok: true, backend: 'osascript' }
  } catch {
    return { ok: false, backend: 'osascript' }
  }
}

function sendWindowsNotification(title: string, body: string): { ok: boolean; backend: NativeNotifyBackend } {
  try {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', WIN32_TOAST_SCRIPT],
      {
        stdio: 'ignore',
        windowsHide: true,
        env: {
          ...process.env,
          DSH_TN_TITLE: title,
          DSH_TN_BODY: body,
        },
      },
    )
    child.on('error', () => {})
    return { ok: true, backend: 'powershell' }
  } catch {
    return { ok: false, backend: 'powershell' }
  }
}

/**
 * Send one native OS notification using the host platform's built-in channel.
 * Failures degrade silently so host task execution is never disrupted.
 */
export function sendNativeNotification(
  title: string,
  body: string,
  platform: string = process.platform,
): { ok: boolean; backend: NativeNotifyBackend } {
  const safeTitle = sanitizeNotificationText(title, TITLE_MAX_CHARS)
  const safeBody = sanitizeNotificationText(body, BODY_MAX_CHARS)
  if (platform === 'linux') return sendLinuxNotification(safeTitle, safeBody)
  if (platform === 'darwin') return sendMacNotification(safeTitle, safeBody)
  if (platform === 'win32') return sendWindowsNotification(safeTitle, safeBody)
  return { ok: false, backend: 'unsupported' }
}
