import { requireExercise, type ExerciseDef } from '@/core/exercises'
import type { CoachSnapshot } from '@/core/coachPolicy'
import { cuePhrase, type CueId, type SetDecision, type Utterance } from '@/core/feedback'
import type { Params } from '@/core/params'
import { NeutralRecorder } from '@/core/pose/neutral'
import { PoseSmoother } from '@/core/pose/oneEuro'
import { ClarityTracker, QualityGate, type ClarityStage, type FrameAssessment, type QualityOptions } from '@/core/pose/quality'
import type { LandmarkName, PoseFrame } from '@/core/pose/types'
import { FramingTracker, shouldersSeen } from '@/core/pose/upperBody'
import { ExerciseRunner, type RunnerOutput } from '@/core/session/exerciseRunner'
import type { PlanItem, RepRecord } from '@/core/session/types'
import type { SpeechLine } from '@/core/speech/queue'
import { renderPhrase, type PhraseKey } from '@/core/speech/phrases'
import { hintLine, LINES } from './lines'
import { repMs, UPPER_BODY_OK } from './plans'
import type { CheckState, CoachLine, EndReason, HomeExerciseResult, HomeExerciseView, HomePlan, HomeResult, HomeStage, HomeView, PauseReason, RepMark } from './types'

/**
 * One exercise session at home, from "let me see you" to the result.
 *
 * It uses the same parts as the institution's station (the quality gate, the
 * repetition counter, the per-repetition feedback, the live guide), put
 * together for a person who is alone: nothing waits for a staff member, the
 * person can pause or stop at any moment, and when the picture cannot be read
 * the session says what to do about it, and in the end offers to simply lead
 * the movement without judging it.
 *
 * Timing constants here set pace only and are product-design assumptions.
 */
export interface HomeSessionOptions {
  plan: HomePlan
  /** How the person asked to be addressed; may be empty. */
  addressAs: string
  cueFrequency: 'few' | 'standard' | 'many'
  sessionsCompleted: number
  /** 1 uses the exercise library's target; a smaller number asks for less. It is never above 1. */
  targetFactor: number
  /** The one-minute demonstration: the same recognition and rules, shorter waits. */
  demo: boolean
  /** The picture is the labelled stand-in figure. */
  simulated: boolean
  /** No camera at all: the whole session is led by the clock, and nothing is judged. */
  noPicture?: boolean
  params: Params
}

export interface HomeSessionDeps {
  say(line: SpeechLine): void
  /** True when nothing is being said or waiting to be said. */
  speechIdle(): boolean
  sound(kind: 'rep' | 'go' | 'done'): void
  wallClock(): number
  /** The movement has just reached its target: a good moment to keep a still for the coach. */
  onPeak?(): void
}

export type CoachOutcome = 'said' | 'notNow' | 'rulesDisagree'

/** What the rules recorded about the set just finished, for the coach's review during the rest. */
export interface ReviewFacts {
  exerciseId: string
  set: number
  reps: number
  reached: number
  tooFast: number
  /** Posture points the rules saw in this set, most frequent first. A review may only be about one of these. */
  issues: CueId[]
}

interface Pace {
  setupHoldMs: number
  setupStuckMs: number
  introMinMs: number
  introMaxMs: number
  lightMs: number
  restExerciseMs: number
  /** A set is cut off after this long, however many repetitions were done. Infinity outside the demonstration. */
  setCapMs: number
}
const NORMAL: Pace = { setupHoldMs: 2000, setupStuckMs: 25_000, introMinMs: 6000, introMaxMs: 24_000, lightMs: 800, restExerciseMs: 15_000, setCapMs: Infinity }
const DEMO: Pace = { setupHoldMs: 1200, setupStuckMs: 15_000, introMinMs: 4200, introMaxMs: 5500, lightMs: 450, restExerciseMs: 0, setCapMs: 30_000 }

const ABSENT_PAUSE_MS = 4000
const ABSENT_END_MS = 90_000
const BACK_AFTER_MS = 800
const HINT_FIRST_MS = 2500
const HINT_EVERY_MS = 7000
const SAFE_MAX_EVERY_MS = 6000
const COACH_MIN_GAP_MS = 8000
const COACH_SHOW_MS = 6000
const REST_SKIP_AFTER_MS = 4000
const AT_TARGET = 0.95
const SHOW_DEMO_MS = 9000
/** With no frames arriving (no camera), a led set is moved along by the timer this often. */
const LEAD_TICK_MS = 150

const UPPER: readonly LandmarkName[] = ['leftShoulder', 'rightShoulder', 'leftElbow', 'rightElbow', 'leftWrist', 'rightWrist']
const HIPS: ReadonlySet<LandmarkName> = new Set<LandmarkName>(['leftHip', 'rightHip'])

interface ExerciseAcc {
  def: ExerciseDef
  item: PlanItem
  sets: number
  setsDone: number
  reps: RepRecord[]
  led: number
  skipped: boolean
}

