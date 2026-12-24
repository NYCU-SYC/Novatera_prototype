import { beforeEach, describe, expect, it } from 'vitest'
import type { HomeResult } from './engine/types'
import { addResult, clearAll, DEFAULT_PROFILE, doneToday, loadHistory, loadProfile, saveProfile, streak, weekStamps } from './store'

const at = (iso: string) => new Date(iso).getTime()
function result(startedAt: number, over: Partial<HomeResult> = {}): HomeResult {
  return {
    id: String(startedAt), planId: 'arms', planName: '肩膀與手臂', startedAt, endedAt: startedAt + 300_000, durationMs: 300_000, demo: false, simulated: false, framing: 'upper',
    endReason: 'completed', followAlong: false, exercises: [], totals: { reps: 8, goal: 8, reached: 7, steady: 8, paced: 8, led: 0 }, coach: [], summary: { headline: '', tip: null, source: 'template' }, ...over,
  }
}

// A stand-in for the browser's storage, so the same code path runs as on a device.
const bag = new Map<string, string>()
beforeEach(() => {
  bag.clear()
  ;(globalThis as { window?: unknown }).window = { localStorage: { getItem: (k: string) => bag.get(k) ?? null, setItem: (k: string, v: string) => void bag.set(k, v), removeItem: (k: string) => void bag.delete(k) } }
})

describe('what the home version keeps on the device', () => {
  it('keeps the profile and real sessions, and nothing from a demonstration or the stand-in figure', () => {
    expect(loadProfile()).toEqual(DEFAULT_PROFILE)
    saveProfile({ ...DEFAULT_PROFILE, name: '阿嬤', textSize: 'large' })
    expect(loadProfile()).toMatchObject({ name: '阿嬤', textSize: 'large', voice: true })
    expect(addResult(result(at('2026-12-21T09:00:00')))).toBe(true)
    expect(addResult(result(at('2026-12-21T10:00:00'), { demo: true }))).toBe(false)
    expect(addResult(result(at('2026-12-21T11:00:00'), { simulated: true }))).toBe(false)
    expect(loadHistory()).toHaveLength(1)
    clearAll()
    expect(loadHistory()).toEqual([])
    expect(loadProfile()).toEqual(DEFAULT_PROFILE)
  })

  it('still works for the visit when the device refuses to store anything', () => {
    ;(globalThis as { window?: unknown }).window = { localStorage: { getItem: () => { throw new Error('blocked') }, setItem: () => { throw new Error('blocked') }, removeItem: () => { throw new Error('blocked') } } }
    expect(saveProfile({ ...DEFAULT_PROFILE, name: '王伯伯' })).toBe(false)
    expect(loadProfile().name).toBe('王伯伯')
    clearAll()
  })

  it('stamps a day only when something was actually done, and counts days in a row', () => {
    // Monday 21 to Sunday 27 December 2026.
    const history = [result(at('2026-12-21T09:00:00')), result(at('2026-12-22T09:00:00')), result(at('2026-12-23T19:00:00')),
      result(at('2026-12-24T09:00:00'), { totals: { reps: 0, goal: 8, reached: 0, steady: 0, paced: 0, led: 0 } })]
    const now = at('2026-12-24T15:00:00')
    expect(weekStamps(history, now).map((d) => d.stamped)).toEqual([true, true, true, false, false, false, false])
    expect(weekStamps(history, now).map((d) => d.today)).toEqual([false, false, false, true, false, false, false])
    expect(weekStamps(history, now).filter((d) => d.future)).toHaveLength(3)
    expect(doneToday(history, now)).toBe(false)
    // Thursday not yet done: the run up to yesterday still stands.
    expect(streak(history, now)).toBe(3)
    expect(streak([...history, result(at('2026-12-24T16:00:00'))], at('2026-12-24T17:00:00'))).toBe(4)
    // A day missed breaks it.
    expect(streak(history, at('2026-12-26T09:00:00'))).toBe(0)
    // A session led without judging still counts as having exercised.
    expect(doneToday([result(now, { totals: { reps: 0, goal: 8, reached: 0, steady: 0, paced: 0, led: 6 } })], now)).toBe(true)
  })
})
