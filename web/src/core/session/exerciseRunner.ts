import { CompensationWindow, gradeCompensation, measureCompensation, type CompensationId } from '../compensation'
import type { ExerciseDef } from '../exercises'
import {
  FeedbackEngine,
  type CueId,
  type FeedbackEvent,
  type FrameTone,
  type IdleDecision,
  type SetDecision,
  type Utterance,
} from '../feedback'
import { LiveGuideTracker, type LiveGuide } from '../liveGuide'
import { activeSides, measure } from '../metrics'
import type { Params } from '../params'
import type { PoseFrame, Side } from '../pose/types'
import { RepCounter, type RepResult, type SideTarget } from '../repCounter'
import type { ClientProfile, ExerciseHistory, PlanItem, RepRecord, SetRecord } from './types'

/**
 * Runs one exercise: turns frames into counted reps, graded compensations
 * and feedback decisions, set by set.
 *
 * In follow-along mode (tracking not good enough, or a warm-up) it measures
 * nothing. The coach simply leads at the prescribed pace and the record says
 * the reps were not verified.
 */
export interface RunnerOutput {
  /** Live progress of the current rep, 0..1. */
  progress: number
  /** Verified reps in the current set. */
  count: number
  /** Reps the set asks for. */
  goal: number
  tone: FrameTone
  cue: CueId | null
  /** A rep finished on this frame. */
  rep: RepRecord | null
  say: Utterance | null
  /** The set finished on this frame. */
  setEnd: SetDecision | null
  idle: IdleDecision | null
  events: FeedbackEvent[]
  /**
   * What to show while the movement is under way: how far to the target,
   * when to hold and come back, and anything to put right this moment. Null
   * when nothing is being judged (follow-along) or the picture is not usable.
   */
  guide: LiveGuide | null
}

/** What the rules made of the most recent repetition in this set. */
export interface RecentRep {
  /** How far it went, as a fraction of the target (the weaker side when both move together). */
  peakProgress: number
  /** Compensations graded yellow or red in it, leaving out rules that are only being observed. */
  comps: readonly CompensationId[]
  tooFast: boolean
}

export class ExerciseRunner {
  private readonly counter: RepCounter
  private readonly engine: FeedbackEngine
  private readonly windows = new Map<CompensationId, CompensationWindow>()
  private readonly guide: LiveGuideTracker
  private targets: Partial<Record<Side, SideTarget>>
  private sets: SetRecord[] = []
  private current: SetRecord = newSet()
  private setCount = 0
  private tone: FrameTone = 'neutral'
  private cue: CueId | null = null
  private toneUntil = 0
  private best: number | null
  private idleFiredAt: number | null = null
  private setStartedAt: number | null = null
  private ledAt: number | null = null
  private last: RecentRep | null = null
  downgraded = false

  constructor(
    private readonly params: Params,
    readonly def: ExerciseDef,
    private readonly item: PlanItem,
    client: Pick<ClientProfile, 'cueFrequency' | 'sessionsCompleted'>,
    private readonly neutral: PoseFrame | null,
    history: ExerciseHistory | undefined,
    private readonly followAlong: boolean,
  ) {
    this.targets = this.buildTargets(1)
    this.counter = new RepCounter(params, { laterality: def.laterality, targets: this.targets })
    this.engine = new FeedbackEngine(params, {
      mode: client.cueFrequency,
      metric: def.metric,
      judged: def.judged,
      sessionsCompleted: client.sessionsCompleted,
    })
    this.best = history?.best4w ?? null
    for (const c of def.compensations) this.windows.set(c.id, new CompensationWindow())
    this.guide = new LiveGuideTracker(params, def)
    this.engine.startSet()
  }

  get goal(): number {
    // "10 each side" for exercises where the sides take turns.
    const perSide = this.def.laterality === 'alternating' && this.item.side === 'both' ? 2 : 1
    return this.item.reps * perSide
  }

  get setIndex(): number {
    return this.sets.length
  }

