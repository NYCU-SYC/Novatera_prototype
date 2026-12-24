import { LM, type Landmark, type PoseFrame } from './types'

/**
 * Working from the upper body alone.
 *
 * At home the camera is a laptop or a tablet on a table. The person's hips
 * are often below the picture or behind the table, and a pose model then
 * places them by guesswork. Arm exercises do not need the hips for anything
 * but the line of the trunk, which the shoulders give just as well: the
 * trunk runs at right angles to the line through both shoulders.
 *
 * When the hips cannot be seen, this replaces them with points placed on that
 * line. Nothing else in the frame is touched.
 *
 * The two ratios are body-proportion assumptions for an adult facing the
 * camera. They are product-design values, not clinical ones, and have not
 * been checked against recordings of real people. Only the *direction* of the
 * trunk matters to arm elevation; the *length* matters to how reach height is
 * scaled between the lap and the top of the head.
 */
export const TORSO_PER_SHOULDER_WIDTH = 1.45
export const HIP_PER_SHOULDER_WIDTH = 0.62

/** What the camera has of the person: the trunk down to the hips, or the shoulders and arms only. */
export type Framing = 'full' | 'upper'

const BOTTOM_EDGE = 0.985

function seen(lm: Landmark | undefined, minVisibility: number): boolean {
  return !!lm && lm.visibility >= minVisibility && lm.x > -0.02 && lm.x < 1.02 && lm.y > -0.02
}

export function shouldersSeen(frame: PoseFrame, minVisibility: number): boolean {
  return seen(frame.landmarks[LM.leftShoulder], minVisibility) && seen(frame.landmarks[LM.rightShoulder], minVisibility)
}

/** Both hips are in the picture and the model is confident of them. */
export function hipsSeen(frame: PoseFrame, minVisibility: number): boolean {
  const l = frame.landmarks[LM.leftHip]
  const r = frame.landmarks[LM.rightHip]
  return seen(l, minVisibility) && seen(r, minVisibility) && l!.y < BOTTOM_EDGE && r!.y < BOTTOM_EDGE
}

/** The same frame with the hips placed from the shoulder line; null when the shoulders themselves are missing. */
export function withEstimatedHips(frame: PoseFrame): PoseFrame | null {
  const ls = frame.landmarks[LM.leftShoulder]
  const rs = frame.landmarks[LM.rightShoulder]
  if (!ls || !rs) return null
  const a = frame.aspect
  // Work in true proportions (x scaled by the picture's aspect), as the geometry module does.
  const sx = (ls.x - rs.x) * a
  const sy = ls.y - rs.y
  const width = Math.hypot(sx, sy)
  if (width < 1e-6) return null
  const ux = sx / width
  const uy = sy / width
  // At right angles to the shoulder line, on the side that points down the picture.
  let dx = -uy
  let dy = ux
  if (dy < 0) {
    dx = -dx
    dy = -dy
  }
  const midX = ((ls.x + rs.x) / 2) * a + dx * width * TORSO_PER_SHOULDER_WIDTH
  const midY = (ls.y + rs.y) / 2 + dy * width * TORSO_PER_SHOULDER_WIDTH
  const half = (width * HIP_PER_SHOULDER_WIDTH) / 2
  const confidence = Math.min(ls.visibility, rs.visibility)
  const hip = (sign: 1 | -1): Landmark => ({ x: (midX + sign * ux * half) / a, y: midY + sign * uy * half, z: 0, visibility: confidence })
  const landmarks = frame.landmarks.slice()
  landmarks[LM.leftHip] = hip(1)
  landmarks[LM.rightHip] = hip(-1)
  return { ...frame, landmarks }
}

/**
 * Decides, for one exercise at a time, whether the hips are taken from the
 * picture or from the shoulder line, and does not flip back and forth: a
 * measurement that changed its reference in the middle of a movement would
 * jump. Once the hips have gone missing for a moment, the rest of the
 * exercise is measured from the shoulders.
 */
export class FramingTracker {
  private mode: Framing | null = null
  private missingSince: number | null = null

  constructor(
    private readonly minVisibility: number,
    /** How long the hips must be out of sight before giving up on them. */
    private readonly giveUpAfterMs = 600,
  ) {}

  get framing(): Framing | null {
    return this.mode
  }

  /** A new exercise decides afresh. */
  reset(): void {
    this.mode = null
    this.missingSince = null
  }

  apply(frame: PoseFrame): PoseFrame {
    if (frame.landmarks.length === 0 || !shouldersSeen(frame, this.minVisibility)) return frame
    if (this.mode === 'upper') return withEstimatedHips(frame) ?? frame
    if (hipsSeen(frame, this.minVisibility)) {
      this.mode = 'full'
      this.missingSince = null
      return frame
    }
    if (this.mode === null) {
      this.mode = 'upper'
      return withEstimatedHips(frame) ?? frame
    }
    // Full so far, and the hips have just dropped out: ride out a blink, then settle on the shoulders.
    if (this.missingSince === null) this.missingSince = frame.t
    if (frame.t - this.missingSince >= this.giveUpAfterMs) {
      this.mode = 'upper'
      return withEstimatedHips(frame) ?? frame
    }
    return frame
  }
}
