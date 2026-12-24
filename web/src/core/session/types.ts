import type { CompLevel, CompensationId } from '../compensation'
import type { ExerciseId } from '../exercises'
import type { FeedbackEvent, FrequencyMode } from '../feedback'
import type { RaiseLevel } from '../gestures'
import type { Side } from '../pose/types'
import type { RepGrade } from '../repCounter'
import type { SentenceLength } from '../speech/phrases'

/** What the station needs to know about the person in front of it. Nothing clinical beyond what the session uses. */
export interface ClientProfile {
  id: string
  /** How the person asked to be addressed. */
  addressAs: string
  photoUrl: string | null
  language: 'zh' | 'nan'
  speechRate: 'slow' | 'normal'
  /** 0..1 */
  volume: number
  captionSize: 'large' | 'xlarge'
  highContrast: boolean
  mirror: boolean
  affectedSide: Side | 'none'
  raiseLevel: RaiseLevel
  sentenceLength: SentenceLength
  /** Longer for people who need more time to respond. */
  promptWaitMs: number
  cueFrequency: FrequencyMode
  lifeGoal: string | null
  /** True until the first-use walkthrough has been completed. */
  needsOnboarding: boolean
  sessionsCompleted: number
}

export interface PlanItem {
  exerciseId: ExerciseId
  reps: number
  sets: number
  side: Side | 'both'
  /** Personal target per side, in the exercise's unit. */
  target: Partial<Record<Side, number>>
  /** The therapist's safe range upper bound per side, if set. */
  safeMax?: Partial<Record<Side, number>>
  /** Rest between sets for this exercise, when the therapist set one; otherwise the organisation's default. */
  restSeconds?: number
  /** What the therapist prescribed, when the rep count was moved inside their allowed range. */
  baseReps?: number
  adjustedBy?: number
  adjustedWhy?: string | null
}

export interface SessionPlan {
  id: string
  version: number
  items: PlanItem[]
  /** The therapist has cleared this person for standing exercises. */
  standingPermit: boolean
  maxMinutes: number
  estimatedMinutes: number
}

/** What earlier sessions say, for the personal-best check and the one progress line at the end. */
export interface ExerciseHistory {
  sessions: number
  /** Best verified peak (weaker side for bilateral) in the last four weeks. */
  best4w: number | null
  /** Median verified peak last week. */
  lastWeekPeak: number | null
  lastWeekSteadiness: number | null
  lastWeekReps: number | null
}

export type SessionHistory = Partial<Record<ExerciseId, ExerciseHistory>>

export interface RepRecord {
  t: number
  side: Side | 'both'
  peak: Partial<Record<Side, number>>
  progress: number
  grade: RepGrade
  durationMs: number
  tooFast: boolean
  overSafeMax: boolean
  verified: boolean
  compensations: { id: CompensationId; value: number; level: CompLevel; shadow: boolean }[]
}

export interface SetRecord {
  reps: RepRecord[]
  /** Reps led by the coach in follow-along mode. They are not measured. */
  ledReps: number
  tired: boolean
  abilityLimited: boolean
}

export type ExerciseOutcome =
  | 'done'
  | 'followAlong'
  | 'skipped:pain'
  | 'skipped:outOfReach'
  | 'skipped:persistentIssue'
  | 'skipped:noPermit'
  | 'skipped:shortened'
  | 'notReached'

export interface ExerciseRecord {
  exerciseId: ExerciseId
  definitionVersion: number
  outcome: ExerciseOutcome
  sets: SetRecord[]
  downgraded: boolean
  /** The target in force at the end, after any downgrade. */
  target: Partial<Record<Side, number>>
}

export type EndReason =
  | 'completed'
  | 'early:elder'
  | 'early:staff'
  | 'early:timeCap'
  | 'early:tired'
  | 'notStarted:unwell'
  | 'notStarted:pain'
  | 'notStarted:noAnswer'
  | 'notStarted:notConfirmed'
  | 'stopped:pain'
  | 'stopped:fallSuspected'

export type SessionEvent =
  | { type: 'stage'; t: number; stage: string }
  | { type: 'feedback'; t: number; exerciseId: ExerciseId; event: FeedbackEvent }
  | { type: 'clarity'; t: number; reason: string | null; ms: number }
  | { type: 'followAlong'; t: number; scope: 'session' | 'exercise' }
  | { type: 'exit'; t: number; kind: 'rest' | 'pain' | 'help' | 'stop'; via: 'button' | 'voice' | 'gesture' | 'staff' | 'system' }
  | { type: 'staff'; t: number; action: string }
  | { type: 'safety'; t: number; kind: 'fallSuspected' | 'absent' | 'returned' }
  | { type: 'answer'; t: number; question: string; answer: string; by: 'elder' | 'staff' | 'timeout' }
  /**
   * A posture reminder said during an exercise that did not come from the fixed feedback rules: a sentence
   * written by the local vision model (`vlm`), or the exercise's fixed sentence used when the model's own
   * wording was refused (`rule`). Kept word for word so a therapist can read what was said.
   */
  | { type: 'coach'; t: number; exerciseId: ExerciseId; source: 'vlm' | 'rule'; issue: string; text: string }

export interface SessionRecord {
  /** Client-generated id, so a record saved offline keeps its identity when it syncs. */
  id: string
  clientId: string
  planId: string
  planVersion: number
  startedAt: string
  endedAt: string
  endReason: EndReason
  precheck: {
    wellbeing: 'ok' | 'notOk' | 'noAnswer' | 'notAsked'
    pain: 'none' | 'mild' | 'severe' | 'noAnswer' | 'notAsked'
  }
  fatigue: 'none' | 'some' | 'very' | 'noAnswer' | 'notAsked'
  shortened: boolean
  exercises: ExerciseRecord[]
  events: SessionEvent[]
  /** Minutes of exercise, excluding check-in and questions. */
  activeMinutes: number
  /** True when the session ran on demonstration data; such records never mix with real ones. */
  demo: boolean
}

/** Alerts raised to staff. Orange asks someone to come and look; red needs someone now. */
export type AlertLevel = 'orange' | 'red'

export type AlertCode =
  | 'pain'
  | 'help'
  | 'stopButton'
  | 'fallSuspected'
  | 'absent'
  | 'notConfirmed'
  | 'unwell'
  | 'noAnswer'
  | 'notFollowing'
  | 'positioning'
  | 'lighting'
  | 'othersInView'
  | 'turnChair'
  | 'restNoResponse'
  | 'onboardingStuck'
  | 'standingNeedsStaff'
  | 'cameraFailed'
  | 'stationHidden'
