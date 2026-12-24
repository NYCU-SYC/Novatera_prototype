import type { Landmark, PoseFrame } from './types'

/**
 * The person's own neutral posture, averaged over a few seconds at the start
 * of each camera view. Every compensation is measured as a change from this,
 * never against a textbook posture: someone who always sits a little tilted
 * is not corrected for it.
 */
export class NeutralRecorder {
  private sum: Landmark[] = []
  private count = 0
  private startedAt: number | null = null
  private aspect = 1

  /** Feed only frames that passed the quality gate. Returns progress 0..1. */
  add(frame: PoseFrame, durationMs: number): number {
    if (frame.landmarks.length === 0) return this.progress(frame.t, durationMs)
    if (this.startedAt === null) this.startedAt = frame.t
    this.aspect = frame.aspect
    frame.landmarks.forEach((lm, i) => {
      const s = this.sum[i] ?? { x: 0, y: 0, z: 0, visibility: 0 }
      this.sum[i] = { x: s.x + lm.x, y: s.y + lm.y, z: s.z + lm.z, visibility: s.visibility + lm.visibility }
    })
    this.count += 1
    return this.progress(frame.t, durationMs)
  }

  /** A break in tracking restarts the recording so the average is one continuous pose. */
  restart(): void {
    this.sum = []
    this.count = 0
    this.startedAt = null
  }

  progress(t: number, durationMs: number): number {
    if (this.startedAt === null) return 0
    return Math.min(1, (t - this.startedAt) / durationMs)
  }

  /** The averaged pose, or null if too few frames were seen to trust it. */
  result(t: number): PoseFrame | null {
    if (this.count < 10) return null
    return {
      t,
      aspect: this.aspect,
      people: 1,
      landmarks: this.sum.map((s) => ({
        x: s.x / this.count,
        y: s.y / this.count,
        z: s.z / this.count,
        visibility: s.visibility / this.count,
      })),
    }
  }
}
