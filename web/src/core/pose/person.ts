import { LM, type Landmark } from './types'

/**
 * Which of the detected figures is the person at this station.
 *
 * The detector reports every human shape it finds, in no useful order, and it
 * finds them in posters, photographs, a television and dolls as readily as in
 * people. On the first real-camera run it put a small, motionless figure from
 * the background first, and everything downstream followed that figure instead
 * of the person sitting in front of the camera.
 *
 * The person at the station is taken to be the largest figure, with some
 * preference for the middle of the picture and for whoever was chosen a moment
 * ago, so that two people of similar size do not swap places from frame to
 * frame. That is a product-design assumption, not a validated rule: a staff
 * member leaning in closer than the elder will be chosen instead, which is why
 * a second figure of comparable size still puts the frame in doubt.
 */

/** Body size in units of picture height: the larger of shoulder width and shoulder-to-hip length. */
export function bodySize(lm: readonly Landmark[], aspect: number): number {
  const ls = lm[LM.leftShoulder]
  const rs = lm[LM.rightShoulder]
  const lh = lm[LM.leftHip]
  const rh = lm[LM.rightHip]
  if (!ls || !rs) return 0
  const width = Math.hypot((ls.x - rs.x) * aspect, ls.y - rs.y)
  if (!lh || !rh) return width
  const length = Math.hypot(((ls.x + rs.x) / 2 - (lh.x + rh.x) / 2) * aspect, (ls.y + rs.y) / 2 - (lh.y + rh.y) / 2)
  return Math.max(width, length)
}

/** Mid-point of the shoulders, as fractions of the picture. */
function centre(lm: readonly Landmark[]): { x: number; y: number } | null {
  const ls = lm[LM.leftShoulder]
  const rs = lm[LM.rightShoulder]
  if (!ls || !rs) return null
  return { x: (ls.x + rs.x) / 2, y: (ls.y + rs.y) / 2 }
}

export interface PersonChoice {
  /** Index of the figure to follow, or null when there is none. */
  index: number | null
  /** How many other figures are large enough, next to the chosen one, to be a second person at the station. */
  others: number
}

export interface PersonPickerOptions {
  /**
   * A second figure counts as another person only when it is at least this
   * fraction of the chosen one's size. Smaller figures are background: people
   * across the room, pictures on a wall.
   */
  otherRelSize: number
}

const STICKY_MS = 1000
/** How much being the previous choice is worth. Above 1; small enough that someone clearly larger still wins. */
const STICKY_BONUS = 1.35
/** A figure at the very edge of the picture scores this much less than one in the middle. */
const EDGE_PENALTY = 0.4

export class PersonPicker {
  private last: { x: number; y: number; t: number } | null = null

  constructor(private readonly options: PersonPickerOptions = { otherRelSize: 0.6 }) {}

  reset(): void {
    this.last = null
  }

  choose(poses: readonly (readonly Landmark[])[], aspect: number, t: number): PersonChoice {
    let best = -1
    let bestScore = 0
    const sizes: number[] = []
    const recent = this.last && t - this.last.t < STICKY_MS ? this.last : null

    // The figure the previous choice has most plausibly become: the nearest one, within its own body size.
    let same = -1
    let sameDist = Infinity
    poses.forEach((lm, i) => {
      const size = bodySize(lm, aspect)
      sizes.push(size)
      const c = centre(lm)
      if (!recent || !c || size <= 0) return
      const d = Math.hypot((c.x - recent.x) * aspect, c.y - recent.y)
      if (d < size && d < sameDist) {
        same = i
        sameDist = d
      }
    })

    poses.forEach((lm, i) => {
      const size = sizes[i] ?? 0
      const c = centre(lm)
      if (!c || size <= 0) return
      const offCentre = Math.min(1, Math.abs(c.x - 0.5) * 2)
      let score = size * (1 - EDGE_PENALTY * offCentre)
      if (i === same) score *= STICKY_BONUS
      if (score > bestScore) {
        best = i
        bestScore = score
      }
    })

    if (best < 0) {
      this.last = null
      return { index: null, others: 0 }
    }
    const c = centre(poses[best]!)!
    this.last = { x: c.x, y: c.y, t }
    const mine = sizes[best]!
    let others = 0
    sizes.forEach((size, i) => {
      if (i !== best && size >= this.options.otherRelSize * mine) others++
    })
    return { index: best, others }
  }
}
