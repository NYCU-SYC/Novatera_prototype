import { describe, expect, it } from 'vitest'
import { CoachPolicy, type CoachSnapshot } from './coachPolicy'
import type { LiveGuide } from './liveGuide'

const guide = (over: Partial<LiveGuide> = {}): LiveGuide => ({ step: 'more', sides: { left: 0.6, right: 0.6 }, lagging: null, fix: null, reached: false, ...over })
const snap = (t: number, over: Partial<CoachSnapshot> = {}): CoachSnapshot => ({ t, active: true, exerciseId: 'arm-abduction', set: 1, count: 0, guide: guide(), repCue: null, ...over })

/** A policy that has already taken its early look at this set, so only problems can trigger a question. */
function afterFirstLook(): CoachPolicy {
  const p = new CoachPolicy()
  const first = p.decide(snap(0))
  p.asked(0, first!)
  p.answered()
  return p
}

describe('when the AI coach looks', () => {
  it('looks once early in a set, mid-movement, and not again until a few repetitions later', () => {
    const p = new CoachPolicy()
    // At rest, or barely started, a still shows nothing about the movement.
    expect(p.decide(snap(0, { guide: guide({ step: 'start', sides: { left: 0, right: 0 } }) }))).toBeNull()
    expect(p.decide(snap(100, { guide: guide({ sides: { left: 0.2, right: 0.2 } }) }))).toBeNull()
    const ask = p.decide(snap(200))
    expect(ask).toEqual({ trigger: 'periodic', ruleCue: null })
    p.asked(200, ask!)
    p.answered()
    // The same set, nothing wrong: no more looks for now, however long the gap.
    expect(p.decide(snap(20_000, { count: 1 }))).toBeNull()
    expect(p.decide(snap(30_000, { count: 2 }))).toBeNull()
    expect(p.decide(snap(40_000, { count: 3 }))).toEqual({ trigger: 'periodic', ruleCue: null })
  })

  it('asks about a problem the rules have seen for a moment, and passes on what they saw', () => {
    const p = afterFirstLook()
    const leaning = guide({ fix: 'comp:trunkLean' })
    expect(p.decide(snap(10_000, { guide: leaning }))).toBeNull() // just appeared
    expect(p.decide(snap(10_600, { guide: leaning }))).toBeNull()
    expect(p.decide(snap(11_300, { guide: leaning }))).toEqual({ trigger: 'issue', ruleCue: 'comp:trunkLean' })
  })

  it('treats one side lagging, and a correction left standing from the last repetition, as problems too', () => {
    const p = afterFirstLook()
    p.decide(snap(10_000, { guide: guide({ lagging: 'left' }) }))
    expect(p.decide(snap(11_300, { guide: guide({ lagging: 'left' }) }))).toEqual({ trigger: 'issue', ruleCue: 'amplitude' })

    const q = afterFirstLook()
    // The correction stands while the person is at rest; the question waits until they are moving again.
    expect(q.decide(snap(10_000, { repCue: 'comp:shrug', guide: guide({ step: 'start', sides: { left: 0, right: 0 } }) }))).toBeNull()
    expect(q.decide(snap(12_000, { repCue: 'comp:shrug', guide: guide({ step: 'start', sides: { left: 0, right: 0 } }) }))).toBeNull()
    expect(q.decide(snap(12_100, { repCue: 'comp:shrug' }))).toEqual({ trigger: 'issue', ruleCue: 'comp:shrug' })
  })

  it('asks one thing at a time and leaves a gap between questions', () => {
    const p = afterFirstLook()
    const leaning = guide({ fix: 'comp:trunkLean' })
    p.decide(snap(10_000, { guide: leaning }))
    const ask = p.decide(snap(11_300, { guide: leaning }))
    expect(ask?.trigger).toBe('issue')
    p.asked(11_300, ask!)
    expect(p.decide(snap(19_000, { guide: leaning }))).toBeNull() // still waiting for the answer
    p.answered()
    expect(p.decide(snap(15_000, { guide: leaning }))).toBeNull() // too soon after the last question
    expect(p.decide(snap(17_400, { guide: leaning }))?.trigger).toBe('issue')
  })

  it('never asks while the person is past the safe range, in follow-along, or with the picture unclear', () => {
    const p = new CoachPolicy()
    expect(p.decide(snap(0, { guide: guide({ fix: 'safeMax' }) }))).toBeNull()
    expect(p.decide(snap(5000, { guide: guide({ fix: 'safeMax' }) }))).toBeNull()
    expect(p.decide(snap(6000, { active: false }))).toBeNull()
    expect(p.decide(snap(7000, { guide: null }))).toBeNull()
  })

  it('starts afresh with each set', () => {
    const p = new CoachPolicy()
    const first = p.decide(snap(0))
    p.asked(0, first!)
    p.answered()
    expect(p.current).toBe('arm-abduction:1')
    expect(p.decide(snap(10_000, { set: 2 }))).toEqual({ trigger: 'periodic', ruleCue: null })
    expect(p.current).toBe('arm-abduction:2')
  })
})
