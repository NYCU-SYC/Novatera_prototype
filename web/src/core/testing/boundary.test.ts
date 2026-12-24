import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Synthetic poses exist to test rules. They must never reach a screen an
 * elder, a therapist or a family sees. The only production-side file allowed
 * to load them is the clearly labelled replay harness.
 */
const SRC = join(__dirname, '..', '..')
const ALLOWED = new Set(['perception/replaySource.ts', 'core/session/harness.ts'])

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name)
    return statSync(full).isDirectory() ? walk(full) : [full]
  })
}

describe('test fixtures stay out of the product', () => {
  it('nothing but tests and the replay harness imports core/testing', () => {
    const offenders = walk(SRC)
      .filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.(ts|tsx)$/.test(f))
      .filter((f) => !f.includes(`${join('core', 'testing')}`))
      .filter((f) => /from ['"][^'"]*testing\/(synth|fixtures)/.test(readFileSync(f, 'utf8')))
      .map((f) => relative(SRC, f))
      .filter((f) => !ALLOWED.has(f))
    expect(offenders).toEqual([])
  })
})
