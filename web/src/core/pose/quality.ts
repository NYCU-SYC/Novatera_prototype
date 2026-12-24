import type { Params } from '../params'
import { dist, pt, torso } from './geometry'
import { LM, type LandmarkName, type PoseFrame } from './types'

/**
 * The quality gate: decides, frame by frame, whether the pose can be trusted.
 *
 * When it cannot, the product neither counts nor corrects. It says "I could
 * not see clearly" and helps the person back into view. The gate looks only
 * at the landmarks the current exercise actually needs, so a table hiding
 * the legs does not block an arm exercise.
 */
export type FrameQuality = 'good' | 'unusable'

export type QualityReason =
  | 'nobody'
  | 'severalPeople'
  | 'lowConfidence'
  | 'outOfFrame'
  | 'jump'
  | 'swapped'
  | 'tooClose'
  | 'tooFar'

export interface FrameAssessment {
  quality: FrameQuality
  reason: QualityReason | null
  /** A single direction for the person, when the cause has one. */
  hint: PositionHint | null
}

/** Directions are the person's own: `moveLeft` means toward their left hand. */
export type PositionHint = 'moveBack' | 'moveCloser' | 'moveLeft' | 'moveRight' | 'faceCamera' | 'askOthersToLeave'

export interface QualityOptions {
  required: readonly LandmarkName[]
  /** Shoulder width as a fraction of image height; outside this band the person is too far or too close. */
  minShoulderWidth: number
  maxShoulderWidth: number
  /** Side views show the shoulders stacked, so the width band and the swap check do not apply. */
  sideView: boolean
}

const EDGE_MARGIN = 0.02

export class QualityGate {
  private previous: PoseFrame | null = null
  /** Sign of (left shoulder x - right shoulder x) when first seen well; a flip means left and right were swapped. */
  private orientation: number | null = null

  constructor(
    private readonly params: Params,
    private options: QualityOptions,
  ) {}

  setOptions(options: QualityOptions): void {
    this.options = options
    this.orientation = null
  }

  reset(): void {
    this.previous = null
    this.orientation = null
  }

  assess(frame: PoseFrame): FrameAssessment {
    const result = this.assessInner(frame)
    this.previous = frame.landmarks.length > 0 ? frame : null
    return result
  }

  private assessInner(frame: PoseFrame): FrameAssessment {
    if (frame.landmarks.length === 0) return bad('nobody', null)
    if (frame.people > 1) return bad('severalPeople', 'askOthersToLeave')

    // Body size first. Sitting too close pushes hands and hips out of the
    // picture and drags confidence down, so those would otherwise mask the
    // real cause, which has one clear fix.
    if (!this.options.sideView) {
      const ls = pt(frame, LM.leftShoulder)
      const rs = pt(frame, LM.rightShoulder)
      if (ls && rs) {
        const width = dist(ls, rs)
        if (width > this.options.maxShoulderWidth) return bad('tooClose', 'moveBack')
        if (width < this.options.minShoulderWidth) return bad('tooFar', 'moveCloser')
      }
    }

    const minVis = this.params['quality.minVisibility']
    let lowConfidence = false
    for (const name of this.options.required) {
      const lm = frame.landmarks[LM[name]]
      if (!lm) return bad('lowConfidence', null)
      const inside = lm.x > -EDGE_MARGIN && lm.x < 1 + EDGE_MARGIN && lm.y > -EDGE_MARGIN && lm.y < 1 + EDGE_MARGIN
      if (!inside) {
        // Hints are in the person's own left and right. Facing the camera, the
        // person's left is the image's right, so a point lost off the image's
        // left edge means "move to your left". Points lost off the top or
        // bottom are fixed by sitting further back.
        if (lm.x <= -EDGE_MARGIN) return bad('outOfFrame', 'moveLeft')
        if (lm.x >= 1 + EDGE_MARGIN) return bad('outOfFrame', 'moveRight')
        return bad('outOfFrame', 'moveBack')
      }
      if (lm.visibility < minVis) lowConfidence = true
    }

    const t = torso(frame)
    if (lowConfidence) return bad('lowConfidence', this.options.sideView ? null : 'faceCamera')

    if (!this.options.sideView) {
      const ls = frame.landmarks[LM.leftShoulder]
      const rs = frame.landmarks[LM.rightShoulder]
      if (ls && rs) {
        const sign = Math.sign(ls.x - rs.x)
        if (this.orientation === null && sign !== 0) this.orientation = sign
        else if (sign !== 0 && this.orientation !== null && sign !== this.orientation) return bad('swapped', 'faceCamera')
      }
    }

    if (this.previous && t) {
      const dt = frame.t - this.previous.t
      // A point cannot cross most of the body in one frame; that is the tracker
      // snapping to something else.
      if (dt > 0 && dt < 250) {
        const unit = Math.max(t.shoulderWidth, t.torsoLength * 0.5, 1e-6)
        for (const name of this.options.required) {
          const a = pt(frame, LM[name])
          const b = pt(this.previous, LM[name])
          if (a && b && dist(a, b) / unit > 0.9 * (dt / 66)) return bad('jump', null)
        }
      }
    }

    return { quality: 'good', reason: null, hint: null }
  }
}