export class HomeSession {
  private readonly pace: Pace
  private readonly p: Params
  private readonly smoother = new PoseSmoother()
  private readonly tracker: FramingTracker
  private readonly gate: QualityGate
  private readonly clarity: ClarityTracker
  private readonly neutralRec = new NeutralRecorder()
  private neutral: PoseFrame | null = null
  private listeners = new Set<(v: HomeView) => void>()

  private stage: HomeStage = 'setup'
  private stageAt = 0
  private now = 0
  private startedT: number | null = null
  private startedWall = 0
  private exerciseIndex = 0
  private acc: ExerciseAcc[] = []
  private runner: ExerciseRunner | null = null
  private live: RunnerOutput | null = null
  private pendingNextSet = false
  private setStartedAt = 0
  private setupReturn: 'intro' | 'ready' = 'intro'

  private setupView: NonNullable<HomeView['setup']> = { person: 'pending', framing: 'pending', light: 'pending', hold: 0, hint: null, stuck: false, needsFull: false }
  private hintSpokenAt = -Infinity
  private introShort = false
  private rest: { until: number; total: number; next: string | null; between: boolean; line: string; replay: boolean } | null = null
  private paused: { reason: PauseReason; since: number; goodSince: number | null; line: string } | null = null
  private unclear: HomeView['unclear'] = null
  private unclearSpoken = false
  private clarityStage: ClarityStage = 'clear'
  private followAlong = false
  private idleCount = 0
  private showDemoUntil = 0
  private safeMaxSpokenAt = -Infinity
  private wasReached = false
  private marks: RepMark[] = []
  private ledSeen = 0
  private starts = 0
  /** When the pause that interrupted a set began; the time since then is taken out of a led set. */
  private pausedFrom: number | null = null
  private lastFrameAt = 0

  private coachLine: HomeView['coach'] = null
  private coachAt = -Infinity
  private coachLog: HomeResult['coach'] = []
  private reviewFor: ReviewFacts | null = null
  private result: HomeResult | null = null

  constructor(
    private readonly opts: HomeSessionOptions,
    private readonly deps: HomeSessionDeps,
  ) {
    this.p = opts.params
    this.pace = opts.demo ? DEMO : NORMAL
    this.tracker = new FramingTracker(this.p['quality.minVisibility'])
    this.gate = new QualityGate(this.p, this.gateOptions(requireExercise(opts.plan.items[0]!.exerciseId)))
    this.clarity = new ClarityTracker(this.p)
    this.followAlong = Boolean(opts.noPicture)
  }

  // ------------------------------------------------------------------ in

  /** Every pose frame, including empty ones when nobody is seen. */
  onFrame(raw: PoseFrame, brightness: number | null): void {
    const t = raw.t
    this.begin(t)
    this.now = t
    this.lastFrameAt = t
    const smoothed = this.smoother.apply(raw)
    const def = this.def
    const frame = def && UPPER_BODY_OK.has(def.id) ? this.tracker.apply(smoothed) : smoothed
    const a = this.gate.assess(frame)
    if (this.paused) this.framePaused(t, a)
    else if (this.stage === 'setup') this.frameSetup(t, frame, a, brightness)
    else if (this.stage === 'ready') {
      // The person is sitting still for the countdown: the moment to note their resting posture.
      if (a.quality === 'good') this.neutralRec.add(frame, 3 * this.pace.lightMs)
      else this.neutralRec.restart()
    } else if (this.stage === 'training') this.frameTraining(t, frame, a)
    this.advance(t)
    this.changed()
  }

  /** Called on a timer as well, so that waits end on time when no frame arrives. */
  tick(t: number): void {
    this.begin(t)
    this.now = Math.max(this.now, t)
    this.advance(this.now)
    this.changed()
  }

  pause(): void {
    if (this.paused || this.stage === 'done' || this.stage === 'stopped') return
    this.enterPause('user', this.now)
    this.changed()
  }

  /** The person's own "carry on" after a pause they asked for, or after sitting idle. */
  resume(): void {
    if (!this.paused || this.paused.reason === 'absent') return
    this.leavePause(this.now, false)
    this.changed()
  }

  /** The page went behind another window (true) or came back (false). The camera gives no pictures while hidden. */
  hidden(isHidden: boolean): void {
    if (isHidden && !this.paused && this.stage !== 'done' && this.stage !== 'stopped') this.enterPause('hidden', this.now)
    else if (!isHidden && this.paused?.reason === 'hidden') this.leavePause(this.now, false)
    this.changed()
  }

  /** Stop now. `discomfort` is the "I don't feel well" button; `early` is choosing to finish for today. */
  stop(reason: 'discomfort' | 'early'): void {
    if (this.stage === 'done' || this.stage === 'stopped') return
    if (reason === 'discomfort') this.deps.say({ text: LINES.discomfort, priority: 'safety' })
    this.finish(reason === 'discomfort' ? 'discomfort' : 'endedEarly', this.now)
    this.changed()
  }

