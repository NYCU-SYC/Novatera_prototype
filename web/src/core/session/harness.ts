/**
 * TEST HARNESS for the session director: made-up time, a silent speech
 * output that finishes instantly, and synthetic poses. Used only by tests.
 */
import { DEFAULT_PARAMS, type Params } from '../params'
import type { PoseFrame } from '../pose/types'
import { SpeechQueue } from '../speech/queue'
import { cycleValue, synthFrame, type SynthPose } from '../testing/synth'
import { SessionDirector, type DirectorEffect, type SessionContext, type StationConfig } from './director'
import type { ClientProfile, SessionPlan, SessionRecord } from './types'

export const STEP = 1000 / 30

export const REST_POSE: SynthPose = {}
export const HAND_UP: SynthPose = { leftArm: 170 }

export function makeClient(over: Partial<ClientProfile> = {}): ClientProfile {
  return {
    id: 'c1', addressAs: '王伯伯', photoUrl: null, language: 'zh', speechRate: 'normal', volume: 0.8,
    captionSize: 'large', highContrast: false, mirror: true, affectedSide: 'none', raiseLevel: 'shoulder',
    sentenceLength: 'standard', promptWaitMs: 6000, cueFrequency: 'standard', lifeGoal: '自己拿櫃子上的碗',
    needsOnboarding: false, sessionsCompleted: 5, ...over,
  }
}

export function makePlan(over: Partial<SessionPlan> = {}): SessionPlan {
  return {
    id: 'p1', version: 3, standingPermit: false, maxMinutes: 15, estimatedMinutes: 6,
    items: [
      { exerciseId: 'arm-abduction', reps: 3, sets: 2, side: 'both', target: { left: 80, right: 80 } },
      { exerciseId: 'seated-marching', reps: 2, sets: 1, side: 'both', target: { left: 0.1, right: 0.1 } },
    ],
    ...over,
  }
}

export class Harness {
  t = 1000
  effects: DirectorEffect[] = []
  spoken: string[] = []
  readonly speech: SpeechQueue
  readonly director: SessionDirector

  constructor(station: Partial<StationConfig> = {}, params: Params = DEFAULT_PARAMS) {
    this.speech = new SpeechQueue(
      { speak: async (text) => void this.spoken.push(text), cancel: () => undefined },
      () => this.t,
      async () => undefined,
    )
    let id = 0
    this.director = new SessionDirector({
      params,
      speech: this.speech,
      now: () => this.t,
      wallClock: () => new Date(2026, 11, 24, 9, 30, 0),
      emit: (e) => this.effects.push(e),
      newId: () => `rec-${++id}`,
      station: { mode: 'institution', orgName: '示範日照中心', distance: 'far', buttons: 'one', gestureStop: false, demoData: true, ...station },
    })
  }

  start(ctx: Partial<SessionContext> = {}): void {
    this.director.start({ client: makeClient(), plan: makePlan(), history: {}, weekStamps: [], ...ctx })
  }

  get stage() {
    return this.director.view.stage
  }

  get alerts() {
    return this.effects.filter((e): e is Extract<DirectorEffect, { type: 'alert' }> => e.type === 'alert')
  }

  get record(): SessionRecord | undefined {
    return this.effects.find((e): e is Extract<DirectorEffect, { type: 'record' }> => e.type === 'record')?.record
  }

  /** Feeds frames for `ms`. `pose` may change over time; null means an empty seat. */
  async run(ms: number, pose: SynthPose | null | ((t: number) => SynthPose | null) = REST_POSE, brightness = 140): Promise<void> {
    const end = this.t + ms
    while (this.t < end) {
      const p = typeof pose === 'function' ? pose(this.t) : pose
      const frame: PoseFrame = p ? synthFrame(this.t, p) : { t: this.t, landmarks: [], aspect: 16 / 9, people: 0 }
      this.director.onFrame(frame, brightness)
      await flush()
      this.t += STEP
    }
  }

  /** Runs until the stage is reached, or fails after `limitMs`. */
  async until(stage: string | ((h: Harness) => boolean), pose: Parameters<Harness['run']>[1] = REST_POSE, limitMs = 300_000): Promise<void> {
    const done = () => (typeof stage === 'string' ? this.stage === stage : stage(this))
    const end = this.t + limitMs
    while (!done()) {
      if (this.t > end) throw new Error(`still in "${this.stage}" after ${limitMs} ms, waiting for ${String(stage)}`)
      await this.run(STEP * 3, pose)
    }
  }

  raiseHand(): Promise<void> {
    return this.run(2400, HAND_UP)
  }

  /** Performs `n` bilateral arm raises to `peak` degrees. */
  async armReps(n: number, peak = 82, extra: SynthPose = {}): Promise<void> {
    const cycle = 3000 + 1000 + 3000 + 1200
    const start = this.t
    await this.run(cycle * n, (t) => {
      const v = cycleValue((t - start) % cycle, 12, peak, 3000, 1000, 3000)
      const up = v > 40
      return { leftArm: v, rightArm: v, ...(up ? extra : {}) }
    })
  }

  async marchReps(n: number): Promise<void> {
    const cycle = 1200 + 300 + 1200 + 900
    const start = this.t
    await this.run(cycle * n, (t) => {
      const k = Math.floor((t - start) / cycle)
      const v = cycleValue((t - start) % cycle, 0, 0.12, 1200, 300, 1200)
      return k % 2 === 0 ? { leftKnee: v } : { rightKnee: v }
    })
  }
}

export async function flush(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}
