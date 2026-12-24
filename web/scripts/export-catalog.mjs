// Writes the exercise library and the parameter table, which are defined once
// in TypeScript, to a JSON file the API reads. Run with:
//   node --experimental-strip-types scripts/export-catalog.mjs
// A unit test fails if the JSON is out of date.
import { writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const { EXERCISES } = await import(join(root, 'src/core/exercises.ts'))
const { PARAM_DEFS } = await import(join(root, 'src/core/params.ts'))

export function buildCatalog() {
  return {
    exercises: EXERCISES.map((e) => ({
      id: e.id, version: e.version, name: e.name, spokenName: e.spokenName, view: e.view, input: e.input,
      laterality: e.laterality, metric: e.metric, unit: e.unit, recordLabel: e.recordLabel,
      defaultTarget: e.defaultTarget, fallbackRest: e.fallbackRest, maxTarget: e.maxTarget, judged: e.judged,
      reliability: e.reliability, lifeMeaning: e.lifeMeaning, standingPermit: e.standingPermit, regions: e.regions,
      compensations: e.compensations, purpose: e.speech.purpose, start: e.speech.start, steps: e.speech.steps,
    })),
    params: PARAM_DEFS,
  }
}

const target = join(root, '..', 'api', 'app', 'catalog.json')
mkdirSync(dirname(target), { recursive: true })
writeFileSync(target, JSON.stringify(buildCatalog(), null, 2) + '\n')
console.log('wrote', target)
