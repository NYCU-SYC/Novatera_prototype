import type { ExerciseId } from '@/core/exercises'
import type { CueId, FrameTone } from '@/core/feedback'
import type { LiveGuide } from '@/core/liveGuide'
import type { Framing } from '@/core/pose/upperBody'

/**
 * The home version: one person, at home, exercising on their own.
 *
 * There is no therapist and no staff member in this flow. So nothing here is
 * a prescription: the sets below are fixed, gentle, seated routines that the
 * person chooses for themselves, the targets are the exercise library's
 * defaults or lower, and nothing ever raises them.
 */
export interface HomePlanItem {
  exerciseId: ExerciseId
  /** Repetitions per set (per side where the sides take turns). */
  reps: number
  sets: number
  restSeconds: number
}

export interface HomePlan {
  id: string
  name: string
  /** One line saying what the routine is for, in everyday words. */
  blurb: string
  /** Which part of the body it moves, for the picture on its card. */
  area: 'arms' | 'trunk' | 'legs' | 'all'
  /** Rounded, for the card. */
  minutes: number
  items: HomePlanItem[]
}

export type HomeStage = 'setup' | 'intro' | 'ready' | 'training' | 'rest' | 'done' | 'stopped'
export type PauseReason = 'user' | 'absent' | 'hidden' | 'idle'
export type CheckState = 'pending' | 'ok' | 'fail'
export type EndReason = 'completed' | 'discomfort' | 'endedEarly' | 'absent'

/** A line from the AI coach. `vlm` was written by the vision model and passed the wording check; `rule` is the exercise's fixed sentence. */
export interface CoachLine {
  kind: 'setup' | 'reminder' | 'review'
  source: 'vlm' | 'rule'
  issue: string
  text: string
}

/** How one repetition of the current set went: reached the target, counted but short of it, or led without judging. */
export type RepMark = 'reached' | 'short' | 'led'

export interface HomeExerciseView {
  id: ExerciseId
  name: string
  purpose: string
  start: string
  steps: readonly [string, string, string]
  set: number
  sets: number
  count: number
  goal: number
  /** One mark per repetition done in this set, in order. */
  marks: readonly RepMark[]
  /** How far along the current repetition is, 0..1. */
  progress: number
  tone: FrameTone
  cue: CueId | null
  cueText: string | null
  guide: LiveGuide | null
  /** Show the demonstration figure again beside the picture. */
  showDemo: boolean
  /** While being led by the clock: how long one repetition takes. Null when the movement is being read from the picture. */
  ledPeriodMs: number | null
}

export interface HomeView {
  stage: HomeStage
  demo: boolean
  simulated: boolean
  planName: string
  exerciseIndex: number
  exerciseCount: number
  exercise: HomeExerciseView | null
  framing: Framing | null
  setup: {
    person: CheckState
    framing: CheckState
    light: CheckState
    /** How long the good position has been held, 0..1. */
    hold: number
    hint: string | null
    /** It has taken long enough that carrying on without judging is offered. */
    stuck: boolean
    /** This exercise needs the trunk down to the hips in the picture. */
    needsFull: boolean
  } | null
  intro: { remainingMs: number; totalMs: number } | null
  ready: { lights: number } | null
  rest: { remainingMs: number; totalMs: number; next: string | null; betweenExercises: boolean; line: string; canSkip: boolean } | null
  paused: { reason: PauseReason; line: string } | null
  /** The picture cannot be read just now; counting waits. */
  unclear: { hint: string | null } | null
  /** Recognition was given up for this session: the coach leads and nothing is judged or counted as done properly. */
  followAlong: boolean
  /** There is no camera in this session at all: it is led by the clock from start to finish. */
  noPicture: boolean
  /** Goes up by one each time counting starts or starts again, so that a figure moving in time can start with it. */
  starts: number
  coach: (CoachLine & { until: number }) | null
  /** Repetitions done and still to do across the whole routine, and a rough time left. */
  progress: { done: number; total: number; remainingMs: number }
  elapsedMs: number
  result: HomeResult | null
}

export interface HomeExerciseResult {
  id: ExerciseId
  name: string
  setsDone: number
  sets: number
  /** Repetitions the rules counted. */
  reps: number
  goal: number
  /** Of those: reached the target, done without a posture slip, not rushed. */
  reached: number
  steady: number
  paced: number
  /** Repetitions led without judging (follow-along). */
  led: number
  /** The posture point that came up most, if any. */
  topCue: CueId | null
  skipped: boolean
}

export interface HomeResult {
  id: string
  planId: string
  planName: string
  /** Wall-clock times, ms since the epoch. */
  startedAt: number
  endedAt: number
  durationMs: number
  demo: boolean
  /** True when the picture was the labelled stand-in figure, not a camera. Such results are never kept. */
  simulated: boolean
  framing: Framing | null
  endReason: EndReason
  followAlong: boolean
  /** No camera was used: every repetition was led by the clock and none was judged. */
  noPicture?: boolean
  exercises: HomeExerciseResult[]
  totals: { reps: number; goal: number; reached: number; steady: number; paced: number; led: number }
  coach: (CoachLine & { atMs: number })[]
  summary: { headline: string; tip: string | null; source: 'template' | 'model' }
  feeling?: 'easy' | 'ok' | 'tired'
}
