import { EXERCISES, groupByView, requireExercise, type BodyRegion, type CameraView, type ExerciseDef } from '../exercises'
import type { CueId, FrameTone, SetDecision, Utterance } from '../feedback'
import { FallWatch, HandRaiseDetector, HoldDetector, isCrossedArms } from '../gestures'
import type { LiveGuide } from '../liveGuide'
import type { Params } from '../params'
import { pt, reachLevel, REACH_ORDER, torso } from '../pose/geometry'
import { NeutralRecorder } from '../pose/neutral'
import { PoseSmoother } from '../pose/oneEuro'
import { ClarityTracker, QualityGate, type ClarityStage, type FrameAssessment, type PositionHint, type QualityOptions, type QualityReason } from '../pose/quality'
import { LM, type LandmarkName, type PoseFrame } from '../pose/types'
import { renderPhrase, type PhraseKey } from '../speech/phrases'
import type { SpeechPriority, SpeechQueue } from '../speech/queue'
import { ExerciseRunner } from './exerciseRunner'
import type {
  AlertCode,
  AlertLevel,
  ClientProfile,
  EndReason,
  ExerciseOutcome,
  ExerciseRecord,
  PlanItem,
  SessionEvent,
  SessionHistory,
  SessionPlan,
  SessionRecord,
} from './types'

/**
 * The session director: the nine-stage session as one explicit state machine.
 *
 * It is the only place that decides what happens next. Frames, the big
 * button, staff commands and the clock come in; a view for the screen, lines
 * for the speech queue, alerts for staff and, at the end, one session record
 * go out. It has no access to the DOM, the camera or the network, so the
 * whole flow can be run in a unit test with made-up time.
 */
export type Stage =
  | 'standby'
  | 'checkin'
  | 'onboarding'
  | 'precheck'
  | 'plan'
  | 'positioning'
  | 'warmup'
  | 'turnChair'
  | 'demo'
  | 'training'
  | 'rest'
  | 'cooldown'
  | 'summary'
  | 'trend'
  | 'postcheck'
  | 'blocked'

export type OverlayKind = 'pain' | 'help' | 'fall' | 'absent'

export interface StationConfig {
  mode: 'institution' | 'home'
  orgName: string
  /** Far mode is a TV at 2 to 3 m; table mode is a tablet at arm's length. */
  distance: 'far' | 'table'
  /** One big stop button, or three labelled ones. */
  buttons: 'one' | 'three'
  /** Experimental: crossed arms held for two seconds also stops the session. */
  gestureStop: boolean
  /** Running on demonstration data, before a therapist has signed off the clinical parameters. */
  demoData: boolean
}

export type CheckState = 'ok' | 'fail' | 'pending'

export interface QuestionView {
  id: 'wellbeing' | 'pain' | 'painLevel' | 'fatigue'
  index: number
  total: number
  text: string
  options: {
    label: string
    how: string
    active: boolean
    /** How this answer is given: a raised hand, or the button. Touching the answer on screen does the same. */
    via: 'hand' | 'button'
  }[]
}

export interface ExerciseView {
  id: string
  name: string
  lifeMeaning: string
  view: CameraView
  index: number
  total: number
  set: number
  sets: number
  count: number
  goal: number
  progress: number
  tone: FrameTone
  cue: CueId | null
  /** Guidance during the movement itself; null when nothing is being judged or the picture is not usable. */
  guide: LiveGuide | null
  /** The exercise's three step lines, in order: move, pause, return. */
  steps: readonly [string, string, string]
  /** A posture reminder being said now by the AI coach, shown with its source for as long as it is relevant. */
  coach: { text: string; source: 'vlm' | 'rule' } | null
  /** Which side the plan asks for. */
  side: 'left' | 'right' | 'both'
  phase: 'watch' | 'try' | 'ready' | 'go'
  demoPlay: number
  /** 0..3 start lights: a visual "ready, go" with no numbers. */
  lights: number
  /** True right after a rep is counted, for the count's bump animation. */
  justCounted: boolean
}

export interface StationView {
  stage: Stage
  mode: 'institution' | 'home'
  distance: 'far' | 'table'
  orgName: string
  demoData: boolean
  client: { addressAs: string; photoUrl: string | null; captionSize: 'large' | 'xlarge'; highContrast: boolean; mirror: boolean } | null
  greeting: '早安' | '午安' | '晚安'
  /** Whether a raised hand is the expected answer right now, and how far the ring has filled. */
  handRaise: {
    expected: boolean
    progress: number
    /**
     * Why a raised hand cannot be read right now, once that has lasted long
     * enough to matter. Shown on the person's own picture, so that a ring
     * that will not fill has a visible reason and one thing to do about it.
     */
    blocked: { reason: QualityReason; hint: PositionHint | null } | null
  }
  followAlong: boolean
  clarity: { stage: ClarityStage; hint: PositionHint | null }
  personVisible: boolean
  overlay: { kind: OverlayKind; acknowledgedBy: string | null; asking: boolean; exerciseSkipped: boolean } | null
  onboarding: { step: 0 | 1 | 2; alt: boolean } | null
  question: QuestionView | null
  plan: { items: { name: string; detail: string }[]; minutes: number; lifeGoal: string | null; shortened: boolean } | null
  positioning: { body: CheckState; light: CheckState; distance: CheckState; hint: PositionHint | null; neutral: number; view: CameraView } | null
  exercise: ExerciseView | null
  follow: { title: string; line: string; figure: string; kind: 'warmup' | 'cooldown' } | null
  rest: { praise: string | null; next: string | null; canResume: boolean } | null
  summary: { exercises: number; reps: number; minutes: number; progress: string | null; lifeGoal: string | null; early: boolean } | null
  blocked: { title: string; detail: string } | null
  weekStamps: boolean[]
}

/** What became of a posture reminder handed to the director. */
export type CoachOutcome =
  | 'said'
  /** Not the moment: something else is being said, too soon after the last one, stopped, unclear, not a counted exercise. */
  | 'notNow'
  /** The rules do not see what the reminder is about. */
  | 'rulesDisagree'

export type StaffCommand =
  | { type: 'confirmIdentity' }
  | { type: 'answer'; value: 'yes' | 'pain' | 'mild' | 'severe' | 'none' | 'some' | 'very' }
  | { type: 'skipStep' }
  | { type: 'chairTurned' }
  | { type: 'staffPresent' }
  | { type: 'acknowledge'; by: string }
  | { type: 'resume' }
  | { type: 'switchExercise' }
  | { type: 'endToday' }
  | { type: 'avoidRegion'; region: BodyRegion }
  | { type: 'useAltOnboarding' }

export type DirectorEffect =
  | { type: 'alert'; level: AlertLevel; code: AlertCode; text: string }
  | { type: 'alertCleared'; code: AlertCode }
  | { type: 'alarm'; on: boolean }
  | { type: 'beep'; kind: 'rep' | 'done' }
  | { type: 'record'; record: SessionRecord }
  | { type: 'cameraView'; view: CameraView }
  | { type: 'profilePatch'; clientId: string; patch: Partial<ClientProfile> }

export interface DirectorDeps {
  params: Params
  speech: SpeechQueue
  /** Monotonic milliseconds, the same clock the frames are stamped with. */
  now: () => number
  wallClock: () => Date
  emit: (effect: DirectorEffect) => void
  newId: () => string
  station: StationConfig
}

export interface SessionContext {
  client: ClientProfile
  plan: SessionPlan
  history: SessionHistory
  /** Which days this week already have a session, Monday first. */
  weekStamps: boolean[]
}

interface Prompt {
  lines: { key: PhraseKey; slots?: { n?: number; x?: string } }[]
  waitMs: number
  maxAsks: number
  asks: number
  /** Set once the question has finished being spoken. */
  deadline: number | null
  askedAt: number
  onHand?: () => void
  onPain?: () => void
  onTimeout: () => void
  /** Pause the clock while nobody is in view. */
  needsPerson?: boolean
}

interface FollowSegment {
  title: string
  line: string
  figure: string
  ms: number
}

const WARMUP: readonly FollowSegment[] = [
  { title: '深呼吸', line: '慢慢吸氣，再慢慢吐氣。', figure: 'breathe', ms: 30_000 },
  { title: '肩膀繞圈', line: '肩膀慢慢往後繞圈。', figure: 'shoulder-roll', ms: 35_000 },
  { title: '手腕轉一轉', line: '手腕慢慢轉圈。', figure: 'wrist-circle', ms: 27_000 },
  { title: '腳踝動一動', line: '腳尖慢慢勾起來、放下。', figure: 'ankle-pump', ms: 28_000 },
]

const COOLDOWN: readonly FollowSegment[] = [
  { title: '伸展手臂', line: '雙手往前伸，慢慢放下。', figure: 'reach-stretch', ms: 30_000 },
  { title: '放鬆肩膀', line: '肩膀提起來，再放鬆。', figure: 'shoulder-roll', ms: 25_000 },
  { title: '深呼吸', line: '慢慢吸氣，再慢慢吐氣。', figure: 'breathe', ms: 35_000 },
]

/**
 * Pacing of the AI coach's posture reminders. Product-design assumptions:
 * an elder should hear at most one of these every several seconds, and never
 * on the heels of something else that was just said.
 */
/** At or above this fraction of the target a repetition counts as having got there, for the purpose of "a little more". */
const AT_TARGET = 0.95
const COACH_MIN_GAP_MS = 8000
const COACH_QUIET_BEFORE_MS = 1200
const COACH_SHOW_MS = 6000

/** How long a raised hand has to be unreadable before the screen says why. Short blips are not worth a message. */
const HAND_BLOCK_SHOW_MS = 800

const UPPER_BODY: readonly LandmarkName[] = ['leftShoulder', 'rightShoulder', 'leftElbow', 'rightElbow', 'leftWrist', 'rightWrist', 'leftHip', 'rightHip']

