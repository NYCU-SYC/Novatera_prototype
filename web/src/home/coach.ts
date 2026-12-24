import { CoachPolicy, type CoachAsk } from '@/core/coachPolicy'
import type { PoseSource } from '@/perception/source'
import type { HomeSession, ReviewFacts } from './engine/session'
import type { HomeResult, HomeView } from './engine/types'

/**
 * The AI coach's eyes at home.
 *
 * The skeleton rules run on every frame and give the instant feedback. This
 * is the slower, second opinion: at chosen moments one still from the camera
 * goes, with what the rules measured, to a vision model on this same machine
 * or home network, and at most one checked sentence comes back.
 *
 *   before the first movement  a look at the room and the way the person is sitting
 *   during a movement          how to put right what the rules are seeing
 *   in the rest after a set    one remark on the set just done
 *   at the end                 two closing sentences, from the session's own counts
 *
 * Whether anything is said is the session's decision, not this class's: it
 * only asks, and hands over what came back. When there is no model, or it is
 * slow, or its answer does not pass the check, nothing is said and the rules
 * carry on alone.
 */
const API = '/api/v1/home'

export interface CoachStatus {
  /** `checking` until the model has answered a test question; `off` when the person switched the coach off or there is no camera picture. */
  state: 'checking' | 'ready' | 'unavailable' | 'off'
  /** The model that is answering. */
  model: string | null
  reason: string | null
  /** Why the model in use is not the one in the settings, when it is not. */
  note?: string | null
  /** What whoever set the machine up can do about `reason`. */
  fix?: string | null
}

/** What the server says about the model after asking it a test question. */
interface Readiness { ok?: boolean; model?: string | null; note?: string | null; reason?: string | null; fix?: string | null; detail?: string }

/**
 * Whether a local model is there and can answer in time. Asking is what loads it into memory, so this is also the warm-up.
 * A model that is installed but cannot answer in time (one that writes out a long chain of reasoning first, say) comes
 * back as unavailable, with the reason: it must not be shown as a coach who is watching.
 */
export async function coachReadiness(): Promise<CoachStatus> {
  try {
    const r = await fetch(`${API}/coach`)
    const s = (await r.json()) as { available?: boolean; reason?: string | null; fix?: string | null; detail?: string }
    if (!r.ok || !s.available) return { state: 'unavailable', model: null, reason: s.reason ?? s.detail ?? 'AI 教練目前不能使用', fix: s.fix ?? null }
    const w = await fetch(`${API}/coach/warmup`, { method: 'POST' })
    const ready = (await w.json()) as Readiness
    if (w.ok && ready.ok) return { state: 'ready', model: ready.model ?? null, reason: null, note: ready.note ?? null }
    return { state: 'unavailable', model: null, reason: ready.reason ?? ready.detail ?? 'AI 模型沒有回應', fix: ready.fix ?? null }
  } catch {
    return { state: 'unavailable', model: null, reason: '連不上這台電腦上的服務' }
  }
}

export interface CoachStats {
  asked: number
  saidByModel: number
  saidFixed: number
  nothingToSay: number
  refused: number
  held: number
  rulesDisagreed: number
  stale: number
  failed: number
  /** How long each answer took, from asking to having it, ms. */
  latencies: number[]
}

interface LookReply { source: 'vlm' | 'rule' | 'none'; issue: string | null; advice: string | null; ms: number; rejected: string | null; modelView: string | null }

const STALE_MS = 12_000
const STILL_WIDTH = 448

export class HomeCoach {
  status: CoachStatus = { state: 'checking', model: null, reason: null }
  /** True from asking until the answer, for the "looking" indicator. */
  thinking = false
  readonly stats: CoachStats = { asked: 0, saidByModel: 0, saidFixed: 0, nothingToSay: 0, refused: 0, held: 0, rulesDisagreed: 0, stale: 0, failed: 0, latencies: [] }
  private readonly policy = new CoachPolicy()
  private canvas: HTMLCanvasElement | null = null
  private peakStill: string | null = null
  private setupAsked = false
  private reviewedSet: string | null = null
  private busy = false
  private stopped = false

  constructor(
    private readonly session: HomeSession,
    private readonly source: PoseSource,
    private readonly onChange: () => void,
    /** Takes the still. Replaced in tests, where there is no camera and no drawing surface. */
    private readonly capture: () => string | null = () => this.still(),
  ) {}

  /** Finds out whether a local model is there, and wakes it so the first look is not the slow one. */
  async init(enabled: boolean): Promise<void> {
    if (!enabled || this.source.kind !== 'camera') {
      // The stand-in figure is a drawing: there is nothing for a vision model to look at, and pretending otherwise would be a lie.
      this.status = { state: 'off', model: null, reason: this.source.kind === 'none' ? '這一次沒有用鏡頭' : this.source.kind !== 'camera' ? '這是模擬人形，沒有鏡頭畫面可以看' : '已在設定裡關閉' }
      this.onChange()
      return
    }
    this.status = await coachReadiness()
    this.onChange()
  }

  stop(): void {
    this.stopped = true
  }

  /** Called when a movement has just reached its target: the still worth keeping for the review of the set. */
  notePeak(): void {
    if (this.status.state === 'ready') this.peakStill = this.capture()
  }

