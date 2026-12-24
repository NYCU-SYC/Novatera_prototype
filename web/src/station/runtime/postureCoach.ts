import { CoachPolicy } from '@/core/coachPolicy'
import type { StationRuntime } from './StationRuntime'

/**
 * The AI coach's eyes and ears on the station.
 *
 * During a counted exercise it takes a small still from the camera at moments
 * chosen by `CoachPolicy`, and sends it, with what the rules measured, to the
 * station's own server, which puts it to a vision model on the local network
 * and checks what comes back (api/app/services/posture.py). The still is not
 * kept anywhere. Whatever sentence returns is handed to the session director,
 * which decides whether the person hears it.
 *
 * Nothing here produces advice. If the model is slow, wrong or absent, the
 * session carries on with the rules alone.
 */
export interface PostureReply {
  source: 'vlm' | 'rule' | 'none'
  issue: string | null
  advice: string | null
  ms: number
  model: string
  rejected: string | null
  modelView: string | null
}

export interface PostureCoachStats {
  /** Stills put to the model. */
  asked: number
  /** Sentences the person heard: the model's own, and fixed ones used in place of refused wording. */
  saidByModel: number
  saidFixed: number
  /** The model saw nothing to correct, or could not tell. */
  nothingToSay: number
  /** The model's wording was refused by the check. */
  refused: number
  /** An answer came back but the director did not say it (something else was being said, too soon, stopped). */
  held: number
  /** An answer came back about something the rules do not see, and was not said. Worth reading: either side may be wrong. */
  rulesDisagreed: number
  /** The answer came too late to be about what the person is doing. */
  stale: number
  /** No usable answer: the model did not reply in time, or the request failed. */
  failed: number
  lastMs: number | null
  lastRejected: string | null
  /** Milliseconds each answer took, most recent last. */
  latencies: number[]
}

/**
 * A reminder that arrives later than this is dropped unheard. A small model on a laptop takes several
 * seconds for each new picture (about seven, measured on a MacBook Air M5), so the limit is generous; what
 * keeps a late answer honest is the director's check that the rules still see the same problem.
 */
const STALE_MS = 12_000

export class PostureCoach {
  readonly stats: PostureCoachStats = { asked: 0, saidByModel: 0, saidFixed: 0, nothingToSay: 0, refused: 0, held: 0, rulesDisagreed: 0, stale: 0, failed: 0, lastMs: null, lastRejected: null, latencies: [] }
  private readonly policy = new CoachPolicy()
  private warmed = false

  constructor(
    private readonly runtime: StationRuntime,
    readonly model: string | null,
    private readonly post: (path: string, body: unknown) => Promise<unknown>,
  ) {}

  /** Call on every new view of the session. */
  tick(): void {
    const view = this.runtime.director.view
    if (view.stage === 'standby') this.warmed = false
    else if (!this.warmed) {
      // Loading the model takes seconds; do it while the person is still being greeted.
      this.warmed = true
      void this.post('/station/posture-coach/warmup', {}).catch(() => undefined)
    }

    const ex = view.exercise
    const clear = view.clarity.stage === 'clear' || view.clarity.stage === 'grace'
    const active = view.stage === 'training' && ex !== null && ex.phase === 'go' && !view.overlay && !view.followAlong && clear
    const t = performance.now()
    const ask = this.policy.decide({
      t,
      active,
      exerciseId: ex?.id ?? null,
      set: ex?.set ?? 0,
      count: ex?.count ?? 0,
      guide: active ? (ex?.guide ?? null) : null,
      repCue: active && ex?.tone === 'adjust' ? ex.cue : null,
    })
    if (!ask || !ex || !ex.guide) return
    // No camera picture (the test figure): there is nothing to show a vision model, and none is made up.
    const still = grab(this.runtime.source.video)
    if (!still) return

    const about = this.policy.current
    this.policy.asked(t, ask)
    this.stats.asked += 1
    const g = ex.guide
    void this.post('/station/posture-coach', {
      image: still,
      exerciseId: ex.id,
      trigger: ask.trigger,
      facts: { step: g.step, sides: g.sides, lagging: g.lagging, ruleCue: ask.ruleCue },
    })
      .then((raw) => {
        const reply = raw as PostureReply | undefined
        if (!reply || typeof reply.source !== 'string') {
          this.stats.failed += 1
          return
        }
        this.stats.lastMs = reply.ms
        this.stats.lastRejected = reply.rejected
        this.stats.latencies = [...this.stats.latencies.slice(-49), reply.ms]
        if (reply.rejected === 'noReply') this.stats.failed += 1
        else if (reply.rejected) this.stats.refused += 1
        if (reply.source === 'none' || !reply.advice || !reply.issue) {
          if (!reply.rejected) this.stats.nothingToSay += 1
          return
        }
        if (performance.now() - t > STALE_MS || this.policy.current !== about) {
          this.stats.stale += 1
          return
        }
        const outcome = this.runtime.coach({ source: reply.source, issue: reply.issue, text: reply.advice })
        if (outcome === 'rulesDisagree') this.stats.rulesDisagreed += 1
        else if (outcome !== 'said') this.stats.held += 1
        else if (reply.source === 'vlm') this.stats.saidByModel += 1
        else this.stats.saidFixed += 1
      })
      .catch(() => {
        this.stats.failed += 1
      })
      .finally(() => this.policy.answered())
  }
}

/** A small still of the camera picture, as the model will see it. Held in memory for one request and never stored. */
function grab(video: HTMLVideoElement | null): string | null {
  if (!video || !video.videoWidth) return null
  const w = 448
  const h = Math.round((video.videoHeight / video.videoWidth) * w)
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const g = canvas.getContext('2d')
  if (!g) return null
  g.drawImage(video, 0, 0, w, h)
  return canvas.toDataURL('image/jpeg', 0.6)
}
