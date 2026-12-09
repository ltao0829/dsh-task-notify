/**
 * Comprehensive unit tests for the Stage 2 conditional filtering & routing engine.
 */
import { describe, expect, it } from 'vitest'
import {
  clampMinDurationSeconds,
  createPresetRule,
  decisionForAction,
  evaluateRules,
  formatDuration,
  matchesCwdPattern,
  matchesKeywordPattern,
  normalizePathForMatch,
  pathBasename,
  sanitizeRoutingRules,
  type RoutingRule,
} from '../src/shared/rules.ts'

describe('routing rules pure helpers', () => {
  it('clamps min-duration thresholds safely and normalizes paths', () => {
    expect(clampMinDurationSeconds(-5)).toBe(0)
    expect(clampMinDurationSeconds('abc')).toBe(0)
    expect(clampMinDurationSeconds(Number.POSITIVE_INFINITY)).toBe(0)
    expect(clampMinDurationSeconds(42.6)).toBe(43)
    expect(clampMinDurationSeconds(99999)).toBe(3600)
    expect(clampMinDurationSeconds(5000, 86400)).toBe(5000)

    expect(normalizePathForMatch(' C:\\Users\\Dev\\Project ')).toBe('c:/users/dev/project')
    expect(pathBasename('C:\\Users\\Dev\\Project\\')).toBe('Project')
    expect(pathBasename('/tmp/work/')).toBe('work')
    expect(pathBasename('   ')).toBe('')
    expect(pathBasename(undefined)).toBe('')
  })

  it('formats elapsed durations cleanly across ranges', () => {
    expect(formatDuration(undefined)).toBe('')
    expect(formatDuration(-10)).toBe('')
    expect(formatDuration(400)).toBe('<1s')
    expect(formatDuration(12_000)).toBe('12s')
    expect(formatDuration(120_000)).toBe('2m')
    expect(formatDuration(125_000)).toBe('2m 5s')
    expect(formatDuration(3_600_000)).toBe('1h')
    expect(formatDuration(3_665_000)).toBe('1h 1m')
  })

  it('matches cwd substring and wildcard patterns across POSIX and Windows paths', () => {
    expect(matchesCwdPattern('/tmp/anything', undefined)).toBe(true)
    expect(matchesCwdPattern('/tmp/anything', '  , ; ')).toBe(true)
    expect(matchesCwdPattern(undefined, '*/sandbox/*')).toBe(false)
    expect(matchesCwdPattern('', 'prod')).toBe(false)

    expect(matchesCwdPattern('C:\\Users\\alice\\sandbox\\demo', '*/sandbox/*')).toBe(true)
    expect(matchesCwdPattern('C:\\Users\\alice\\prod-api', '*/sandbox/*, *-api')).toBe(true)
    expect(matchesCwdPattern('/home/bob/work/repo', 'sandbox; *work/repo')).toBe(true)
    expect(matchesCwdPattern('/home/bob/work/repo', 'prod; *-other')).toBe(false)
  })

  it('matches keywords across title, error message, and job fields case-insensitively', () => {
    expect(matchesKeywordPattern({ kind: 'turn', sessionId: 's1' }, '')).toBe(true)
    expect(matchesKeywordPattern({ kind: 'turn', sessionId: 's1' }, ' , ')).toBe(true)
    expect(matchesKeywordPattern({ kind: 'turn', sessionId: 's1' }, 'panic')).toBe(false)

    expect(matchesKeywordPattern({
      kind: 'failure',
      sessionId: 's1',
      title: 'Deploy service',
      message: 'ETIMEDOUT connecting to upstream',
    }, 'panic, ETIMEDOUT')).toBe(true)

    expect(matchesKeywordPattern({
      kind: 'job',
      sessionId: 's1',
      jobKind: 'pwsh',
      jobLabel: 'vitest coverage',
      jobStatus: 'failed',
    }, 'coverage')).toBe(true)
  })

  it('sanitizes untrusted routing rule arrays, deduplicates IDs, and caps rule count', () => {
    expect(sanitizeRoutingRules('not-array')).toEqual([])

    const longList = Array.from({ length: 40 }, (_, i) => ({
      id: i < 2 ? 'dup' : '',
      name: `Rule ${i}`,
      enabled: true,
      action: i === 0 ? 'urgent' : 'standard',
    }))
    const sanitized = sanitizeRoutingRules([
      null,
      'bad',
      [1, 2],
      ...longList,
    ])
    expect(sanitized).toHaveLength(32)
    expect(sanitized[0]!.id).toBe('dup')
    expect(sanitized[1]!.id).toBe('dup-2')
    expect(sanitized[2]!.id).toBe('rule-3')

    const detailed = sanitizeRoutingRules([
      {
        id: 'r1',
        name: '  Failures  ',
        enabled: false,
        kinds: ['failure', 'invalid', 'failure', 'review'],
        cwdPattern: ' */prod/* ',
        keywordPattern: ' panic ',
        minDurationSec: 90,
        action: 'bogus',
      },
      {
        id: 'r2',
        kinds: ['turn', 'job', 'review', 'failure', 'anomaly'],
        action: 'toast-only',
      },
    ])
    expect(detailed).toEqual([
      {
        id: 'r1',
        name: 'Failures',
        enabled: false,
        kinds: ['failure', 'review'],
        cwdPattern: '*/prod/*',
        keywordPattern: 'panic',
        minDurationSec: 90,
        action: 'standard',
      },
      {
        id: 'r2',
        name: '',
        enabled: true,
        action: 'toast-only',
      },
    ])
  })

  it('creates unique preset rules cleanly', () => {
    const r1 = createPresetRule('urgent-failure', [])
    const r2 = createPresetRule('urgent-failure', [r1.id])
    const r3 = createPresetRule('error-keywords', [r1.id, r2.id])
    const r4 = createPresetRule('quiet-sandbox', [r1.id, r2.id, r3.id], 'Custom Label')

    expect(r1.id).toBe('urgent-failure')
    expect(r2.id).toBe('urgent-failure-2')
    expect(r3.action).toBe('urgent')
    expect(r3.keywordPattern).toContain('error')
    expect(r4.name).toBe('Custom Label')
    expect(r4.action).toBe('silent')
  })
})

