import type { CompLevel, CompensationId } from './compensation'
import type { MetricId } from './exercises'
import type { Params } from './params'
import type { RepResult } from './repCounter'
import type { PhraseKey } from './speech/phrases'

/**
 * The feedback decision engine (PRD 10.4).
 *
 * One spoken correction has to pass every gate: tracking is clear, it is the
 * single highest-priority issue, the issue is persistent (2 of the last 3
 * reps) and the speech budget is not used up. Most exits are "say nothing".
 *
 * The engine is deterministic and has no clock of its own: every call takes
 * the time. It never handles safety signals; those bypass it entirely.
 */
export type FrequencyMode = 'few' | 'standard' | 'many'

export type CueId = `comp:${CompensationId}` | 'amplitude' | 'pace' | 'safeMax'

export type FrameTone = 'good' | 'adjust' | 'neutral'

export interface ObservedCompensation {
  id: CompensationId
  level: CompLevel
  shadow: boolean
}

export interface RepObservation {
  rep: RepResult
  compensations: readonly ObservedCompensation[]
  /** A new best peak for this person on this exercise within the last four weeks. */
  personalBest: boolean
}

export interface Utterance {
  key: PhraseKey
  kind: 'correction' | 'praise' | 'info'
  n?: number
}

export type FeedbackEvent =
  | { type: 'cue'; t: number; cue: CueId; spoken: boolean; reason: 'spoken' | 'budget' | 'alreadySaid' | 'cooldown' }
  | { type: 'occasional'; t: number; cue: CueId }
  | { type: 'shadow'; t: number; id: CompensationId; level: CompLevel }
  | { type: 'corrected'; t: number; cue: CueId }
  | { type: 'praise'; t: number; key: PhraseKey }
  | { type: 'escalate'; t: number; cue: CueId | 'belowTarget'; to: SetAction }
  | { type: 'abilityLimited'; t: number }
  | { type: 'notFollowing'; t: number; occurrence: number }

export interface RepDecision {
  tone: FrameTone
  /** The cue to show on screen (orange frame, arrow to the body part, short text). */
  cue: CueId | null
  say: Utterance | null
  events: FeedbackEvent[]
}

export type SetAction = 'continue' | 'replayDemo' | 'downgrade' | 'nextExercise'

export interface SetDecision {
  action: SetAction
  say: Utterance | null
  /** Extra rest when the person slowed down during the set. */
  restExtraMs: number
  tired: boolean
  /** The set looked like a stable limit of ability, not an error: suggest the therapist lower the target. */
  abilityLimited: boolean
  events: FeedbackEvent[]
}

export interface IdleDecision {
  action: 'replayDemo' | 'askRest'
  say: Utterance[]
  notifyStaff: boolean
  events: FeedbackEvent[]
}

export interface FeedbackOptions {
  mode: FrequencyMode
  metric: MetricId
  /** False for exercises that are only counted and paced. */
  judged: boolean
  /** Sessions this person has completed; praise is more frequent in the first few. */
  sessionsCompleted: number
}

const AMPLITUDE_PHRASE: Partial<Record<MetricId, PhraseKey>> = {
  armElevation: 'cue.higher',
  reachHeight: 'cue.higher',
  crossReach: 'cue.further',
  trunkSideBend: 'cue.bendMore',
  kneeLift: 'cue.kneeHigher',
  elbowFlexion: 'cue.elbowMore',
  forwardReach: 'cue.reachMore',
  kneeExtension: 'cue.kneeStraighter',
  standUp: 'cue.standTaller',
}

const COMP_PHRASE: Record<CompensationId, PhraseKey> = {
  shrug: 'cue.shrug',
  trunkLean: 'cue.trunkLean',
  headDown: 'cue.headDown',
  trunkRotation: 'cue.trunkRotation',
  hipLift: 'cue.hipLift',
  trunkBack: 'cue.trunkBack',
  trunkForward: 'cue.trunkForward',
  shoulderForward: 'cue.shoulderForward',
}

export function cuePhrase(cue: CueId, metric: MetricId): PhraseKey | null {
  if (cue === 'amplitude') return AMPLITUDE_PHRASE[metric] ?? null
  if (cue === 'pace') return 'cue.slower'
  if (cue === 'safeMax') return 'cue.enough'
  return COMP_PHRASE[cue.slice(5) as CompensationId]
}

