import type { Landmark, PoseFrame } from './types'

/**
 * One Euro filter (Casiez, Roussel and Vogel, CHI 2012).
 *
 * Low speed gets heavy smoothing so a still pose does not jitter; high speed
 * gets light smoothing so a fast movement is not delayed. This is what lets
 * the frame colour and the rep count stay calm without lagging behind the
 * person.
 */
export interface OneEuroOptions {
  /** Cutoff at rest, in Hz. Lower is smoother and laggier. */
  minCutoff: number
  /** How fast the cutoff rises with speed. */
  beta: number
  /** Cutoff for the speed estimate itself, in Hz. */
  dCutoff: number
}

export const DEFAULT_ONE_EURO: OneEuroOptions = { minCutoff: 1.2, beta: 0.02, dCutoff: 1.0 }

function alpha(cutoffHz: number, dtS: number): number {
  const tau = 1 / (2 * Math.PI * cutoffHz)
  return 1 / (1 + tau / dtS)
}

export class OneEuroScalar {
  private x: number | null = null
  private dx = 0
  private t: number | null = null

  constructor(private readonly opts: OneEuroOptions = DEFAULT_ONE_EURO) {}

  filter(value: number, tMs: number): number {
    if (this.x === null || this.t === null) {
      this.x = value
      this.t = tMs
      return value
    }
    const dt = (tMs - this.t) / 1000
    // A repeated or backwards timestamp carries no new information.
    if (dt <= 0) return this.x
    // After a long gap the old state says nothing about now.
    if (dt > 1) {
      this.x = value
      this.dx = 0
      this.t = tMs
      return value
    }
    const rawDx = (value - this.x) / dt
    this.dx += alpha(this.opts.dCutoff, dt) * (rawDx - this.dx)
    const cutoff = this.opts.minCutoff + this.opts.beta * Math.abs(this.dx)
    this.x += alpha(cutoff, dt) * (value - this.x)
    this.t = tMs
    return this.x
  }

  reset(): void {
    this.x = null
    this.dx = 0
    this.t = null
  }
}

/** Smooths every landmark of a pose stream. Visibility passes through untouched. */
export class PoseSmoother {
  private filters: OneEuroScalar[] = []

  constructor(private readonly opts: OneEuroOptions = DEFAULT_ONE_EURO) {}

  apply(frame: PoseFrame): PoseFrame {
    if (frame.landmarks.length === 0) {
      // Losing the person ends the track; the next sighting starts fresh.
      this.reset()
      return frame
    }
    const landmarks: Landmark[] = frame.landmarks.map((lm, i) => ({
      x: this.filterAt(i * 3, lm.x, frame.t),
      y: this.filterAt(i * 3 + 1, lm.y, frame.t),
      z: this.filterAt(i * 3 + 2, lm.z, frame.t),
      visibility: lm.visibility,
    }))
    return { ...frame, landmarks }
  }

  reset(): void {
    this.filters = []
  }

  private filterAt(slot: number, value: number, t: number): number {
    let f = this.filters[slot]
    if (!f) {
      f = new OneEuroScalar(this.opts)
      this.filters[slot] = f
    }
    return f.filter(value, t)
  }
}
