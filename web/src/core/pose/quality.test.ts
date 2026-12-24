import { describe, expect, it } from 'vitest'
import { DEFAULT_PARAMS } from '../params'
import { synthFrame } from '../testing/synth'
import { ClarityTracker, QualityGate, type QualityOptions } from './quality'

const opts: QualityOptions = {
  required: ['leftShoulder', 'rightShoulder', 'leftElbow', 'rightElbow', 'leftWrist', 'rightWrist', 'leftHip', 'rightHip'],
  minShoulderWidth: 0.08,
  maxShoulderWidth: 0.45,
  sideView: false,
}
const gate = () => new QualityGate(DEFAULT_PARAMS, opts)

describe('QualityGate', () => {
  it('accepts a clear, centred person', () => {
    expect(gate().assess(synthFrame(0)).quality).toBe('good')
  })

  it('rejects an empty frame and a crowded one', () => {
    expect(gate().assess({ t: 0, landmarks: [], aspect: 1.78, people: 0 }).reason).toBe('nobody')
    const crowded = { ...synthFrame(0), people: 2 }
    const a = gate().assess(crowded)
    expect(a.reason).toBe('severalPeople')
    expect(a.hint).toBe('askOthersToLeave')
  })

  it('rejects low confidence on a landmark the exercise needs', () => {
    const f = synthFrame(0)
    f.landmarks[15] = { ...f.landmarks[15]!, visibility: 0.2 }
    expect(gate().assess(f).reason).toBe('lowConfidence')
  })

  it('ignores low confidence on landmarks the exercise does not need', () => {
    const f = synthFrame(0)
    f.landmarks[27] = { ...f.landmarks[27]!, visibility: 0.05 }
    expect(gate().assess(f).quality).toBe('good')
  })

  it("gives the direction in the person's own left and right", () => {
    // Shifted to the image's left: the person must move to their own left to come back.
    expect(gate().assess(synthFrame(0, { dx: -0.47 })).hint).toBe('moveLeft')
    expect(gate().assess(synthFrame(0, { dx: 0.47 })).hint).toBe('moveRight')
  })

  it('asks the person to sit back when too close and forward when too far', () => {
    expect(gate().assess(synthFrame(0, { scale: 2.4, dy: -0.2 })).hint).toBe('moveBack')
    expect(gate().assess(synthFrame(0, { scale: 0.3 })).hint).toBe('moveCloser')
  })

  it('flags a tracker jump between frames', () => {
    const g = gate()
    g.assess(synthFrame(0, { leftArm: 20 }))
    expect(g.assess(synthFrame(33, { leftArm: 170 })).reason).toBe('jump')
  })

  it('allows a normal fast movement', () => {
    const g = gate()
    let t = 0
    for (let deg = 12; deg <= 150; deg += 9) {
      expect(g.assess(synthFrame(t, { leftArm: deg, rightArm: deg })).quality).toBe('good')
      t += 33
    }
  })

  it('flags left and right swapping', () => {
    const g = gate()
    g.assess(synthFrame(0))
    const f = synthFrame(33)
    const l = f.landmarks[11]!
    f.landmarks[11] = f.landmarks[12]!
    f.landmarks[12] = l
    expect(g.assess(f).reason).toBe('swapped')
  })
})

describe('ClarityTracker follows the staged response of PRD 10.5', () => {
  const good = { quality: 'good' as const, reason: null, hint: null }
  const bad = { quality: 'unusable' as const, reason: 'lowConfidence' as const, hint: 'moveBack' as const }

  it('stays quiet under 2 s, pauses at 2 s, speaks at 5 s, calls staff at 20 s', () => {
    const c = new ClarityTracker(DEFAULT_PARAMS)
    expect(c.update(0, good).stage).toBe('clear')
    expect(c.update(1000, bad).stage).toBe('grace')
    expect(c.update(2900, bad).stage).toBe('grace')
    expect(c.update(3100, bad).stage).toBe('unclear')
    expect(c.update(6100, bad).stage).toBe('unclearSpoken')
    const s = c.update(21100, bad)
    expect(s.stage).toBe('absent')
    expect(s.hint).toBe('moveBack')
  })

  it('needs a short run of good frames before it calls the view clear again', () => {
    const c = new ClarityTracker(DEFAULT_PARAMS)
    c.update(0, bad)
    c.update(3000, bad)
    expect(c.update(3033, good).stage).toBe('unclear')
    expect(c.update(3500, good).stage).toBe('clear')
  })

  it('switches to follow-along on the third episode', () => {
    const c = new ClarityTracker(DEFAULT_PARAMS)
    let t = 0
    for (let i = 0; i < 3; i++) {
      c.update(t, bad)
      const s = c.update(t + 2500, bad)
      expect(s.episodes).toBe(i + 1)
      expect(s.followAlong).toBe(i === 2)
      c.update(t + 2600, good)
      c.update(t + 3200, good)
      t += 10000
    }
  })

  it('does not count a blip shorter than the grace period as an episode', () => {
    const c = new ClarityTracker(DEFAULT_PARAMS)
    c.update(0, bad)
    c.update(1500, bad)
    c.update(1600, good)
    expect(c.update(2200, good).episodes).toBe(0)
  })
})