/** Where each persistent problem stands on the escalation ladder. */
type LadderStep = 'cued' | 'demoReplayed' | 'downgraded'

export class FeedbackEngine {
  private history = new Map<CueId, boolean[]>()
  private saidFor = new Set<CueId>()
  private ladder = new Map<CueId, LadderStep>()
  private lastCueSpokenAt = new Map<CueId, number>()
  private correctionTimes: number[] = []
  private lastSpokenAt = -Infinity
  private activeCue: CueId | null = null
  private setReps: RepObservation[] = []
  private setIndex = 0
  private setsSincePraise = 0
  private belowSets = 0
  private belowLadder: LadderStep | null = null
  private amplitudeSaidThisSet = false
  private idleCount = 0

  constructor(
    private readonly params: Params,
    private readonly opts: FeedbackOptions,
  ) {}

  /** Tell the engine about any line that was actually spoken, from any source, so the gap rule holds across all of them. */
  noteSpoken(t: number): void {
    this.lastSpokenAt = Math.max(this.lastSpokenAt, t)
  }

  startSet(): void {
    this.setReps = []
    this.amplitudeSaidThisSet = false
    this.idleCount = 0
  }

  onRep(t: number, obs: RepObservation): RepDecision {
    const events: FeedbackEvent[] = []
    if (!obs.rep.verified) return { tone: 'neutral', cue: this.activeCue, say: null, events }

    this.setReps.push(obs)
    this.idleCount = 0

    const seen = new Set<CueId>()
    for (const c of obs.compensations) {
      if (c.shadow) {
        if (c.level !== 'green') events.push({ type: 'shadow', t, id: c.id, level: c.level })
        continue
      }
      seen.add(`comp:${c.id}`)
      this.push(`comp:${c.id}`, c.level !== 'green')
    }
    // A compensation that was being tracked and is not reported this rep counts as absent.
    for (const cue of this.history.keys()) {
      if (cue.startsWith('comp:') && !seen.has(cue)) this.push(cue, false)
    }
    this.push('amplitude', obs.rep.grade === 'near')
    this.push('pace', obs.rep.tooFast)

    const candidate = this.pickCandidate(obs, events, t)
    if (candidate) {
      this.activeCue = candidate
      const say = this.maybeSpeakCue(t, candidate, events)
      return { tone: 'adjust', cue: candidate, say, events }
    }

    // Nothing to correct. If a cue was showing and the last two reps were clean of it, that is a fix worth naming.
    if (this.activeCue && this.cleanStreak(this.activeCue) >= 2) {
      const fixed = this.activeCue
      this.activeCue = null
      this.ladder.delete(fixed)
      events.push({ type: 'corrected', t, cue: fixed })
      const say = this.praise(t, 'praise.right', events)
      return { tone: 'good', cue: null, say, events }
    }

    const redComp = obs.compensations.some((c) => !c.shadow && c.level === 'red')
    const good = obs.rep.grade === 'achieved' && !redComp
    let say: Utterance | null = null
    if (obs.personalBest && good) say = this.praise(t, 'praise.best', events)
    return { tone: good ? 'good' : 'neutral', cue: this.activeCue, say, events }
  }

