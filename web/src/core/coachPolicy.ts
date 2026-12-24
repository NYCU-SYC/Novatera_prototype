import type { CueId } from './feedback'
import type { LiveGuide } from './liveGuide'

/**
 * When the AI coach looks.
 *
 * The vision model is slow next to the rules (seconds, not hundredths of a
 * second) and it is one model shared by the whole station, so it is asked
 * sparingly and at moments when one still can show something:
 *
 *  - when the rules have seen the same problem for a moment, so that the
 *    model can say in words how to put it right;
 *  - once early in each set, and then every few repetitions, in case there
 *    is something the rules do not watch for.
 *
 * It is never asked while the person is past the therapist's safe range, at
 * rest between repetitions (a still of someone sitting shows nothing about
 * the movement), or while an earlier question is unanswered.
 *
 * The numbers here set pacing only and are product-design assumptions.
 */
export interface CoachSnapshot {
  t: number
  /** A counted exercise is under way with a clear picture and nothing stopping it. */
  active: boolean
  exerciseId: string | null
  set: number
  /** Repetitions counted in this set. */
  count: number
  guide: LiveGuide | null
  /** The correction the rules settled on after the last repetition, while it stands. */
  repCue: CueId | null
}

export interface CoachAsk {
  trigger: 'issue' | 'periodic'
  /** What the rules see, passed to the model as a fact and used as the fallback wording. */
  ruleCue: CueId | null
}

const ISSUE_HOLD_MS = 1200
const MIN_GAP_MS = 6000
const PERIODIC_EVERY_REPS = 3
/** A still is worth sending once the movement is at least this far along. */
const MID_MOVEMENT = 0.5

export class CoachPolicy {
  private key: string | null = null
  private issue: CueId | null = null
  private issueSince = 0
  private lastAskAt = -Infinity
  private inFlight = false
  private periodicDue = false
  private countAtLastPeriodic = 0

  /** Call with every new view of the session. Returns a question to put to the model now, or null. */
  decide(s: CoachSnapshot): CoachAsk | null {
    const key = s.active && s.exerciseId ? `${s.exerciseId}:${s.set}` : null
    if (key !== this.key) {
      // A new set: look once early on.
      this.key = key
      this.issue = null
      this.periodicDue = key !== null
      this.countAtLastPeriodic = s.count
    }
    const g = s.guide
    if (!key || !g || g.fix === 'safeMax') {
      this.issue = null
      return null
    }
    if (s.count - this.countAtLastPeriodic >= PERIODIC_EVERY_REPS) {
      this.periodicDue = true
      this.countAtLastPeriodic = s.count
    }

    const cue: CueId | null = g.fix ?? (g.lagging ? 'amplitude' : s.repCue)
    if (cue !== this.issue) {
      this.issue = cue
      this.issueSince = s.t
    }

    if (this.inFlight || s.t - this.lastAskAt < MIN_GAP_MS) return null
    const moving = g.step === 'more' || g.step === 'hold'
    if (!moving) return null

    if (cue && s.t - this.issueSince >= ISSUE_HOLD_MS) return { trigger: 'issue', ruleCue: cue }

    const far = Math.max(0, ...Object.values(g.sides).filter((v): v is number => typeof v === 'number'))
    if (this.periodicDue && far >= MID_MOVEMENT) return { trigger: 'periodic', ruleCue: null }
    return null
  }

  /** The question has been sent. */
  asked(t: number, ask: CoachAsk): void {
    this.inFlight = true
    this.lastAskAt = t
    if (ask.trigger === 'periodic') this.periodicDue = false
    // The same problem is not asked about again until it has gone away and come back, or the gap has passed.
    this.issueSince = t
  }

  /** An answer, or a failure, came back. */
  answered(): void {
    this.inFlight = false
  }

  /** The set an answer belongs to, to tell whether it is still about what the person is doing. */
  get current(): string | null {
    return this.key
  }
}
