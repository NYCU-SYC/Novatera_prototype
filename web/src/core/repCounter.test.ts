import { describe, expect, it } from 'vitest'
import { DEFAULT_PARAMS } from './params'
import { RepCounter, type RepResult } from './repCounter'
import { cycleValue } from './testing/synth'

const FPS = 30
const STEP = 1000 / FPS

/** Runs `reps` up-hold-down cycles through a counter and returns what it reported. */
function run(
  counter: RepCounter,
  opts: { reps: number; rest: number; peak: number; up?: number; hold?: number; down?: number; pause?: number; noise?: number; start?: number },
  values: (v: number) => { left?: number | null; right?: number | null } = (v) => ({ left: v, right: v }),
) {
  const up = opts.up ?? 3000
  const hold = opts.hold ?? 1000
  const down = opts.down ?? 3000
  const pause = opts.pause ?? 1500
  const cycle = up + hold + down + pause
  const results: RepResult[] = []
  let t = opts.start ?? 0
  const end = t + cycle * opts.reps + 500
  let i = 0
  let last = counter.update({ t, values: values(opts.rest), usable: true })
  for (; t < end; t += STEP, i++) {
    const within = (t - (opts.start ?? 0)) % cycle
    const jitter = opts.noise ? Math.sin(i * 12.9898) * opts.noise : 0
    const v = cycleValue(within, opts.rest, opts.peak, up, hold, down) + jitter
    last = counter.update({ t, values: values(v), usable: true })
    if (last.finished) results.push(last.finished)
  }
  return { results, last, t }
}

const bilateral = (target = 80, rest = 15, safeMax?: number) =>
  new RepCounter(DEFAULT_PARAMS, {
    laterality: 'bilateral',
    targets: { left: { rest, target, safeMax }, right: { rest, target, safeMax } },
  })

describe('counting', () => {
  it('counts each full movement once', () => {
    const { results, last } = run(bilateral(), { reps: 8, rest: 15, peak: 82 })
    expect(results).toHaveLength(8)
    expect(last.count).toBe(8)
    expect(results.every((r) => r.grade === 'achieved' && r.verified)).toBe(true)
  })

  it('is not thrown by sensor jitter', () => {
    const { results } = run(bilateral(), { reps: 6, rest: 15, peak: 82, noise: 2.5 })
    expect(results).toHaveLength(6)
  })

  it('does not count fidgeting near the start position', () => {
    const { results } = run(bilateral(), { reps: 6, rest: 15, peak: 27 })
    expect(results).toHaveLength(0)
  })

  it('does not count a twitch too short to be a movement', () => {
    const { results } = run(bilateral(), { reps: 4, rest: 15, peak: 82, up: 150, hold: 50, down: 150 })
    expect(results).toHaveLength(0)
  })

  it('reports the peak and the up and down times', () => {
    const { results } = run(bilateral(), { reps: 1, rest: 15, peak: 78, up: 2500, hold: 800, down: 2800 })
    const r = results[0]!
    expect(r.peak.left).toBeCloseTo(78, 0)
    expect(r.side).toBe('both')
    expect(r.durationMs).toBeGreaterThan(4000)
    expect(r.durationMs).toBeLessThan(6500)
    expect(r.upMs).toBeLessThan(r.durationMs)
  })
})