  endSet(t: number): SetDecision {
    const events: FeedbackEvent[] = []
    const reps = this.setReps
    this.setIndex += 1
    this.setsSincePraise += 1

    const abilityLimited = this.opts.judged && looksAbilityLimited(reps)
    if (abilityLimited) events.push({ type: 'abilityLimited', t })

    const belowCount = reps.filter((r) => r.rep.grade === 'below').length
    const setBelow = this.opts.judged && reps.length > 0 && belowCount > reps.length / 2
    this.belowSets = setBelow ? this.belowSets + 1 : 0

    // Escalation, one step per set, for whichever problem is still there.
    let action: SetAction = 'continue'
    const persisting = this.persistingCue()
    if (persisting && this.saidFor.has(persisting)) {
      const step = this.ladder.get(persisting) ?? 'cued'
      if (step === 'cued') {
        action = 'replayDemo'
        this.ladder.set(persisting, 'demoReplayed')
      } else if (step === 'demoReplayed') {
        action = 'downgrade'
        this.ladder.set(persisting, 'downgraded')
      } else {
        action = 'nextExercise'
      }
      events.push({ type: 'escalate', t, cue: persisting, to: action })
    } else if (this.belowSets >= this.params['downgrade.afterSetsBelow']) {
      if (this.belowLadder === null) {
        action = 'downgrade'
        this.belowLadder = 'downgraded'
        this.belowSets = 0
      } else {
        action = 'nextExercise'
      }
      events.push({ type: 'escalate', t, cue: 'belowTarget', to: action })
    } else if (this.belowLadder === 'downgraded' && setBelow) {
      // Already made easier once and still out of reach: move on and tell the therapist.
      action = 'nextExercise'
      events.push({ type: 'escalate', t, cue: 'belowTarget', to: action })
    }

    const { tired, restExtraMs } = this.fatigue(reps)

    let say: Utterance | null = null
    if (action === 'downgrade') say = { key: 'adapt.easier', kind: 'info' }
    else if (action === 'nextExercise') say = { key: 'adapt.skip', kind: 'info' }
    else if (abilityLimited) say = this.praise(t, 'praise.effort', events)
    else if (reps.length > 0 && this.setPraiseDue()) {
      say = this.praise(t, 'praise.setDone', events, reps.length)
      if (say) this.setsSincePraise = 0
    }

    return { action, say, restExtraMs, tired, abilityLimited, events }
  }

  /** Call when the person has not moved for the "not following" period after a demo. */
  onIdle(t: number): IdleDecision {
    this.idleCount += 1
    const events: FeedbackEvent[] = [{ type: 'notFollowing', t, occurrence: this.idleCount }]
    if (this.idleCount === 1) {
      return { action: 'replayDemo', say: [{ key: 'ex.replay', kind: 'info' }], notifyStaff: false, events }
    }
    // Second time: do not push. Offer a rest, and let a person come and look.
    return {
      action: 'askRest',
      say: [
        { key: 'rest.ask', kind: 'info' },
        { key: 'rest.ask.how', kind: 'info' },
      ],
      notifyStaff: true,
      events,
    }
  }

  private pickCandidate(obs: RepObservation, events: FeedbackEvent[], t: number): CueId | null {
    // The therapist's safe range outranks everything the engine handles; one rep is enough.
    if (obs.rep.overSafeMax) return 'safeMax'

    // Level 3: compensation. Worst level first, then the order the exercise lists them.
    const comps = obs.compensations.filter((c) => !c.shadow && c.level !== 'green')
    const ranked = [...comps].sort((a, b) => (a.level === b.level ? 0 : a.level === 'red' ? -1 : 1))
    for (const c of ranked) {
      const cue: CueId = `comp:${c.id}`
      if (this.persistent(cue)) return cue
      events.push({ type: 'occasional', t, cue })
    }
    if (this.opts.mode === 'few' || !this.opts.judged) return null

    // Level 4: amplitude and pace. A stable shortfall with clean movement is a
    // limit of ability, not something to nag about.
    if (obs.rep.grade === 'near' && !looksAbilityLimited(this.setReps)) {
      if (this.persistent('amplitude')) return 'amplitude'
      events.push({ type: 'occasional', t, cue: 'amplitude' })
    }
    if (obs.rep.tooFast) {
      if (this.persistent('pace')) return 'pace'
      events.push({ type: 'occasional', t, cue: 'pace' })
    }
    return null
  }

