import { describe, expect, it } from 'vitest'
import type { CompLevel, CompensationId } from './compensation'
import { FeedbackEngine, looksAbilityLimited, type FeedbackOptions, type RepObservation } from './feedback'
import { DEFAULT_PARAMS } from './params'
import type { RepGrade, RepResult } from './repCounter'

let seq = 0
function rep(over: Partial<RepResult> = {}): RepResult {
  seq += 1
  return {
    index: seq, side: 'both', startedAt: 0, endedAt: 6000, durationMs: 6000, upMs: 3000, downMs: 3000,
    peak: { left: 80, right: 80 }, peakProgress: 1, grade: 'achieved', tooFast: false, overSafeMax: false, verified: true,
    ...over,
  }
}
function obs(
  o: { grade?: RepGrade; comp?: [CompensationId, CompLevel, boolean?][]; best?: boolean; progress?: number } & Partial<RepResult> = {},
): RepObservation {
  const { grade = 'achieved', comp = [], best = false, progress, ...rest } = o
  return {
    rep: rep({ grade, peakProgress: progress ?? (grade === 'achieved' ? 1 : grade === 'near' ? 0.8 : 0.55), ...rest }),
    compensations: comp.map(([id, level, shadow]) => ({ id, level, shadow: shadow ?? false })),
    personalBest: best,
  }
}
const engine = (o: Partial<FeedbackOptions> = {}) =>
  new FeedbackEngine(DEFAULT_PARAMS, { mode: 'standard', metric: 'armElevation', judged: true, sessionsCompleted: 10, ...o })

const shrugRep = (level: CompLevel = 'yellow') => obs({ comp: [['shrug', level]] })

describe('gate 4: a correction needs the problem to persist', () => {
  it('only logs a single occurrence', () => {
    const e = engine()
    e.startSet()
    const d = e.onRep(10_000, shrugRep())
    expect(d.cue).toBeNull()
    expect(d.say).toBeNull()
    expect(d.events).toContainEqual({ type: 'occasional', t: 10_000, cue: 'comp:shrug' })
  })

  it('cues and speaks once the problem shows in 2 of the last 3 reps', () => {
    const e = engine()
    e.startSet()
    e.onRep(10_000, shrugRep())
    e.onRep(17_000, obs())
    const d = e.onRep(24_000, shrugRep())
    expect(d.tone).toBe('adjust')
    expect(d.cue).toBe('comp:shrug')
    expect(d.say).toEqual({ key: 'cue.shrug', kind: 'correction' })
  })
})

describe('gate 3: one issue at a time, by priority', () => {
  it('puts compensation ahead of amplitude', () => {
    const e = engine()
    e.startSet()
    e.onRep(10_000, obs({ grade: 'near', comp: [['shrug', 'yellow']] }))
    const d = e.onRep(17_000, obs({ grade: 'near', comp: [['shrug', 'yellow']] }))
    expect(d.cue).toBe('comp:shrug')
  })

  it('puts a red compensation ahead of a yellow one', () => {
    const e = engine()
    e.startSet()
    const both = () => obs({ comp: [['shrug', 'yellow'], ['trunkLean', 'red']] })
    e.onRep(10_000, both())
    expect(e.onRep(17_000, both()).cue).toBe('comp:trunkLean')
  })

  it('acts at once on the safe range, without waiting for persistence', () => {
    const e = engine()
    e.startSet()
    const d = e.onRep(10_000, obs({ overSafeMax: true }))
    expect(d.cue).toBe('safeMax')
    expect(d.say?.key).toBe('cue.enough')
  })
})

