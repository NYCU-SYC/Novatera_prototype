import { describe, expect, it } from 'vitest'
import { EXERCISES, groupByView, requireExercise } from './exercises'
import { cuePhrase } from './feedback'
import { PHRASES } from './speech/phrases'

describe('exercise library', () => {
  it('holds the twelve MVP exercises with unique ids', () => {
    expect(EXERCISES).toHaveLength(12)
    expect(new Set(EXERCISES.map((e) => e.id)).size).toBe(12)
  })

  it('keeps every default target inside the allowed range and above rest', () => {
    for (const e of EXERCISES) {
      expect(e.defaultTarget, e.id).toBeGreaterThan(e.fallbackRest)
      expect(e.defaultTarget, e.id).toBeLessThanOrEqual(e.maxTarget)
    }
  })

  it('has an approved phrase for every cue an exercise can raise', () => {
    for (const e of EXERCISES) {
      for (const c of e.compensations) {
        const key = cuePhrase(`comp:${c.id}`, e.metric)
        expect(key && key in PHRASES, `${e.id} ${c.id}`).toBe(true)
      }
      if (e.judged) expect(cuePhrase('amplitude', e.metric), e.id).not.toBeNull()
    }
  })

  it('only the sit-to-stand needs a standing permit', () => {
    expect(EXERCISES.filter((e) => e.standingPermit).map((e) => e.id)).toEqual(['sit-to-stand'])
  })

  it('throws on an unknown id instead of running an undefined exercise', () => {
    expect(() => requireExercise('moonwalk')).toThrow()
  })
})

describe('camera views are grouped so the chair turns once', () => {
  it('moves side-view exercises to the end and keeps the therapist’s order within a view', () => {
    const plan = ['arm-abduction', 'arm-flexion', 'hand-to-head', 'knee-extension', 'seated-marching'].map((exerciseId) => ({ exerciseId }))
    expect(groupByView(plan).map((p) => p.exerciseId)).toEqual([
      'arm-abduction', 'hand-to-head', 'seated-marching', 'arm-flexion', 'knee-extension',
    ])
  })
})