  private maybeSpeakCue(t: number, cue: CueId, events: FeedbackEvent[]): Utterance | null {
    const key = cuePhrase(cue, this.opts.metric)
    const log = (spoken: boolean, reason: 'spoken' | 'budget' | 'alreadySaid' | 'cooldown') =>
      events.push({ type: 'cue', t, cue, spoken, reason })

    if (!key) {
      log(false, 'budget')
      return null
    }
    // The same sentence is never repeated for the same problem; the ladder takes over instead.
    if (this.saidFor.has(cue)) {
      log(false, 'alreadySaid')
      return null
    }
    const isLevel4 = cue === 'amplitude' || cue === 'pace'
    if (isLevel4 && this.amplitudeSaidThisSet) {
      log(false, 'alreadySaid')
      return null
    }
    const cooldown = this.params['feedback.cueCooldownMs'] * (this.opts.mode === 'many' ? 0.5 : 1)
    const last = this.lastCueSpokenAt.get(cue)
    if (last !== undefined && t - last < cooldown) {
      log(false, 'cooldown')
      return null
    }
    this.correctionTimes = this.correctionTimes.filter((x) => t - x < 60_000)
    const overPerMinute = this.correctionTimes.length >= this.params['feedback.maxCorrectionsPerMin']
    const tooSoon = t - this.lastSpokenAt < this.params['feedback.minGapMs']
    if (overPerMinute || tooSoon) {
      log(false, 'budget')
      return null
    }
    this.correctionTimes.push(t)
    this.lastSpokenAt = t
    this.lastCueSpokenAt.set(cue, t)
    this.saidFor.add(cue)
    this.ladder.set(cue, 'cued')
    if (isLevel4) this.amplitudeSaidThisSet = true
    log(true, 'spoken')
    return { key, kind: 'correction' }
  }

  private praise(t: number, key: PhraseKey, events: FeedbackEvent[], n?: number): Utterance | null {
    if (t - this.lastSpokenAt < this.params['feedback.minGapMs']) return null
    this.lastSpokenAt = t
    events.push({ type: 'praise', t, key })
    return n === undefined ? { key, kind: 'praise' } : { key, kind: 'praise', n }
  }

  /** Set-end praise: every set in a person's first few sessions, then thinning out. Fixes and personal bests are always named. */
  private setPraiseDue(): boolean {
    if (this.opts.mode === 'few') return false
    if (this.opts.mode === 'many') return true
    if (this.opts.sessionsCompleted < this.params['feedback.praiseEarlySessions']) return true
    return this.setsSincePraise >= this.params['feedback.praiseEverySets']
  }

  private fatigue(reps: readonly RepObservation[]): { tired: boolean; restExtraMs: number } {
    if (reps.length < 6) return { tired: false, restExtraMs: 0 }
    const mean = (xs: readonly RepObservation[]) => xs.reduce((s, r) => s + r.rep.durationMs, 0) / xs.length
    const early = mean(reps.slice(0, 3))
    const late = mean(reps.slice(-3))
    const tired = early > 0 && late / early >= 1 + this.params['fatigue.slowdownRatio']
    return { tired, restExtraMs: tired ? this.params['rest.fatigueExtraMs'] : 0 }
  }

  private push(cue: CueId, present: boolean): void {
    const window = this.params['feedback.persistWindow']
    const h = this.history.get(cue) ?? []
    h.push(present)
    while (h.length > window) h.shift()
    this.history.set(cue, h)
  }

  private persistent(cue: CueId): boolean {
    const h = this.history.get(cue) ?? []
    return h.filter(Boolean).length >= this.params['feedback.persistCount']
  }

  private cleanStreak(cue: CueId): number {
    const h = this.history.get(cue) ?? []
    let n = 0
    for (let i = h.length - 1; i >= 0 && h[i] === false; i--) n++
    return n
  }

  private persistingCue(): CueId | null {
    for (const [cue] of this.history) {
      if (cue.startsWith('comp:') && this.persistent(cue)) return cue
    }
    return null
  }
}

/**
 * A stable shortfall: several reps, none reaching the target, peaks close
 * together, no compensation. That pattern is what the body can do today. The
 * product does not correct it; it praises the effort and tells the therapist.
 */
export function looksAbilityLimited(reps: readonly RepObservation[]): boolean {
  if (reps.length < 4) return false
  if (reps.some((r) => r.rep.grade === 'achieved')) return false
  if (reps.some((r) => r.compensations.some((c) => !c.shadow && c.level !== 'green'))) return false
  const peaks = reps.map((r) => r.rep.peakProgress)
  const mean = peaks.reduce((s, x) => s + x, 0) / peaks.length
  const variance = peaks.reduce((s, x) => s + (x - mean) ** 2, 0) / peaks.length
  return Math.sqrt(variance) < 0.08
}