  get isLastSet(): boolean {
    return this.sets.length + 1 >= this.item.sets
  }

  get currentTargets(): Partial<Record<Side, number>> {
    const out: Partial<Record<Side, number>> = {}
    for (const side of Object.keys(this.targets) as Side[]) out[side] = this.targets[side]!.target
    return out
  }

  get record(): SetRecord[] {
    return this.sets
  }

  /** The last repetition of the current set as the rules judged it, or null before the first one. */
  get recent(): RecentRep | null {
    return this.last
  }

  /** Lets the engine keep its minimum gap across lines spoken by anyone. */
  noteSpoken(t: number): void {
    this.engine.noteSpoken(t)
  }

  /** Lowers the target one step (PRD 9.2). The count and the history carry on. */
  downgrade(): void {
    this.downgraded = true
    this.targets = this.buildTargets(this.params['downgrade.targetFactor'])
    this.counter.setTargets(this.targets)
  }

  startNextSet(): void {
    this.current = newSet()
    this.setCount = 0
    this.setStartedAt = null
    this.idleFiredAt = null
    this.ledAt = null
    this.cue = null
    this.tone = 'neutral'
    this.last = null
    this.guide.reset()
    this.engine.startSet()
  }

  update(frame: PoseFrame, usable: boolean): RunnerOutput {
    const t = frame.t
    if (this.setStartedAt === null) this.setStartedAt = t
    if (this.followAlong) return this.lead(t)

    const sides = activeSides(this.def, this.item.side, frame)
    const values: Partial<Record<Side, number | null>> = {}
    for (const side of sides) values[side] = usable ? measure(this.def.metric, frame, this.neutral, side) : null
    const state = this.counter.update({ t, values, usable })

    const comps = new Map<CompensationId, number | null>()
    if (usable && state.phase === 'moving' && this.neutral) {
      for (const [id, window] of this.windows) {
        const value = measureCompensation(id, frame, this.neutral)
        comps.set(id, value)
        window.add(value)
      }
    }

    const out: RunnerOutput = {
      progress: state.progress,
      count: this.setCount,
      goal: this.goal,
      tone: t < this.toneUntil ? this.tone : this.cue ? 'adjust' : 'neutral',
      cue: this.cue,
      rep: null,
      say: null,
      setEnd: null,
      idle: null,
      events: [],
      guide: usable ? this.guide.update({ t, values, targets: this.targets, phase: state.phase, comps }) : null,
    }

    if (state.finished) {
      const rep = this.toRecord(state.finished)
      this.current.reps.push(rep)
      const decision = this.engine.onRep(t, {
        rep: state.finished,
        compensations: rep.compensations.map((c) => ({ id: c.id, level: c.level, shadow: c.shadow })),
        personalBest: this.isPersonalBest(state.finished),
      })
      if (rep.verified) this.setCount += 1
      this.last = {
        peakProgress: state.finished.peakProgress,
        comps: rep.compensations.filter((c) => !c.shadow && c.level !== 'green').map((c) => c.id),
        tooFast: state.finished.tooFast,
      }
      this.tone = decision.tone
      this.cue = decision.cue
      // Green shows briefly as a confirmation; a cue stays until it is fixed.
      this.toneUntil = decision.tone === 'good' ? t + 1500 : decision.tone === 'adjust' ? Infinity : 0
      out.rep = rep
      out.say = decision.say
      out.tone = decision.tone
      out.cue = decision.cue
      out.count = this.setCount
      out.events.push(...decision.events)
      for (const w of this.windows.values()) w.clear()
      this.idleFiredAt = null

      if (this.setCount >= this.goal) {
        out.setEnd = this.finishSet(t)
        out.events.push(...out.setEnd.events)
      }
      return out
    }

    // Not following: nothing has happened for a while since the demo or the last rep.
    const waitMs = this.params['notFollowing.afterDemoMs']
    const since = this.idleFiredAt ?? t - state.idleMs
    if (usable && state.phase === 'rest' && t - since >= waitMs) {
      this.idleFiredAt = t
      out.idle = this.engine.onIdle(t)
      out.events.push(...out.idle.events)
    }
    return out
  }