describe('gate 5: the speech budget', () => {
  it('shows the cue but stays silent within 8 s of the last line', () => {
    const e = engine()
    e.startSet()
    e.noteSpoken(15_000)
    e.onRep(10_000, shrugRep())
    const d = e.onRep(17_000, shrugRep())
    expect(d.cue).toBe('comp:shrug')
    expect(d.say).toBeNull()
    expect(d.events.find((x) => x.type === 'cue')).toMatchObject({ spoken: false, reason: 'budget' })
  })

  it('allows at most two spoken corrections a minute', () => {
    const e = engine()
    e.startSet()
    e.onRep(0, shrugRep())
    expect(e.onRep(7_000, shrugRep()).say?.key).toBe('cue.shrug')
    e.onRep(14_000, obs({ comp: [['trunkLean', 'yellow']] }))
    expect(e.onRep(21_000, obs({ comp: [['trunkLean', 'yellow']] })).say?.key).toBe('cue.trunkLean')
    e.onRep(28_000, obs({ comp: [['headDown', 'yellow']] }))
    const third = e.onRep(35_000, obs({ comp: [['headDown', 'yellow']] }))
    expect(third.cue).toBe('comp:headDown')
    expect(third.say).toBeNull()
  })

  it('never repeats the same sentence for the same problem', () => {
    const e = engine()
    e.startSet()
    e.onRep(0, shrugRep())
    expect(e.onRep(7_000, shrugRep()).say).not.toBeNull()
    const later = e.onRep(60_000, shrugRep())
    expect(later.cue).toBe('comp:shrug')
    expect(later.say).toBeNull()
    expect(later.events.find((x) => x.type === 'cue')).toMatchObject({ reason: 'alreadySaid' })
  })
})

describe('shadow rules are logged and never shown', () => {
  it('keeps a shadow compensation out of the cue and the speech', () => {
    const e = engine()
    e.startSet()
    const shadowRep = () => obs({ comp: [['trunkBack', 'red', true]] })
    e.onRep(0, shadowRep())
    const d = e.onRep(7_000, shadowRep())
    expect(d.cue).toBeNull()
    expect(d.say).toBeNull()
    expect(d.tone).toBe('good')
    expect(d.events).toContainEqual({ type: 'shadow', t: 7_000, id: 'trunkBack', level: 'red' })
  })
})

describe('after a correction', () => {
  it('names the fix once two clean reps follow', () => {
    const e = engine()
    e.startSet()
    e.onRep(0, shrugRep())
    e.onRep(7_000, shrugRep())
    expect(e.onRep(14_000, obs()).say).toBeNull()
    const d = e.onRep(21_000, obs())
    expect(d.tone).toBe('good')
    expect(d.say).toEqual({ key: 'praise.right', kind: 'praise' })
    expect(d.events).toContainEqual({ type: 'corrected', t: 21_000, cue: 'comp:shrug' })
  })
})

describe('ability, not error', () => {
  const limited = () => obs({ grade: 'near', progress: 0.78 })

  it('recognises a stable shortfall with clean movement', () => {
    expect(looksAbilityLimited([limited(), limited(), limited(), limited()])).toBe(true)
    expect(looksAbilityLimited([limited(), limited(), limited(), obs()])).toBe(false)
    expect(looksAbilityLimited([limited(), limited(), limited(), obs({ grade: 'near', comp: [['shrug', 'yellow']] })])).toBe(false)
    expect(looksAbilityLimited([obs({ grade: 'near', progress: 0.5 }), limited(), obs({ grade: 'near', progress: 0.89 }), limited()])).toBe(false)
  })

  it('stops nudging for more range once the shortfall proves stable, and praises the effort', () => {
    const e = engine()
    e.startSet()
    const says = [0, 1, 2, 3, 4, 5].map((i) => e.onRep(i * 9_000, limited()).say?.key ?? null)
    // One gentle nudge at most, early; nothing after the pattern is clear.
    expect(says.filter((k) => k === 'cue.higher').length).toBeLessThanOrEqual(1)
    expect(says.slice(3).every((k) => k === null)).toBe(true)
    const end = e.endSet(70_000)
    expect(end.abilityLimited).toBe(true)
    expect(end.say?.key).toBe('praise.effort')
    expect(end.action).toBe('continue')
  })

  it('does not correct exercises that are only counted', () => {
    const e = engine({ judged: false, metric: 'trunkRotation' })
    e.startSet()
    e.onRep(0, obs({ grade: 'near' }))
    expect(e.onRep(7_000, obs({ grade: 'near' })).cue).toBeNull()
  })
})

