import { gradeCompensation, type CompensationId } from './compensation'
import type { ExerciseDef } from './exercises'
import type { CueId } from './feedback'
import type { Params } from './params'
import type { Side } from './pose/types'
import type { SideTarget } from './repCounter'

/**
 * Guidance while the movement is happening.
 *
 * The feedback engine judges a repetition once it is over, and speaks
 * sparingly so as not to nag. That leaves the person with nothing to go on
 * during the movement itself: how far there is still to go, when they have
 * arrived, and whether the body is drifting. This fills that gap on screen,
 * without adding speech.
 *
 * It introduces no clinical values of its own. "Arrived" is the target the
 * therapist prescribed for this person; "drifting" uses the same compensation
 * thresholds as the per-repetition grading; "too far" is the therapist's safe
 * range. The few numbers defined here only decide how soon and how steadily a
 * message is shown, and are product-design assumptions.
 */
export type GuideStep =
  /** At rest: begin the movement. */
  | 'start'
  /** On the way, not yet at the target. */
  | 'more'
  /** At the target: hold for the prescribed pause. */
  | 'hold'
  /** Come back to the start. */
  | 'back'

export interface LiveGuide {
  step: GuideStep
  /** Progress toward this person's own target, per side: 0 at rest, 1 at the target, a little above when past it. */
  sides: Partial<Record<Side, number>>
  /** When both sides move together and one is clearly behind: that side. */
  lagging: Side | null
  /** Something to put right this moment: a compensation being seen now, or movement past the therapist's safe range. */
  fix: CueId | null
  /** The target has been reached in this repetition. */
  reached: boolean
}

export interface LiveGuideInput {
  t: number
  /** The exercise's main measure per side; null where it could not be measured. */
  values: Partial<Record<Side, number | null>>
  targets: Partial<Record<Side, SideTarget>>
  /** The repetition counter's own view of whether a repetition is under way. */
  phase: 'rest' | 'moving'
  /** This frame's size of each watched compensation; null where it could not be measured. */
  comps: ReadonlyMap<CompensationId, number | null>
}

/** The gauge does not grow past this, however far the person goes. */
const MAX_SHOWN = 1.25
/** One side counts as behind when the other is at least half way and this far ahead. */
const LAG_FROM = 0.5
const LAG_MARGIN = 0.25
/** Coming down by this much before reaching the target means the person has turned back. */
const TURNED_BACK = 0.2
/** A clear compensation is shown almost at once; a mild one only if it stays. Either is withdrawn once it has gone for a moment. */
const RED_AFTER_MS = 300
const YELLOW_AFTER_MS = 1000
const CLEAR_AFTER_MS = 400
/** Smoothing of the compensation measures, so that one noisy frame neither raises nor clears a message. */
const SMOOTH = 0.35

interface CompTrack {
  value: number | null
  yellowSince: number | null
  redSince: number | null
  greenSince: number | null
  shown: boolean
}

export class LiveGuideTracker {
  private peak = 0
  private reachedAt: number | null = null
  private readonly tracks = new Map<CompensationId, CompTrack>()

  constructor(
    private readonly params: Params,
    private readonly def: Pick<ExerciseDef, 'laterality' | 'compensations'>,
  ) {
    // Shadow rules are measured for the record but never shown, here as everywhere else.
    for (const c of def.compensations) if (!c.shadow) this.tracks.set(c.id, newTrack())
  }

  reset(): void {
    this.peak = 0
    this.reachedAt = null
    for (const id of this.tracks.keys()) this.tracks.set(id, newTrack())
  }

  update(input: LiveGuideInput): LiveGuide {
    const { t } = input
    const sides: Partial<Record<Side, number>> = {}
    let lo = Infinity
    let hi = -Infinity
    let loSide: Side | null = null
    let overSafe = false
    for (const side of Object.keys(input.targets) as Side[]) {
      const target = input.targets[side]
      const value = input.values[side]
      if (!target || value === null || value === undefined || !Number.isFinite(value)) continue
      const span = target.target - target.rest
      if (Math.abs(span) < 1e-9) continue
      const p = Math.min(MAX_SHOWN, Math.max(0, (value - target.rest) / span))
      sides[side] = p
      if (p < lo) {
        lo = p
        loSide = side
      }
      if (p > hi) hi = p
      if (target.safeMax !== undefined && value > target.safeMax) overSafe = true
    }
    const measured = Number.isFinite(hi)
    // Both sides together: the weaker side decides. Otherwise the side that is moving.
    const combined = !measured ? 0 : this.def.laterality === 'bilateral' ? lo : hi

    if (input.phase === 'rest' || !measured) {
      this.peak = 0
      this.reachedAt = null
      for (const id of this.tracks.keys()) this.tracks.set(id, newTrack())
      return { step: 'start', sides, lagging: null, fix: overSafe ? 'safeMax' : null, reached: false }
    }

    this.peak = Math.max(this.peak, combined)
    if (combined >= 1 && this.reachedAt === null) this.reachedAt = t

    let step: GuideStep
    if (this.reachedAt !== null) {
      const held = t - this.reachedAt
      step = combined >= 0.9 && held < this.params['tempo.holdMs'] ? 'hold' : 'back'
    } else {
      step = this.peak > 0.35 && combined < this.peak - TURNED_BACK ? 'back' : 'more'
    }

    const lagging =
      this.def.laterality === 'bilateral' && step !== 'back' && loSide !== null && Object.keys(sides).length === 2 && hi >= LAG_FROM && hi - lo >= LAG_MARGIN
        ? loSide
        : null

    return { step, sides, lagging, fix: overSafe ? 'safeMax' : this.compensation(t, input.comps), reached: this.reachedAt !== null }
  }

  /** The compensation to point out right now, if any: the clearest one first, then the order the exercise lists them in. */
  private compensation(t: number, comps: ReadonlyMap<CompensationId, number | null>): CueId | null {
    let red: CompensationId | null = null
    let yellow: CompensationId | null = null
    for (const [id, track] of this.tracks) {
      const raw = comps.get(id)
      if (raw === null || raw === undefined || !Number.isFinite(raw)) continue
      track.value = track.value === null ? raw : track.value + SMOOTH * (raw - track.value)
      const level = gradeCompensation(id, track.value, this.params)
      if (level === 'green') {
        track.yellowSince = null
        track.redSince = null
        if (track.greenSince === null) track.greenSince = t
        if (t - track.greenSince >= CLEAR_AFTER_MS) track.shown = false
      } else {
        track.greenSince = null
        if (track.yellowSince === null) track.yellowSince = t
        if (level === 'red') {
          if (track.redSince === null) track.redSince = t
        } else {
          track.redSince = null
        }
        if ((track.redSince !== null && t - track.redSince >= RED_AFTER_MS) || t - track.yellowSince >= YELLOW_AFTER_MS) track.shown = true
      }
      if (!track.shown) continue
      if (level === 'red') red ??= id
      else yellow ??= id
    }
    const id = red ?? yellow
    return id ? `comp:${id}` : null
  }
}

function newTrack(): CompTrack {
  return { value: null, yellowSince: null, redSince: null, greenSince: null, shown: false }
}