  /** Ends the set early (a rest was asked for, the time cap came, staff stepped in). */
  cutSet(t: number): SetDecision {
    return this.finishSet(t)
  }

  /** Time that passed while the session was paused does not count towards a set that is being led by the clock. */
  skipTime(ms: number): void {
    if (this.ledAt !== null && ms > 0) this.ledAt += ms
  }

  /** How long one led repetition takes. */
  get ledPeriodMs(): number {
    return this.params['tempo.upMs'] + this.params['tempo.holdMs'] + this.params['tempo.downMs'] + 1000
  }

  private lead(t: number): RunnerOutput {
    const period = this.ledPeriodMs
    if (this.ledAt === null) this.ledAt = t
    const elapsed = t - this.ledAt
    const led = Math.min(this.goal, Math.floor(elapsed / period))
    const out: RunnerOutput = {
      progress: (elapsed % period) / period,
      count: led,
      goal: this.goal,
      tone: 'neutral',
      cue: null,
      rep: null,
      say: null,
      setEnd: null,
      idle: null,
      events: [],
      guide: null,
    }
    if (led > this.current.ledReps) this.current.ledReps = led
    if (led >= this.goal) {
      out.setEnd = this.finishSet(t)
    }
    return out
  }

  private finishSet(t: number): SetDecision {
    const decision: SetDecision = this.followAlong
      ? { action: 'continue', say: null, restExtraMs: 0, tired: false, abilityLimited: false, events: [] }
      : this.engine.endSet(t)
    this.current.tired = decision.tired
    this.current.abilityLimited = decision.abilityLimited
    this.sets.push(this.current)
    return decision
  }

  private toRecord(rep: RepResult): RepRecord {
    const compensations = this.def.compensations.flatMap((c) => {
      const value = this.windows.get(c.id)?.sustained()
      if (value === null || value === undefined) return []
      return [{ id: c.id, value, level: gradeCompensation(c.id, value, this.params), shadow: c.shadow }]
    })
    return {
      t: rep.endedAt,
      side: rep.side,
      peak: rep.peak,
      progress: rep.peakProgress,
      grade: rep.grade,
      durationMs: rep.durationMs,
      tooFast: rep.tooFast,
      overSafeMax: rep.overSafeMax,
      verified: rep.verified,
      compensations,
    }
  }

  private isPersonalBest(rep: RepResult): boolean {
    if (!rep.verified || !this.def.judged) return false
    const peaks = Object.values(rep.peak).filter((v): v is number => typeof v === 'number')
    if (peaks.length === 0) return false
    const weakest = Math.min(...peaks)
    // No "best" without a history to beat: the first sessions set the baseline.
    if (this.best === null) return false
    if (weakest <= this.best * 1.02) return false
    this.best = weakest
    return true
  }

  private buildTargets(factor: number): Partial<Record<Side, SideTarget>> {
    const out: Partial<Record<Side, SideTarget>> = {}
    const sides: Side[] = this.item.side === 'both' ? ['left', 'right'] : [this.item.side]
    for (const side of sides) {
      const rest = this.restValue(side)
      const full = this.item.target[side] ?? this.def.defaultTarget
      out[side] = {
        rest,
        target: rest + (full - rest) * factor,
        safeMax: this.item.safeMax?.[side],
      }
    }
    return out
  }

  private restValue(side: Side): number {
    if (this.neutral && this.def.input === 'pose') {
      const v = measure(this.def.metric, this.neutral, this.neutral, side)
      if (v !== null && Number.isFinite(v)) {
        // A neutral reading at or past the target would make every frame "done"; fall back.
        const target = this.item.target[side] ?? this.def.defaultTarget
        if (v < target * 0.7) return v
      }
    }
    return this.def.fallbackRest
  }
}

function newSet(): SetRecord {
  return { reps: [], ledReps: 0, tired: false, abilityLimited: false }
}
