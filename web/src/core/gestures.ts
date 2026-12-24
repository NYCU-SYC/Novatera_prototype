import type { Params } from './params'
import { pt, torso } from './pose/geometry'
import { LM, SIDES, type PoseFrame, sideLandmark } from './pose/types'

/**
 * The elder's one operation: raise a hand and keep it up for two seconds.
 *
 * The ring on screen fills while the hand is up and empties when it comes
 * down. Either hand works. How high counts as "raised" is a personal setting,
 * because someone with a stiff shoulder cannot reach above it.
 */
export type RaiseLevel = 'shoulder' | 'chest'

/** A brief dropout in tracking should not empty the ring. */
const DROPOUT_TOLERANCE_MS = 300

export function isHandRaised(frame: PoseFrame, level: RaiseLevel): boolean {
  const t = torso(frame)
  if (!t) return false
  for (const side of SIDES) {
    const wristLm = frame.landmarks[sideLandmark(side, 'Wrist')]
    const wrist = pt(frame, sideLandmark(side, 'Wrist'))
    const shoulder = pt(frame, sideLandmark(side, 'Shoulder'))
    const elbow = pt(frame, sideLandmark(side, 'Elbow'))
    if (!wristLm || !wrist || !shoulder || !elbow || wristLm.visibility < 0.5) continue
    // "Chest" lowers the bar to a third of the way down the trunk, and asks
    // that the wrist be above the elbow so a hand resting on the lap never counts.
    const line = level === 'shoulder' ? shoulder.y - 0.05 * t.torsoLength : shoulder.y + 0.33 * t.torsoLength
    if (wrist.y < line && wrist.y < elbow.y) return true
  }
  return false
}

export class HandRaiseDetector {
  private since: number | null = null
  private lastSeenUp: number | null = null
  /** After a confirmed raise the hand must come down before another can start. */
  private latched = false

  constructor(
    private readonly params: Params,
    private level: RaiseLevel = 'shoulder',
  ) {}

  setLevel(level: RaiseLevel): void {
    this.level = level
  }

  reset(): void {
    this.since = null
    this.lastSeenUp = null
    this.latched = false
  }

  /** Returns ring progress 0..1 and whether the raise just completed on this frame. */
  update(frame: PoseFrame, usable: boolean): { progress: number; confirmed: boolean } {
    const up = usable && isHandRaised(frame, this.level)
    const t = frame.t
    if (up) {
      this.lastSeenUp = t
      if (this.latched) return { progress: 0, confirmed: false }
      if (this.since === null) this.since = t
      const progress = Math.min(1, (t - this.since) / this.params['handRaise.holdMs'])
      if (progress >= 1) {
        this.latched = true
        this.since = null
        return { progress: 1, confirmed: true }
      }
      return { progress, confirmed: false }
    }
    if (this.lastSeenUp !== null && t - this.lastSeenUp <= DROPOUT_TOLERANCE_MS && this.since !== null) {
      return { progress: Math.min(1, (t - this.since) / this.params['handRaise.holdMs']), confirmed: false }
    }
    this.since = null
    this.latched = false
    return { progress: 0, confirmed: false }
  }
}

/**
 * Experimental stop gesture: both forearms crossed in front of the chest for
 * two seconds. It exists because raising both hands, the original idea,
 * collides with several exercises. It is an extra channel only; the big
 * button stays the dependable one.
 */
export function isCrossedArms(frame: PoseFrame): boolean {
  const t = torso(frame)
  const lw = pt(frame, LM.leftWrist)
  const rw = pt(frame, LM.rightWrist)
  const ls = pt(frame, LM.leftShoulder)
  const rs = pt(frame, LM.rightShoulder)
  if (!t || !lw || !rw || !ls || !rs) return false
  const chestTop = t.shoulderMid.y - 0.05 * t.torsoLength
  const chestBottom = t.shoulderMid.y + 0.55 * t.torsoLength
  const inChest = (y: number) => y > chestTop && y < chestBottom
  // Crossed: each wrist has passed the midline to the other side. The person's left is image right.
  const crossed = lw.x < t.shoulderMid.x - 0.08 * t.shoulderWidth && rw.x > t.shoulderMid.x + 0.08 * t.shoulderWidth
  return crossed && inChest(lw.y) && inChest(rw.y)
}

export class HoldDetector {
  private since: number | null = null
  private latched = false

  constructor(private readonly holdMs: number) {}

  update(t: number, active: boolean): { progress: number; confirmed: boolean } {
    if (!active) {
      this.since = null
      this.latched = false
      return { progress: 0, confirmed: false }
    }
    if (this.latched) return { progress: 0, confirmed: false }
    if (this.since === null) this.since = t
    const progress = Math.min(1, (t - this.since) / this.holdMs)
    if (progress >= 1) {
      this.latched = true
      return { progress: 1, confirmed: true }
    }
    return { progress, confirmed: false }
  }
}

/**
 * A cautious watch for a possible fall. It is an extra alert for staff and
 * nothing more: one RGB camera cannot detect falls reliably (PRD 9.7), and
 * the product must not claim to.
 *
 * It fires on either of two patterns, compared with the neutral posture:
 *  - the shoulders have dropped by more than half the trunk length and the
 *    trunk is far from upright, held for a second;
 *  - the person was moving downward fast and then vanished from view.
 */
export class FallWatch {
  private lowSince: number | null = null
  private lastShoulderY: number | null = null
  private lastT: number | null = null
  private fastDropAt: number | null = null

  reset(): void {
    this.lowSince = null
    this.lastShoulderY = null
    this.lastT = null
    this.fastDropAt = null
  }

  update(frame: PoseFrame, neutral: PoseFrame | null): boolean {
    const n = neutral ? torso(neutral) : null
    const cur = torso(frame)
    if (!n) return false

    if (!cur) {
      // Lost from view within a second of a fast downward movement.
      const suspicious = this.fastDropAt !== null && frame.t - this.fastDropAt < 1000
      this.lastShoulderY = null
      this.lastT = null
      if (suspicious) {
        this.fastDropAt = null
        return true
      }
      return false
    }

    if (this.lastShoulderY !== null && this.lastT !== null && frame.t > this.lastT) {
      const speed = (cur.shoulderMid.y - this.lastShoulderY) / n.torsoLength / ((frame.t - this.lastT) / 1000)
      if (speed > 1.5) this.fastDropAt = frame.t
    }
    this.lastShoulderY = cur.shoulderMid.y
    this.lastT = frame.t

    const dropped = (cur.shoulderMid.y - n.shoulderMid.y) / n.torsoLength
    const tilt = Math.abs(cur.leanDeg - n.leanDeg)
    const hipDrop = (cur.hipMid.y - n.hipMid.y) / n.torsoLength
    const low = dropped > 0.5 && (tilt > 50 || hipDrop > 0.35)
    if (!low) {
      this.lowSince = null
      return false
    }
    if (this.lowSince === null) this.lowSince = frame.t
    return frame.t - this.lowSince >= 1000
  }
}
