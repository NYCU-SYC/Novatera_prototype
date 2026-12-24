import { createStore, type StoreApi } from 'zustand/vanilla'
import type { Params } from '@/core/params'
import type { PoseFrame } from '@/core/pose/types'
import {
  SessionDirector,
  type CoachOutcome,
  type DirectorEffect,
  type SessionContext,
  type StaffCommand,
  type StationConfig,
  type StationView,
} from '@/core/session/director'
import type { AlertCode, AlertLevel, ClientProfile, SessionRecord } from '@/core/session/types'
import { SpeechQueue, type SpeechState } from '@/core/speech/queue'
import type { PoseSource, SourceStatus } from '@/perception/source'
import { StationSounds, WebSpeechOutput } from './outputs'

/**
 * Wires one station together: pose source, session director, voice, sounds,
 * the big button, and the link to the rest of the system.
 *
 * Nothing here decides anything about the session. It carries inputs to the
 * director and carries the director's effects out.
 */
export interface StationAlert {
  level: AlertLevel
  code: AlertCode
  text: string
  at: number
}

/** Where a station's effects go. The real one talks to the API; tests and the dev harness keep them in memory. */
export interface StationSink {
  alert(alert: StationAlert): void
  clearAlert(code: AlertCode): void
  saveRecord(record: SessionRecord): void
  patchProfile(clientId: string, patch: Partial<ClientProfile>): void
  /** A light heartbeat for the staff's monitoring page. No images, no landmarks. */
  status(view: StationView): void
}

export interface StationState {
  view: StationView
  speech: SpeechState
  source: { kind: 'camera' | 'replay'; status: SourceStatus; detail: string | null }
  voice: 'synth' | 'captionsOnly'
  alerts: StationAlert[]
  alarm: boolean
}

/** A glance at another tab is not worth a notice; a few seconds of it during a session is. */
const HIDDEN_NOTICE_AFTER_MS = 3000

export class StationRuntime {
  readonly speech: SpeechQueue
  readonly director: SessionDirector
  readonly sounds = new StationSounds()
  readonly voice = new WebSpeechOutput()
  readonly store: StoreApi<StationState>
  /** The latest smoothed frame, for the overlay on the person's own picture. */
  lastFrame: PoseFrame | null = null
  /** Set when a local vision model is commenting on posture, so the screen can say so. */
  aiCoach: { model: string | null } | null = null
  private cleanups: (() => void)[] = []
  private timer: ReturnType<typeof setInterval> | null = null
  private lastStatusAt = 0
  private hiddenTimer: ReturnType<typeof setTimeout> | null = null
  private hiddenRaised = false
  private wake: { release(): Promise<void> } | null = null

  constructor(
    readonly source: PoseSource,
    readonly station: StationConfig,
    readonly params: Params,
    private readonly sink: StationSink,
  ) {
    this.speech = new SpeechQueue(this.voice, () => performance.now())
    this.director = new SessionDirector({
      params,
      speech: this.speech,
      now: () => performance.now(),
      wallClock: () => new Date(),
      emit: (e) => this.effect(e),
      newId: () => crypto.randomUUID(),
      station,
    })
    this.store = createStore<StationState>(() => ({
      view: this.director.view,
      speech: this.speech.state,
      source: { kind: source.kind, status: source.status, detail: source.detail },
      voice: this.voice.mode,
      alerts: [],
      alarm: false,
    }))
  }

  async start(): Promise<void> {
    this.sounds.unlock()
    this.cleanups.push(
      this.source.onFrame((frame, brightness) => {
        this.lastFrame = frame
        this.director.onFrame(frame, brightness)
        this.publish()
      }),
      this.source.onStatus((status) => {
        this.store.setState({ source: { kind: this.source.kind, status, detail: this.source.detail } })
        if (status === 'error' || status === 'denied' || status === 'noCamera') {
          this.raise('red', 'cameraFailed', `鏡頭無法使用：${this.source.detail ?? ''}`)
        }
      }),
      this.speech.subscribe((speech) => this.store.setState({ speech, voice: this.voice.mode })),
    )
    const onKey = (e: KeyboardEvent) => this.key(e)
    window.addEventListener('keydown', onKey)
    this.cleanups.push(() => window.removeEventListener('keydown', onKey))
    const onVisibility = () => this.visibility()
    document.addEventListener('visibilitychange', onVisibility)
    this.cleanups.push(() => document.removeEventListener('visibilitychange', onVisibility))
    void this.keepAwake()
    // Time keeps moving even if the camera stops delivering frames.
    this.timer = setInterval(() => {
      this.director.tick()
      this.publish()
    }, 200)
    await this.source.start()
    this.publish()
  }

  stop(): void {
    for (const c of this.cleanups.splice(0)) c()
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    if (this.hiddenTimer) clearTimeout(this.hiddenTimer)
    this.hiddenTimer = null
    void this.wake?.release().catch(() => undefined)
    this.wake = null
    this.source.stop()
    this.speech.clear()
    this.sounds.alarm(false)
  }

