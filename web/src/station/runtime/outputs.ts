import type { SpeechOutput } from '@/core/speech/queue'

/**
 * The station's voice, using the speech synthesis built into the device.
 *
 * This is the development-period stand-in agreed for the coach's voice: free,
 * offline, Mandarin only. The phrase library and the queue are already shaped
 * for recorded human audio, which will replace this line by line.
 *
 * If the device has no Mandarin voice, or speech fails, the station falls
 * back to captions alone and paces them as if they were being spoken, so the
 * flow and its waiting times stay the same.
 */
export class WebSpeechOutput implements SpeechOutput {
  private voice: SpeechSynthesisVoice | null = null
  private current: { finish: () => void } | null = null
  muted = false

  constructor() {
    if (!this.supported) return
    this.pickVoice()
    speechSynthesis.addEventListener('voiceschanged', () => this.pickVoice())
  }

  get supported(): boolean {
    return typeof window !== 'undefined' && 'speechSynthesis' in window
  }

  /** `synth` when a Mandarin voice is available, otherwise captions only. */
  get mode(): 'synth' | 'captionsOnly' {
    return this.supported && this.voice && !this.muted ? 'synth' : 'captionsOnly'
  }

  get voiceName(): string | null {
    return this.voice?.name ?? null
  }

  speak(text: string, opts: { rate: number; volume: number }): Promise<void> {
    return new Promise<void>((resolve) => {
      let done = false
      const finish = () => {
        if (done) return
        done = true
        clearTimeout(guard)
        if (this.current?.finish === finish) this.current = null
        resolve()
      }
      // About 280 ms a character at normal pace; used both to pace silent captions and as a safety net.
      const estimate = (text.replace(/[，。？！、\s]/g, '').length * 280) / opts.rate + 350
      const guard = setTimeout(finish, this.mode === 'synth' ? estimate * 2 + 2500 : estimate)
      this.current = { finish }
      if (this.mode !== 'synth') return
      try {
        const u = new SpeechSynthesisUtterance(text)
        u.lang = 'zh-TW'
        u.voice = this.voice
        u.rate = opts.rate
        u.volume = opts.volume
        u.onend = finish
        u.onerror = finish
        speechSynthesis.speak(u)
      } catch {
        finish()
      }
    })
  }

  cancel(): void {
    if (this.supported) speechSynthesis.cancel()
    this.current?.finish()
  }

  private pickVoice(): void {
    const voices = speechSynthesis.getVoices()
    // Taiwan Mandarin first, then any Mandarin. A Cantonese or mainland voice is not a substitute for elders in Taiwan.
    this.voice =
      voices.find((v) => v.lang === 'zh-TW' && v.localService) ??
      voices.find((v) => v.lang === 'zh-TW') ??
      voices.find((v) => v.lang.toLowerCase().startsWith('zh') && !/hk|yue/i.test(v.lang)) ??
      null
  }
}

/** Short sounds and the local alarm, synthesised so they need no files and work offline. */
export class StationSounds {
  private ctx: AudioContext | null = null
  private alarmTimer: ReturnType<typeof setInterval> | null = null
  volume = 0.6

  /** Browsers only allow sound after a tap or key press; call this from one. */
  unlock(): void {
    try {
      this.ctx ??= new AudioContext()
      void this.ctx.resume()
    } catch {
      this.ctx = null
    }
  }

  rep(): void {
    this.tone(880, 0.09, 0)
  }

  done(): void {
    this.tone(660, 0.12, 0)
    this.tone(990, 0.18, 0.13)
  }

  /** The alarm is local on purpose: it must sound even when the network is down. */
  alarm(on: boolean): void {
    if (this.alarmTimer) clearInterval(this.alarmTimer)
    this.alarmTimer = null
    if (!on) return
    const ring = () => {
      this.tone(740, 0.22, 0, 0.9)
      this.tone(988, 0.22, 0.26, 0.9)
    }
    ring()
    this.alarmTimer = setInterval(ring, 1600)
  }

  get alarming(): boolean {
    return this.alarmTimer !== null
  }

  private tone(freq: number, dur: number, delay: number, gain = 0.5): void {
    const ctx = this.ctx
    if (!ctx) return
    const t0 = ctx.currentTime + delay
    const osc = ctx.createOscillator()
    const g = ctx.createGain()
    osc.type = 'sine'
    osc.frequency.value = freq
    g.gain.setValueAtTime(0, t0)
    g.gain.linearRampToValueAtTime(gain * this.volume, t0 + 0.015)
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur)
    osc.connect(g).connect(ctx.destination)
    osc.start(t0)
    osc.stop(t0 + dur + 0.02)
  }
}
