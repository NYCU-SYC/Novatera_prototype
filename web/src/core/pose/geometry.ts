import { LM, type Landmark, type PoseFrame, type Side, type Vec2, sideLandmark } from './types'

/**
 * In-plane geometry for one RGB camera.
 *
 * Everything here is 2D. A single camera only measures what happens in the
 * image plane, so each exercise is defined for the camera view where its
 * movement lies in that plane (shoulder abduction from the front, shoulder
 * flexion from the side). Out-of-plane angles are not estimated.
 */

export function pt(frame: PoseFrame, index: number): Vec2 | null {
  const lm: Landmark | undefined = frame.landmarks[index]
  if (!lm) return null
  return { x: lm.x * frame.aspect, y: lm.y }
}

export function mid(a: Vec2, b: Vec2): Vec2 {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
}

export function sub(a: Vec2, b: Vec2): Vec2 {
  return { x: a.x - b.x, y: a.y - b.y }
}

export function len(v: Vec2): number {
  return Math.hypot(v.x, v.y)
}

export function dist(a: Vec2, b: Vec2): number {
  return len(sub(a, b))
}

const DEG = 180 / Math.PI

/** Unsigned angle between two vectors, 0..180 degrees. */
export function angleBetween(u: Vec2, v: Vec2): number {
  const lu = len(u)
  const lv = len(v)
  if (lu === 0 || lv === 0) return 0
  const cos = Math.min(1, Math.max(-1, (u.x * v.x + u.y * v.y) / (lu * lv)))
  return Math.acos(cos) * DEG
}

/** Interior angle at joint b of the chain a-b-c, 0..180 degrees. 180 is a straight limb. */
export function jointAngle(a: Vec2, b: Vec2, c: Vec2): number {
  return angleBetween(sub(a, b), sub(c, b))
}

/** Signed tilt of a vector from straight up, in degrees. Positive leans toward image right. */
export function tiltFromVertical(v: Vec2): number {
  // Image y grows downward, so "up" is negative y.
  return Math.atan2(v.x, -v.y) * DEG
}

export interface Torso {
  shoulderMid: Vec2
  hipMid: Vec2
  /** Shoulder-to-shoulder distance: the body-size unit for front views. */
  shoulderWidth: number
  /** Shoulder-mid to hip-mid distance: the body-size unit that survives a side view. */
  torsoLength: number
  /** Lean of the trunk from vertical. Positive toward image right. */
  leanDeg: number
}

export function torso(frame: PoseFrame): Torso | null {
  const ls = pt(frame, LM.leftShoulder)
  const rs = pt(frame, LM.rightShoulder)
  const lh = pt(frame, LM.leftHip)
  const rh = pt(frame, LM.rightHip)
  if (!ls || !rs || !lh || !rh) return null
  const shoulderMid = mid(ls, rs)
  const hipMid = mid(lh, rh)
  return {
    shoulderMid,
    hipMid,
    shoulderWidth: dist(ls, rs),
    torsoLength: dist(shoulderMid, hipMid),
    leanDeg: tiltFromVertical(sub(shoulderMid, hipMid)),
  }
}

/**
 * Arm elevation: the angle between the upper arm and the trunk line on the
 * same side. 0 is the arm hanging at the side, 90 horizontal, 180 overhead.
 * Seen from the front this is shoulder abduction; from the side, flexion.
 * Measuring against the trunk (not against gravity) keeps a trunk lean from
 * being counted as arm range.
 */
export function armElevation(frame: PoseFrame, side: Side): number | null {
  const shoulder = pt(frame, sideLandmark(side, 'Shoulder'))
  const elbow = pt(frame, sideLandmark(side, 'Elbow'))
  const hip = pt(frame, sideLandmark(side, 'Hip'))
  if (!shoulder || !elbow || !hip) return null
  return angleBetween(sub(elbow, shoulder), sub(hip, shoulder))
}

