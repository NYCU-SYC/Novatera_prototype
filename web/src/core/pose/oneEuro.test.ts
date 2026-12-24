import { describe, expect, it } from 'vitest'
import { synthFrame } from '../testing/synth'
import { OneEuroScalar, PoseSmoother } from './oneEuro'

describe('One Euro filter', () => {
  it('passes the first sample through', () => {
    expect(new OneEuroScalar().filter(3, 0)).toBe(3)
  })

  it('reduces jitter on a still signal', () => {
    const f = new OneEuroScalar()
    const noise = [0.02, -0.015, 0.01, -0.02, 0.018, -0.01, 0.012, -0.017, 0.02, -0.02]
    let rawSpread = 0
    let outSpread = 0
    let prev = 1
    for (let i = 0; i < 200; i++) {
      const raw = 1 + noise[i % noise.length]!
      const out = f.filter(raw, i * 33)
      if (i > 30) {
        rawSpread += Math.abs(raw - 1)
        outSpread += Math.abs(out - 1)
      }
      prev = out
    }
    expect(prev).toBeCloseTo(1, 1)
    expect(outSpread).toBeLessThan(rawSpread * 0.5)
  })

  it('follows a fast movement with little lag', () => {
    const f = new OneEuroScalar()
    let out = 0
    // 0 to 100 in one second, like an arm swinging up.
    for (let i = 0; i <= 30; i++) out = f.filter((i / 30) * 100, i * 33)
    expect(out).toBeGreaterThan(85)
  })

  it('ignores a repeated timestamp and restarts after a long gap', () => {
    const f = new OneEuroScalar()
    f.filter(1, 0)
    const a = f.filter(1.5, 33)
    expect(f.filter(9, 33)).toBe(a)
    expect(f.filter(7, 5000)).toBe(7)
  })
})

describe('PoseSmoother', () => {
  it('keeps visibility and resets when the person is lost', () => {
    const s = new PoseSmoother()
    const a = s.apply(synthFrame(0, { leftArm: 20 }))
    expect(a.landmarks[11]!.visibility).toBe(0.98)
    s.apply({ t: 33, landmarks: [], aspect: 1.78, people: 0 })
    const jumped = synthFrame(66, { leftArm: 150 })
    // After a loss the next sighting is taken as-is, not blended with the old pose.
    expect(s.apply(jumped).landmarks[15]!.y).toBeCloseTo(jumped.landmarks[15]!.y, 9)
  })
})
