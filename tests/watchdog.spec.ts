/**
 * Unit tests for Stage 4: non-destructive runtime anomaly watchdog state machine.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  clampCompactionBurst,
  clampPendingStaleMinutes,
  clampStallMinutes,
  clampToolErrorStreak,
  createSessionWatchdog,
  type AnomalyAlert,
  type WatchdogConfig,
} from '../src/shared/watchdog.ts'

describe('runtime anomaly watchdog', () => {
  it('clamps watchdog thresholds safely with defaults on non-finite input', () => {
    expect(clampStallMinutes('bad')).toBe(10)
    expect(clampStallMinutes(-1)).toBe(0)
    expect(clampStallMinutes(999)).toBe(120)
    expect(clampToolErrorStreak('bad')).toBe(4)
    expect(clampToolErrorStreak(50)).toBe(20)
    expect(clampCompactionBurst(undefined)).toBe(3)
    expect(clampCompactionBurst(25)).toBe(10)
    expect(clampPendingStaleMinutes(null)).toBe(5)
    expect(clampPendingStaleMinutes(120)).toBe(60)
  })

  it('detects running stalls once per silence window and recovers on activity', () => {
    let clock = 0
    const alerts: AnomalyAlert[] = []
    const cfg: WatchdogConfig = {
      enabled: true,
      stallMinutes: 5,
      toolErrorStreak: 4,
      compactionBurst: 3,
      pendingStaleMinutes: 5,
    }
    const wd = createSessionWatchdog({
      getConfig: () => cfg,
      now: () => clock,
      onAlert: (alert) => alerts.push(alert),
    })

    wd.markRunning('s1', { title: 'Refactor', cwd: '/repo/app' })
    expect(wd.snapshot().trackedRunning).toBe(1)

    clock = 4 * 60_000
    wd.tick()
    expect(alerts).toHaveLength(0)

    clock = 5 * 60_000
    wd.tick()
    expect(alerts).toHaveLength(1)
    expect(alerts[0]).toMatchObject({
      anomalyKind: 'stall',
      sessionId: 's1',
      title: 'Refactor',
      cwd: '/repo/app',
    })

    // Repeated ticks stay silent while already alerted.
    clock = 7 * 60_000
    wd.tick()
    expect(alerts).toHaveLength(1)

    // Activity resets timer and clears stallAlerted; stopping removes session.
    wd.recordActivity('s1')
    clock = 13 * 60_000
    wd.tick()
    expect(alerts).toHaveLength(2)

    wd.markIdle('s1')
    expect(wd.snapshot().trackedRunning).toBe(0)
  })

  it('detects tool error streaks, resets on success, and alerts on compaction bursts', () => {
    let clock = 1000
    const alerts: AnomalyAlert[] = []
    const cfg: WatchdogConfig = {
      enabled: true,
      stallMinutes: 10,
      toolErrorStreak: 3,
      compactionBurst: 2,
      pendingStaleMinutes: 5,
    }
    const wd = createSessionWatchdog({
      getConfig: () => cfg,
      now: () => clock,
      onAlert: (alert) => alerts.push(alert),
    })

    wd.recordToolResult('s1', { isError: true, toolName: 'bash', reason: 'exit 1' })
    wd.recordToolResult('s1', { isError: true, toolName: 'bash', reason: 'exit 1' })
    // Success resets streak cleanly.
    wd.recordToolResult('s1', { isError: false, toolName: 'bash' })
    wd.recordToolResult('s1', { isError: true, toolName: 'bash', reason: 'exit 2' })
    expect(alerts).toHaveLength(0)

    wd.recordToolResult('s1', { isError: true, toolName: 'bash', reason: 'exit 2' })
    wd.recordToolResult('s1', { isError: true, toolName: 'bash', reason: 'exit 2' })
    expect(alerts).toHaveLength(1)
    expect(alerts[0]).toMatchObject({
      anomalyKind: 'tool-loop',
      sessionId: 's1',
    })
    expect(alerts[0]!.message).toContain('3 consecutive tool errors')

    // Compaction burst alert fires once per turn upon hitting threshold.
    wd.recordCompaction('s1', { title: 'Long task' })
    expect(alerts).toHaveLength(1)
    wd.recordCompaction('s1', { title: 'Long task' })
    wd.recordCompaction('s1', { title: 'Long task' })
    expect(alerts).toHaveLength(2)
    expect(alerts[1]!.anomalyKind).toBe('compaction-loop')

    clock += 1000
    wd.clear()
    expect(wd.snapshot()).toEqual({ trackedRunning: 0, trackedPending: 0 })
  })

  it('tracks pending approval wait timeouts and clears when resolved or replaced', () => {
    let clock = 0
    const onAlert = vi.fn()
    const cfg: WatchdogConfig = {
      enabled: true,
      stallMinutes: 0,
      toolErrorStreak: 0,
      compactionBurst: 0,
      pendingStaleMinutes: 2,
    }
    const wd = createSessionWatchdog({
      getConfig: () => cfg,
      now: () => clock,
      onAlert,
    })

    wd.markPending('s1', 'req-1', 'approval', { title: 'Deploy' })
    clock = 60_000
    wd.markPending('s1', 'req-1', 'approval', { title: 'Deploy' })
    expect(wd.snapshot().trackedPending).toBe(1)

    clock = 120_000
    wd.tick()
    expect(onAlert).toHaveBeenCalledTimes(1)
    expect(onAlert.mock.calls[0]![0]).toMatchObject({
      anomalyKind: 'pending-stale',
      sessionId: 's1',
      title: 'Deploy',
    })

    // Replacing key starts fresh timer.
    wd.markPending('s1', 'req-2', 'question')
    clock = 180_000
    wd.tick()
    expect(onAlert).toHaveBeenCalledTimes(1)

    // Resolving pending cancels cleanly.
    wd.clearPending('s1')
    clock = 400_000
    wd.tick()
    expect(onAlert).toHaveBeenCalledTimes(1)

    // Disabled config suppresses ticks.
    cfg.enabled = false
    wd.markPending('s1', 'req-3', 'plan-review')
    clock = 1_000_000
    wd.tick()
    expect(onAlert).toHaveBeenCalledTimes(1)
    wd.removeSession('s1')
    expect(wd.snapshot().trackedPending).toBe(0)
  })
})