describe('grading against the person’s own target', () => {
  it.each([
    [82, 'achieved'],
    [74, 'achieved'], // 59 of 65 is 91%
    [66, 'near'],
    [52, 'below'],
  ] as const)('a peak of %i degrees is %s', (peak, grade) => {
    const { results } = run(bilateral(), { reps: 2, rest: 15, peak })
    expect(results[0]!.grade).toBe(grade)
  })

  it('lets the weaker side decide in a bilateral exercise', () => {
    const { results } = run(bilateral(), { reps: 2, rest: 15, peak: 82 }, (v) => ({ left: v, right: 15 + (v - 15) * 0.75 }))
    expect(results[0]!.grade).toBe('near')
  })

  it('grades each side against its own target, so a weaker side is not held to the stronger one', () => {
    const c = new RepCounter(DEFAULT_PARAMS, {
      laterality: 'bilateral',
      targets: { left: { rest: 15, target: 80 }, right: { rest: 15, target: 50 } },
    })
    const { results } = run(c, { reps: 2, rest: 15, peak: 80 }, (v) => ({ left: v, right: 15 + (v - 15) * (35 / 65) }))
    expect(results[0]!.grade).toBe('achieved')
  })

  it('flags a rep that went past the safe range', () => {
    const { results } = run(bilateral(80, 15, 100), { reps: 1, rest: 15, peak: 112 })
    expect(results[0]!.overSafeMax).toBe(true)
    expect(run(bilateral(80, 15, 100), { reps: 1, rest: 15, peak: 90 }).results[0]!.overSafeMax).toBe(false)
  })

  it('flags a rep done much faster than the prescribed pace', () => {
    expect(run(bilateral(), { reps: 1, rest: 15, peak: 82, up: 900, hold: 100, down: 900 }).results[0]!.tooFast).toBe(true)
    expect(run(bilateral(), { reps: 1, rest: 15, peak: 82 }).results[0]!.tooFast).toBe(false)
  })
})

describe('when tracking is lost', () => {
  it('records a rep with a blind moment as unverified and does not count it', () => {
    const c = bilateral()
    const results: RepResult[] = []
    let count = 0
    for (let t = 0; t < 9000; t += STEP) {
      const v = cycleValue(t, 15, 82, 3000, 1000, 3000)
      const usable = !(t > 3200 && t < 3700)
      const s = c.update({ t, values: { left: v, right: v }, usable })
      if (s.finished) results.push(s.finished)
      count = s.count
    }
    expect(results).toHaveLength(1)
    expect(results[0]!.verified).toBe(false)
    expect(count).toBe(0)
  })

  it('drops the rep after a long blind spell and counts the next one normally', () => {
    const c = bilateral()
    let count = 0
    for (let t = 0; t < 6000; t += STEP) {
      const v = cycleValue(t, 15, 82, 3000, 1000, 3000)
      count = c.update({ t, values: { left: v, right: v }, usable: t < 2000 || t > 5500 }).count
    }
    expect(count).toBe(0)
    const after = run(c, { reps: 2, rest: 15, peak: 82, start: 9000 })
    expect(after.last.count).toBe(2)
  })

  it('waits when one arm of a bilateral exercise cannot be measured', () => {
    const { results } = run(bilateral(), { reps: 2, rest: 15, peak: 82 }, (v) => ({ left: v, right: null }))
    expect(results).toHaveLength(0)
  })
})

describe('resting pose above the recorded neutral', () => {
  it('still counts when the person rests with the arms higher than at calibration', () => {
    // Neutral was 15 degrees, but today the hands rest on the armrests at 38.
    const { results } = run(bilateral(), { reps: 5, rest: 38, peak: 82 })
    expect(results).toHaveLength(5)
  })
})

describe('alternating exercises', () => {
  it('attributes each rep to the side that moved', () => {
    const c = new RepCounter(DEFAULT_PARAMS, {
      laterality: 'alternating',
      targets: { left: { rest: 0, target: 0.1 }, right: { rest: 0, target: 0.1 } },
    })
    const sides: string[] = []
    const cycle = 2600
    for (let t = 0; t < cycle * 6; t += STEP) {
      const k = Math.floor(t / cycle)
      const v = cycleValue(t % cycle, 0, 0.11, 900, 300, 900)
      const s = c.update({ t, values: k % 2 === 0 ? { left: v, right: 0 } : { left: 0, right: v }, usable: true })
      if (s.finished) sides.push(s.finished.side)
    }
    expect(sides).toEqual(['left', 'right', 'left', 'right', 'left', 'right'])
  })
})

describe('idle time', () => {
  it('grows while the person does nothing and resets on movement', () => {
    const c = bilateral()
    let s = c.update({ t: 0, values: { left: 15, right: 15 }, usable: true })
    for (let t = STEP; t <= 9000; t += STEP) s = c.update({ t, values: { left: 15, right: 15 }, usable: true })
    expect(s.idleMs).toBeGreaterThanOrEqual(8000)
    const after = run(c, { reps: 1, rest: 15, peak: 82, start: 9100, pause: 200 })
    expect(after.last.idleMs).toBeLessThan(2500)
  })
})
