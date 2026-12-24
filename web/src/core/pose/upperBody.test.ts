import { describe, expect, it } from 'vitest'
import { armElevation, torso } from './geometry'
import { synthFrame } from '../testing/synth'
import { LM, type PoseFrame } from './types'
import { FramingTracker, hipsSeen, withEstimatedHips } from './upperBody'

/** The same person with the hips below the picture, as a pose model reports them: placed by guesswork, low confidence. */
function hipsHidden(frame: PoseFrame, wobble = 0): PoseFrame {
  const landmarks = frame.landmarks.map((lm, i) =>
    i === LM.leftHip || i === LM.rightHip || i >= LM.leftKnee ? { ...lm, x: lm.x + wobble, y: 1.08, visibility: 0.12 } : lm,
  )
  return { ...frame, landmarks }
}

describe('working from the upper body alone', () => {
  it('places the hips where a seated adult facing the camera has them', () => {
    const real = synthFrame(0, {})
    const estimated = withEstimatedHips(hipsHidden(real))!
    const a = torso(real)!
    const b = torso(estimated)!
    // Within a sixth of the trunk's length of the real hips, and the trunk line upright.
    expect(Math.abs(b.torsoLength - a.torsoLength) / a.torsoLength).toBeLessThan(0.17)
    expect(Math.abs(b.leanDeg)).toBeLessThan(0.5)
  })

  it('gives the same arm elevation as the real hips do', () => {
    for (const arm of [20, 60, 90, 140]) {
      const real = synthFrame(0, { leftArm: arm, rightArm: arm })
      const upper = withEstimatedHips(hipsHidden(real))!
      for (const side of ['left', 'right'] as const) {
        expect(Math.abs(armElevation(upper, side)! - armElevation(real, side)!)).toBeLessThan(6)
      }
    }
  })

  it('follows the trunk when the person leans, so a lean is not read as arm range', () => {
    const upright = withEstimatedHips(hipsHidden(synthFrame(0, { leftArm: 80, rightArm: 80 })))!
    const leaning = withEstimatedHips(hipsHidden(synthFrame(0, { leftArm: 80, rightArm: 80, lean: 12 })))!
    expect(Math.abs(torso(leaning)!.leanDeg)).toBeGreaterThan(6)
    expect(Math.abs(armElevation(leaning, 'left')! - armElevation(upright, 'left')!)).toBeLessThan(8)
  })

  it('is not thrown by wherever the model guessed the hidden hips to be', () => {
    const a = withEstimatedHips(hipsHidden(synthFrame(0, { leftArm: 70 }), 0))!
    const b = withEstimatedHips(hipsHidden(synthFrame(0, { leftArm: 70 }), 0.2))!
    expect(armElevation(a, 'left')).toBeCloseTo(armElevation(b, 'left')!, 6)
  })

  it('settles on one way of measuring for a whole exercise', () => {
    const tracker = new FramingTracker(0.55)
    const full = (t: number) => synthFrame(t, {})
    expect(hipsSeen(full(0), 0.55)).toBe(true)
    tracker.apply(full(0))
    expect(tracker.framing).toBe('full')
    // A blink of lost hips changes nothing.
    tracker.apply(hipsHidden(full(100)))
    tracker.apply(full(200))
    expect(tracker.framing).toBe('full')
    // Hips gone for good: measure from the shoulders, and stay there even when the hips flicker back.
    for (let t = 300; t <= 1200; t += 100) tracker.apply(hipsHidden(full(t)))
    expect(tracker.framing).toBe('upper')
    const back = tracker.apply(full(1300))
    expect(tracker.framing).toBe('upper')
    expect(back.landmarks[LM.leftHip]).not.toEqual(full(1300).landmarks[LM.leftHip])
    // A new exercise decides afresh.
    tracker.reset()
    tracker.apply(full(1400))
    expect(tracker.framing).toBe('full')
  })

  it('starts from the shoulders when the hips were never in the picture', () => {
    const tracker = new FramingTracker(0.55)
    const out = tracker.apply(hipsHidden(synthFrame(0, {})))
    expect(tracker.framing).toBe('upper')
    expect(out.landmarks[LM.leftHip]!.visibility).toBeGreaterThan(0.5)
  })
})
