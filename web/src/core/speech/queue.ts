/**
 * One voice, one line at a time.
 *
 * Every spoken line in the station goes through this queue, which guarantees
 * the things an elder notices most: lines never overlap, a line is never cut
 * off by a less important one, a correction that has gone stale is dropped
 * instead of being said late, and the caption on screen is always the line
 * being spoken.
 */
export interface SpeechOutput {
  /** Resolves when the line has finished (or was cancelled). Must not reject. */
  speak(text: string, opts: { rate: number; volume: number }): Promise<void>
  cancel(): void
}

/** Safety interrupts everything. Instructions wait their turn. Feedback is dropped if it cannot be said promptly. */
export type SpeechPriority = 'safety' | 'instruction' | 'feedback'

export interface SpeechLine {
  text: string
  priority: SpeechPriority
  /** Silence to leave after the line, so two instructions do not run together. */
  pauseAfterMs?: number
  /** Called when the line has actually been spoken to the end. */
  onDone?: () => void
}

interface Queued extends SpeechLine {
  enqueuedAt: number
}

export interface SpeechState {
  /** The line being spoken, or just spoken and still on screen. */
  caption: string | null
  speaking: boolean
  /** When the queue last fell silent; null while speaking or queued. */
  idleSince: number | null
}

const FEEDBACK_MAX_WAIT_MS = 2500
const CAPTION_LINGER_MS = 1800
const DEFAULT_PAUSE_MS = 350

export class SpeechQueue {
  private queue: Queued[] = []
  private current: Queued | null = null
  private caption: string | null = null
  private captionUntil = 0
  private idleSince: number | null = 0
  private generation = 0
  private listeners = new Set<(s: SpeechState) => void>()
  private spokenListeners = new Set<(t: number, line: SpeechLine) => void>()
  rate = 1
  volume = 1

  constructor(
    private readonly output: SpeechOutput,
    private readonly now: () => number,
    private readonly wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {}

  get state(): SpeechState {
    const t = this.now()
    return {
      caption: this.current ? this.current.text : t < this.captionUntil ? this.caption : null,
      speaking: this.current !== null,
      idleSince: this.current === null && this.queue.length === 0 ? this.idleSince : null,
    }
  }

  subscribe(listener: (s: SpeechState) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Fires when a line starts being spoken; the feedback engine uses it to keep its gap between lines. */
  onSpoken(listener: (t: number, line: SpeechLine) => void): () => void {
    this.spokenListeners.add(listener)
    return () => this.spokenListeners.delete(listener)
  }

  say(line: SpeechLine): void {
    const item: Queued = { ...line, enqueuedAt: this.now() }
    if (line.priority === 'safety') {
      // Stop whatever is being said and drop everything waiting.
      this.queue = [item]
      if (this.current) {
        this.generation += 1
        this.current = null
        this.output.cancel()
      }
    } else {
      this.queue.push(item)
    }
    this.idleSince = null
    void this.pump()
  }

  sayAll(lines: readonly SpeechLine[]): void {
    for (const line of lines) this.say(line)
  }

  /** Takes a finished line off the screen at once. Used when the stage changes, so one screen's last words do not sit on the next. */
  dropLingeringCaption(): void {
    if (this.current) return
    this.captionUntil = 0
    this.emit()
  }

  /** Drops what is waiting and, unless told to let it finish, what is being said. Used when the stage changes. */
  clear(opts: { interrupt?: boolean } = {}): void {
    this.queue = []
    if (opts.interrupt !== false && this.current) {
      this.generation += 1
      this.current = null
      this.output.cancel()
    }
    if (!this.current) this.idleSince = this.now()
    this.emit()
  }

  private async pump(): Promise<void> {
    if (this.current) return
    const gen = this.generation
    for (;;) {
      const next = this.takeNext()
      if (!next) break
      this.current = next
      this.caption = next.text
      this.emit()
      const startedAt = this.now()
      for (const l of this.spokenListeners) l(startedAt, next)
      await this.output.speak(next.text, { rate: this.rate, volume: this.volume })
      if (gen !== this.generation) {
        // Interrupted. Whoever interrupted owns the queue now.
        void this.pump()
        return
      }
      next.onDone?.()
      this.captionUntil = this.now() + CAPTION_LINGER_MS
      this.current = null
      this.emit()
      await this.wait(next.pauseAfterMs ?? DEFAULT_PAUSE_MS)
      if (gen !== this.generation) {
        void this.pump()
        return
      }
    }
    if (!this.current && this.queue.length === 0) {
      this.idleSince = this.now()
      this.emit()
    }
  }

  private takeNext(): Queued | null {
    const t = this.now()
    while (this.queue.length > 0) {
      const item = this.queue.shift()!
      // A correction or a word of praise only makes sense right after the movement it is about.
      if (item.priority === 'feedback' && t - item.enqueuedAt > FEEDBACK_MAX_WAIT_MS) continue
      return item
    }
    return null
  }

  private emit(): void {
    const s = this.state
    for (const l of this.listeners) l(s)
  }
}
