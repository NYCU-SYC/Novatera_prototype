import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { coachingPoints } from './coaching'
import { EXERCISES } from './exercises'
import { PARAM_DEFS } from './params'

/** The API reads a JSON copy of the exercise library and the parameter table. It must match the source. */
describe('catalog shared with the API', () => {
  const catalog = JSON.parse(readFileSync(join(__dirname, '..', '..', '..', 'api', 'app', 'catalog.json'), 'utf8'))
  it('lists the same exercises at the same versions', () => {
    expect(catalog.exercises.map((e: { id: string; version: number }) => [e.id, e.version])).toEqual(EXERCISES.map((e) => [e.id, e.version]))
    expect(catalog.exercises.map((e: { maxTarget: number }) => e.maxTarget)).toEqual(EXERCISES.map((e) => e.maxTarget))
  })
  it('carries each exercise’s coaching points, which bound what the posture model may say', () => {
    expect(catalog.exercises.map((e: { coaching: unknown }) => e.coaching)).toEqual(EXERCISES.map((e) => JSON.parse(JSON.stringify(coachingPoints(e)))))
    const arm = catalog.exercises.find((e: { id: string }) => e.id === 'arm-abduction')
    expect(arm.coaching.map((c: { id: string }) => c.id)).toEqual(['start', 'move', 'hold', 'return', 'amplitude', 'comp:shrug', 'comp:trunkLean', 'pace'])
  })
  it('lists the same parameters with the same defaults and ranges', () => {
    expect(catalog.params).toEqual(JSON.parse(JSON.stringify(PARAM_DEFS)))
  })
})
