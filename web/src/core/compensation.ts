import type { Params } from './params'
import { pt, torso } from './pose/geometry'
import { LM, SIDES, type PoseFrame, sideLandmark } from './pose/types'

/**
 * Compensations: the body borrowing another movement to finish the one asked
 * for (hiking the shoulder to get the arm up, leaning to reach). Each is a
 * change from the person's own neutral posture, graded green, yellow or red.
 *
 * Thresholds are clinical values and live in the parameter table.
 */
export type CompensationId =
  | 'shrug'
  | 'trunkLean'
  | 'headDown'
  | 'trunkRotation'
  | 'hipLift'
  | 'trunkBack'
  | 'trunkForward'
  | 'shoulderForward'

export type CompLevel = 'green' | 'yellow' | 'red'

export const COMP_LEVEL_ORDER: readonly CompLevel[] = ['green', 'yellow', 'red']

export function worse(a: CompLevel, b: CompLevel): CompLevel {
  return COMP_LEVEL_ORDER.indexOf(a) >= COMP_LEVEL_ORDER.indexOf(b) ? a : b
}

/** Which way the person faces in a side view: +1 toward image right, -1 toward image left. */
export function facingDirection(frame: PoseFrame): 1 | -1 {
  // Seated, the knees are always in front of the hips.
  let sum = 0
  for (const side of SIDES) {
    const hip = frame.landmarks[sideLandmark(side, 'Hip')]
    const knee = frame.landmarks[sideLandmark(side, 'Knee')]
    if (hip && knee) sum += knee.x - hip.x
  }
  if (sum === 0) {
    const nose = frame.landmarks[LM.nose]
    const ear = frame.landmarks[LM.leftEar]
    if (nose && ear) sum = nose.x - ear.x
  }
  return sum >= 0 ? 1 : -1
}

/** Raw size of one compensation in this frame, in the unit its thresholds use. Null when it cannot be measured. */
export function measureCompensation(id: CompensationId, frame: PoseFrame, neutral: PoseFrame): number | null {
  const t = torso(frame)
  const n = torso(neutral)
  if (!t || !n) return null

  switch (id) {
    case 'shrug': {
      // Shoulder rising toward the ear. Vertical distance only: the arm swinging out does not change it.
      let maxRatio: number | null = null
      for (const side of SIDES) {
        const s = pt(frame, sideLandmark(side, 'Shoulder'))
        const e = pt(frame, sideLandmark(side, 'Ear'))
        const ns = pt(neutral, sideLandmark(side, 'Shoulder'))
        const ne = pt(neutral, sideLandmark(side, 'Ear'))
        if (!s || !e || !ns || !ne) continue
        const base = ns.y - ne.y
        if (base <= 1e-6) continue
        const ratio = 1 - (s.y - e.y) / base
        maxRatio = maxRatio === null ? ratio : Math.max(maxRatio, ratio)
      }
      return maxRatio
    }
    case 'trunkLean':
      return Math.abs(t.leanDeg - n.leanDeg)
    case 'trunkBack':
    case 'trunkForward': {
      // In a side view the in-image lean is the forward/backward pitch.
      const signed = (t.leanDeg - n.leanDeg) * facingDirection(neutral)
      return id === 'trunkForward' ? Math.max(0, signed) : Math.max(0, -signed)
    }
    case 'headDown': {
      const nose = pt(frame, LM.nose)
      const nNose = pt(neutral, LM.nose)
      if (!nose || !nNose) return null
      const base = n.shoulderMid.y - nNose.y
      if (base <= 1e-6) return null
      return 1 - (t.shoulderMid.y - nose.y) / base
    }
    case 'trunkRotation':
      if (n.shoulderWidth <= 1e-6) return null
      return 1 - t.shoulderWidth / n.shoulderWidth
    case 'hipLift': {
      if (n.torsoLength <= 1e-6) return null
      let maxLift: number | null = null
      for (const side of SIDES) {
        const h = pt(frame, sideLandmark(side, 'Hip'))
        const nh = pt(neutral, sideLandmark(side, 'Hip'))
        if (!h || !nh) continue
        const lift = (nh.y - h.y) / n.torsoLength
        maxLift = maxLift === null ? lift : Math.max(maxLift, lift)
      }
      return maxLift
    }
    case 'shoulderForward': {
      if (n.torsoLength <= 1e-6) return null
      const facing = facingDirection(neutral)
      const now = (t.shoulderMid.x - t.hipMid.x) * facing
      const base = (n.shoulderMid.x - n.hipMid.x) * facing
      return (now - base) / n.torsoLength
    }
  }
}

const THRESHOLD_KEYS: Record<CompensationId, { yellow: keyof Params; red: keyof Params }> = {
  shrug: { yellow: 'comp.shrug.yellow', red: 'comp.shrug.red' },
  trunkLean: { yellow: 'comp.trunkLean.yellow', red: 'comp.trunkLean.red' },
  headDown: { yellow: 'comp.headDown.yellow', red: 'comp.headDown.red' },
  trunkRotation: { yellow: 'comp.trunkRotation.yellow', red: 'comp.trunkRotation.red' },
  hipLift: { yellow: 'comp.hipLift.yellow', red: 'comp.hipLift.red' },
  trunkBack: { yellow: 'comp.trunkPitch.yellow', red: 'comp.trunkPitch.red' },
  trunkForward: { yellow: 'comp.trunkPitch.yellow', red: 'comp.trunkPitch.red' },
  shoulderForward: { yellow: 'comp.shoulderForward.yellow', red: 'comp.shoulderForward.red' },
}

export function gradeCompensation(id: CompensationId, value: number, params: Params): CompLevel {
  const keys = THRESHOLD_KEYS[id]
  if (value >= params[keys.red]) return 'red'
  if (value >= params[keys.yellow]) return 'yellow'
  return 'green'
}

/**
 * Collects one compensation over the course of a rep. A rep is graded on what
 * was sustained, not on a single noisy frame: the level reported is the one
 * held for at least a fifth of the rep's frames.
 */
export class CompensationWindow {
  private values: number[] = []

  add(value: number | null): void {
    if (value !== null && Number.isFinite(value)) this.values.push(value)
  }

  clear(): void {
    this.values = []
  }

  get sampleCount(): number {
    return this.values.length
  }

  /** The 80th-percentile magnitude, or null with too few samples to say. */
  sustained(): number | null {
    if (this.values.length < 3) return null
    const sorted = [...this.values].sort((a, b) => a - b)
    return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.8))] ?? null
  }
}