describe('evaluateRules', () => {
  const rules: RoutingRule[] = [
    { id: 'disabled-silent', name: 'Disabled', enabled: false, action: 'silent' },
    { id: 'urgent-prod-fail', name: 'Prod fail', enabled: true, kinds: ['failure'], cwdPattern: '*/prod/*', action: 'urgent' },
    { id: 'silent-sandbox', name: 'Sandbox mute', enabled: true, cwdPattern: '*/sandbox/*', action: 'silent' },
    { id: 'long-turn-toast', name: 'Long turn toast', enabled: true, kinds: ['turn'], minDurationSec: 60, action: 'toast-only' },
    { id: 'keyword-urgent', name: 'Panic alert', enabled: true, keywordPattern: 'panic,timeout', action: 'urgent' },
  ]

  it('skips disabled rules and picks first matching enabled rule', () => {
    expect(evaluateRules(
      { kind: 'failure', sessionId: 's1', cwd: '/srv/prod/api', message: 'boom' },
      { minDurationSeconds: 120, rules },
    )).toEqual(decisionForAction('urgent', 'urgent-prod-fail'))

    expect(evaluateRules(
      { kind: 'turn', sessionId: 's2', cwd: '/tmp/sandbox/test', durationMs: 90_000 },
      { minDurationSeconds: 0, rules },
    )).toEqual(decisionForAction('silent', 'silent-sandbox'))
  })

  it('enforces per-rule minDurationSec and falls back to global minDurationSeconds on turns only', () => {
    // 30s turn misses long-turn-toast (60s) and is suppressed by global minDurationSeconds (45s).
    expect(evaluateRules(
      { kind: 'turn', sessionId: 's1', cwd: '/tmp/other', durationMs: 30_000 },
      { minDurationSeconds: 45, rules },
    )).toEqual(decisionForAction('silent', undefined, true))

    // 90s turn matches long-turn-toast -> toast-only.
    expect(evaluateRules(
      { kind: 'turn', sessionId: 's1', cwd: '/tmp/other', durationMs: 90_000 },
      { minDurationSeconds: 45, rules },
    )).toEqual(decisionForAction('toast-only', 'long-turn-toast'))

    // Global minDurationSeconds never suppresses failure, review, or job events.
    expect(evaluateRules(
      { kind: 'failure', sessionId: 's1', cwd: '/tmp/other', durationMs: 1_000, message: 'err' },
      { minDurationSeconds: 300, rules },
    )).toEqual(decisionForAction('standard'))

    // Unknown turn duration is not suppressed by global minDurationSeconds.
    expect(evaluateRules(
      { kind: 'turn', sessionId: 's1', cwd: '/tmp/other' },
      { minDurationSeconds: 300, rules },
    )).toEqual(decisionForAction('standard'))

    // Keyword match triggers urgent even without cwd/duration.
    expect(evaluateRules(
      { kind: 'job', sessionId: 's1', jobLabel: 'db-timeout check' },
      { minDurationSeconds: 300, rules },
    )).toEqual(decisionForAction('urgent', 'keyword-urgent'))
  })
})
