import { describe, expect, it } from 'vitest'
import { synthFrame } from '@/core/testing/synth'
import { decodePose, PoseRecorder } from './poseRecorder'

describe('PoseRecorder', () => {
  it('keeps about ten frames a second and reads back what it stored', () => {
    const rec = new PoseRecorder()
    for (let t = 0; t <= 2000; t += 33) rec.add(synthFrame(t))
    expect(rec.frames).toBeGreaterThanOrEqual(19)
    expect(rec.frames).toBeLessThanOrEqual(22)
    const back = decodePose(rec.bytes())
    expect(back).toHaveLength(rec.frames)
    const first = synthFrame(0)
    expect(back[0]?.points[11]?.x).toBeCloseTo(first.landmarks[11]?.x ?? 0, 3)
    expect(back[1]?.dt).toBeGreaterThanOrEqual(95)
  })

  it('stores positions only: 100 numbers a frame, nothing else', () => {
    const rec = new PoseRecorder()
    rec.add(synthFrame(0))
    expect(rec.bytes().byteLength).toBe(200)
  })
})
