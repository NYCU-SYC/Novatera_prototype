/**
 * REPLAY HARNESS. Development and automated tests only.
 *
 * Feeds the station a geometric stick figure instead of a camera, so every
 * screen and the whole session flow can be exercised without a person, a
 * camera or the pose model. It proves the flow and the rules; it proves
 * nothing about recognition of real people.
 *
 * It is reached from two places only: the /dev routes, which are left out of
 * production builds, and the home version's demonstration when the presenter
 * chooses "stand-in figure" because no camera can be used. Both show a banner
 * the whole time it is on, and nothing done by the figure is ever kept as a
 * person's record.
 */
import type { PoseFrame } from '@/core/pose/types'
import type { StationView } from '@/core/session/director'
import { cycleValue, synthFrame, type SynthPose } from '@/core/testing/synth'
import type { LatencyStats, PoseSource, SourceStatus } from './source'

export type Actor = (t: number) => SynthPose | null

export class ReplayPoseSource implements PoseSource {
  readonly kind = 'replay' as const
  status: SourceStatus = 'idle'
  detail: string | null = null
  readonly video = null
  readonly stats: LatencyStats = { fps: 30, inferenceMs: 0, captureToPoseMs: 0 }
  /** The most recent frame, for drawing the stick figure where the camera picture would be. */
  last: PoseFrame | null = null
  brightness = 140
  private timer: ReturnType<typeof setInterval> | null = null
  private frameCbs = new Set<(f: PoseFrame, b: number | null) => void>()
  private statusCbs = new Set<(s: SourceStatus) => void>()

  constructor(private actor: Actor) {}

  setActor(actor: Actor): void {
    this.actor = actor
  }

  onFrame(cb: (f: PoseFrame, b: number | null) => void): () => void {
    this.frameCbs.add(cb)
    return () => this.frameCbs.delete(cb)
  }

  onStatus(cb: (s: SourceStatus) => void): () => void {
    this.statusCbs.add(cb)
    return () => this.statusCbs.delete(cb)
  }

  async start(): Promise<void> {
    this.status = 'running'
    for (const cb of this.statusCbs) cb(this.status)
    this.timer = setInterval(() => {
      const t = performance.now()
      const pose = this.actor(t)
      const frame: PoseFrame = pose ? synthFrame(t, pose) : { t, landmarks: [], aspect: 16 / 9, people: 0 }
      this.last = frame
      for (const cb of this.frameCbs) cb(frame, this.brightness)
    }, 1000 / 30)
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.status = 'idle'
    for (const cb of this.statusCbs) cb(this.status)
  }
}

export interface ActorOptions {
  /** Hold the hand up when a raised hand is the expected answer. */
  answers: boolean
  /** How high the arms go, as a fraction of a full, on-target movement. */
  effort: number
  /** Hike the shoulders while the arms are up, to draw a correction. */
  shrug: number
  /** Leave the seat after this many ms of training, to draw the "left the view" flow. */
  leaveAfterMs?: number
}

/**
 * A stand-in elder that watches the same view the screen shows and does what
 * it asks: raises a hand at questions and performs the current exercise.
 */
export function autoActor(getView: () => StationView, opts: ActorOptions = { answers: true, effort: 1, shrug: 0 }): Actor {
  let phaseStart = 0
  let lastKey = ''
  let trainingSince: number | null = null
  return (t) => {
    const v = getView()
    const key = `${v.stage}:${v.exercise?.id ?? ''}:${v.exercise?.phase ?? ''}:${v.exercise?.set ?? ''}:${v.question?.id ?? ''}${v.question?.index ?? ''}`
    if (key !== lastKey) {
      lastKey = key
      phaseStart = t
    }
    const since = t - phaseStart
    if (v.stage === 'standby') return null
    if (v.stage === 'training') trainingSince ??= t
    if (opts.leaveAfterMs !== undefined && trainingSince !== null) {
      const gone = t - trainingSince - opts.leaveAfterMs
      if (gone > 0 && gone < 23_000) return null
    }

    // Answer after a moment's thought, the way a person would.
    if (v.handRaise.expected && opts.answers && since > 1200 && v.stage !== 'plan') return { leftArm: 172 }
    if (v.onboarding?.step === 2 && since > 1500) return { leftArm: 172, leftElbow: 15 }

    const ex = v.exercise
    if (!ex || (ex.phase !== 'try' && ex.phase !== 'go')) return {}
    const moving = since - 600
    if (moving < 0) return {}
    const amp = (rest: number, peak: number, cycle: number, up: number, hold: number, down: number) =>
      cycleValue(moving % cycle, rest, rest + (peak - rest) * opts.effort, up, hold, down)
    switch (ex.id) {
      case 'arm-abduction': {
        const a = amp(12, 84, 5200, 2000, 700, 2000)
        const up = a > 45
        return { leftArm: a, rightArm: a, leftShrug: up ? opts.shrug : 0, rightShrug: up ? opts.shrug : 0 }
      }
      case 'hand-to-head': {
        const cycle = 5200
        const a = amp(12, 174, cycle, 2000, 700, 2000)
        return Math.floor(moving / cycle) % 2 === 0 ? { leftArm: a } : { rightArm: a }
      }
      case 'seated-marching': {
        const cycle = 3000
        const k = amp(0, 0.12, cycle, 1100, 300, 1100)
        return Math.floor(moving / cycle) % 2 === 0 ? { leftKnee: k } : { rightKnee: k }
      }
      case 'trunk-side-bend': {
        const cycle = 5200
        const l = amp(0, 17, cycle, 2000, 700, 2000)
        return { lean: Math.floor(moving / cycle) % 2 === 0 ? l : -l }
      }
      default:
        return {}
    }
  }
}

