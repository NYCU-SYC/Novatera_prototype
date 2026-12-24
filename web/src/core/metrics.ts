import { facingDirection } from './compensation'
import type { ExerciseDef, MetricId } from './exercises'
import {
  armElevation,
  dist,
  elbowAngle,
  hipAngle,
  kneeAngle,
  pt,
  reachHeight,
  torso,
} from './pose/geometry'
import { SIDES, type PoseFrame, type Side, sideLandmark } from './pose/types'

/**
 * One number per side per frame: how far along the exercise's movement the
 * person is, in the exercise's own unit (degrees or a body-size ratio).
 *
 * `neutral` is the person's recorded neutral posture for the current camera
 * view. Metrics that are a change from neutral need it; the rest ignore it.
 */
export function measure(metric: MetricId, frame: PoseFrame, neutral: PoseFrame | null, side: Side): number | null {
  switch (metric) {
    case 'armElevation':
      return armElevation(frame, side)

    case 'reachHeight':
      return reachHeight(frame, side)

    case 'crossReach': {
      // 0 with the hand resting, 1 with the hand on the opposite shoulder.
      const other: Side = side === 'left' ? 'right' : 'left'
      const wrist = pt(frame, sideLandmark(side, 'Wrist'))
      const target = pt(frame, sideLandmark(other, 'Shoulder'))
      const t = torso(frame)
      if (!wrist || !target || !t || t.shoulderWidth <= 1e-6) return null
      const d = dist(wrist, target) / t.shoulderWidth
      const touch = 0.35
      let rest = 1.9
      if (neutral) {
        const nw = pt(neutral, sideLandmark(side, 'Wrist'))
        const nt = pt(neutral, sideLandmark(other, 'Shoulder'))
        const n = torso(neutral)
        if (nw && nt && n && n.shoulderWidth > 1e-6) rest = Math.max(touch + 0.3, dist(nw, nt) / n.shoulderWidth)
      }
      return Math.min(1, (rest - d) / (rest - touch))
    }

    case 'trunkSideBend': {
      // Degrees of lean toward this side, from neutral. The person's left is image right when facing the camera.
      const t = torso(frame)
      if (!t) return null
      const base = neutral ? (torso(neutral)?.leanDeg ?? 0) : 0
      const delta = t.leanDeg - base
      return side === 'left' ? Math.max(0, delta) : Math.max(0, -delta)
    }

    case 'trunkRotation': {
      // Turning the trunk narrows the shoulders as the camera sees them. The
      // nose moving off-centre says which way.
      const t = torso(frame)
      const n = neutral ? torso(neutral) : null
      const nose = frame.landmarks[0]
      if (!t || !n || !nose || n.shoulderWidth <= 1e-6) return null
      const shrink = Math.max(0, 1 - t.shoulderWidth / n.shoulderWidth)
      const offset = nose.x * frame.aspect - t.shoulderMid.x
      const turningLeft = offset > 0
      return (side === 'left') === turningLeft ? shrink : 0
    }

    case 'kneeLift': {
      const knee = pt(frame, sideLandmark(side, 'Knee'))
      if (!knee || !neutral) return null
      const nKnee = pt(neutral, sideLandmark(side, 'Knee'))
      const n = torso(neutral)
      if (!nKnee || !n || n.torsoLength <= 1e-6) return null
      return (nKnee.y - knee.y) / n.torsoLength
    }

    case 'elbowFlexion': {
      const a = elbowAngle(frame, side)
      return a === null ? null : 180 - a
    }

    case 'forwardReach': {
      const wrist = pt(frame, sideLandmark(side, 'Wrist'))
      const shoulder = pt(frame, sideLandmark(side, 'Shoulder'))
      const t = torso(frame)
      if (!wrist || !shoulder || !t || t.torsoLength <= 1e-6) return null
      const facing = facingDirection(neutral ?? frame)
      return ((wrist.x - shoulder.x) * facing) / t.torsoLength
    }

    case 'kneeExtension':
      return kneeAngle(frame, side)

    case 'standUp': {
      // Standing straightens both the knee and the hip; taking the smaller of
      // the two keeps a forward bow with straight knees from reading as upright.
      const k = kneeAngle(frame, side)
      const h = hipAngle(frame, side)
      if (k === null || h === null) return null
      return Math.min(k, h)
    }

    case 'handOpenness':
      // Measured from hand landmarks, not the body pose. See handOpenness().
      return null
  }
}

/** A hand as MediaPipe Hand Landmarker reports it: 21 points. */
export interface HandPoint {
  x: number
  y: number
}

const FINGERTIPS = [4, 8, 12, 16, 20] as const

/**
 * Openness of one hand: mean fingertip-to-wrist distance over palm length.
 * About 1.0 for a fist and 1.9 for a flat open hand. A ratio of the hand's own
 * size, so it does not change with distance from the camera.
 */
export function handOpenness(hand: readonly HandPoint[], aspect: number): number | null {
  const wrist = hand[0]
  const middleKnuckle = hand[9]
  if (!wrist || !middleKnuckle) return null
  const fix = (p: HandPoint) => ({ x: p.x * aspect, y: p.y })
  const palm = dist(fix(wrist), fix(middleKnuckle))
  if (palm <= 1e-6) return null
  let sum = 0
  for (const i of FINGERTIPS) {
    const tip = hand[i]
    if (!tip) return null
    sum += dist(fix(wrist), fix(tip))
  }
  return sum / FINGERTIPS.length / palm
}

/**
 * In a side view the two sides overlap in the image. The side to measure is
 * the one the camera sees better.
 */
export function visibleSide(frame: PoseFrame): Side {
  const score = (side: Side) =>
    (['Shoulder', 'Elbow', 'Wrist', 'Hip', 'Knee'] as const).reduce(
      (sum, part) => sum + (frame.landmarks[sideLandmark(side, part)]?.visibility ?? 0),
      0,
    )
  return score('left') >= score('right') ? 'left' : 'right'
}

/** Which sides an exercise measures for this person and this frame. */
export function activeSides(def: ExerciseDef, prescribed: Side | 'both', frame: PoseFrame): readonly Side[] {
  if (def.laterality === 'single') {
    if (def.view === 'side') return [prescribed === 'both' ? visibleSide(frame) : prescribed]
    return prescribed === 'both' ? SIDES : [prescribed]
  }
  return prescribed === 'both' ? SIDES : [prescribed]
}
