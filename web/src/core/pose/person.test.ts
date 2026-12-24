import { describe, expect, it } from 'vitest'
import { synthFrame } from '../testing/synth'
import { PersonPicker, bodySize } from './person'
import type { Landmark } from './types'

const ASPECT = 16 / 9

/** A copy of a figure, shrunk about a point and moved there: a person across the room, or a picture on the wall. */
function placed(lm: readonly Landmark[], scale: number, cx: number, cy: number): Landmark[] {
  const mx = lm.reduce((a, l) => a + l.x, 0) / lm.length
  const my = lm.reduce((a, l) => a + l.y, 0) / lm.length
  return lm.map((l) => ({ ...l, x: cx + (l.x - mx) * scale, y: cy + (l.y - my) * scale }))
}

const person = synthFrame(0, {}).landmarks

describe('PersonPicker', () => {
  it('reports nobody when the detector found nothing', () => {
    expect(new PersonPicker().choose([], ASPECT, 0)).toEqual({ index: null, others: 0 })
  })

  it('follows the person, not a small figure the detector happened to list first', () => {
    // What the first real-camera run showed: a small, still figure low in a corner, listed before the person.
    const background = placed(person, 0.2, 0.13, 0.78)
    const choice = new PersonPicker().choose([background, person], ASPECT, 0)
    expect(choice.index).toBe(1)
    expect(choice.others).toBe(0)
  })

  it('counts a second figure of comparable size as another person', () => {
    const helper = placed(person, 0.9, 0.82, 0.6)
    const choice = new PersonPicker().choose([person, helper], ASPECT, 0)
    expect(choice.index).toBe(0)
    expect(choice.others).toBe(1)
  })

  it('does not count someone far behind as another person', () => {
    const passerBy = placed(person, 0.4, 0.8, 0.5)
    expect(new PersonPicker().choose([person, passerBy], ASPECT, 0).others).toBe(0)
  })

  it('keeps following the same person when two of similar size change places in the list', () => {
    const left = placed(person, 1, 0.36, 0.6)
    const right = placed(person, 1.08, 0.66, 0.6)
    const picker = new PersonPicker()
    // Start with only the one on the left in view, then the slightly larger one appears.
    expect(picker.choose([left], ASPECT, 0).index).toBe(0)
    expect(picker.choose([left, right], ASPECT, 50).index).toBe(0)
    expect(picker.choose([right, left], ASPECT, 100).index).toBe(1)
  })

  it('moves to someone clearly larger', () => {
    const picker = new PersonPicker()
    const small = placed(person, 0.5, 0.4, 0.6)
    expect(picker.choose([small], ASPECT, 0).index).toBe(0)
    expect(picker.choose([small, person], ASPECT, 50).index).toBe(1)
  })

  it('forgets the previous choice after a gap', () => {
    const left = placed(person, 1, 0.3, 0.6)
    const right = placed(person, 1.1, 0.55, 0.6)
    const picker = new PersonPicker()
    picker.choose([left], ASPECT, 0)
    // Two seconds later the stickiness is gone, and the larger, more central figure is chosen.
    expect(picker.choose([left, right], ASPECT, 2000).index).toBe(1)
  })

  it('measures a side-on body by its length when the shoulders are stacked', () => {
    const side = person.map((l) => ({ ...l, x: 0.5 + (l.x - 0.5) * 0.05 }))
    expect(bodySize(side, ASPECT)).toBeGreaterThan(0.6 * bodySize(person, ASPECT))
  })
})