export class SessionDirector {
  private stage: Stage = 'standby'
  private ctx: SessionContext | null = null
  private items: PlanItem[] = []
  private exerciseIndex = 0
  private records: ExerciseRecord[] = []
  private events: SessionEvent[] = []
  private startedWall: Date | null = null
  private activeMs = 0
  private activeSince: number | null = null
  private precheck: SessionRecord['precheck'] = { wellbeing: 'notAsked', pain: 'notAsked' }
  private fatigue: SessionRecord['fatigue'] = 'notAsked'
  private shortened = false
  private avoid = new Set<BodyRegion>()
  private endReason: EndReason = 'completed'

  private readonly smoother = new PoseSmoother()
  private readonly gate: QualityGate
  private readonly clarity: ClarityTracker
  private readonly hand: HandRaiseDetector
  private readonly fall = new FallWatch()
  private readonly crossArms: HoldDetector
  private neutralRecorder = new NeutralRecorder()
  private neutral: PoseFrame | null = null
  private cameraView: CameraView = 'front'

  private prompt: Prompt | null = null
  private handProgress = 0
  private handBlock: { reason: QualityReason; hint: PositionHint | null; since: number } | null = null
  private coachLine: { text: string; source: 'vlm' | 'rule'; until: number } | null = null
  private coachAt = -Infinity
  private clarityStage: ClarityStage = 'clear'
  private clarityHint: PositionHint | null = null
  private lastSeenAt: number | null = null
  private unclearSpoken = false
  private followAlong = false
  private stageAt = 0
  private overlay: StationView['overlay'] = null
  private question: QuestionView | null = null
  private blocked: StationView['blocked'] = null

  // Onboarding
  private onboardStep: 0 | 1 | 2 = 0
  private onboardAlt = false
  private onboardVolumeIndex = 0
  private onboardStuckAlerted = false
  private seenSince: number | null = null

  // Positioning
  private pos = { body: 'pending' as CheckState, light: 'pending' as CheckState, distance: 'pending' as CheckState }
  private posHint: PositionHint | null = null
  private posLastSpokenAt = -Infinity
  private posPassSince: number | null = null
  private posFailSince: number | null = null
  private posAttempts = 0
  private posRecording = false
  private posNext: (() => void) | null = null
  private posLightAlerted = false
  private neutralProgress = 0

  // Follow-along segments
  private followSegments: readonly FollowSegment[] = []
  private followIndex = 0
  private followSegmentAt = 0
  private followKind: 'warmup' | 'cooldown' = 'warmup'

  // Exercise
  private runner: ExerciseRunner | null = null
  private trial: ExerciseRunner | null = null
  private phase: ExerciseView['phase'] = 'watch'
  private demoPlay = 0
  private demoPlayAt = 0
  private demoPlaysWanted = 2
  private lights = 0
  private lightsAt = 0
  private live = { count: 0, goal: 0, progress: 0, tone: 'neutral' as FrameTone, cue: null as CueId | null, guide: null as LiveGuide | null }
  private countedAt = -Infinity
  private idleCount = 0
  /** The exercise at which the not-following ladder last reached its alert step. */
  private stalledAt = -1
  private painSkipped = new Set<string>()

  // Rest
  private restView: StationView['rest'] = null
  private restUntil = 0
  private restAsked = false
  private voluntaryRests = 0
  private afterRest: (() => void) | null = null

  private summaryView: StationView['summary'] = null
  private summaryIdleAt: number | null = null
  private planAt = 0
  private listeners = new Set<() => void>()

  constructor(private readonly deps: DirectorDeps) {
    this.gate = new QualityGate(deps.params, this.qualityOptions(UPPER_BODY, 'front'))
    this.clarity = new ClarityTracker(deps.params)
    this.hand = new HandRaiseDetector(deps.params)
    this.crossArms = new HoldDetector(deps.params['handRaise.holdMs'])
    deps.speech.onSpoken((t) => {
      this.runner?.noteSpoken(t)
    })
  }

  // ---------------------------------------------------------------- inputs

  /** Staff picked this person and pressed Start (institution), or the home device woke for its owner. */
  start(ctx: SessionContext): boolean {
    if (this.stage !== 'standby') return false
    this.ctx = ctx
    this.items = groupByView(ctx.plan.items.filter((i) => EXERCISES.some((e) => e.id === i.exerciseId)))
    this.exerciseIndex = 0
    this.records = []
    this.events = []
    this.startedWall = this.deps.wallClock()
    this.activeMs = 0
    this.activeSince = null
    this.precheck = { wellbeing: 'notAsked', pain: 'notAsked' }
    this.fatigue = 'notAsked'
    this.shortened = false
    this.avoid.clear()
    this.painSkipped.clear()
    this.endReason = 'completed'
    this.followAlong = false
    this.stalledAt = -1
    this.voluntaryRests = 0
    this.neutral = null
    this.hand.setLevel(ctx.client.raiseLevel)
    this.deps.speech.rate = ctx.client.speechRate === 'slow' ? 0.8 : 1
    this.deps.speech.volume = ctx.client.volume
    this.clarity.reset()
    if (this.deps.station.mode === 'home') this.enterPrecheck()
    else this.enterCheckin()
    return true
  }

  onFrame(raw: PoseFrame, brightness: number | null): void {
    const frame = this.smoother.apply(raw)
    const a = this.gate.assess(frame)
    const usable = a.quality === 'good'
    const t = frame.t
    if (frame.landmarks.length > 0) this.lastSeenAt = t

    if (this.overlay) {
      this.frameOverlay(frame, usable, a)
    } else {
      this.frameHand(frame, usable, a)
      switch (this.stage) {
        case 'onboarding':
          this.frameOnboarding(frame, usable)
          break
        case 'positioning':
          this.framePositioning(frame, a, brightness)
          break
        case 'turnChair':
          this.frameTurnChair(frame)
          break
        case 'demo':
          this.frameDemo(frame, usable)
          break
        case 'training':
          this.frameTraining(frame, usable, a)
          break
        default:
          break
      }
    }
    this.tick(t)
    this.changed()
  }

  /** Advances everything that depends on time alone. Safe to call without frames (camera failure). */
  tick(t: number = this.deps.now()): void {
    if (this.prompt && !this.overlay) this.tickPrompt(t)
    if (this.overlay) return
    switch (this.stage) {
      case 'plan':
        if (this.deps.speech.state.idleSince !== null && t - this.planAt >= this.deps.params['plan.autoAdvanceMs']) this.afterPlan()
        break
      case 'warmup':
      case 'cooldown':
        this.tickFollow(t)
        break
      case 'demo':
        this.tickDemo(t)
        break
      case 'training':
        this.tickTraining(t)
        break
      case 'rest':
        this.tickRest(t)
        break
      case 'summary':
        this.tickSummary(t)
        break
      case 'trend':
        if (t - this.stageAt > 20_000) this.enterPostcheck()
        break
      default:
        break
    }
  }

  /** The big button. With one button it means "stop, I need someone"; with three, each says what it is. */
  button(kind: 'stop' | 'rest' | 'pain' | 'help'): void {
    this.exit(kind, 'button')
  }

  /**
   * A touch or a click on an answer shown on the question page. It gives that
   * answer exactly as a raised hand or the button would, so that a station
   * with a screen in reach, or with no physical button attached, can be used.
   */
  tap(option: number): void {
    const o = this.question?.options[option]
    if (!o || !o.active || this.overlay) return
    if (o.via === 'button') {
      this.button('pain')
      return
    }
    const p = this.prompt
    if (!p?.onHand) return
    this.prompt = null
    this.handProgress = 0
    this.hand.reset()
    p.onHand()
    this.changed()
  }

  /**
   * A posture reminder from outside the fixed feedback rules: one sentence
   * from the local vision model that has passed the wording check, or the
   * exercise's fixed sentence used in its place.
   *
   * It is the director, not the model, that decides whether the person hears
   * it. It is said only during a counted exercise, with the picture clear,
   * when the rules see the same problem, when nothing else is being said or
   * has just been said, not too soon after the last one, and never when the
   * person is past the therapist's safe range (then only "that is enough"
   * may be said, and the rules say it). Returns what became of it.
   */
  coach(advice: { source: 'vlm' | 'rule'; issue: string; text: string }): CoachOutcome {
    const t = this.deps.now()
    const def = this.currentDef()
    if (!def || this.stage !== 'training' || this.phase !== 'go' || this.overlay || this.followAlong) return 'notNow'
    if (this.clarityStage !== 'clear' && this.clarityStage !== 'grace') return 'notNow'
    if (this.live.guide?.fix === 'safeMax') return 'notNow'
    // The model takes seconds to answer. What it saw may no longer be so, and it can be wrong about what
    // it saw. Its sentence is said only if the rules, now or in the repetition just done, see the same thing.
    if (!this.rulesAgree(advice.issue)) return 'rulesDisagree'
    if (t - this.coachAt < COACH_MIN_GAP_MS) return 'notNow'
    const speech = this.deps.speech.state
    if (speech.idleSince === null || t - speech.idleSince < COACH_QUIET_BEFORE_MS) return 'notNow'
    this.coachAt = t
    this.coachLine = { text: advice.text, source: advice.source, until: t + COACH_SHOW_MS }
    this.events.push({ type: 'coach', t, exerciseId: def.id, source: advice.source, issue: advice.issue, text: advice.text })
    this.sayText(advice.text, 'feedback')
    this.changed()
    return 'said'
  }

  /** Whether the rules themselves see the problem a reminder is about: right now, or in the last repetition. */
  private rulesAgree(issue: string): boolean {
    const g = this.live.guide
    const r = this.runner?.recent ?? null
    if (issue === 'amplitude') return Boolean(g?.lagging) || this.live.cue === 'amplitude' || (r !== null && r.peakProgress < AT_TARGET)
    if (issue === 'pace') return this.live.cue === 'pace' || Boolean(r?.tooFast)
    if (issue.startsWith('comp:')) return g?.fix === issue || this.live.cue === issue || Boolean(r?.comps.some((id) => `comp:${id}` === issue))
    return false
  }

