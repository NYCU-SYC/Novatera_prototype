import { describe, expect, it } from 'vitest'
import { CompensationWindow, facingDirection, gradeCompensation, measureCompensation } from './compensation'
import { DEFAULT_PARAMS } from './params'
import { synthFrame } from './testing/synth'

const neutral = synthFrame(0)

describe('compensation is measured from the person’s own neutral posture', () => {
  it('reads zero when nothing changed', () => {
    for (const id of ['shrug', 'trunkLean', 'headDown', 'trunkRotation', 'hipLift'] as const) {
      expect(measureCompensation(id, synthFrame(33), neutral)).toBeCloseTo(0, 6)
    }
  })

  it('recovers a shoulder hike and is not fooled by the arm going up', () => {
    expect(measureCompensation('shrug', synthFrame(0, { leftShrug: 0.3 }), neutral)).toBeCloseTo(0.3, 3)
    expect(measureCompensation('shrug', synthFrame(0, { leftArm: 90, rightArm: 90 }), neutral)).toBeCloseTo(0, 6)
  })

  it('takes the worse of the two shoulders', () => {
    expect(measureCompensation('shrug', synthFrame(0, { leftShrug: 0.1, rightShrug: 0.4 }), neutral)).toBeCloseTo(0.4, 3)
  })

  it('reads trunk lean in either direction as a magnitude', () => {
    expect(measureCompensation('trunkLean', synthFrame(0, { lean: 12 }), neutral)).toBeCloseTo(12, 3)
    expect(measureCompensation('trunkLean', synthFrame(0, { lean: -12 }), neutral)).toBeCloseTo(12, 3)
  })

  it('does not correct a person whose neutral is already tilted', () => {
    const tilted = synthFrame(0, { lean: 7 })
    expect(measureCompensation('trunkLean', synthFrame(33, { lean: 7 }), tilted)).toBeCloseTo(0, 6)
  })

  it('reads head drop and trunk turn', () => {
    expect(measureCompensation('headDown', synthFrame(0, { headDown: 0.3 }), neutral)).toBeCloseTo(0.3, 3)
    expect(measureCompensation('trunkRotation', synthFrame(0, { shoulderScale: 0.75 }), neutral)).toBeCloseTo(0.25, 3)
  })

  it('returns null rather than a guess when the body is not visible', () => {
    expect(measureCompensation('shrug', { t: 0, landmarks: [], aspect: 1.78, people: 0 }, neutral)).toBeNull()
  })
})

describe('grading', () => {
  it('uses the thresholds in the parameter table', () => {
    expect(gradeCompensation('trunkLean', 5, DEFAULT_PARAMS)).toBe('green')
    expect(gradeCompensation('trunkLean', 8, DEFAULT_PARAMS)).toBe('yellow')
    expect(gradeCompensation('trunkLean', 15, DEFAULT_PARAMS)).toBe('red')
    expect(gradeCompensation('trunkLean', 9, { ...DEFAULT_PARAMS, 'comp.trunkLean.yellow': 10 })).toBe('green')
  })
})

describe('CompensationWindow', () => {
  it('reports what was sustained through the rep, not one noisy frame', () => {
    const w = new CompensationWindow()
    for (let i = 0; i < 30; i++) w.add(0.02)
    w.add(0.9)
    expect(w.sustained()).toBeCloseTo(0.02, 6)
  })
  it('reports a compensation held for the top of the rep', () => {
    const w = new CompensationWindow()
    for (let i = 0; i < 20; i++) w.add(0.02)
    for (let i = 0; i < 10; i++) w.add(0.35)
    expect(w.sustained()).toBeCloseTo(0.35, 6)
  })
  it('says nothing from too few samples', () => {
    const w = new CompensationWindow()
    w.add(0.5)
    w.add(null)
    expect(w.sustained()).toBeNull()
  })
})

describe('facing direction in a side view', () => {
  it('follows the knees', () => {
    const f = synthFrame(0)
    f.landmarks[25] = { ...f.landmarks[25]!, x: f.landmarks[23]!.x + 0.1 }
    f.landmarks[26] = { ...f.landmarks[26]!, x: f.landmarks[24]!.x + 0.1 }
    expect(facingDirection(f)).toBe(1)
    f.landmarks[25] = { ...f.landmarks[25]!, x: f.landmarks[23]!.x - 0.1 }
    f.landmarks[26] = { ...f.landmarks[26]!, x: f.landmarks[24]!.x - 0.1 }
    expect(facingDirection(f)).toBe(-1)
  })
})