  begin(ctx: SessionContext): boolean {
    this.sounds.unlock()
    this.sounds.volume = ctx.client.volume
    const ok = this.director.start(ctx)
    this.publish()
    return ok
  }

  command(cmd: StaffCommand): void {
    this.director.staff(cmd)
    this.publish()
  }

  /** On-screen exit buttons (table mode) and the physical buttons share this path. */
  press(kind: 'stop' | 'rest' | 'pain' | 'help'): void {
    this.sounds.unlock()
    this.director.button(kind)
    this.publish()
  }

  /** A posture reminder from the AI coach; the director decides whether it is said. */
  coach(advice: { source: 'vlm' | 'rule'; issue: string; text: string }): CoachOutcome {
    const outcome = this.director.coach(advice)
    if (outcome === 'said') this.publish()
    return outcome
  }

  /** A touch or click on an answer on the question page. */
  tap(option: number): void {
    this.sounds.unlock()
    this.director.tap(option)
    this.publish()
  }

  /**
   * The physical buttons are plain USB or Bluetooth switches that type a key.
   * One-button stations: Space or Enter. Three-button stations: 1 rest, 2 pain, 3 help.
   */
  private key(e: KeyboardEvent): void {
    if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return
    const three = this.station.buttons === 'three'
    if (e.code === 'Space' || e.code === 'Enter') {
      e.preventDefault()
      this.press(three ? 'help' : 'stop')
    } else if (three && (e.key === '1' || e.key === '2' || e.key === '3')) {
      e.preventDefault()
      this.press(e.key === '1' ? 'rest' : e.key === '2' ? 'pain' : 'help')
    }
  }

  private effect(e: DirectorEffect): void {
    switch (e.type) {
      case 'alert':
        this.raise(e.level, e.code, e.text)
        break
      case 'alertCleared':
        this.store.setState((s) => ({ alerts: s.alerts.filter((a) => a.code !== e.code) }))
        this.sink.clearAlert(e.code)
        break
      case 'alarm':
        this.sounds.alarm(e.on)
        this.store.setState({ alarm: e.on })
        break
      case 'beep':
        if (e.kind === 'rep') this.sounds.rep()
        else this.sounds.done()
        break
      case 'record':
        this.sink.saveRecord(e.record)
        break
      case 'profilePatch':
        this.sink.patchProfile(e.clientId, e.patch)
        break
      case 'cameraView':
        break
    }
  }

  /** The page is not in front: another tab, or a covered or minimised window. The browser gives it no camera pictures. */
  get pageHidden(): boolean {
    return typeof document !== 'undefined' && document.visibilityState !== 'visible'
  }

  /**
   * A station whose page is out of sight is not watching anyone, and nothing
   * in the page itself goes wrong to say so. Staff are told at once through
   * the status, and with a notice if a session is under way; the notice is
   * withdrawn when the page is back in front.
   */
  private visibility(): void {
    if (this.pageHidden) {
      if (this.hiddenTimer === null) {
        this.hiddenTimer = setTimeout(() => {
          this.hiddenTimer = null
          if (!this.pageHidden || this.director.view.stage === 'standby') return
          this.hiddenRaised = true
          this.raise('orange', 'stationHidden', '訓練站的畫面被切到背景，鏡頭沒有在看。請把訓練站的畫面切回最前面。')
        }, HIDDEN_NOTICE_AFTER_MS)
      }
    } else {
      if (this.hiddenTimer) clearTimeout(this.hiddenTimer)
      this.hiddenTimer = null
      if (this.hiddenRaised) {
        this.hiddenRaised = false
        this.store.setState((s) => ({ alerts: s.alerts.filter((a) => a.code !== 'stationHidden') }))
        this.sink.clearAlert('stationHidden')
      }
      void this.keepAwake()
    }
    this.lastStatusAt = 0
    this.publish()
  }

  /** Asks the device not to dim or lock the screen while the station is up. The lock is lost whenever the page is hidden, so it is asked for again on return. */
  private async keepAwake(): Promise<void> {
    const lock = (navigator as Navigator & { wakeLock?: { request(type: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock
    if (!lock || this.pageHidden) return
    try {
      this.wake = await lock.request('screen')
    } catch {
      // Not allowed or not supported: the device's own sleep settings apply.
    }
  }

  private raise(level: AlertLevel, code: AlertCode, text: string): void {
    const alert: StationAlert = { level, code, text, at: Date.now() }
    this.store.setState((s) => ({ alerts: [...s.alerts.filter((a) => a.code !== code), alert] }))
    this.sink.alert(alert)
  }

  private publish(): void {
    const view = this.director.view
    this.store.setState({ view })
    const now = performance.now()
    if (now - this.lastStatusAt > 1000) {
      this.lastStatusAt = now
      this.sink.status(view)
    }
  }
}
