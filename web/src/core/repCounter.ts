import type { Laterality } from './exercises'
import type { Params } from './params'
import type { Side } from './pose/types'

/**
 * Counts repetitions with a small state machine, and grades each one by how
 * far it went against the person's own target.
 *
 * Why a state machine and not a learned classifier: every count can be
 * explained ("the arm left the start, passed 35% of the target, and came
 * back"), every threshold can be set per person, and no labelled data from
 * elders is needed before it works. This is the PRD's deliberate choice.
 */
export type RepGrade = 'achieved' | 'near' | 'below'

export interface SideTarget {
  /** Metric value at rest. */
  rest: number
  /** Metric value the person is aiming for. */
  target: number
  /** Metric value the therapist does not want exceeded, if set. */
  safeMax?: number
}

export interface RepConfig {
  laterality: Laterality
  targets: Partial<Record<Side, SideTarget>>
}

export interface RepSample {
  t: number
  /** Raw metric per side; null where it could not be measured this frame. */
  values: Partial<Record<Side, number | null>>
  /** Whether the quality gate passed this frame. */
  usable: boolean
}

export interface RepResult {
  index: number
  /** The side that moved, or 'both' for bilateral exercises. */
  side: Side | 'both'
  startedAt: number
  endedAt: number
  durationMs: number
  upMs: number
  downMs: number
  /** Peak raw metric per side. */
  peak: Partial<Record<Side, number>>
  /** Peak as a fraction of the target (the weaker side, for bilateral). */
  peakProgress: number
  grade: RepGrade
  tooFast: boolean
  /** Went past the therapist's safe range. */
  overSafeMax: boolean
  /** False when tracking was lost during the rep; such reps are recorded but not counted. */
  verified: boolean
}

export interface RepState {
  phase: 'rest' | 'moving'
  /** Live progress 0..1 for the on-screen arc, clamped. */
  progress: number
  /** Reps counted so far (verified ones only). */
  count: number
  /** Set on the frame a rep finishes. */
  finished: RepResult | null
  /** Milliseconds since the person last moved out of rest or finished a rep. */
  idleMs: number
}

/** How fast the resting floor creeps upward, per second. Lets the counter adapt to a resting pose above the recorded neutral. */
const FLOOR_LEAK_PER_S = 0.012
const ABORT_AFTER_UNUSABLE_MS = 1200
/**
 * A rep is timed between leaving and re-entering the rest band, which clips
 * the slow first and last part of a smooth movement. Roughly four fifths of
 * the true duration is seen, so the pace check scales the prescription by the
 * same amount.
 */
const TIMED_FRACTION = 0.8

export class RepCounter {
  private phase: 'rest' | 'moving' = 'rest'
  private count = 0
  private index = 0
  private floor: number | null = null
  private lastT: number | null = null
  private startedAt = 0
  private peakAt = 0
  private peakCombined = 0
  private peaks: Partial<Record<Side, number>> = {}
  private peakProgress: Partial<Record<Side, number>> = {}
  private activeSide: Side | 'both' = 'both'
  private verified = true
  private unusableSince: number | null = null
  private lastActivityAt: number | null = null
  private overSafeMax = false
  /**
   * A rep may only start from rest. This stays false until the person has been
   * seen at rest, and goes false again whenever tracking was lost for long
   * enough that we cannot say where the limb has been.
   */
  private armed = false
  private lastAtRestAt = 0

  constructor(
    private readonly params: Params,
    private config: RepConfig,
  ) {}

  /** Changes targets mid-exercise (a downgrade) without losing the count. */
  setTargets(targets: RepConfig['targets']): void {
    this.config = { ...this.config, targets }
  }

  get total(): number {
    return this.count
  }