export interface HomeActorOptions {
  /** How far the movement goes, as a fraction of a full, on-target one. */
  effort?: number
  /** Hike the shoulders while the arms are up, to draw a correction. */
  shrug?: number
  /** Leave the picture this long after the first movement starts, for `awayMs`. */
  leaveAfterMs?: number
  awayMs?: number
}

/** What the home stand-in needs to know of the session: the same things a person sees on the screen. */
export interface HomeActorView {
  stage: string
  paused: unknown
  exercise: { id: string; set: number } | null
}

/**
 * The home version's stand-in: sits still until the session says "go", then
 * performs the current exercise at an unhurried pace, and sits still again
 * whenever the session is resting or paused.
 */
export function homeActor(getView: () => HomeActorView, opts: HomeActorOptions = {}): Actor {
  const effort = opts.effort ?? 1
  const shrug = opts.shrug ?? 0
  let key = ''
  let since = 0
  let firstMove: number | null = null
  return (t) => {
    const v = getView()
    const k = `${v.stage}:${v.exercise?.id ?? ''}:${v.exercise?.set ?? ''}:${v.paused ? 'p' : ''}`
    if (k !== key) {
      key = k
      since = t
    }
    if (v.stage === 'training' && firstMove === null) firstMove = t
    if (opts.leaveAfterMs !== undefined && firstMove !== null) {
      const gone = t - firstMove - opts.leaveAfterMs
      if (gone > 0 && gone < (opts.awayMs ?? 8000)) return null
    }
    if (v.stage !== 'training' || v.paused || !v.exercise) return {}
    const moving = t - since - 500
    if (moving < 0) return {}
    const amp = (rest: number, peak: number, cycle: number, up: number, hold: number, down: number) => cycleValue(moving % cycle, rest, rest + (peak - rest) * effort, up, hold, down)
    const turn = (cycle: number) => Math.floor(moving / cycle) % 2 === 0
    switch (v.exercise.id) {
      case 'arm-abduction': {
        const a = amp(12, 86, 5400, 2100, 800, 2100)
        const up = a > 45
        return { leftArm: a, rightArm: a, leftShrug: up ? shrug : 0, rightShrug: up ? shrug : 0 }
      }
      case 'hand-to-head': {
        const a = amp(12, 174, 5400, 2100, 800, 2100)
        return turn(5400) ? { leftArm: a } : { rightArm: a }
      }
      case 'hand-to-opposite-shoulder': {
        // The upper arm comes in across the chest (a negative elevation in this flat figure) as the elbow bends.
        const a = amp(12, -30, 5200, 2000, 800, 2000)
        const bend = amp(0, 120, 5200, 2000, 800, 2000)
        return turn(5200) ? { leftArm: a, leftElbow: bend } : { rightArm: a, rightElbow: bend }
      }
      case 'trunk-side-bend': {
        const l = amp(0, 17, 5400, 2100, 800, 2100)
        return { lean: turn(5400) ? l : -l }
      }
      case 'trunk-rotation': {
        const s = amp(1, 0.72, 5400, 2100, 800, 2100)
        return { shoulderScale: s }
      }
      case 'seated-marching': {
        const k2 = amp(0, 0.12, 3600, 1400, 400, 1400)
        return turn(3600) ? { leftKnee: k2 } : { rightKnee: k2 }
      }
      default:
        return {}
    }
  }
}