  /** A recognised keyword from the experimental on-device listener. */
  voice(kind: 'rest' | 'pain' | 'help'): void {
    this.exit(kind, 'voice')
  }

  staff(cmd: StaffCommand): void {
    const t = this.deps.now()
    this.events.push({ type: 'staff', t, action: cmd.type })
    switch (cmd.type) {
      case 'confirmIdentity':
        if (this.stage === 'checkin') this.identityConfirmed()
        break
      case 'answer':
        this.staffAnswer(cmd.value)
        break
      case 'skipStep':
        this.skipStep()
        break
      case 'chairTurned':
        if (this.stage === 'turnChair') this.chairTurned()
        break
      case 'staffPresent':
        if (this.stage === 'blocked' && this.onStaffPresent) {
          const go = this.onStaffPresent
          this.onStaffPresent = null
          this.blocked = null
          go()
        }
        break
      case 'acknowledge':
        if (this.overlay) {
          this.overlay = { ...this.overlay, acknowledgedBy: cmd.by }
          this.deps.emit({ type: 'alarm', on: false })
        }
        break
      case 'resume':
        this.resumeFromOverlay(false)
        break
      case 'switchExercise':
        this.resumeFromOverlay(true)
        break
      case 'endToday':
        this.endToday(this.overlay?.kind === 'pain' ? 'stopped:pain' : this.overlay?.kind === 'fall' ? 'stopped:fallSuspected' : 'early:staff')
        break
      case 'avoidRegion':
        this.avoid.add(cmd.region)
        break
      case 'useAltOnboarding':
        this.onboardAlt = true
        if (this.stage === 'onboarding' && this.onboardStep === 2) this.say('onboard.try.alt')
        break
    }
    this.changed()
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  // ---------------------------------------------------------------- view

  get view(): StationView {
    const c = this.ctx?.client ?? null
    const def = this.currentDef()
    const t = this.deps.now()
    const inExercise = this.stage === 'demo' || this.stage === 'training'
    const item = this.items[this.exerciseIndex]
    const hour = this.deps.wallClock().getHours()
    return {
      stage: this.stage,
      mode: this.deps.station.mode,
      distance: this.deps.station.distance,
      orgName: this.deps.station.orgName,
      demoData: this.deps.station.demoData,
      client: c
        ? { addressAs: c.addressAs, photoUrl: c.photoUrl, captionSize: c.captionSize, highContrast: c.highContrast, mirror: c.mirror }
        : null,
      greeting: hour < 12 ? '早安' : hour < 18 ? '午安' : '晚安',
      handRaise: {
        expected: !this.overlay ? Boolean(this.prompt?.onHand) || this.stage === 'plan' : Boolean(this.prompt?.onHand),
        progress: this.handProgress,
        blocked: this.handBlock && t - this.handBlock.since >= HAND_BLOCK_SHOW_MS ? { reason: this.handBlock.reason, hint: this.handBlock.hint } : null,
      },
      followAlong: this.followAlong,
      clarity: { stage: this.clarityStage, hint: this.clarityHint },
      personVisible: this.lastSeenAt !== null && t - this.lastSeenAt < 1500,
      overlay: this.overlay,
      onboarding: this.stage === 'onboarding' ? { step: this.onboardStep, alt: this.onboardAlt } : null,
      question: this.question,
      plan:
        this.stage === 'plan' && this.ctx
          ? {
              items: this.items.map((i) => {
                const d = requireExercise(i.exerciseId)
                const each = d.laterality === 'alternating' && i.side === 'both' ? `左右各 ${i.reps} 下` : `${i.reps} 下`
                return { name: d.spokenName, detail: i.sets > 1 ? `${each}，${i.sets} 組` : each }
              }),
              minutes: this.estimateMinutes(),
              lifeGoal: this.ctx.client.lifeGoal,
              shortened: this.shortened,
            }
          : null,
      positioning:
        this.stage === 'positioning'
          ? { ...this.pos, hint: this.posHint, neutral: this.neutralProgress, view: this.cameraView }
          : null,
      exercise:
        inExercise && def && item
          ? {
              id: def.id,
              name: def.spokenName,
              lifeMeaning: def.lifeMeaning,
              view: def.view,
              index: this.exerciseIndex + 1,
              total: this.items.length,
              set: (this.runner?.setIndex ?? 0) + 1,
              sets: item.sets,
              count: this.live.count,
              goal: this.live.goal,
              progress: this.live.progress,
              tone: this.live.tone,
              cue: this.live.cue,
              guide: this.phase === 'go' || this.phase === 'try' ? this.live.guide : null,
              steps: def.speech.steps,
              coach: this.coachLine && t < this.coachLine.until ? { text: this.coachLine.text, source: this.coachLine.source } : null,
              side: item.side,
              phase: this.phase,
              demoPlay: this.demoPlay,
              lights: this.lights,
              justCounted: t - this.countedAt < 600,
            }
          : null,
      follow:
        this.stage === 'warmup' || this.stage === 'cooldown'
          ? (() => {
              const seg = this.followSegments[this.followIndex]
              return seg ? { title: seg.title, line: seg.line, figure: seg.figure, kind: this.followKind } : null
            })()
          : null,
      rest: this.stage === 'rest' ? this.restView : null,
      summary: this.stage === 'summary' || this.stage === 'trend' ? this.summaryView : null,
      blocked: this.blocked,
      weekStamps: this.ctx?.weekStamps ?? [],
    }
  }

  // ---------------------------------------------------------------- helpers

  private changed(): void {
    for (const l of this.listeners) l()
  }

  private settings() {
    const c = this.ctx?.client
    return { length: c?.sentenceLength ?? ('standard' as const), addressAs: c?.addressAs ?? '' }
  }

  private say(key: PhraseKey, slots: { n?: number; x?: string } = {}, priority: SpeechPriority = 'instruction', pauseAfterMs?: number): void {
    this.deps.speech.say({ text: renderPhrase(key, this.settings(), slots), priority, pauseAfterMs })
  }

  private sayText(text: string, priority: SpeechPriority = 'instruction'): void {
    this.deps.speech.say({ text, priority })
  }

  private utter(u: Utterance): void {
    this.say(u.key, u.n === undefined ? {} : { n: u.n }, u.kind === 'info' ? 'instruction' : 'feedback')
  }

  private alert(level: AlertLevel, code: AlertCode, text: string): void {
    this.deps.emit({ type: 'alert', level, code, text })
  }

  private go(stage: Stage): void {
    const t = this.deps.now()
    // Minutes of exercise are counted only while actually exercising.
    const active = stage === 'warmup' || stage === 'demo' || stage === 'training' || stage === 'rest' || stage === 'cooldown'
    if (active && this.activeSince === null) this.activeSince = t
    if (!active && this.activeSince !== null) {
      this.activeMs += t - this.activeSince
      this.activeSince = null
    }
    this.stage = stage
    this.stageAt = t
    this.deps.speech.dropLingeringCaption()
    this.prompt = null
    this.question = null
    this.coachLine = null
    this.handProgress = 0
    this.hand.reset()
    this.events.push({ type: 'stage', t, stage })
    this.changed()
  }

  private qualityOptions(required: readonly LandmarkName[], view: CameraView): QualityOptions {
    const table = this.deps.station.distance === 'table' || view === 'frontNear'
    return {
      required,
      minShoulderWidth: table ? 0.22 : 0.07,
      maxShoulderWidth: table ? 0.85 : 0.27,
      sideView: view === 'side',
    }
  }

  private currentDef(): ExerciseDef | null {
    const item = this.items[this.exerciseIndex]
    return item ? requireExercise(item.exerciseId) : null
  }

  private estimateMinutes(): number {
    const p = this.deps.params
    const repMs = p['tempo.upMs'] + p['tempo.holdMs'] + p['tempo.downMs'] + 1000
    let ms = 120_000 + 90_000
    for (const i of this.items) {
      const d = requireExercise(i.exerciseId)
      const reps = i.reps * (d.laterality === 'alternating' && i.side === 'both' ? 2 : 1)
      ms += 40_000 + i.sets * reps * repMs * 0.75 + (i.sets - 1) * (i.restSeconds ? i.restSeconds * 1000 : p['rest.betweenSetsMs'])
    }
    return Math.max(1, Math.round(ms / 60_000))
  }

  private ask(p: Omit<Prompt, 'asks' | 'deadline' | 'askedAt'>): void {
    this.prompt = { ...p, asks: 1, deadline: null, askedAt: this.deps.now() }
    for (const l of p.lines) this.say(l.key, l.slots)
    this.hand.reset()
  }

  private tickPrompt(t: number): void {
    const p = this.prompt
    if (!p) return
    const idle = this.deps.speech.state.idleSince
    if (idle === null) {
      p.deadline = null
      return
    }
    if (p.needsPerson && (this.lastSeenAt === null || t - this.lastSeenAt > 1500)) {
      // Nobody is sitting there: wait without counting.
      p.deadline = null
      return
    }
    if (p.deadline === null) p.deadline = Math.max(idle, t - 50) + p.waitMs
    if (t < p.deadline) return
    if (p.asks < p.maxAsks) {
      p.asks += 1
      p.deadline = null
      this.say('prompt.noRush')
      for (const l of p.lines) this.say(l.key, l.slots)
      return
    }
    this.prompt = null
    p.onTimeout()
  }

  /**
   * A raised hand needs far less of the body than an exercise does: someone
   * in view, nobody else beside them, both shoulders, and the hand itself
   * (which `isHandRaised` checks). The exercise's own requirements do not
   * apply: at a table the hips and the resting hand are out of the picture,
   * and that must not stop a person from answering.
   *
   * Returns the reason a hand cannot be read, or null when it can.
   */
  private handUnreadable(frame: PoseFrame, a: FrameAssessment): { reason: QualityReason; hint: PositionHint | null } | null {
    if (a.quality === 'good') return null
    if (a.reason === 'nobody' || a.reason === 'severalPeople') return { reason: a.reason, hint: a.hint }
    const minVis = this.deps.params['quality.minVisibility']
    const ls = frame.landmarks[LM.leftShoulder]
    const rs = frame.landmarks[LM.rightShoulder]
    if (!ls || !rs || ls.visibility < minVis || rs.visibility < minVis) return { reason: 'lowConfidence', hint: null }
    return null
  }

  private frameHand(frame: PoseFrame, _usable: boolean, a: FrameAssessment): void {
    const wantsHand = Boolean(this.prompt?.onHand) || this.stage === 'plan'
    if (!wantsHand) {
      this.handProgress = 0
      this.handBlock = null
      return
    }
    const block = this.handUnreadable(frame, a)
    this.handBlock = block ? { ...block, since: this.handBlock?.since ?? frame.t } : null
    const r = this.hand.update(frame, block === null)
    this.handProgress = r.progress
    if (!r.confirmed) return
    this.handProgress = 0
    if (this.stage === 'plan') {
      this.afterPlan()
      return
    }
    const p = this.prompt
    if (p?.onHand) {
      this.prompt = null
      p.onHand()
    }
  }

  // ---------------------------------------------------------------- stages

  private enterStandby(): void {
    this.ctx = null
    this.runner = null
    this.trial = null
    this.overlay = null
    this.blocked = null
    this.summaryView = null
    this.gate.setOptions(this.qualityOptions(UPPER_BODY, 'front'))
    this.go('standby')
  }

  private enterCheckin(): void {
    this.go('checkin')
    const hour = this.deps.wallClock().getHours()
    // The same three periods as the greeting on screen, so the voice and the page never disagree.
    this.say(hour < 12 ? 'checkin.greet.morning' : hour < 18 ? 'checkin.greet.afternoon' : 'checkin.greet.evening', {}, 'instruction', 1000)
    this.ask({
      lines: [{ key: 'checkin.confirm' }],
      waitMs: this.deps.params['checkin.wrongPersonMs'] / 2,
      maxAsks: 2,
      needsPerson: true,
      onHand: () => this.identityConfirmed(),
      onTimeout: () => {
        this.alert('orange', 'notConfirmed', '沒有人確認身分，訓練站已回到待機')
        this.endReason = 'notStarted:notConfirmed'
        this.enterStandby()
      },
    })
  }

  private identityConfirmed(): void {
    this.say('checkin.started')
    if (this.ctx?.client.needsOnboarding) this.enterOnboarding()
    else this.enterPrecheck()
  }

  private enterOnboarding(): void {
    this.go('onboarding')
    this.onboardStep = 0
    this.onboardVolumeIndex = 0
    this.onboardStuckAlerted = false
    this.onboardHear(true)
  }

  private static readonly VOLUMES = [0.45, 0.7, 1] as const

  private onboardHear(first: boolean): void {
    const volume = SessionDirector.VOLUMES[this.onboardVolumeIndex] ?? 1
    this.deps.speech.volume = volume
    this.ask({
      lines: first ? [{ key: 'onboard.hear.ask' }, { key: 'onboard.hear' }] : [{ key: 'onboard.hear' }],
      waitMs: this.promptWait(),
      maxAsks: 1,
      onHand: () => {
        // The volume at which the person first answered becomes their own default.
        if (this.ctx) this.deps.emit({ type: 'profilePatch', clientId: this.ctx.client.id, patch: { volume } })
        this.onboardNext()
      },
      onTimeout: () => {
        if (this.onboardVolumeIndex < SessionDirector.VOLUMES.length - 1) {
          this.onboardVolumeIndex += 1
          this.onboardHear(false)
        } else {
          this.onboardStuck()
          this.onboardHear(false)
        }
      },
    })
  }

  private onboardStuck(): void {
    if (this.onboardStuckAlerted) return
    this.onboardStuckAlerted = true
    this.alert('orange', 'onboardingStuck', '首次使用引導需要協助')
  }

  private onboardNext(): void {
    this.prompt = null
    this.onboardStuckAlerted = false
    this.seenSince = null
    this.stageAt = this.deps.now()
    if (this.onboardStep === 0) {
      this.onboardStep = 1
      this.say('onboard.see')
    } else if (this.onboardStep === 1) {
      this.onboardStep = 2
      this.say(this.onboardAlt ? 'onboard.try.alt' : 'onboard.try')
    } else {
      this.say('onboard.done')
      if (this.ctx) this.deps.emit({ type: 'profilePatch', clientId: this.ctx.client.id, patch: { needsOnboarding: false } })
      this.enterPrecheck()
    }
  }

  private frameOnboarding(frame: PoseFrame, usable: boolean): void {
    const t = frame.t
    if (this.onboardStep !== 0 && t - this.stageAt > 30_000) this.onboardStuck()
    if (this.onboardStep === 1) {
      if (!usable) {
        this.seenSince = null
        return
      }
      if (this.seenSince === null) this.seenSince = t
      if (t - this.seenSince >= 2000) this.onboardNext()
    } else if (this.onboardStep === 2 && usable) {
      const done = this.onboardAlt ? handOnBelly(frame) : (['left', 'right'] as const).some((s) => {
        const level = reachLevel(frame, s)
        return level !== null && REACH_ORDER.indexOf(level) >= REACH_ORDER.indexOf('forehead')
      })
      if (!done) {
        this.seenSince = null
        return
      }
      if (this.seenSince === null) this.seenSince = t
      if (t - this.seenSince >= 600) {
        this.deps.emit({ type: 'beep', kind: 'done' })
        this.onboardNext()
      }
    }
  }

  private promptWait(): number {
    return this.ctx?.client.promptWaitMs ?? this.deps.params['prompt.waitMs']
  }

  private enterPrecheck(): void {
    this.go('precheck')
    this.askWellbeing()
  }

  private askWellbeing(): void {
    this.question = {
      id: 'wellbeing',
      index: 1,
      total: 2,
      text: '今天身體還好嗎？',
      options: [{ label: '還好', how: '請舉手', active: true, via: 'hand' }],
    }
    this.ask({
      lines: [{ key: 'pre.wellbeing' }, { key: 'pre.wellbeing.how' }],
      waitMs: this.promptWait(),
      maxAsks: this.deps.params['prompt.maxAsks'],
      onHand: () => {
        this.precheck.wellbeing = 'ok'
        this.answer('wellbeing', 'ok', 'elder')
        this.askPain()
      },
      onTimeout: () => {
        this.precheck.wellbeing = 'noAnswer'
        this.answer('wellbeing', 'noAnswer', 'timeout')
        this.say('pre.unwell')
        this.say('prompt.callStaff')
        this.alert('orange', 'unwell', '訓練前沒有回答「身體還好嗎」，尚未開始訓練')
        this.block('我請工作人員過來', '請坐著等一下', 'notStarted:unwell')
      },
    })
  }

  private askPain(): void {
    this.question = {
      id: 'pain',
      index: 2,
      total: 2,
      text: '現在有哪裡會痛嗎？',
      options: [
        { label: '不會痛', how: '請舉手', active: true, via: 'hand' },
        { label: '會痛', how: this.deps.station.distance === 'table' ? '請按這裡' : '請按大按鈕，或按這裡', active: true, via: 'button' },
      ],
    }
    this.ask({
      lines: [{ key: 'pre.pain' }, { key: 'pre.pain.how' }, { key: 'pre.pain.button' }],
      waitMs: this.promptWait(),
      maxAsks: this.deps.params['prompt.maxAsks'],
      onHand: () => {
        this.precheck.pain = 'none'
        this.answer('pain', 'none', 'elder')
        this.enterPlan()
      },
      onPain: () => this.askPainLevel(),
      onTimeout: () => {
        this.precheck.pain = 'noAnswer'
        this.answer('pain', 'noAnswer', 'timeout')
        this.say('prompt.callStaff')
        this.alert('orange', 'noAnswer', '訓練前沒有回答「會不會痛」，尚未開始訓練')
        this.block('我請工作人員過來', '請坐著等一下', 'notStarted:noAnswer')
      },
    })
  }

  private askPainLevel(): void {
    this.question = {
      id: 'painLevel',
      index: 2,
      total: 2,
      text: '只有一點點痛嗎？',
      options: [{ label: '一點點痛', how: '請舉手', active: true, via: 'hand' }],
    }
    this.ask({
      lines: [{ key: 'pre.pain.mild' }, { key: 'pre.pain.mild.how' }],
      waitMs: this.promptWait(),
      maxAsks: this.deps.params['prompt.maxAsks'],
      onHand: () => this.painMild('elder'),
      // No answer is treated as the worse case.
      onTimeout: () => this.painSevere('timeout'),
    })
  }

  private painMild(by: 'elder' | 'staff'): void {
    this.precheck.pain = 'mild'
    this.shortened = true
    this.answer('pain', 'mild', by)
    this.say('pre.shorter')
    this.alert('orange', 'pain', '訓練前回報有點痛：今天做短版。請在 App 選擇疼痛部位，系統會避開')
    this.enterPlan()
  }

  private painSevere(by: 'elder' | 'staff' | 'timeout'): void {
    this.precheck.pain = 'severe'
    this.answer('pain', 'severe', by)
    this.say('pre.restToday')
    this.say('prompt.callStaff')
    this.alert('red', 'pain', '訓練前回報很痛：今天不訓練，請過去看看')
    this.block('今天先休息', '工作人員馬上過來', 'notStarted:pain')
  }

  private answer(question: string, value: string, by: 'elder' | 'staff' | 'timeout'): void {
    this.events.push({ type: 'answer', t: this.deps.now(), question, answer: value, by })
  }

  private onStaffPresent: (() => void) | null = null

  private block(title: string, detail: string, reason: EndReason): void {
    this.endReason = reason
    this.go('blocked')
    this.blocked = { title, detail }
  }

  private staffAnswer(value: Extract<StaffCommand, { type: 'answer' }>['value']): void {
    const q = this.question?.id ?? (this.stage === 'blocked' ? 'blocked' : null)
    if (this.stage === 'blocked' && value === 'yes') {
      // Staff checked on the person and they are fine to go on.
      this.blocked = null
      this.endReason = 'completed'
      if (this.precheck.wellbeing !== 'ok') {
        this.precheck.wellbeing = 'ok'
        this.answer('wellbeing', 'ok', 'staff')
      }
      this.go('precheck')
      if (this.precheck.pain === 'notAsked' || this.precheck.pain === 'noAnswer') this.askPain()
      else this.enterPlan()
      return
    }
    if (q === 'wellbeing' && value === 'yes') {
      this.precheck.wellbeing = 'ok'
      this.answer('wellbeing', 'ok', 'staff')
      this.askPain()
    } else if ((q === 'pain' || q === 'blocked') && value === 'none') {
      this.precheck.pain = 'none'
      this.answer('pain', 'none', 'staff')
      this.blocked = null
      this.enterPlan()
    } else if ((q === 'pain' || q === 'painLevel' || q === 'blocked') && value === 'mild') {
      this.blocked = null
      this.painMild('staff')
    } else if ((q === 'pain' || q === 'painLevel') && (value === 'severe' || value === 'pain')) {
      if (value === 'pain') this.askPainLevel()
      else this.painSevere('staff')
    } else if (q === 'fatigue' && (value === 'none' || value === 'some' || value === 'very')) {
      this.fatigueAnswered(value, 'staff')
    }
  }

  private enterPlan(): void {
    if (!this.ctx) return
    // Leave out what the person's pain or the therapist's permit rules out, then shorten if asked.
    const kept: PlanItem[] = []
    for (const item of this.items) {
      const def = requireExercise(item.exerciseId)
      if (def.regions.some((r) => this.avoid.has(r))) {
        this.records.push(this.emptyRecord(item, 'skipped:shortened'))
        continue
      }
      kept.push(item)
    }
    if (this.shortened && kept.length > 1) {
      const keep = Math.ceil(kept.length / 2)
      for (const item of kept.slice(keep)) this.records.push(this.emptyRecord(item, 'skipped:shortened'))
      kept.length = keep
    }
    this.items = kept
    this.exerciseIndex = 0
    this.go('plan')
    this.planAt = this.deps.now()
    if (this.shortened) this.say('plan.short')
    this.say('plan.count', { n: this.items.length })
    this.say('plan.minutes', { n: this.estimateMinutes() })
    if (this.ctx.client.lifeGoal) this.say('plan.goal', { x: this.ctx.client.lifeGoal })
  }

  private afterPlan(): void {
    if (this.stage !== 'plan') return
    const first = this.currentDef()
    this.enterPositioning(first?.view ?? 'front', () => this.enterFollow('warmup'))
  }

  private enterPositioning(view: CameraView, next: () => void): void {
    this.cameraView = view
    this.deps.emit({ type: 'cameraView', view })
    const required = this.currentDef()?.required ?? UPPER_BODY
    this.gate.setOptions(this.qualityOptions(required.length > 0 ? required : UPPER_BODY, view))
    this.gate.reset()
    this.neutralRecorder = new NeutralRecorder()
    this.neutralProgress = 0
    this.pos = { body: 'pending', light: 'pending', distance: 'pending' }
    this.posHint = null
    this.posPassSince = null
    this.posFailSince = null
    this.posAttempts = 0
    this.posRecording = false
    this.posNext = next
    this.posLightAlerted = false
    this.go('positioning')
  }

  private framePositioning(frame: PoseFrame, a: FrameAssessment, brightness: number | null): void {
    const t = frame.t
    const p = this.deps.params
    const dark = brightness !== null && brightness < p['quality.minBrightness']
    const distanceBad = a.reason === 'tooClose' || a.reason === 'tooFar'
    this.pos = {
      light: brightness === null ? 'pending' : dark ? 'fail' : 'ok',
      distance: a.reason === 'nobody' ? 'pending' : distanceBad ? 'fail' : 'ok',
      body: a.quality === 'good' ? 'ok' : distanceBad ? 'pending' : 'fail',
    }
    const allOk = a.quality === 'good' && !dark

    if (dark && !this.posLightAlerted && t - this.stageAt > 3000) {
      // Lighting is the room's problem, not the elder's: tell staff, and say so once.
      this.posLightAlerted = true
      this.say('pos.dark')
      this.say('pos.dark.staff')
      this.alert('orange', 'lighting', '光線不足，請協助開燈或調整鏡頭')
    }
    if (a.reason === 'severalPeople' && t - this.posLastSpokenAt > 8000) {
      this.posLastSpokenAt = t
      this.say('pos.others')
      this.alert('orange', 'othersInView', '畫面中有其他人，請協助淨空')
    }

    if (this.posRecording) {
      if (!allOk) {
        this.neutralRecorder.restart()
        this.neutralProgress = 0
        return
      }
      this.neutralProgress = this.neutralRecorder.add(frame, p['calibration.neutralMs'])
      if (this.neutralProgress >= 1) {
        const neutral = this.neutralRecorder.result(t)
        if (neutral) {
          this.neutral = neutral
          this.fall.reset()
          this.say('pos.ok')
          this.deps.emit({ type: 'alertCleared', code: 'lighting' })
          this.deps.emit({ type: 'alertCleared', code: 'othersInView' })
          const next = this.posNext
          this.posNext = null
          next?.()
        } else {
          this.neutralRecorder.restart()
        }
      }
      return
    }

    if (allOk) {
      this.posHint = null
      this.posFailSince = null
      if (this.posPassSince === null) this.posPassSince = t
      if (t - this.posPassSince >= 2000) {
        this.posRecording = true
        this.say('pos.neutral')
      }
      return
    }

    this.posPassSince = null
    this.posHint = a.hint
    if (this.posFailSince === null) this.posFailSince = t
    // One direction at a time, and not more often than every five seconds.
    const hintKey = a.hint ? HINT_PHRASE[a.hint] : a.reason === 'nobody' ? null : 'pos.frame'
    if (hintKey && t - this.posLastSpokenAt >= 5000 && this.deps.speech.state.idleSince !== null && t - this.stageAt > 1500) {
      this.posLastSpokenAt = t
      this.say(hintKey)
    }
    if (t - this.posFailSince >= 20_000) {
      this.posAttempts += 1
      this.posFailSince = t
      if (this.posAttempts >= p['calibration.maxAttempts']) this.toFollowAlong('positioning')
    }
  }

  private toFollowAlong(cause: 'positioning' | 'tracking'): void {
    if (!this.followAlong) {
      this.followAlong = true
      this.events.push({ type: 'followAlong', t: this.deps.now(), scope: 'session' })
      this.say('followAlong')
      this.alert('orange', 'positioning', cause === 'positioning' ? '站位調不好，已改為跟做模式（紀錄標為未驗證）' : '多次看不清楚，已改為跟做模式（紀錄標為未驗證）')
    }
    if (this.stage === 'positioning') {
      const next = this.posNext
      this.posNext = null
      next?.()
    }
  }

  private enterFollow(kind: 'warmup' | 'cooldown'): void {
    this.followKind = kind
    this.followSegments = kind === 'warmup' ? WARMUP : COOLDOWN
    this.followIndex = 0
    this.followSegmentAt = this.deps.now()
    this.go(kind)
    this.say(kind === 'warmup' ? 'warmup.start' : 'cooldown.start')
    if (kind === 'warmup') this.say('warmup.follow')
    const seg = this.followSegments[0]
    if (seg) this.sayText(seg.line)
  }

  private tickFollow(t: number): void {
    const seg = this.followSegments[this.followIndex]
    if (!seg) return
    if (t - this.followSegmentAt < seg.ms) return
    this.followIndex += 1
    this.followSegmentAt = t
    const next = this.followSegments[this.followIndex]
    if (next) {
      this.sayText(next.line)
      this.changed()
      return
    }
    if (this.followKind === 'warmup') this.enterExercise()
    else this.enterSummary()
  }

  /** Starts the exercise at `exerciseIndex`, or wraps up when there are none left. */
  private enterExercise(): void {
    const item = this.items[this.exerciseIndex]
    if (!item || !this.ctx) {
      this.enterFollow('cooldown')
      return
    }
    if (this.overTime()) {
      this.endReason = 'early:timeCap'
      for (const rest of this.items.slice(this.exerciseIndex)) this.records.push(this.emptyRecord(rest, 'notReached'))
      this.enterFollow('cooldown')
      return
    }
    const def = requireExercise(item.exerciseId)
    if (def.standingPermit && !this.ctx.plan.standingPermit) {
      this.records.push(this.emptyRecord(item, 'skipped:noPermit'))
      this.exerciseIndex += 1
      this.enterExercise()
      return
    }
    if (def.view !== this.cameraView) {
      this.go('turnChair')
      this.say('pos.turnChair')
      this.alert('orange', 'turnChair', def.view === 'side' ? '下一個動作要側面鏡位，請協助把椅子轉 90 度' : '請協助把椅子轉回正面')
      return
    }
    if (def.standingPermit) {
      // Standing always needs a person next to the elder; wait for staff to say they are there.
      this.go('blocked')
      this.blocked = { title: '請等工作人員', detail: '下一個動作需要有人在旁邊' }
      this.alert('orange', 'standingNeedsStaff', '下一個動作是坐到站，需要您在旁邊。到場後請按「我在旁邊」')
      this.onStaffPresent = () => this.beginDemo(item, def)
      return
    }
    this.beginDemo(item, def)
  }

  private chairTurned(): void {
    const def = this.currentDef()
    if (!def) return
    this.deps.emit({ type: 'alertCleared', code: 'turnChair' })
    this.enterPositioning(def.view, () => this.enterExercise())
  }

  private frameTurnChair(frame: PoseFrame): void {
    // The chair has turned when the shoulders, seen from the camera, have closed up (or opened out again).
    const def = this.currentDef()
    const t = torso(frame)
    if (!def || !t || t.torsoLength <= 1e-6) return
    const ratio = t.shoulderWidth / t.torsoLength
    const looksSide = ratio < 0.35
    const wantSide = def.view === 'side'
    if (looksSide !== wantSide) {
      this.seenSince = null
      return
    }
    if (this.seenSince === null) this.seenSince = frame.t
    if (frame.t - this.seenSince > 1500) {
      this.seenSince = null
      this.chairTurned()
    }
  }

  private beginDemo(item: PlanItem, def: ExerciseDef): void {
    if (!this.ctx) return
    this.gate.setOptions(this.qualityOptions(def.required.length > 0 ? def.required : UPPER_BODY, def.view))
    this.clarity.resetEpisodes()
    this.unclearSpoken = false
    const history = this.ctx.history[def.id]
    this.runner = new ExerciseRunner(this.deps.params, def, item, this.ctx.client, this.neutral, history, this.followAlong || def.input === 'hand')
    this.trial = this.followAlong
      ? null
      : new ExerciseRunner(this.deps.params, def, { ...item, reps: 1, sets: 1 }, this.ctx.client, this.neutral, undefined, false)
    this.live = { count: 0, goal: this.runner.goal, progress: 0, tone: 'neutral', cue: null, guide: null }
    this.idleCount = 0
    this.go('demo')
    this.phase = 'watch'
    this.demoPlay = 0
    this.demoPlaysWanted = 2
    this.demoPlayAt = -1
    this.say('ex.nextIs', { x: def.spokenName })
    this.sayText(def.speech.purpose[0])
    this.sayText(def.speech.purpose[1])
    this.say('ex.watch')
  }

  private demoPeriod(): number {
    const p = this.deps.params
    return p['tempo.upMs'] + p['tempo.holdMs'] + p['tempo.downMs'] + 1500
  }

  private tickDemo(t: number): void {
    if (this.phase === 'watch') {
      // The demonstration plays from when the introduction has been said.
      if (this.demoPlayAt < 0) {
        if (this.deps.speech.state.idleSince === null) return
        this.demoPlayAt = t
        this.demoPlay = 1
        return
      }
      if (t - this.demoPlayAt < this.demoPeriod()) return
      if (this.demoPlay < this.demoPlaysWanted) {
        this.demoPlay += 1
        this.demoPlayAt = t
        return
      }
      if (this.followAlong || !this.trial) {
        this.enterTraining()
        return
      }
      this.phase = 'try'
      this.stageAt = t
      this.say('ex.try')
    }
  }

  private frameDemo(frame: PoseFrame, usable: boolean): void {
    if (!this.trial) return
    const out = this.trial.update(frame, usable)
    this.live.progress = out.progress
    // Trying it out is guided like the real thing (how far, when to hold), but nothing is corrected yet.
    this.live.guide = this.phase === 'try' && out.guide ? { ...out.guide, fix: null } : null
    if (this.phase === 'watch') {
      // Already moving along with the demo: no need to make them wait.
      if (out.rep?.verified) this.enterTraining()
      return
    }
    // Trying it out: two reps, not counted, no corrections.
    if (out.rep?.verified) {
      this.deps.emit({ type: 'beep', kind: 'rep' })
      this.trial.startNextSet()
      this.trialReps += 1
      if (this.trialReps >= 2) this.enterTraining()
      return
    }
    if (out.idle) this.notFollowing()
  }

  private trialReps = 0

  private notFollowing(): void {
    this.idleCount += 1
    const def = this.currentDef()
    if (this.idleCount === 1) {
      // Show it once more, with fewer words.
      this.say('ex.replay')
      if (def) this.sayText(def.speech.steps[0])
      if (this.stage === 'demo') {
        this.phase = 'watch'
        this.demoPlaysWanted = 1
        this.demoPlay = 0
        this.demoPlayAt = -1
      }
      return
    }
    if (this.idleCount === 2) {
      // Someone who takes the rest and comes back still not moving would otherwise go round this
      // loop for ever: the second time on the same exercise, the coach leads straight away.
      if (this.stalledAt === this.exerciseIndex) {
        this.leadInstead()
        return
      }
      this.stalledAt = this.exerciseIndex
      this.alert('orange', 'notFollowing', '示範後一直沒有動作，請過去看一下')
      this.offerRest()
      return
    }
    // A replay, a call for staff and an offer to rest have not helped. The station must not sit
    // waiting in silence: the coach leads by rhythm from here, and nothing more is recorded as verified.
    this.leadInstead()
  }

  private leadInstead(): void {
    const item = this.items[this.exerciseIndex]
    const def = this.currentDef()
    if (!this.ctx || !item || !def || this.followAlong) return
    this.followAlong = true
    this.events.push({ type: 'followAlong', t: this.deps.now(), scope: 'session' })
    this.prompt = null
    this.say('followAlong')
    this.alert('orange', 'positioning', '示範後仍沒有偵測到動作，已改為跟做模式（紀錄標為未驗證）')
    const done = this.runner?.record ?? []
    this.runner = new ExerciseRunner(this.deps.params, def, { ...item, sets: Math.max(1, item.sets - done.length) }, this.ctx.client, this.neutral, undefined, true)
    this.carriedSets = done
    this.trial = null
    this.enterTraining()
  }

  private offerRest(): void {
    this.ask({
      lines: [{ key: 'rest.ask' }, { key: 'rest.ask.how' }],
      waitMs: this.promptWait(),
      maxAsks: 1,
      onHand: () => this.voluntaryRest('system'),
      onTimeout: () => undefined,
    })
  }

  private enterTraining(): void {
    const def = this.currentDef()
    if (!def || !this.runner) return
    this.trial = null
    this.trialReps = 0
    this.go('training')
    this.phase = 'ready'
    this.lights = 0
    this.lightsAt = -1
    this.live = { count: 0, goal: this.runner.goal, progress: 0, tone: 'neutral', cue: null, guide: null }
    if (this.runner.setIndex === 0) this.sayText(def.speech.start)
    this.say('ex.ready', {}, 'instruction', 200)
  }

  private tickTraining(t: number): void {
    if (this.phase !== 'ready') return
    // "Ready... go": three lights come on one by one, then the word. No numbers, no countdown.
    if (this.lightsAt < 0) {
      if (this.deps.speech.state.idleSince === null) return
      this.lightsAt = t
      this.lights = 1
      return
    }
    const step = Math.floor((t - this.lightsAt) / 600) + 1
    if (step <= 3) {
      this.lights = step
      return
    }
    this.lights = 3
    this.phase = 'go'
    this.say('ex.go')
  }

  private frameTraining(frame: PoseFrame, usable: boolean, a: FrameAssessment): void {
    const runner = this.runner
    if (!runner || this.phase !== 'go') return
    const t = frame.t

    if (this.fall.update(frame, this.neutral)) {
      this.openOverlay('fall', 'system')
      return
    }
    if (this.deps.station.gestureStop && usable && runner.def.id !== 'hand-to-opposite-shoulder') {
      if (this.crossArms.update(t, isCrossedArms(frame)).confirmed) {
        this.exit('stop', 'gesture')
        return
      }
    }

    if (!this.followAlong) {
      const c = this.clarity.update(t, a)
      const was = this.clarityStage
      this.clarityStage = c.stage
      this.clarityHint = c.hint
      if (c.stage === 'clear' && was !== 'clear' && was !== 'grace') {
        this.events.push({ type: 'clarity', t, reason: null, ms: 0 })
        this.unclearSpoken = false
      }
      if (c.stage === 'unclearSpoken' && !this.unclearSpoken) {
        // Past five seconds: one sentence, with one direction if there is one.
        this.unclearSpoken = true
        this.events.push({ type: 'clarity', t, reason: c.reason, ms: c.unclearMs })
        this.say('unclear')
        this.say(c.hint ? HINT_PHRASE[c.hint] : 'pos.frame')
      }
      if (c.stage === 'absent') {
        this.openOverlay('absent', 'system')
        return
      }
      if (c.followAlong) {
        // Third time in this exercise: stop judging and just lead (PRD 10.5).
        this.toFollowAlong('tracking')
        if (this.ctx) {
          const item = this.items[this.exerciseIndex]
          const done = runner.record
          if (item) {
            this.runner = new ExerciseRunner(this.deps.params, runner.def, { ...item, sets: Math.max(1, item.sets - done.length) }, this.ctx.client, this.neutral, undefined, true)
            this.carriedSets = done
          }
        }
        this.clarityStage = 'clear'
        return
      }
    }

    const out = runner.update(frame, usable && this.clarityStage !== 'unclear' && this.clarityStage !== 'unclearSpoken')
    this.live = { count: out.count, goal: out.goal, progress: out.progress, tone: out.tone, cue: out.cue, guide: out.guide }
    for (const e of out.events) this.events.push({ type: 'feedback', t, exerciseId: runner.def.id, event: e })
    if (out.rep?.verified) {
      this.countedAt = t
      this.deps.emit({ type: 'beep', kind: 'rep' })
    }
    if (out.say) this.utter(out.say)
    if (out.idle) this.notFollowing()
    if (out.setEnd) this.setFinished(out.setEnd)
  }

  private carriedSets: ExerciseRecord['sets'] = []

  private overTime(): boolean {
    if (!this.ctx) return false
    const t = this.deps.now()
    const active = this.activeMs + (this.activeSince !== null ? t - this.activeSince : 0)
    return active >= this.ctx.plan.maxMinutes * 60_000
  }

  private setFinished(decision: SetDecision): void {
    const runner = this.runner
    const item = this.items[this.exerciseIndex]
    if (!runner || !item) return
    this.deps.emit({ type: 'beep', kind: 'done' })
    const lastSet = runner.setIndex >= item.sets
    let outcome: ExerciseOutcome | null = null
    if (decision.action === 'nextExercise') {
      outcome = decision.events.some((e) => e.type === 'escalate' && e.cue === 'belowTarget') ? 'skipped:outOfReach' : 'skipped:persistentIssue'
    } else if (lastSet || this.overTime()) {
      outcome = this.followAlong ? 'followAlong' : 'done'
    }

    if (outcome) {
      this.closeExercise(outcome)
      const next = this.items[this.exerciseIndex]
      const nextName = next ? requireExercise(next.exerciseId).spokenName : null
      this.enterRest(decision, nextName, () => this.enterExercise())
      return
    }
    if (decision.action === 'downgrade') runner.downgrade()
    this.enterRest(decision, runner.def.spokenName, () => {
      runner.startNextSet()
      if (decision.action === 'replayDemo') {
        // Next rung of the ladder: show the movement again before the next set.
        this.go('demo')
        this.phase = 'watch'
        this.demoPlaysWanted = 1
        this.demoPlay = 0
        this.demoPlayAt = -1
        this.say('ex.replay')
      } else {
        this.enterTraining()
      }
    })
  }

  private closeExercise(outcome: ExerciseOutcome): void {
    const runner = this.runner
    const item = this.items[this.exerciseIndex]
    if (!runner || !item) return
    this.records.push({
      exerciseId: item.exerciseId,
      definitionVersion: runner.def.version,
      outcome,
      sets: [...this.carriedSets, ...runner.record],
      downgraded: runner.downgraded,
      target: runner.currentTargets,
    })
    this.carriedSets = []
    this.runner = null
    this.exerciseIndex += 1
    this.clarityStage = 'clear'
    this.clarityHint = null
  }

  private enterRest(decision: SetDecision | null, nextName: string | null, then: () => void): void {
    const p = this.deps.params
    this.afterRest = then
    this.go('rest')
    const praise = decision?.say && decision.say.kind === 'praise' ? renderPhrase(decision.say.key, this.settings(), { n: decision.say.n }) : null
    this.restView = { praise, next: nextName, canResume: false }
    // The therapist's own rest time for this exercise wins over the organisation's default.
    const own = this.items[this.exerciseIndex]?.restSeconds
    this.restUntil = this.deps.now() + (own ? own * 1000 : p['rest.betweenSetsMs']) + (decision?.restExtraMs ?? 0)
    this.restAsked = false
    if (decision?.say) this.utter({ ...decision.say, kind: 'info' })
    if (decision?.tired) {
      this.say('rest.tired')
      this.say('rest.suggest')
    } else {
      this.say('rest.start')
    }
  }

  private tickRest(t: number): void {
    if (!this.restView) return
    // After a short breather the person can carry on whenever they like; nothing counts down.
    if (!this.restView.canResume && t - this.stageAt > 6000) {
      this.restView = { ...this.restView, canResume: true }
      this.prompt = {
        lines: [{ key: 'rest.ready' }],
        waitMs: 60_000,
        maxAsks: 2,
        asks: 1,
        deadline: null,
        askedAt: t,
        onHand: () => this.resumeFromRest(),
        onTimeout: () => this.alert('orange', 'restNoResponse', '休息後沒有回應，請過去看一下'),
      }
    }
    if (!this.restAsked && t >= this.restUntil) {
      this.restAsked = true
      this.say('rest.ready')
    }
  }

  private resumeFromRest(): void {
    const then = this.afterRest
    this.afterRest = null
    this.restView = null
    this.deps.emit({ type: 'alertCleared', code: 'restNoResponse' })
    then?.()
  }

  private voluntaryRest(via: 'button' | 'voice' | 'gesture' | 'staff' | 'system'): void {
    const t = this.deps.now()
    this.events.push({ type: 'exit', t, kind: 'rest', via })
    this.voluntaryRests += 1
    const runner = this.runner
    this.say('stop.restAck', {}, 'safety')
    if (this.stage !== 'training' || !runner) {
      // Resting during a demo or a follow-along part: just pause here.
      const back = this.stage
      this.enterRest(null, this.currentDef()?.spokenName ?? null, () => {
        if (back === 'demo') this.beginAgain()
        else this.enterExercise()
      })
      this.maybeAskToContinue()
      return
    }
    const decision = runner.cutSet(t)
    const item = this.items[this.exerciseIndex]
    const last = item ? runner.setIndex >= item.sets : true
    if (last) {
      this.closeExercise(this.followAlong ? 'followAlong' : 'done')
      const next = this.items[this.exerciseIndex]
      this.enterRest({ ...decision, say: null }, next ? requireExercise(next.exerciseId).spokenName : null, () => this.enterExercise())
    } else {
      this.enterRest({ ...decision, say: null }, runner.def.spokenName, () => {
        runner.startNextSet()
        this.enterTraining()
      })
    }
    this.maybeAskToContinue()
  }

  private beginAgain(): void {
    const item = this.items[this.exerciseIndex]
    if (item) this.beginDemo(item, requireExercise(item.exerciseId))
    else this.enterFollow('cooldown')
  }

  /** The third time someone asks to rest, check whether they want to go on at all. */
  private maybeAskToContinue(): void {
    if (this.voluntaryRests < 3) return
    this.restView = this.restView ? { ...this.restView, canResume: true } : null
    this.restAsked = true
    this.ask({
      lines: [{ key: 'rest.continue' }],
      waitMs: this.promptWait() * 2,
      maxAsks: 1,
      onHand: () => this.resumeFromRest(),
      onTimeout: () => this.endToday('early:tired'),
    })
  }

  // ---------------------------------------------------------------- exits and overlays

  private exit(kind: 'stop' | 'rest' | 'pain' | 'help', via: 'button' | 'voice' | 'gesture'): void {
    if (this.stage === 'standby') return
    // A pain button during the pain question is an answer, not an emergency.
    if (kind !== 'rest' && this.prompt?.onPain && (kind === 'pain' || kind === 'stop')) {
      const p = this.prompt
      this.prompt = null
      this.events.push({ type: 'exit', t: this.deps.now(), kind: 'pain', via })
      p.onPain?.()
      this.changed()
      return
    }
    if (kind === 'rest') {
      const exercising = this.stage === 'training' || this.stage === 'demo' || this.stage === 'warmup' || this.stage === 'cooldown'
      if (exercising && !this.overlay) this.voluntaryRest(via)
      this.changed()
      return
    }
    this.events.push({ type: 'exit', t: this.deps.now(), kind, via })
    this.openOverlay(kind === 'pain' ? 'pain' : 'help', via, kind === 'stop')
    this.changed()
  }

  private openOverlay(kind: OverlayKind, via: 'button' | 'voice' | 'gesture' | 'system', askPain = false): void {
    if (this.overlay && (this.overlay.kind === kind || this.overlay.kind === 'fall')) return
    const t = this.deps.now()
    const exercising = this.stage === 'training' || this.stage === 'demo'
    this.prompt = null
    this.overlay = { kind, acknowledgedBy: null, asking: false, exerciseSkipped: false }
    this.handProgress = 0
    this.hand.reset()
    this.deps.speech.clear()

    if (kind === 'fall') {
      this.events.push({ type: 'safety', t, kind: 'fallSuspected' })
      this.deps.emit({ type: 'alarm', on: true })
      this.alert('red', 'fallSuspected', '疑似倒地，請立刻過去（輔助警示，可能誤判）')
      return
    }
    if (kind === 'absent') {
      this.events.push({ type: 'safety', t, kind: 'absent' })
      this.alert('red', 'absent', '長者離開畫面超過 20 秒，訓練已暫停')
      return
    }

    this.deps.emit({ type: 'alarm', on: true })
    this.say('stop.now', {}, 'safety')
    this.say('stop.staffComing', {}, 'safety')
    if (kind === 'pain') {
      this.alert('red', 'pain', exercising ? `做「${this.currentDef()?.spokenName ?? ''}」時說會痛，訓練已暫停` : '長者說會痛，已暫停')
      this.painStop(exercising)
      return
    }
    this.alert('red', via === 'button' && askPain ? 'stopButton' : 'help', '長者按了求助，訓練已暫停')
    if (askPain) {
      // One button cannot say why it was pressed, so ask the one thing that changes what happens next.
      this.overlay = { ...this.overlay, asking: true }
      this.ask({
        lines: [{ key: 'stop.painAsk' }, { key: 'stop.painAsk.how' }],
        waitMs: this.promptWait(),
        maxAsks: 1,
        onHand: () => {
          if (!this.overlay) return
          this.overlay = { ...this.overlay, kind: 'pain' }
          this.alert('red', 'pain', '長者表示會痛')
          this.painStop(exercising)
        },
        onTimeout: () => {
          if (this.overlay) this.overlay = { ...this.overlay, asking: false }
        },
      })
    }
  }

  /** The exercise that hurt is over for today and the therapist is told. Then ask whether another one is all right. */
  private painStop(exercising: boolean): void {
    if (!this.overlay) return
    const def = this.currentDef()
    if (exercising && def) {
      this.painSkipped.add(def.id)
      this.overlay = { ...this.overlay, exerciseSkipped: true }
    }
    this.overlay = { ...this.overlay, asking: true }
    this.ask({
      lines: [{ key: 'stop.canContinue' }, { key: 'stop.continue' }],
      waitMs: 12_000,
      maxAsks: 1,
      onHand: () => this.resumeFromOverlay(true),
      // No raised hand: stay put and wait for staff. The elder is not asked to decide again.
      onTimeout: () => {
        if (this.overlay) this.overlay = { ...this.overlay, asking: false }
      },
    })
  }

  private frameOverlay(frame: PoseFrame, usable: boolean, a: FrameAssessment): void {
    if (!this.overlay) return
    if (this.overlay.kind === 'absent') {
      // Back in the seat and clearly visible for a moment: welcome them and re-check the position.
      if (!usable) {
        this.seenSince = null
        return
      }
      if (this.seenSince === null) this.seenSince = frame.t
      if (frame.t - this.seenSince > 1000) {
        this.seenSince = null
        this.events.push({ type: 'safety', t: frame.t, kind: 'returned' })
        this.overlay = null
        this.deps.emit({ type: 'alertCleared', code: 'absent' })
        this.clarity.reset()
        this.clarityStage = 'clear'
        this.say('welcomeBack')
        const back = this.stage
        const def = this.currentDef()
        this.enterPositioning(def?.view ?? this.cameraView, () => {
          if (back === 'training' && this.runner) this.enterTraining()
          else this.enterExercise()
        })
      }
      return
    }
    if (this.prompt?.onHand) {
      const block = this.handUnreadable(frame, a)
      this.handBlock = block ? { ...block, since: this.handBlock?.since ?? frame.t } : null
      const r = this.hand.update(frame, block === null)
      this.handProgress = r.progress
      if (r.confirmed) {
        const p = this.prompt
        this.prompt = null
        this.handProgress = 0
        p.onHand?.()
      }
    } else {
      this.handBlock = null
    }
    this.tickPrompt(frame.t)
  }

  private resumeFromOverlay(switchExercise: boolean): void {
    const o = this.overlay
    if (!o) return
    this.overlay = null
    this.prompt = null
    this.deps.emit({ type: 'alarm', on: false })
    for (const code of ['pain', 'help', 'stopButton', 'fallSuspected', 'absent'] as const) this.deps.emit({ type: 'alertCleared', code })
    const exercising = this.stage === 'training' || this.stage === 'demo'
    if (!exercising) {
      if (this.stage === 'rest' || this.stage === 'warmup' || this.stage === 'cooldown') return
      // Stopped during a question or a check: pick the flow up from its start.
      if (this.stage === 'precheck') this.askWellbeing()
      return
    }
    if (switchExercise || o.exerciseSkipped) {
      if (this.runner) {
        this.runner.cutSet(this.deps.now())
        this.closeExercise(o.kind === 'pain' || o.exerciseSkipped ? 'skipped:pain' : 'done')
      } else {
        const item = this.items[this.exerciseIndex]
        if (item) this.records.push(this.emptyRecord(item, 'skipped:pain'))
        this.exerciseIndex += 1
      }
      this.say('adapt.skip')
      this.enterExercise()
      return
    }
    if (this.stage === 'training') this.enterTraining()
  }

  private skipStep(): void {
    switch (this.stage) {
      case 'onboarding':
        this.onboardNext()
        break
      case 'positioning':
        this.toFollowAlong('positioning')
        break
      case 'warmup':
        this.enterExercise()
        break
      case 'cooldown':
        this.enterSummary()
        break
      case 'plan':
        this.afterPlan()
        break
      case 'rest':
        this.resumeFromRest()
        break
      case 'turnChair':
        this.chairTurned()
        break
      default:
        break
    }
  }

  private endToday(reason: EndReason): void {
    if (this.stage === 'standby') return
    this.overlay = null
    this.prompt = null
    this.deps.emit({ type: 'alarm', on: false })
    this.endReason = reason
    const started = this.records.length > 0 || this.runner !== null
    if (this.runner) {
      this.runner.cutSet(this.deps.now())
      this.closeExercise(reason === 'stopped:pain' ? 'skipped:pain' : this.followAlong ? 'followAlong' : 'done')
    }
    for (const rest of this.items.slice(this.exerciseIndex)) this.records.push(this.emptyRecord(rest, 'notReached'))
    this.exerciseIndex = this.items.length
    if (!started || reason === 'stopped:fallSuspected') {
      this.finish()
      return
    }
    this.say('stop.endAck', {}, 'safety')
    this.enterSummary()
  }

  // ---------------------------------------------------------------- wrap-up

  private enterSummary(): void {
    if (!this.ctx) return
    this.go('summary')
    const done = this.records.filter((r) => r.outcome === 'done' || r.outcome === 'followAlong')
    const reps = this.records.reduce((sum, r) => sum + r.sets.reduce((s, set) => s + set.reps.filter((x) => x.verified).length + set.ledReps, 0), 0)
    const early = this.endReason !== 'completed'
    const progress = early ? null : this.pickProgress()
    this.summaryView = {
      exercises: done.length,
      reps,
      minutes: Math.max(1, Math.round(this.activeMs / 60_000)),
      progress: progress ? renderPhrase(progress, this.settings()) : null,
      lifeGoal: this.ctx.client.lifeGoal,
      early,
    }
    this.summaryIdleAt = null
    if (early) {
      this.say('result.count', { n: done.length })
      this.say('praise.effort')
      return
    }
    this.say('result.done')
    this.say('result.count', { n: done.length })
    this.say('result.reps', { n: reps })
    // Only claim progress the records can back up; otherwise just say what was done.
    if (progress) this.say(progress)
    if (this.ctx.client.lifeGoal) this.say('result.goal', { x: this.ctx.client.lifeGoal })
  }

  private pickProgress(): PhraseKey | null {
    if (!this.ctx) return null
    for (const r of this.records) {
      if (r.outcome !== 'done') continue
      const h = this.ctx.history[r.exerciseId]
      const def = requireExercise(r.exerciseId)
      if (!h || !def.judged) continue
      const peaks = r.sets.flatMap((s) => s.reps.filter((x) => x.verified).map((x) => Math.min(...Object.values(x.peak).filter((v): v is number => typeof v === 'number'))))
      if (peaks.length < 4) continue
      const sorted = [...peaks].sort((a, b) => a - b)
      const median = sorted[Math.floor(sorted.length / 2)] ?? 0
      const armMetric = def.metric === 'armElevation' || def.metric === 'reachHeight'
      if (armMetric && h.lastWeekPeak !== null && median >= h.lastWeekPeak * 1.05) return 'result.progress.higher'
      if (h.lastWeekReps !== null && peaks.length > h.lastWeekReps) return 'result.progress.more'
    }
    return null
  }

  private tickSummary(t: number): void {
    const idle = this.deps.speech.state.idleSince
    if (idle === null) {
      this.summaryIdleAt = null
      return
    }
    if (this.summaryIdleAt === null) this.summaryIdleAt = t
    if (t - this.summaryIdleAt >= 3000) this.enterPostcheck()
  }

  private enterPostcheck(): void {
    this.go('postcheck')
    this.askFatigue(0)
  }

  private askFatigue(step: 0 | 1 | 2): void {
    const steps = [
      { key: 'post.tired.none', value: 'none', label: '不累' },
      { key: 'post.tired.some', value: 'some', label: '有點累' },
      { key: 'post.tired.very', value: 'very', label: '很累' },
    ] as const
    const cur = steps[step]
    // One yes-or-no at a time, each answered with the same raised hand.
    this.question = {
      id: 'fatigue',
      index: step + 1,
      total: 3,
      text: '今天累不累？',
      options: steps.map((s, i) => ({ label: s.label, how: i === step ? '請舉手' : '', active: i === step, via: 'hand' as const })),
    }
    this.ask({
      lines: [{ key: cur.key }],
      waitMs: this.promptWait(),
      maxAsks: 1,
      onHand: () => this.fatigueAnswered(cur.value, 'elder'),
      onTimeout: () => {
        if (step < 2) this.askFatigue((step + 1) as 1 | 2)
        else this.fatigueAnswered('noAnswer', 'timeout')
      },
    })
  }

  private fatigueAnswered(value: SessionRecord['fatigue'], by: 'elder' | 'staff' | 'timeout'): void {
    if (this.stage !== 'postcheck') return
    this.prompt = null
    this.fatigue = value
    this.answer('fatigue', value, by)
    if (value !== 'noAnswer') this.say('post.thanks')
    this.say('post.bye')
    this.finish()
  }

  private finish(): void {
    const ctx = this.ctx
    if (ctx && this.startedWall) {
      const t = this.deps.now()
      if (this.activeSince !== null) {
        this.activeMs += t - this.activeSince
        this.activeSince = null
      }
      const record: SessionRecord = {
        id: this.deps.newId(),
        clientId: ctx.client.id,
        planId: ctx.plan.id,
        planVersion: ctx.plan.version,
        startedAt: this.startedWall.toISOString(),
        endedAt: this.deps.wallClock().toISOString(),
        endReason: this.endReason,
        precheck: this.precheck,
        fatigue: this.fatigue,
        shortened: this.shortened,
        exercises: this.records,
        events: this.events,
        activeMinutes: Math.round((this.activeMs / 60_000) * 10) / 10,
        demo: this.deps.station.demoData,
      }
      this.deps.emit({ type: 'record', record })
    }
    this.enterStandby()
  }

  private emptyRecord(item: PlanItem, outcome: ExerciseOutcome): ExerciseRecord {
    const def = requireExercise(item.exerciseId)
    return { exerciseId: item.exerciseId, definitionVersion: def.version, outcome, sets: [], downgraded: false, target: item.target }
  }
}

const HINT_PHRASE: Record<PositionHint, PhraseKey> = {
  moveBack: 'pos.moveBack',
  moveCloser: 'pos.moveCloser',
  moveLeft: 'pos.moveLeft',
  moveRight: 'pos.moveRight',
  faceCamera: 'pos.faceCamera',
  askOthersToLeave: 'pos.others',
}

/** "Hand on the belly": the easier first movement for someone who cannot reach their head. */
function handOnBelly(frame: PoseFrame): boolean {
  const t = torso(frame)
  if (!t) return false
  const belly = { x: t.hipMid.x + (t.shoulderMid.x - t.hipMid.x) * 0.35, y: t.hipMid.y + (t.shoulderMid.y - t.hipMid.y) * 0.35 }
  return [LM.leftWrist, LM.rightWrist].some((i) => {
    const w = pt(frame, i)
    return w !== null && Math.hypot(w.x - belly.x, w.y - belly.y) < 0.45 * t.shoulderWidth
  })
}