/** Elbow angle: 180 is straight, smaller is more bent. */
export function elbowAngle(frame: PoseFrame, side: Side): number | null {
  const s = pt(frame, sideLandmark(side, 'Shoulder'))
  const e = pt(frame, sideLandmark(side, 'Elbow'))
  const w = pt(frame, sideLandmark(side, 'Wrist'))
  if (!s || !e || !w) return null
  return jointAngle(s, e, w)
}

/** Knee angle: 180 is straight, about 90 is sitting with the foot on the floor. */
export function kneeAngle(frame: PoseFrame, side: Side): number | null {
  const h = pt(frame, sideLandmark(side, 'Hip'))
  const k = pt(frame, sideLandmark(side, 'Knee'))
  const a = pt(frame, sideLandmark(side, 'Ankle'))
  if (!h || !k || !a) return null
  return jointAngle(h, k, a)
}

/** Hip angle (trunk to thigh): about 90 sitting, 180 standing. */
export function hipAngle(frame: PoseFrame, side: Side): number | null {
  const s = pt(frame, sideLandmark(side, 'Shoulder'))
  const h = pt(frame, sideLandmark(side, 'Hip'))
  const k = pt(frame, sideLandmark(side, 'Knee'))
  if (!s || !h || !k) return null
  return jointAngle(s, h, k)
}

export interface HeadLevels {
  chin: number
  nose: number
  forehead: number
  headTop: number
}

/**
 * The y-levels of head landmarks the product uses to describe reach in plain
 * words ("up to the forehead"). BlazePose has no chin or crown point, so the
 * two are extrapolated from the ears and mouth. The ratios are design
 * assumptions and are held in one place so they can be tuned against video.
 */
export function headLevels(frame: PoseFrame): HeadLevels | null {
  const nose = pt(frame, LM.nose)
  const le = pt(frame, LM.leftEar)
  const re = pt(frame, LM.rightEar)
  const lEye = pt(frame, LM.leftEye)
  const rEye = pt(frame, LM.rightEye)
  const ml = pt(frame, LM.mouthLeft)
  const mr = pt(frame, LM.mouthRight)
  if (!nose || !le || !re || !lEye || !rEye || !ml || !mr) return null
  const eyeY = (lEye.y + rEye.y) / 2
  const mouthY = (ml.y + mr.y) / 2
  // Vertical face unit: eye line to mouth line. It holds up when the head turns, unlike ear width.
  const unit = Math.max(1e-6, mouthY - eyeY)
  return {
    chin: mouthY + 0.75 * unit,
    nose: nose.y,
    forehead: eyeY - 0.7 * unit,
    headTop: eyeY - 1.9 * unit,
  }
}

export type ReachLevel = 'below' | 'shoulder' | 'chin' | 'nose' | 'forehead' | 'headTop'

/** Ordered from lowest to highest; the index is used as an ordinal score. */
export const REACH_ORDER: readonly ReachLevel[] = ['below', 'shoulder', 'chin', 'nose', 'forehead', 'headTop']

/** The highest body landmark the wrist has passed. */
export function reachLevel(frame: PoseFrame, side: Side): ReachLevel | null {
  const wrist = pt(frame, sideLandmark(side, 'Wrist'))
  const shoulder = pt(frame, sideLandmark(side, 'Shoulder'))
  const head = headLevels(frame)
  if (!wrist || !shoulder || !head) return null
  // Smaller y is higher in the image.
  if (wrist.y <= head.headTop) return 'headTop'
  if (wrist.y <= head.forehead) return 'forehead'
  if (wrist.y <= head.nose) return 'nose'
  if (wrist.y <= head.chin) return 'chin'
  if (wrist.y <= shoulder.y) return 'shoulder'
  return 'below'
}

/**
 * Continuous version of reach for the rep counter: 0 at hip height, 1 at the
 * estimated top of the head, linear in between and unclamped above.
 */
export function reachHeight(frame: PoseFrame, side: Side): number | null {
  const wrist = pt(frame, sideLandmark(side, 'Wrist'))
  const hip = pt(frame, sideLandmark(side, 'Hip'))
  const head = headLevels(frame)
  if (!wrist || !hip || !head) return null
  const span = hip.y - head.headTop
  if (span <= 0) return null
  return (hip.y - wrist.y) / span
}
