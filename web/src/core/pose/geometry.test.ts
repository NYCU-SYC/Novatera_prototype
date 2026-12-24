import { describe, expect, it } from 'vitest'
import { synthFrame } from '../testing/synth'
import { armElevation, angleBetween, elbowAngle, headLevels, jointAngle, reachHeight, reachLevel, tiltFromVertical, torso } from './geometry'

describe('angles', () => {
  it('measures the angle between vectors', () => {
    expect(angleBetween({ x: 1, y: 0 }, { x: 0, y: 1 })).toBeCloseTo(90, 5)
    expect(angleBetween({ x: 1, y: 0 }, { x: -1, y: 0 })).toBeCloseTo(180, 5)
    expect(angleBetween({ x: 0, y: 0 }, { x: 1, y: 0 })).toBe(0)
  })

  it('measures a joint angle', () => {
    expect(jointAngle({ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 })).toBeCloseTo(180, 5)
    expect(jointAngle({ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 })).toBeCloseTo(90, 5)
  })

  it('reads tilt from vertical with image y pointing down', () => {
    expect(tiltFromVertical({ x: 0, y: -1 })).toBeCloseTo(0, 5)
    expect(tiltFromVertical({ x: 1, y: -1 })).toBeCloseTo(45, 5)
    expect(tiltFromVertical({ x: -1, y: -1 })).toBeCloseTo(-45, 5)
  })
})

describe('arm elevation', () => {
  it.each([12, 45, 80, 90, 120, 160])('recovers %i degrees on both sides', (deg) => {
    const f = synthFrame(0, { leftArm: deg, rightArm: deg })
    expect(armElevation(f, 'left')).toBeCloseTo(deg, 3)
    expect(armElevation(f, 'right')).toBeCloseTo(deg, 3)
  })

  it('is measured against the trunk, so leaning does not add arm range', () => {
    const upright = synthFrame(0, { leftArm: 70, rightArm: 70 })
    const leaning = synthFrame(0, { leftArm: 70, rightArm: 70, lean: 15 })
    // The hips stay put in the fixture, so the same-side trunk line shifts a little; the reading must stay close.
    expect(Math.abs(armElevation(leaning, 'left')! - armElevation(upright, 'left')!)).toBeLessThan(12)
  })

  it('does not depend on the image aspect ratio', () => {
    const f = synthFrame(0, { leftArm: 90 })
    // Without aspect correction a horizontal arm in a 16:9 image would read far from 90.
    expect(armElevation(f, 'left')).toBeCloseTo(90, 3)
    expect(armElevation({ ...f, aspect: 1 }, 'left')).not.toBeCloseTo(90, 0)
  })

  it('reports elbow bend', () => {
    const f = synthFrame(0, { leftArm: 30, leftElbow: 60 })
    expect(elbowAngle(f, 'left')).toBeCloseTo(120, 3)
  })
})

describe('torso', () => {
  it('reports lean with the right sign', () => {
    expect(torso(synthFrame(0, { lean: 10 }))!.leanDeg).toBeCloseTo(10, 3)
    expect(torso(synthFrame(0, { lean: -10 }))!.leanDeg).toBeCloseTo(-10, 3)
  })
  it('returns null when nobody is in view', () => {
    expect(torso({ t: 0, landmarks: [], aspect: 1.78, people: 0 })).toBeNull()
  })
})

describe('reach described by body landmarks', () => {
  it('orders the head levels from chin up to the top of the head', () => {
    const h = headLevels(synthFrame(0))!
    expect(h.chin).toBeGreaterThan(h.nose)
    expect(h.nose).toBeGreaterThan(h.forehead)
    expect(h.forehead).toBeGreaterThan(h.headTop)
  })

  it('names how high the hand got', () => {
    expect(reachLevel(synthFrame(0, { leftArm: 12 }), 'left')).toBe('below')
    expect(reachLevel(synthFrame(0, { leftArm: 175, leftElbow: 0 }), 'left')).toBe('headTop')
    const mid = reachLevel(synthFrame(0, { leftArm: 110 }), 'left')
    expect(['shoulder', 'chin', 'nose']).toContain(mid)
  })

  it('rises monotonically as the arm goes up', () => {
    let last = -Infinity
    for (let deg = 10; deg <= 170; deg += 20) {
      const h = reachHeight(synthFrame(0, { leftArm: deg }), 'left')!
      expect(h).toBeGreaterThan(last)
      last = h
    }
  })
})