  /** Called several times a second with the session's current view. */
  tick(view: HomeView): void {
    if (this.stopped || this.status.state !== 'ready' || this.busy) return
    if (view.stage === 'setup' && !this.setupAsked && view.setup?.person === 'ok' && view.exercise) {
      this.setupAsked = true
      void this.look('setup', view.exercise.id, {}, this.capture(), (reply) => {
        if (reply.advice && reply.issue && reply.source !== 'none') this.count(this.session.setupNote({ source: reply.source, issue: reply.issue, text: reply.advice }) ? 'said' : 'notNow', reply)
        else this.stats.nothingToSay += 1
      })
      return
    }
    if (view.stage === 'rest') {
      const facts = this.session.reviewFacts()
      const key = facts ? `${facts.exerciseId}:${facts.set}` : null
      if (facts && key !== this.reviewedSet && facts.issues.length > 0 && this.peakStill) {
        this.reviewedSet = key
        void this.look('review', facts.exerciseId, reviewBody(facts), this.peakStill, (reply) => {
          if (reply.advice && reply.issue && reply.source !== 'none') this.count(this.session.review({ source: reply.source, issue: reply.issue, text: reply.advice }), reply)
          else this.stats.nothingToSay += 1
        })
      }
      return
    }
    const snap = this.session.coachSnapshot()
    const ask = this.policy.decide(snap)
    if (!ask || !snap.exerciseId || !snap.guide) return
    const set = this.policy.current
    const askedAt = performance.now()
    this.policy.asked(snap.t, ask)
    void this.look('rep', snap.exerciseId, repBody(ask, snap.guide), this.capture(), (reply) => {
      // An answer about a set that is over, or that took too long, is about something that is no longer happening.
      if (this.policy.current !== set || performance.now() - askedAt > STALE_MS) {
        this.stats.stale += 1
        return
      }
      if (reply.advice && reply.issue && reply.source !== 'none') this.count(this.session.coach({ source: reply.source, issue: reply.issue, text: reply.advice }), reply)
      else if (reply.rejected && reply.rejected !== 'noReply') this.stats.refused += 1
      else this.stats.nothingToSay += 1
    }).finally(() => this.policy.answered())
  }

  /** Two closing sentences from the session's own counts, or null (the fixed wording is then kept). */
  async summary(result: HomeResult): Promise<string | null> {
    if (this.status.state !== 'ready' || result.totals.reps === 0) return null
    const facts = {
      minutes: Math.max(1, Math.round(result.durationMs / 60_000)),
      reps: result.totals.reps,
      onTarget: result.totals.reached,
      steady: result.totals.steady,
      exercises: result.exercises.filter((e) => e.reps > 0).map((e) => ({ name: e.name, reps: e.reps, onTarget: e.reached })),
    }
    try {
      const r = await fetch(`${API}/summary`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ facts }) })
      const out = (await r.json()) as { text?: string | null }
      return r.ok && typeof out.text === 'string' && out.text ? out.text : null
    } catch {
      return null
    }
  }

  private count(outcome: 'said' | 'notNow' | 'rulesDisagree', reply: LookReply): void {
    if (outcome === 'said') {
      if (reply.source === 'vlm') this.stats.saidByModel += 1
      else this.stats.saidFixed += 1
    } else if (outcome === 'rulesDisagree') this.stats.rulesDisagreed += 1
    else this.stats.held += 1
  }

  private async look(mode: 'setup' | 'rep' | 'review', exerciseId: string, facts: Record<string, unknown>, image: string | null, then: (reply: LookReply) => void): Promise<void> {
    if (!image) return
    this.busy = true
    this.thinking = true
    this.stats.asked += 1
    this.onChange()
    const started = performance.now()
    try {
      const r = await fetch(`${API}/coach/look`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode, exerciseId, image, facts }) })
      if (!r.ok) throw new Error(String(r.status))
      const reply = (await r.json()) as LookReply
      this.stats.latencies.push(Math.round(performance.now() - started))
      if (!this.stopped) then(reply)
    } catch {
      this.stats.failed += 1
    } finally {
      this.busy = false
      this.thinking = false
      this.onChange()
    }
  }

  /** One small still of what the camera sees now. It exists in memory for the request and is not kept. */
  private still(): string | null {
    const video = this.source.video
    if (!video || video.videoWidth === 0) return null
    this.canvas ??= document.createElement('canvas')
    const w = STILL_WIDTH
    const h = Math.round((w * video.videoHeight) / video.videoWidth)
    this.canvas.width = w
    this.canvas.height = h
    const g = this.canvas.getContext('2d')
    if (!g) return null
    g.drawImage(video, 0, 0, w, h)
    return this.canvas.toDataURL('image/jpeg', 0.6)
  }
}

function repBody(ask: CoachAsk, guide: { step: string; sides: Partial<Record<'left' | 'right', number>>; lagging: string | null }): Record<string, unknown> {
  return { step: guide.step, sides: guide.sides, lagging: guide.lagging, ruleCue: ask.ruleCue }
}

function reviewBody(facts: ReviewFacts): Record<string, unknown> {
  return { issues: facts.issues, reps: facts.reps, reached: facts.reached, tooFast: facts.tooFast }
}
