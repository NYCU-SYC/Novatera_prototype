import { describe, expect, it } from 'vitest'
import type { CompensationId } from './compensation'
import { LiveGuideTracker, type LiveGuideInput } from './liveGuide'
import { DEFAULT_PARAMS } from './params'
import type { SideTarget } from './repCounter'

const TARGET: SideTarget = { rest: 10, target: 80 }
const BOTH = { left: TARGET, right: TARGET }
const NONE = new Map<CompensationId, number | null>()

/** The metric value that is `p` of the way from rest to the target. */
const at = (p: number) => TARGET.rest + (TARGET.target - TARGET.rest) * p

function bilateral() {
  return new LiveGuideTracker(DEFAULT_PARAMS, {
    laterality: 'bilateral',
    compensations: [
      { id: 'shrug', shadow: false },
      { id: 'trunkLean', shadow: false },
    ],
  })
}

function frame(t: number, left: number, right: number, over: Partial<LiveGuideInput> = {}): LiveGuideInput {
  return { t, values: { left: at(left), right: at(right) }, targets: BOTH, phase: 'moving', comps: NONE, ...over }
}

describe('guidance during the movement', () => {
  it('walks through start, more, hold and back as the arms go up, pause and come down', () => {
    const g = bilateral()
    expect(g.update(frame(0, 0, 0, { phase: 'rest' })).step).toBe('start')
    expect(g.update(frame(500, 0.4, 0.4))).toMatchObject({ step: 'more', reached: false, sides: { left: 0.4, right: 0.4 } })
    expect(g.update(frame(1500, 0.8, 0.8)).step).toBe('more')
    // At the target: hold for the prescribed pause, then come back.
    expect(g.update(frame(2500, 1.02, 1.02))).toMatchObject({ step: 'hold', reached: true })
    expect(g.update(frame(2500 + DEFAULT_PARAMS['tempo.holdMs'] - 100, 1.0, 1.0)).step).toBe('hold')
    expect(g.update(frame(2500 + DEFAULT_PARAMS['tempo.holdMs'] + 100, 1.0, 1.0)).step).toBe('back')
    expect(g.update(frame(5000, 0.5, 0.5))).toMatchObject({ step: 'back', reached: true })
    // Back at rest: ready for the next one, with nothing carried over.
    expect(g.update(frame(6000, 0, 0, { phase: 'rest' }))).toMatchObject({ step: 'start', reached: false })
    expect(g.update(frame(6500, 0.3, 0.3))).toMatchObject({ step: 'more', reached: false })
  })

  it('says to come back as soon as the arms are lowered early from the target', () => {
    const g = bilateral()
    g.update(frame(0, 1, 1))
    expect(g.update(frame(200, 0.7, 0.7)).step).toBe('back')
  })

  it('does not keep asking for more once the person has turned back short of the target', () => {
    const g = bilateral()
    g.update(frame(0, 0.3, 0.3))
    g.update(frame(500, 0.7, 0.7))
    expect(g.update(frame(800, 0.62, 0.62)).step).toBe('more') // a wobble on the way up
    expect(g.update(frame(1200, 0.45, 0.45)).step).toBe('back')
  })

  it('with both arms, goes by the weaker side and names the one that is behind', () => {
    const g = bilateral()
    const out = g.update(frame(0, 0.95, 0.6))
    expect(out).toMatchObject({ step: 'more', lagging: 'right', reached: false })
    // Close together: nobody is singled out.
    expect(g.update(frame(100, 0.95, 0.85)).lagging).toBeNull()
    // Both there: arrived.
    expect(g.update(frame(200, 1.05, 1.0))).toMatchObject({ step: 'hold', reached: true, lagging: null })
  })

  it('with one side at a time, follows the side that is moving', () => {
    const g = new LiveGuideTracker(DEFAULT_PARAMS, { laterality: 'alternating', compensations: [] })
    const out = g.update(frame(0, 1.0, 0.02))
    expect(out).toMatchObject({ step: 'hold', reached: true, lagging: null })
  })

  it('measures each side against its own target', () => {
    const g = bilateral()
    const targets = { left: { rest: 10, target: 80 }, right: { rest: 10, target: 45 } }
    const out = g.update({ t: 0, values: { left: 80, right: 45 }, targets, phase: 'moving', comps: NONE })
    expect(out.sides).toEqual({ left: 1, right: 1 })
    expect(out.lagging).toBeNull()
  })

  it('does not let the gauge run away when the person goes well past the target', () => {
    expect(bilateral().update(frame(0, 2, 2)).sides).toEqual({ left: 1.25, right: 1.25 })
  })

  it('says "that is enough" the moment the therapist’s safe range is passed', () => {
    const g = bilateral()
    const targets = { left: { ...TARGET, safeMax: 100 }, right: { ...TARGET, safeMax: 100 } }
    expect(g.update({ t: 0, values: { left: 95, right: 95 }, targets, phase: 'moving', comps: NONE }).fix).toBeNull()
    expect(g.update({ t: 33, values: { left: 104, right: 95 }, targets, phase: 'moving', comps: NONE }).fix).toBe('safeMax')
  })

  it('points out a clear compensation almost at once and withdraws it once it has gone', () => {
    const g = bilateral()
    const lean = (deg: number) => new Map<CompensationId, number | null>([['trunkLean', deg]])
    const red = DEFAULT_PARAMS['comp.trunkLean.red'] + 6
    expect(g.update(frame(0, 0.5, 0.5, { comps: lean(red) })).fix).toBeNull() // one frame is not enough
    for (let t = 33; t < 300; t += 33) g.update(frame(t, 0.5, 0.5, { comps: lean(red) }))
    expect(g.update(frame(400, 0.5, 0.5, { comps: lean(red) })).fix).toBe('comp:trunkLean')
    // Sitting straight again: still shown for a moment, then gone.
    let last = g.update(frame(433, 0.5, 0.5, { comps: lean(0) }))
    for (let t = 466; t < 1400; t += 33) last = g.update(frame(t, 0.5, 0.5, { comps: lean(0) }))
    expect(last.fix).toBeNull()
  })

  it('points out a mild compensation only when it stays', () => {
    const g = bilateral()
    const mild = (DEFAULT_PARAMS['comp.trunkLean.yellow'] + DEFAULT_PARAMS['comp.trunkLean.red']) / 2
    const lean = new Map<CompensationId, number | null>([['trunkLean', mild]])
    let out = g.update(frame(0, 0.5, 0.5, { comps: lean }))
    for (let t = 33; t <= 700; t += 33) out = g.update(frame(t, 0.5, 0.5, { comps: lean }))
    expect(out.fix).toBeNull()
    for (let t = 733; t <= 1200; t += 33) out = g.update(frame(t, 0.5, 0.5, { comps: lean }))
    expect(out.fix).toBe('comp:trunkLean')
  })

  it('never shows a rule that is only being observed', () => {
    const g = new LiveGuideTracker(DEFAULT_PARAMS, { laterality: 'bilateral', compensations: [{ id: 'trunkLean', shadow: true }] })
    const lean = new Map<CompensationId, number | null>([['trunkLean', 40]])
    let out = g.update(frame(0, 0.5, 0.5, { comps: lean }))
    for (let t = 33; t <= 2000; t += 33) out = g.update(frame(t, 0.5, 0.5, { comps: lean }))
    expect(out.fix).toBeNull()
  })

  it('has nothing to say about a side that could not be measured', () => {
    const out = bilateral().update({ t: 0, values: { left: null, right: null }, targets: BOTH, phase: 'moving', comps: NONE })
    expect(out).toMatchObject({ step: 'start', sides: {}, lagging: null, reached: false })
  })
})