describe('frequency setting', () => {
  it('"few" handles compensation but not amplitude', () => {
    const e = engine({ mode: 'few' })
    e.startSet()
    e.onRep(0, obs({ grade: 'near' }))
    expect(e.onRep(7_000, obs({ grade: 'near' })).cue).toBeNull()
    e.onRep(14_000, shrugRep())
    expect(e.onRep(21_000, shrugRep()).cue).toBe('comp:shrug')
  })

  it('"standard" nudges amplitude once per set at most', () => {
    const e = engine()
    e.startSet()
    e.onRep(0, obs({ grade: 'near', progress: 0.72 }))
    expect(e.onRep(9_000, obs({ grade: 'near', progress: 0.88 })).say?.key).toBe('cue.higher')
    e.onRep(40_000, obs({ tooFast: true }))
    const pace = e.onRep(49_000, obs({ tooFast: true }))
    expect(pace.cue).toBe('pace')
    expect(pace.say).toBeNull()
  })
})

describe('end of a set', () => {
  it('praises with the real count, every set in the first sessions', () => {
    const e = engine({ sessionsCompleted: 0 })
    e.startSet()
    for (let i = 0; i < 8; i++) e.onRep(i * 7_000, obs())
    expect(e.endSet(70_000).say).toEqual({ key: 'praise.setDone', kind: 'praise', n: 8 })
  })

  it('thins praise out later on', () => {
    const e = engine({ sessionsCompleted: 10 })
    const praised: boolean[] = []
    for (let s = 0; s < 4; s++) {
      e.startSet()
      for (let i = 0; i < 4; i++) e.onRep(s * 100_000 + i * 7_000, obs())
      praised.push(e.endSet(s * 100_000 + 40_000).say !== null)
    }
    expect(praised).toEqual([false, true, false, true])
  })

  it('names a personal best', () => {
    const e = engine()
    e.startSet()
    expect(e.onRep(20_000, obs({ best: true })).say?.key).toBe('praise.best')
  })

  it('climbs the ladder one step per set for a problem that stays', () => {
    const e = engine()
    const actions: string[] = []
    for (let s = 0; s < 3; s++) {
      e.startSet()
      for (let i = 0; i < 4; i++) e.onRep(s * 100_000 + i * 9_000, shrugRep())
      actions.push(e.endSet(s * 100_000 + 50_000).action)
    }
    expect(actions).toEqual(['replayDemo', 'downgrade', 'nextExercise'])
  })

  it('makes the exercise easier after two sets out of reach, then moves on', () => {
    const e = engine()
    const far = (i: number) => obs({ grade: 'below', progress: 0.4 + (i % 3) * 0.12 })
    const actions: string[] = []
    for (let s = 0; s < 3; s++) {
      e.startSet()
      for (let i = 0; i < 5; i++) e.onRep(s * 100_000 + i * 9_000, far(i))
      const d = e.endSet(s * 100_000 + 60_000)
      actions.push(d.action)
      if (s === 1) expect(d.say?.key).toBe('adapt.easier')
    }
    expect(actions).toEqual(['continue', 'downgrade', 'nextExercise'])
  })

  it('adds rest when the person slowed down through the set', () => {
    const e = engine()
    e.startSet()
    ;[5000, 5000, 5200, 6500, 7400, 7800].forEach((ms, i) => e.onRep(i * 9_000, obs({ durationMs: ms })))
    const d = e.endSet(60_000)
    expect(d.tired).toBe(true)
    expect(d.restExtraMs).toBe(DEFAULT_PARAMS['rest.fatigueExtraMs'])
  })
})

describe('not following', () => {
  it('replays the demo first, then offers a rest and calls staff', () => {
    const e = engine()
    e.startSet()
    const first = e.onIdle(8_000)
    expect(first.action).toBe('replayDemo')
    expect(first.notifyStaff).toBe(false)
    const second = e.onIdle(20_000)
    expect(second.action).toBe('askRest')
    expect(second.notifyStaff).toBe(true)
    expect(second.say.map((u) => u.key)).toEqual(['rest.ask', 'rest.ask.how'])
  })
})

describe('unverified reps', () => {
  it('are ignored: no cue, no praise, no history', () => {
    const e = engine()
    e.startSet()
    e.onRep(0, obs({ comp: [['shrug', 'red']], verified: false }))
    const d = e.onRep(7_000, obs({ comp: [['shrug', 'red']], verified: false }))
    expect(d.cue).toBeNull()
    expect(d.say).toBeNull()
  })
})
