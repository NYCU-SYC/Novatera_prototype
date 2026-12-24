/**
 * REPLAY HARNESS. Development and automated tests only.
 *
 * Feeds the station a geometric stick figure instead of a camera, so every
 * screen and the whole session flow can be exercised without a person, a
 * camera or the pose model. It proves the flow and the rules; it proves
 * nothing about recognition of real people.
 *
 * It can only be reached from the /dev routes, which are left out of
 * production builds, and the station shows a banner the whole time it is on.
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
