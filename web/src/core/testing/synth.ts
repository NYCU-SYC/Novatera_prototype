/**
 * TEST FIXTURE. A geometric stick figure for unit tests of the core rules.
 *
 * It lets a test say "arms at 80 degrees with the left shoulder hiked" and get
 * the 33 landmarks that pose would produce, so the angle maths, the rep
 * counter and the feedback engine can be checked against known inputs.
 *
 * It is not a model of a person and proves nothing about how well the pose
 * estimator sees real elders. Nothing outside `*.test.ts` and the labelled
 * replay harness may import this file; `core/testing/boundary.test.ts`
 * enforces that.
 */
import { LM, type Landmark, type PoseFrame } from '../pose/types'

export interface SynthPose {
  /** Arm elevation from the trunk, degrees, per side. */
  leftArm?: number
  rightArm?: number
  /** Elbow bend, degrees of flexion (0 straight), per side. */
  leftElbow?: number
  rightElbow?: number
  /** Shoulder raised toward the ear, as a fraction of the neutral shoulder-to-ear height. */
  leftShrug?: number
  rightShrug?: number
  /** Trunk lean in degrees; positive toward the person's left. */
  lean?: number
  /** Knee raised, as a fraction of torso length. */
  leftKnee?: number
  rightKnee?: number
  /** Head dropped, as a fraction of the neutral nose-to-shoulder height. */
  headDown?: number
  /** Trunk turned: shoulder width multiplied by this (1 is square to the camera). */
  shoulderScale?: number
  /** Whole body shifted in the image (normalised units). */
  dx?: number
  dy?: number
  /** Body size multiplier; larger is closer to the camera. */
  scale?: number
  visibility?: number
}

const ASPECT = 16 / 9
const TORSO = 0.3
const HALF_SHOULDER = 0.11
const HALF_HIP = 0.075
const UPPER_ARM = 0.17
const FOREARM = 0.15
const NECK = 0.115

export function synthFrame(t: number, pose: SynthPose = {}): PoseFrame {
  const scale = pose.scale ?? 1
  const vis = pose.visibility ?? 0.98
  const pts: { x: number; y: number }[] = Array.from({ length: 33 }, () => ({ x: 0, y: 0 }))
  const hipMid = { x: 0, y: 0 }
  const leanRad = ((pose.lean ?? 0) * Math.PI) / 180

  // Trunk axis from hips to shoulders, in true (aspect-corrected) units, y down.
  const up = { x: Math.sin(leanRad), y: -Math.cos(leanRad) }
  const across = { x: Math.cos(leanRad), y: Math.sin(leanRad) }
  const shoulderMid = { x: hipMid.x + up.x * TORSO, y: hipMid.y + up.y * TORSO }
  const halfShoulder = HALF_SHOULDER * (pose.shoulderScale ?? 1)

  const set = (i: number, p: { x: number; y: number }) => {
    pts[i] = p
  }
  // The person's left is on the image's right.
  const shoulder = (sign: 1 | -1, shrug: number) => ({
    x: shoulderMid.x + across.x * halfShoulder * sign,
    y: shoulderMid.y + across.y * halfShoulder * sign - shrug * (NECK + 0.012),
  })
  const ls = shoulder(1, pose.leftShrug ?? 0)
  const rs = shoulder(-1, pose.rightShrug ?? 0)
  set(LM.leftShoulder, ls)
  set(LM.rightShoulder, rs)

  const lh = { x: hipMid.x + HALF_HIP, y: hipMid.y }
  const rh = { x: hipMid.x - HALF_HIP, y: hipMid.y }
  set(LM.leftHip, lh)
  set(LM.rightHip, rh)

  const arm = (s: { x: number; y: number }, hip: { x: number; y: number }, sign: 1 | -1, elevation: number, flex: number) => {
    // Rotate the shoulder-to-hip direction outward by the elevation angle.
    const down = { x: hip.x - s.x, y: hip.y - s.y }
    const dl = Math.hypot(down.x, down.y)
    const d = { x: down.x / dl, y: down.y / dl }
    const a = (-sign * elevation * Math.PI) / 180
    const dir = { x: d.x * Math.cos(a) - d.y * Math.sin(a), y: d.x * Math.sin(a) + d.y * Math.cos(a) }
    const elbow = { x: s.x + dir.x * UPPER_ARM, y: s.y + dir.y * UPPER_ARM }
    const f = (sign * flex * Math.PI) / 180
    const fd = { x: dir.x * Math.cos(f) - dir.y * Math.sin(f), y: dir.x * Math.sin(f) + dir.y * Math.cos(f) }
    const wrist = { x: elbow.x + fd.x * FOREARM, y: elbow.y + fd.y * FOREARM }
    return { elbow, wrist }
  }
  const la = arm(ls, lh, 1, pose.leftArm ?? 12, pose.leftElbow ?? 0)
  const ra = arm(rs, rh, -1, pose.rightArm ?? 12, pose.rightElbow ?? 0)
  set(LM.leftElbow, la.elbow)
  set(LM.leftWrist, la.wrist)
  set(LM.leftIndex, la.wrist)
  set(LM.rightElbow, ra.elbow)
  set(LM.rightWrist, ra.wrist)
  set(LM.rightIndex, ra.wrist)

  const nose = {
    x: shoulderMid.x + up.x * NECK,
    y: shoulderMid.y + up.y * NECK + (pose.headDown ?? 0) * NECK,
  }
  set(LM.nose, nose)
  set(LM.leftEye, { x: nose.x + 0.02, y: nose.y - 0.025 })
  set(LM.rightEye, { x: nose.x - 0.02, y: nose.y - 0.025 })
  set(LM.leftEar, { x: nose.x + 0.045, y: nose.y - 0.012 })
  set(LM.rightEar, { x: nose.x - 0.045, y: nose.y - 0.012 })
  set(LM.mouthLeft, { x: nose.x + 0.015, y: nose.y + 0.028 })
  set(LM.mouthRight, { x: nose.x - 0.015, y: nose.y + 0.028 })

  const lk = { x: lh.x + 0.015, y: lh.y + 0.05 - (pose.leftKnee ?? 0) * TORSO }
  const rk = { x: rh.x - 0.015, y: rh.y + 0.05 - (pose.rightKnee ?? 0) * TORSO }
  set(LM.leftKnee, lk)
  set(LM.rightKnee, rk)
  set(LM.leftAnkle, { x: lk.x, y: lh.y + 0.2 })
  set(LM.rightAnkle, { x: rk.x, y: rh.y + 0.2 })

  const cx = 0.5 + (pose.dx ?? 0)
  const cy = 0.7 + (pose.dy ?? 0)
  const landmarks: Landmark[] = pts.map((p) => ({
    x: cx + (p.x * scale) / ASPECT,
    y: cy + p.y * scale,
    z: 0,
    visibility: vis,
  }))
  return { t, landmarks, aspect: ASPECT, people: 1 }
}

/** A smooth up-hold-down movement between two values; returns the value at time t within one cycle. */
export function cycleValue(tInCycle: number, rest: number, peak: number, upMs: number, holdMs: number, downMs: number): number {
  const ease = (x: number) => 0.5 - 0.5 * Math.cos(Math.PI * Math.min(1, Math.max(0, x)))
  if (tInCycle < upMs) return rest + (peak - rest) * ease(tInCycle / upMs)
  if (tInCycle < upMs + holdMs) return peak
  if (tInCycle < upMs + holdMs + downMs) return peak - (peak - rest) * ease((tInCycle - upMs - holdMs) / downMs)
  return rest
}