  update(sample: RepSample): RepState {
    const { t } = sample
    if (this.lastActivityAt === null) this.lastActivityAt = t
    const dt = this.lastT === null ? 0 : Math.max(0, (t - this.lastT) / 1000)
    this.lastT = t

    if (!sample.usable) {
      if (this.unusableSince === null) this.unusableSince = t
      if (this.phase === 'moving') {
        this.verified = false
      }
      // A long blind spell means we cannot say what happened: drop any rep in
      // progress, and wait to see the person at rest before counting again.
      if (t - this.unusableSince > ABORT_AFTER_UNUSABLE_MS) {
        this.armed = false
        if (this.phase === 'moving') this.toRest(t)
      }
      return this.state(t, null, 0)
    }
    this.unusableSince = null

    const progress = this.sideProgress(sample)
    const combined = this.combine(progress)
    if (combined === null) return this.state(t, null, 0)

    // The floor follows the lowest recent value, so "at rest" means the
    // person's actual resting pose today, even if it sits above the neutral
    // that was recorded.
    if (this.floor === null) this.floor = combined.value
    this.floor = Math.min(combined.value, this.floor + FLOOR_LEAK_PER_S * dt)
    const span = Math.max(0.2, 1 - this.floor)
    const lifted = (combined.value - this.floor) / span

    const rest = this.params['rep.restRatio']
    const attempt = this.params['rep.attemptRatio']
    const start = (rest + attempt) / 2
    let finished: RepResult | null = null

    if (this.phase === 'rest') {
      if (lifted <= rest) {
        this.armed = true
        this.lastAtRestAt = t
      } else if (this.armed && lifted >= start) {
        this.armed = false
        this.phase = 'moving'
        // Time the rep from when the limb left rest, not from when we became sure it was moving.
        this.startedAt = this.lastAtRestAt
        this.peakAt = t
        this.peakCombined = lifted
        this.peaks = {}
        this.peakProgress = {}
        this.verified = true
        this.overSafeMax = false
        this.activeSide = combined.side
        this.lastActivityAt = t
      }
    }

    if (this.phase === 'moving') {
      this.lastActivityAt = t
      if (lifted > this.peakCombined) {
        this.peakCombined = lifted
        this.peakAt = t
      }
      for (const side of Object.keys(progress) as Side[]) {
        if (this.activeSide !== 'both' && side !== this.activeSide) continue
        const raw = sample.values[side]
        const prog = progress[side]
        if (raw === null || raw === undefined || prog === undefined) continue
        if (this.peaks[side] === undefined || raw > (this.peaks[side] ?? -Infinity)) this.peaks[side] = raw
        if (this.peakProgress[side] === undefined || prog > (this.peakProgress[side] ?? -Infinity)) {
          this.peakProgress[side] = prog
        }
        const safeMax = this.config.targets[side]?.safeMax
        if (safeMax !== undefined && raw > safeMax) this.overSafeMax = true
      }

      const duration = t - this.startedAt
      if (lifted <= rest) {
        if (this.peakCombined >= attempt && duration >= this.params['rep.minDurationMs']) {
          finished = this.finish(t)
        }
        this.toRest(t)
      } else if (duration > this.params['rep.maxDurationMs']) {
        // Held far too long to be one rep (or the resting pose changed); start over from here.
        this.floor = combined.value
        this.toRest(t)
      }
    }

    return this.state(t, finished, Math.min(1, Math.max(0, combined.value)))
  }

  private finish(t: number): RepResult {
    const sides = Object.keys(this.peakProgress) as Side[]
    const progresses = sides.map((s) => this.peakProgress[s] ?? 0)
    // Bilateral: both arms must get there, so the weaker side decides.
    const peakProgress = progresses.length === 0 ? 0 : Math.min(...progresses)
    const grade: RepGrade =
      peakProgress >= this.params['rep.achievedRatio']
        ? 'achieved'
        : peakProgress >= this.params['rep.nearRatio']
          ? 'near'
          : 'below'
    const durationMs = t - this.startedAt
    const prescribed = this.params['tempo.upMs'] + this.params['tempo.holdMs'] + this.params['tempo.downMs']
    this.index += 1
    if (this.verified) this.count += 1
    return {
      index: this.index,
      side: this.activeSide,
      startedAt: this.startedAt,
      endedAt: t,
      durationMs,
      upMs: this.peakAt - this.startedAt,
      downMs: t - this.peakAt,
      peak: { ...this.peaks },
      peakProgress,
      grade,
      tooFast: durationMs < prescribed * TIMED_FRACTION * this.params['tempo.tooFastRatio'],
      overSafeMax: this.overSafeMax,
      verified: this.verified,
    }
  }

  private toRest(t: number): void {
    this.phase = 'rest'
    this.lastActivityAt = t
  }

  private sideProgress(sample: RepSample): Partial<Record<Side, number>> {
    const out: Partial<Record<Side, number>> = {}
    for (const side of Object.keys(this.config.targets) as Side[]) {
      const cfg = this.config.targets[side]
      const raw = sample.values[side]
      if (!cfg || raw === null || raw === undefined) continue
      const span = cfg.target - cfg.rest
      if (Math.abs(span) < 1e-9) continue
      out[side] = (raw - cfg.rest) / span
    }
    return out
  }

  private combine(progress: Partial<Record<Side, number>>): { value: number; side: Side | 'both' } | null {
    const entries = Object.entries(progress) as [Side, number][]
    if (entries.length === 0) return null
    if (this.config.laterality === 'bilateral') {
      // Both sides are prescribed; if one is unseen this frame, wait rather than count half a movement.
      if (entries.length < Object.keys(this.config.targets).length) return null
      return { value: entries.reduce((s, [, v]) => s + v, 0) / entries.length, side: 'both' }
    }
    if (this.phase === 'moving' && this.activeSide !== 'both') {
      const v = progress[this.activeSide]
      return v === undefined ? null : { value: v, side: this.activeSide }
    }
    const [side, value] = entries.reduce((best, e) => (e[1] > best[1] ? e : best))
    return { value, side }
  }

  private state(t: number, finished: RepResult | null, progress: number): RepState {
    return {
      phase: this.phase,
      progress,
      count: this.count,
      finished,
      idleMs: this.lastActivityAt === null ? 0 : t - this.lastActivityAt,
    }
  }
}
