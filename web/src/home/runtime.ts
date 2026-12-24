import { DEFAULT_PARAMS } from '@/core/params'
import type { PoseFrame } from '@/core/pose/types'
import { SpeechQueue } from '@/core/speech/queue'
import type { PoseSource, SourceStatus } from '@/perception/source'
import { StationSounds, WebSpeechOutput } from '@/station/runtime/outputs'
import { HomeCoach, type CoachStats, type CoachStatus } from './coach'
import { HomeSession } from './engine/session'
import type { HomePlan, HomeResult, HomeView } from './engine/types'
import type { HomeProfile } from './store'

/**
 * Everything one home session needs, wired together: the picture source, the
 * session's rules, the voice, the sounds and the AI coach. The screens read
 * `snapshot` and call the few verbs below; they hold no logic of their own.
 */
export interface HomeSnapshot {
  view: HomeView
  caption: string | null
  source: { status: SourceStatus; detail: string | null; kind: PoseSource['kind'] }
  coach: CoachStatus & { thinking: boolean }
  voice: 'synth' | 'captionsOnly'
  /** The closing sentences, once the result is in: the fixed wording, or the model's when it passed the check. */
  summary: HomeResult['summary'] | null
}

export interface HomeRuntimeOptions {
  source: PoseSource
  plan: HomePlan
  profile: HomeProfile
  sessionsCompleted: number
  demo: boolean
  simulated: boolean
  /** Use the AI coach when a local model is there. */
  aiCoach: boolean
}

export class HomeRuntime {
  readonly session: HomeSession
  readonly speech: SpeechQueue
  readonly sounds = new StationSounds()
  readonly coach: HomeCoach
  /** The newest frame, for drawing the skeleton over the picture. */
  latest: PoseFrame | null = null
  private readonly voice = new WebSpeechOutput()
  private listeners = new Set<() => void>()
  private snap: HomeSnapshot
  private summary: HomeResult['summary'] | null = null
  private timer: ReturnType<typeof setInterval> | null = null
  private unsub: (() => void)[] = []
  private wake: { release(): Promise<void> } | null = null
  private dirty = false
  private raf = 0
  private finished = false
  /** Called once with the finished result (and again if the model's closing sentences replace the fixed ones). */
  onResult: ((result: HomeResult) => void) | null = null

  constructor(readonly opts: HomeRuntimeOptions) {
    this.voice.muted = !opts.profile.voice
    this.speech = new SpeechQueue(this.voice, () => performance.now())
    this.speech.rate = opts.profile.speechRate === 'slow' ? 0.85 : 1
    this.session = new HomeSession(
      {
        plan: opts.plan,
        addressAs: opts.profile.name.trim(),
        cueFrequency: opts.profile.cues,
        sessionsCompleted: opts.sessionsCompleted,
        targetFactor: opts.profile.gentle ? 0.85 : 1,
        demo: opts.demo,
        simulated: opts.simulated,
        noPicture: opts.source.kind === 'none',
        params: DEFAULT_PARAMS,
      },
      {
        say: (line) => this.speech.say(line),
        speechIdle: () => this.speech.state.idleSince !== null,
        sound: (kind) => (kind === 'done' ? this.sounds.done() : this.sounds.rep()),
        wallClock: () => Date.now(),
        onPeak: () => this.coach.notePeak(),
      },
    )
    this.coach = new HomeCoach(this.session, opts.source, () => this.touch())
    this.snap = this.build()
  }

  /** Must be called from a tap or key press: browsers only allow sound and speech after one. */
  async start(): Promise<void> {
    this.sounds.unlock()
    this.unsub.push(
      this.opts.source.onFrame((frame, brightness) => {
        this.latest = frame
        this.session.onFrame(frame, brightness)
      }),
      this.opts.source.onStatus(() => this.touch()),
      this.session.subscribe(() => this.touch()),
      this.speech.subscribe(() => this.touch()),
    )
    document.addEventListener('visibilitychange', this.onVisibility)
    void this.keepAwake()
    void this.coach.init(this.opts.aiCoach)
    this.timer = setInterval(() => {
      if (this.opts.source.status === 'running') this.session.tick(performance.now())
      this.coach.tick(this.session.view)
      this.checkFinished()
    }, 100)
    // The demonstration opens the camera ahead of time, so that pressing start is not followed by a wait.
    if (this.opts.source.status !== 'running' && this.opts.source.status !== 'starting') await this.opts.source.start()
    this.touch()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    for (const u of this.unsub) u()
    this.unsub = []
    document.removeEventListener('visibilitychange', this.onVisibility)
    cancelAnimationFrame(this.raf)
    this.coach.stop()
    this.speech.clear({ interrupt: true })
    this.opts.source.stop()
    void this.wake?.release().catch(() => undefined)
    this.wake = null
  }

  get snapshot(): HomeSnapshot {
    return this.snap
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private onVisibility = (): void => {
    this.session.hidden(document.hidden)
    if (!document.hidden) void this.keepAwake()
  }

  /** Keeps the screen from dimming or locking in the middle of a session, where the browser allows it. */
  private async keepAwake(): Promise<void> {
    try {
      const nav = navigator as Navigator & { wakeLock?: { request(type: 'screen'): Promise<{ release(): Promise<void> }> } }
      if (nav.wakeLock && !document.hidden) this.wake = await nav.wakeLock.request('screen')
    } catch {
      /* not allowed here: the session still runs */
    }
  }

  private checkFinished(): void {
    const result = this.session.view.result
    if (!result || this.finished) return
    this.finished = true
    this.summary = result.summary
    this.onResult?.(result)
    this.touch()
    // The fixed wording is shown at once. If the local model writes two sentences that match the counts, they replace it.
    void this.coach.summary(result).then((text) => {
      if (!text) return
      this.summary = { headline: text, tip: result.summary.tip, source: 'model' }
      this.onResult?.({ ...result, summary: this.summary })
      this.touch()
    })
  }

  private build(): HomeSnapshot {
    const s = this.opts.source
    return {
      view: this.session.view,
      caption: this.speech.state.caption,
      source: { status: s.status, detail: s.detail, kind: s.kind },
      coach: { ...this.coach.status, thinking: this.coach.thinking },
      voice: this.voice.mode,
      summary: this.summary,
    }
  }

  /** Screens are told at most once per animation frame, however many frames and timers fired. */
  private touch(): void {
    if (this.dirty) return
    this.dirty = true
    const flush = () => {
      this.dirty = false
      this.snap = this.build()
      for (const l of this.listeners) l()
    }
    if (typeof requestAnimationFrame === 'function' && !document.hidden) this.raf = requestAnimationFrame(flush)
    else setTimeout(flush, 16)
  }

  get coachStats(): CoachStats {
    return this.coach.stats
  }
}