  /** From the "it is taking a while" offer during the position check: carry on, led by the coach, without judging. */
  followAlongNow(): void {
    if (this.stage !== 'setup' || this.followAlong) return
    this.followAlong = true
    this.deps.say({ text: LINES.followAlong, priority: 'instruction' })
    this.enterIntro(this.now)
    this.changed()
  }

  skipRest(): void {
    if (this.stage !== 'rest' || !this.rest || this.now - this.stageAt < REST_SKIP_AFTER_MS) return
    this.leaveRest(this.now)
    this.changed()
  }

  /** Leave the current exercise and go to the next one (offered after sitting idle). */
  skipExercise(): void {
    if (this.stage === 'done' || this.stage === 'stopped') return
    this.paused = null
    this.finishExercise(this.now, true)
    this.changed()
  }

  subscribe(listener: (v: HomeView) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  // ------------------------------------------------------------------ the AI coach

  coachSnapshot(): CoachSnapshot {
    const active = this.stage === 'training' && !this.paused && !this.followAlong && !this.unclear && this.runner !== null
    return { t: this.now, active, exerciseId: this.def?.id ?? null, set: this.runner?.setIndex ?? 0, count: this.live?.count ?? 0, guide: active ? (this.live?.guide ?? null) : null, repCue: this.live?.cue ?? null }
  }

  /**
   * A posture reminder for the movement under way. It is said only when the
   * rules, now or in the repetition just done, see the same thing: the model
   * takes seconds to answer, and it can be wrong about what it saw.
   */
  coach(advice: { source: 'vlm' | 'rule'; issue: string; text: string }): CoachOutcome {
    const t = this.now
    if (this.stage !== 'training' || this.paused || this.followAlong || !this.runner) return 'notNow'
    if (this.clarityStage !== 'clear' && this.clarityStage !== 'grace') return 'notNow'
    if (this.live?.guide?.fix === 'safeMax') return 'notNow'
    if (!this.rulesAgree(advice.issue)) return 'rulesDisagree'
    if (t - this.coachAt < COACH_MIN_GAP_MS) return 'notNow'
    if (!this.deps.speechIdle()) return 'notNow'
    this.sayCoach({ kind: 'reminder', ...advice }, t)
    this.runner.noteSpoken(t)
    return 'said'
  }

  /** What the coach noticed about the room or the way the person is sitting, before the first movement. */
  setupNote(note: { source: 'vlm' | 'rule'; issue: string; text: string }): boolean {
    if (this.stage !== 'setup' && this.stage !== 'intro') return false
    this.sayCoach({ kind: 'setup', ...note }, this.now, this.stage === 'setup')
    return true
  }

  /** The set that has just ended, as the rules saw it; null outside a rest between sets. */
  reviewFacts(): ReviewFacts | null {
    return this.stage === 'rest' ? this.reviewFor : null
  }

  /** The coach's one remark on the set just done, said during the rest. It must be about something the rules recorded. */
  review(advice: { source: 'vlm' | 'rule'; issue: string; text: string }): CoachOutcome {
    const facts = this.reviewFacts()
    if (!facts || this.paused) return 'notNow'
    if (!facts.issues.includes(advice.issue as CueId)) return 'rulesDisagree'
    if (!this.deps.speechIdle() || this.rest!.until - this.now < 3500) return 'notNow'
    this.reviewFor = null
    this.sayCoach({ kind: 'review', ...advice }, this.now)
    return 'said'
  }

  private sayCoach(line: CoachLine, t: number, speak = true): void {
    this.coachAt = t
    this.coachLine = { ...line, until: t + COACH_SHOW_MS }
    this.coachLog.push({ ...line, atMs: Math.round(t - (this.startedT ?? t)) })
    if (speak) this.deps.say({ text: line.text, priority: 'feedback' })
    this.changed()
  }

  private rulesAgree(issue: string): boolean {
    const g = this.live?.guide ?? null
    const cue = this.live?.cue ?? null
    const r = this.runner?.recent ?? null
    if (issue === 'amplitude') return Boolean(g?.lagging) || cue === 'amplitude' || (r !== null && r.peakProgress < AT_TARGET)
    if (issue === 'pace') return cue === 'pace' || Boolean(r?.tooFast)
    if (issue.startsWith('comp:')) return g?.fix === issue || cue === issue || Boolean(r?.comps.some((id) => `comp:${id}` === issue))
    return false
  }

  // ------------------------------------------------------------------ frames

  private frameSetup(t: number, frame: PoseFrame, a: FrameAssessment, brightness: number | null): void {
    const def = this.def!
    const needsFull = !UPPER_BODY_OK.has(def.id)
    const light: CheckState = brightness === null ? 'pending' : brightness < this.p['quality.minBrightness'] ? 'fail' : 'ok'
    const person: CheckState = frame.landmarks.length > 0 ? 'ok' : 'pending'
    const good = a.quality === 'good'
    let hold = 0
    if (good) {
      hold = this.neutralRec.add(frame, this.pace.setupHoldMs)
      if (hold >= 1) {
        this.neutral = this.neutralRec.result(t) ?? this.neutral
        this.deps.say({ text: this.tracker.framing === 'upper' && !needsFull ? LINES.setupUpper : LINES.setupOk, priority: 'instruction' })
        if (this.setupReturn === 'ready') this.enterReady(t)
        else this.enterIntro(t)
        return
      }
    } else this.neutralRec.restart()
    let hint: string | null = null
    if (!good) {
      // The shoulders are there but the hips are not: the one thing to do is sit further back.
      const hipsMissing = needsFull && shouldersSeen(frame, this.p['quality.minVisibility']) && (a.reason === 'lowConfidence' || a.reason === 'outOfFrame')
      hint = hipsMissing ? LINES.setupFull : hintLine(a.reason, a.hint)
    } else if (light === 'fail') hint = LINES.setupDark
    this.setupView = { person, framing: good ? 'ok' : person === 'ok' ? 'fail' : 'pending', light, hold, hint, stuck: t - this.stageAt >= this.pace.setupStuckMs, needsFull }
    if (hint && t - this.stageAt >= HINT_FIRST_MS && t - this.hintSpokenAt >= HINT_EVERY_MS) {
      this.hintSpokenAt = t
      this.deps.say({ text: hint, priority: 'instruction' })
    }
  }

  private frameTraining(t: number, frame: PoseFrame, a: FrameAssessment): void {
    const runner = this.runner
    if (!runner) return
    if (this.followAlong) {
      // Led, not judged: the picture is not consulted, except to notice that the person has gone.
      this.unclear = null
      this.handle(t, runner.update(frame, false))
      return
    }
    const c = this.clarity.update(t, a)
    this.clarityStage = c.stage
    if ((a.reason === 'nobody' && c.unclearMs >= ABSENT_PAUSE_MS) || c.stage === 'absent') {
      this.enterPause('absent', t)
      return
    }
    if (c.followAlong) {
      // The picture has been lost three times in this exercise. Stop judging; lead the rest of it.
      this.switchToFollowAlong(t)
      return
    }
    const blocked = c.stage === 'unclear' || c.stage === 'unclearSpoken'
    if (c.stage === 'unclearSpoken' && !this.unclearSpoken) {
      this.unclearSpoken = true
      this.deps.say({ text: hintLine(c.reason, c.hint) ?? this.phrase('unclear'), priority: 'instruction' })
    }
    if (c.stage === 'clear') this.unclearSpoken = false
    this.unclear = blocked ? { hint: hintLine(c.reason, c.hint) } : null
    this.handle(t, runner.update(frame, a.quality === 'good' && !blocked))
  }

  private handle(t: number, out: RunnerOutput): void {
    this.live = out
    const runner = this.runner!
    const reached = Boolean(out.guide?.reached)
    if (reached && !this.wasReached) this.deps.onPeak?.()
    this.wasReached = reached
    if (out.guide?.fix === 'safeMax' && t - this.safeMaxSpokenAt >= SAFE_MAX_EVERY_MS) {
      this.safeMaxSpokenAt = t
      this.deps.say({ text: LINES.enough, priority: 'safety' })
    }
    if (this.followAlong && out.count > this.ledSeen) {
      // Led by the clock: a soft tick marks each repetition, so the pace can be heard as well as seen.
      this.ledSeen = out.count
      this.deps.sound('rep')
      if (!out.setEnd && out.goal >= 3 && out.count === out.goal - 1) this.deps.say({ text: LINES.lastOne, priority: 'feedback' })
    }
    if (out.rep) {
      this.idleCount = 0
      this.accNow.reps.push(out.rep)
      this.marks.push(!out.rep.verified ? 'led' : out.rep.grade === 'achieved' ? 'reached' : 'short')
      this.deps.sound('rep')
      if (out.say) this.utter(out.say)
      else if (!out.setEnd && out.goal >= 3 && out.count === out.goal - 1) this.deps.say({ text: LINES.lastOne, priority: 'feedback' })
    }
    if (out.setEnd) return this.setEnded(t, out.setEnd)
    if (out.idle) {
      this.idleCount += 1
      // Nothing has moved for a while. Once: show the movement again. Twice: stop the clock and let the person
      // choose. (The demonstration never stops the clock; its set simply runs out.)
      if (!this.opts.demo && (out.idle.action === 'askRest' || this.idleCount >= 2)) {
        this.enterPause('idle', t)
        return
      }
      if (this.idleCount === 1) {
        this.showDemoUntil = t + SHOW_DEMO_MS
        this.deps.say({ text: LINES.idle, priority: 'instruction' })
      }
    }
    if (t - this.setStartedAt >= this.pace.setCapMs) this.setEnded(t, runner.cutSet(t))
  }

  private setEnded(t: number, decision: SetDecision): void {
    const runner = this.runner!
    const acc = this.accNow
    acc.setsDone = runner.record.length
    acc.led = runner.record.reduce((n, s) => n + s.ledReps, 0)
    if (decision.action === 'downgrade') runner.downgrade()
    const moreSets = runner.record.length < acc.sets && decision.action !== 'nextExercise'
    if (decision.say) this.utter(decision.say)
    if (!moreSets) return this.finishExercise(t, false)
    this.reviewFor = this.followAlong ? null : this.factsOfSet(runner.record[runner.record.length - 1]!.reps, runner.record.length)
    const total = acc.item.restSeconds! * 1000 + decision.restExtraMs
    this.enterRest(t, { total, next: null, between: false, line: LINES.restSet, replay: decision.action === 'replayDemo' })
  }

  private factsOfSet(reps: readonly RepRecord[], set: number): ReviewFacts {
    const counted = reps.filter((r) => r.verified)
    return { exerciseId: this.def!.id, set, reps: counted.length, reached: counted.filter((r) => r.grade === 'achieved').length, tooFast: counted.filter((r) => r.tooFast).length, issues: issuesOf(counted, this.def!) }
  }

  private framePaused(t: number, a: FrameAssessment): void {
    const p = this.paused!
    if (p.reason !== 'absent') return
    if (a.quality === 'good') {
      p.goodSince ??= t
      if (t - p.goodSince >= BACK_AFTER_MS) this.leavePause(t, true)
    } else p.goodSince = null
  }

  // ------------------------------------------------------------------ time

  private begin(t: number): void {
    if (this.startedT !== null) return
    this.startedT = t
    this.now = t
    this.startedWall = this.deps.wallClock()
    if (this.opts.noPicture) this.deps.say({ text: LINES.noPicture, priority: 'instruction' })
    this.startExercise(0, t)
  }

  private advance(t: number): void {
    if (this.coachLine && t >= this.coachLine.until) this.coachLine = null
    if (this.paused) {
      if (this.paused.reason === 'absent' && t - this.paused.since >= ABSENT_END_MS) this.finish('absent', t)
      return
    }
    switch (this.stage) {
      case 'setup':
        if (!this.setupView.stuck && t - this.stageAt >= this.pace.setupStuckMs) this.setupView = { ...this.setupView, stuck: true }
        break
      case 'intro': {
        const waited = t - this.stageAt
        if (waited >= this.pace.introMaxMs || (waited >= (this.introShort ? 2500 : this.pace.introMinMs) && this.deps.speechIdle())) this.enterReady(t)
        break
      }
      case 'ready':
        if (t - this.stageAt >= 3 * this.pace.lightMs) this.go(t)
        break
      case 'rest':
        if (this.rest && t >= this.rest.until) this.leaveRest(t)
        break
      case 'training':
        // No picture at all for a while: the camera has stalled or been covered.
        if (!this.followAlong && t - this.lastFrameAt >= ABSENT_PAUSE_MS) this.enterPause('absent', t)
        // Being led, and no frames are coming (there is no camera): the clock moves the set along.
        else if (this.followAlong && this.runner && t - this.lastFrameAt >= LEAD_TICK_MS) {
          this.lastFrameAt = t
          this.handle(t, this.runner.update({ t, landmarks: [], aspect: 16 / 9, people: 0 }, false))
        }
        break
      default:
        break
    }
  }

  // ------------------------------------------------------------------ stages

  private startExercise(index: number, t: number): void {
    const planItem = this.opts.plan.items[index]
    if (!planItem) return this.finish('completed', t)
    this.exerciseIndex = index
    const def = requireExercise(planItem.exerciseId)
    const factor = Math.min(1, Math.max(0.5, this.opts.targetFactor))
    const target = def.fallbackRest + (def.defaultTarget - def.fallbackRest) * factor
    const item: PlanItem = { exerciseId: def.id, reps: planItem.reps, sets: planItem.sets, side: 'both', target: { left: target, right: target }, restSeconds: planItem.restSeconds }
    this.acc[index] = { def, item, sets: planItem.sets, setsDone: 0, reps: [], led: 0, skipped: false }
    this.runner = null
    this.live = null
    this.pendingNextSet = false
    this.reviewFor = null
    this.idleCount = 0
    this.tracker.reset()
    this.gate.setOptions(this.gateOptions(def))
    this.clarity.reset()
    // The first exercise, and any that needs more of the body in the picture, starts by checking the position.
    if (!this.followAlong && (index === 0 || !UPPER_BODY_OK.has(def.id))) this.enterSetup(t, 'intro')
    else this.enterIntro(t)
  }

  private enterSetup(t: number, then: 'intro' | 'ready'): void {
    this.setStage('setup', t)
    this.setupReturn = then
    this.neutralRec.restart()
    this.hintSpokenAt = -Infinity
    this.setupView = { person: 'pending', framing: 'pending', light: 'pending', hold: 0, hint: null, stuck: false, needsFull: !UPPER_BODY_OK.has(this.def!.id) }
    if (this.exerciseIndex === 0) this.deps.say({ text: LINES.setupStart, priority: 'instruction' })
  }

  private enterIntro(t: number, short = false): void {
    this.setStage('intro', t)
    this.introShort = short
    const def = this.def!
    const lines: string[] = this.opts.demo
      ? [LINES.introDemo(def.spokenName), def.speech.steps[0]]
      : short
        ? [def.speech.steps[0], def.speech.steps[1], def.speech.steps[2]]
        : [LINES.introNext(def.spokenName), def.speech.purpose[0], def.speech.start, def.speech.steps[0], def.speech.steps[1], def.speech.steps[2]]
    for (const text of lines) this.deps.say({ text, priority: 'instruction' })
  }

  private enterReady(t: number): void {
    this.setStage('ready', t)
    this.neutralRec.restart()
    this.deps.say({ text: this.phrase('ex.ready'), priority: 'instruction' })
  }

  private go(t: number): void {
    const acc = this.accNow
    this.neutral = this.neutralRec.result(t) ?? this.neutral
    if (!this.runner) {
      this.runner = new ExerciseRunner(this.p, acc.def, acc.item, { cueFrequency: this.opts.cueFrequency, sessionsCompleted: this.opts.sessionsCompleted }, this.neutral, undefined, this.followAlong)
    } else if (this.pendingNextSet) this.runner.startNextSet()
    this.pendingNextSet = false
    this.setStage('training', t)
    if (this.pausedFrom !== null) {
      // Back in the middle of a set after a pause: the time away is not part of the set.
      this.runner?.skipTime(t - this.pausedFrom)
      this.pausedFrom = null
    } else {
      this.marks = []
      this.ledSeen = 0
    }
    this.starts += 1
    this.setStartedAt = t
    this.lastFrameAt = t
    this.wasReached = false
    this.unclear = null
    this.unclearSpoken = false
    this.clarityStage = 'clear'
    this.deps.sound('go')
    this.deps.say({ text: this.phrase('ex.go'), priority: 'instruction' })
  }

  private enterRest(t: number, rest: { total: number; next: string | null; between: boolean; line: string; replay: boolean }): void {
    this.setStage('rest', t)
    this.live = null
    this.unclear = null
    this.rest = { ...rest, until: t + rest.total }
    this.deps.say({ text: rest.line, priority: 'instruction' })
  }

  private leaveRest(t: number): void {
    const rest = this.rest!
    this.rest = null
    this.reviewFor = null
    if (rest.between) return this.startExercise(this.exerciseIndex + 1, t)
    this.pendingNextSet = true
    this.deps.say({ text: LINES.restOver, priority: 'instruction' })
    if (rest.replay) this.enterIntro(t, true)
    else this.enterReady(t)
  }

  private finishExercise(t: number, skipped: boolean): void {
    const acc = this.accNow
    const runner = this.runner
    if (runner && this.stage === 'training' && skipped) runner.cutSet(t)
    if (runner) {
      acc.setsDone = runner.record.length
      acc.led = runner.record.reduce((n, s) => n + s.ledReps, 0)
    }
    acc.skipped = skipped
    this.runner = null
    this.live = null
    const next = this.opts.plan.items[this.exerciseIndex + 1]
    if (!next) return this.finish('completed', t)
    const name = requireExercise(next.exerciseId).spokenName
    if (this.pace.restExerciseMs <= 0) return this.startExercise(this.exerciseIndex + 1, t)
    this.enterRest(t, { total: this.pace.restExerciseMs, next: name, between: true, line: LINES.restNext(name), replay: false })
  }

  private switchToFollowAlong(t: number): void {
    const acc = this.accNow
    const done = this.runner?.record.length ?? 0
    this.followAlong = true
    this.unclear = null
    this.deps.say({ text: LINES.followAlong, priority: 'instruction' })
    this.runner = new ExerciseRunner(this.p, acc.def, { ...acc.item, sets: Math.max(1, acc.sets - done) }, { cueFrequency: this.opts.cueFrequency, sessionsCompleted: this.opts.sessionsCompleted }, this.neutral, undefined, true)
    acc.sets = done + Math.max(1, acc.sets - done)
    this.live = null
    this.marks = []
    this.ledSeen = 0
    this.setStartedAt = t
  }

  private enterPause(reason: PauseReason, t: number): void {
    const line = reason === 'absent' ? LINES.absent : reason === 'hidden' ? LINES.hidden : reason === 'idle' ? LINES.idlePause : LINES.pausedByUser
    this.paused = { reason, since: t, goodSince: null, line }
    this.unclear = null
    if (reason !== 'hidden') this.deps.say({ text: line, priority: 'instruction' })
  }

  private leavePause(t: number, wasAway: boolean): void {
    const from = this.paused
    this.paused = null
    if (!from) return
    // Time spent paused does not count against waits that were under way.
    const away = t - from.since
    this.stageAt += away
    if (this.rest) this.rest.until += away
    this.lastFrameAt = t
    this.clarity.reset()
    if (wasAway) this.deps.say({ text: LINES.back, priority: 'instruction' })
    this.idleCount = 0
    // Back in the middle of a set: count in again, and carry on from the same count.
    if (this.stage === 'training') {
      this.pausedFrom = from.since
      this.enterReady(t)
    }
  }

  private finish(reason: EndReason, t: number): void {
    if (this.stage === 'done' || this.stage === 'stopped') return
    const runner = this.runner
    if (runner && this.stage === 'training') {
      runner.cutSet(t)
      const acc = this.accNow
      acc.setsDone = runner.record.length
      acc.led = runner.record.reduce((n, s) => n + s.ledReps, 0)
    }
    this.runner = null
    this.live = null
    this.paused = null
    this.rest = null
    this.unclear = null
    this.setStage(reason === 'completed' ? 'done' : 'stopped', t)
    this.result = this.buildResult(reason, t)
    if (reason === 'completed') {
      this.deps.sound('done')
      this.deps.say({ text: this.opts.demo ? LINES.doneDemo : LINES.done(this.opts.addressAs), priority: 'instruction' })
    } else if (reason === 'endedEarly') this.deps.say({ text: LINES.endedEarly, priority: 'instruction' })
  }

  // ------------------------------------------------------------------ out

  private buildResult(endReason: EndReason, t: number): HomeResult {
    const exercises: HomeExerciseResult[] = this.opts.plan.items.map((planItem, i) => {
      const def = requireExercise(planItem.exerciseId)
      const acc = this.acc[i]
      const perSide = def.laterality === 'alternating' ? 2 : 1
      const goal = planItem.reps * perSide * planItem.sets
      if (!acc) return { id: def.id, name: def.name, setsDone: 0, sets: planItem.sets, reps: 0, goal, reached: 0, steady: 0, paced: 0, led: 0, topCue: null, skipped: true }
      const counted = acc.reps.filter((r) => r.verified)
      return {
        id: def.id,
        name: def.name,
        setsDone: acc.setsDone,
        sets: acc.sets,
        reps: counted.length,
        goal,
        reached: counted.filter((r) => r.grade === 'achieved').length,
        steady: counted.filter((r) => !slipped(r)).length,
        paced: counted.filter((r) => !r.tooFast).length,
        led: acc.led,
        topCue: issuesOf(counted, def)[0] ?? null,
        skipped: acc.skipped,
      }
    })
    const sum = (k: 'reps' | 'goal' | 'reached' | 'steady' | 'paced' | 'led') => exercises.reduce((n, e) => n + e[k], 0)
    const totals = { reps: sum('reps'), goal: sum('goal'), reached: sum('reached'), steady: sum('steady'), paced: sum('paced'), led: sum('led') }
    const top = exercises.find((e) => e.topCue)
    const tipKey = top?.topCue ? cuePhrase(top.topCue, requireExercise(top.id).metric) : null
    const headline = totals.reps === 0 ? (totals.led > 0 ? `跟著做了 ${totals.led} 下。` : '今天有開始，就很好。') : totals.reached === totals.reps ? `${totals.reps} 下都做到位了。` : `做了 ${totals.reps} 下，其中 ${totals.reached} 下到位。`
    const tip = tipKey ? `下次可以留意：${this.phrase(tipKey)}` : totals.reps > 0 && totals.steady === totals.reps ? '動作很穩，照這樣繼續就好。' : null
    const startedAt = this.startedWall
    const durationMs = Math.round(t - (this.startedT ?? t))
    return {
      id: `${startedAt.toString(36)}-${Math.round(durationMs).toString(36)}`,
      planId: this.opts.plan.id,
      planName: this.opts.plan.name,
      startedAt,
      endedAt: startedAt + durationMs,
      durationMs,
      demo: this.opts.demo,
      simulated: this.opts.simulated,
      framing: this.tracker.framing,
      endReason,
      followAlong: this.followAlong,
      ...(this.opts.noPicture ? { noPicture: true } : {}),
      exercises,
      totals,
      coach: this.coachLog,
      summary: { headline, tip, source: 'template' },
    }
  }

  get view(): HomeView {
    const t = this.now
    const def = this.def
    const acc = this.acc[this.exerciseIndex]
    const out = this.live
    let exercise: HomeExerciseView | null = null
    if (def && acc && this.stage !== 'done' && this.stage !== 'stopped') {
      const perSide = def.laterality === 'alternating' ? 2 : 1
      const cueKey = out?.cue ? cuePhrase(out.cue, def.metric) : null
      exercise = {
        id: def.id,
        name: def.spokenName,
        purpose: def.speech.purpose[0],
        start: def.speech.start,
        steps: def.speech.steps,
        set: Math.min(acc.sets, (this.runner?.record.length ?? acc.setsDone) + 1),
        sets: acc.sets,
        count: out?.count ?? 0,
        marks: this.stage === 'training' ? this.marks : [],
        goal: out?.goal ?? acc.item.reps * perSide,
        progress: out?.progress ?? 0,
        tone: out?.tone ?? 'neutral',
        cue: out?.cue ?? null,
        cueText: cueKey ? renderPhrase(cueKey, { length: 'short', addressAs: this.opts.addressAs }) : null,
        guide: out?.guide ?? null,
        showDemo: t < this.showDemoUntil,
        ledPeriodMs: this.followAlong && this.runner ? this.runner.ledPeriodMs : null,
      }
    }
    return {
      stage: this.stage,
      demo: this.opts.demo,
      simulated: this.opts.simulated,
      planName: this.opts.plan.name,
      exerciseIndex: this.exerciseIndex,
      exerciseCount: this.opts.plan.items.length,
      exercise,
      framing: this.tracker.framing,
      setup: this.stage === 'setup' ? this.setupView : null,
      intro: this.stage === 'intro' ? { remainingMs: Math.max(0, this.pace.introMinMs - (t - this.stageAt)), totalMs: this.pace.introMinMs } : null,
      ready: this.stage === 'ready' ? { lights: Math.min(3, Math.floor((t - this.stageAt) / this.pace.lightMs) + 1) } : null,
      rest: this.stage === 'rest' && this.rest ? { remainingMs: Math.max(0, this.rest.until - t), totalMs: this.rest.total, next: this.rest.next, betweenExercises: this.rest.between, line: this.rest.line, canSkip: t - this.stageAt >= REST_SKIP_AFTER_MS } : null,
      paused: this.paused ? { reason: this.paused.reason, line: this.paused.line } : null,
      unclear: this.unclear,
      followAlong: this.followAlong,
      noPicture: Boolean(this.opts.noPicture),
      starts: this.starts,
      coach: this.coachLine,
      progress: this.progress(),
      elapsedMs: this.startedT === null ? 0 : Math.round(t - this.startedT),
      result: this.result,
    }
  }

  private progress(): HomeView['progress'] {
    let done = 0
    let total = 0
    let restMs = 0
    this.opts.plan.items.forEach((item, i) => {
      const def = requireExercise(item.exerciseId)
      const goal = item.reps * (def.laterality === 'alternating' ? 2 : 1) * item.sets
      total += goal
      const acc = this.acc[i]
      if (i < this.exerciseIndex) done += goal
      else if (i === this.exerciseIndex && acc) done += Math.min(goal, acc.reps.filter((r) => r.verified).length + acc.led + (this.followAlong ? (this.live?.count ?? 0) : 0))
      if (i >= this.exerciseIndex) restMs += Math.max(0, item.sets - 1 - (i === this.exerciseIndex ? (acc?.setsDone ?? 0) : 0)) * item.restSeconds * 1000 + (i < this.opts.plan.items.length - 1 ? this.pace.restExerciseMs : 0)
    })
    return { done, total, remainingMs: Math.max(0, (total - done) * repMs() + restMs) }
  }

  // ------------------------------------------------------------------ small things

  private get def(): ExerciseDef | null {
    return this.acc[this.exerciseIndex]?.def ?? null
  }

  private get accNow(): ExerciseAcc {
    return this.acc[this.exerciseIndex]!
  }

  private gateOptions(def: ExerciseDef): QualityOptions {
    const upperOk = UPPER_BODY_OK.has(def.id)
    // Where the hips may be estimated they are not insisted on; the shoulders, elbows and wrists always are.
    const required = upperOk ? [...new Set<LandmarkName>([...UPPER, ...def.required.filter((n) => !HIPS.has(n))])] : def.required
    // Home cameras sit closer than a station's: the band is wide, and wider still where the upper body is enough.
    return { required, minShoulderWidth: 0.07, maxShoulderWidth: upperOk ? 0.62 : 0.32, sideView: false }
  }

  private setStage(stage: HomeStage, t: number): void {
    this.stage = stage
    this.stageAt = t
  }

  private phrase(key: PhraseKey, n?: number): string {
    return renderPhrase(key, { length: 'standard', addressAs: this.opts.addressAs }, { n })
  }

  private utter(u: Utterance): void {
    this.deps.say({ text: this.phrase(u.key, u.n), priority: 'feedback' })
  }

  private changed(): void {
    if (this.listeners.size === 0) return
    const v = this.view
    for (const l of this.listeners) l(v)
  }
}

/** A repetition with a posture slip the rules show (yellow or red), leaving out rules that are only being observed. */
function slipped(rep: RepRecord): boolean {
  return rep.compensations.some((c) => !c.shadow && c.level !== 'green')
}

/** The posture points seen in a run of repetitions, most frequent first. */
function issuesOf(reps: readonly RepRecord[], def: ExerciseDef): CueId[] {
  const n = new Map<CueId, number>()
  const add = (id: CueId) => n.set(id, (n.get(id) ?? 0) + 1)
  for (const r of reps) {
    for (const c of r.compensations) if (!c.shadow && c.level !== 'green') add(`comp:${c.id}`)
    if (r.grade !== 'achieved' && cuePhrase('amplitude', def.metric)) add('amplitude')
    if (r.tooFast) add('pace')
  }
  return [...n.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id)
}