function bad(reason: QualityReason, hint: PositionHint | null): FrameAssessment {
  return { quality: 'unusable', reason, hint }
}

/**
 * Turns per-frame verdicts into the staged response of PRD 10.5:
 * under 2 s stay quiet; 2 to 5 s show the outline and pause counting; past
 * 5 s add one spoken direction; past 20 s, or nobody in view, call staff.
 * The third episode in one session switches the rest of it to follow-along.
 */
export type ClarityStage = 'clear' | 'grace' | 'unclear' | 'unclearSpoken' | 'absent'

export interface ClarityState {
  stage: ClarityStage
  /** How long the current unclear spell has lasted. */
  unclearMs: number
  /** Unclear episodes (each lasting past the grace period) so far in this session. */
  episodes: number
  /** True once episodes reach the limit: stop judging, just lead the movement. */
  followAlong: boolean
  reason: QualityReason | null
  hint: PositionHint | null
}

export class ClarityTracker {
  private unclearSince: number | null = null
  private episodes = 0
  private countedThisSpell = false
  private lastGoodAt: number | null = null

  constructor(private readonly params: Params) {}

  reset(): void {
    this.unclearSince = null
    this.episodes = 0
    this.countedThisSpell = false
    this.lastGoodAt = null
  }

  /** A new exercise starts with a clean slate for the per-exercise episode limit. */
  resetEpisodes(): void {
    this.episodes = 0
  }

  update(t: number, a: FrameAssessment): ClarityState {
    if (a.quality === 'good') {
      // A single good frame in a bad spell is not recovery; ask for a short run of them.
      if (this.unclearSince !== null) {
        if (this.lastGoodAt === null) this.lastGoodAt = t
        if (t - this.lastGoodAt < 400) return this.state(t, a, true)
      }
      this.unclearSince = null
      this.countedThisSpell = false
      this.lastGoodAt = null
      return this.state(t, a, false)
    }
    this.lastGoodAt = null
    if (this.unclearSince === null) this.unclearSince = t
    const ms = t - this.unclearSince
    if (ms >= this.params['quality.unclearAfterMs'] && !this.countedThisSpell) {
      this.countedThisSpell = true
      this.episodes += 1
    }
    return this.state(t, a, true)
  }

  private state(t: number, a: FrameAssessment, inSpell: boolean): ClarityState {
    const unclearMs = inSpell && this.unclearSince !== null ? t - this.unclearSince : 0
    let stage: ClarityStage = 'clear'
    if (inSpell) {
      if (unclearMs >= this.params['quality.absentNotifyMs']) stage = 'absent'
      else if (unclearMs >= this.params['quality.voiceAfterMs']) stage = 'unclearSpoken'
      else if (unclearMs >= this.params['quality.unclearAfterMs']) stage = 'unclear'
      else stage = 'grace'
    }
    return {
      stage,
      unclearMs,
      episodes: this.episodes,
      followAlong: this.episodes >= this.params['quality.followAlongAfter'],
      reason: inSpell ? a.reason : null,
      hint: inSpell ? a.hint : null,
    }
  }
}
