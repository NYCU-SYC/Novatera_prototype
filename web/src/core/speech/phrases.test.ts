import { describe, expect, it } from 'vitest'
import { EXERCISES } from '../exercises'
import { PHRASES, renderPhrase, spokenLength, type Phrase, type PhraseKey } from './phrases'

const entries = Object.entries(PHRASES) as [PhraseKey, Phrase][]

describe('the phrase library keeps the house rules', () => {
  it.each(entries)('%s is at most 12 characters', (_key, phrase) => {
    expect(spokenLength(phrase.zh)).toBeLessThanOrEqual(12)
  })

  it('keeps short variants to 6 characters', () => {
    for (const [key, phrase] of entries) {
      if (phrase.short) expect(spokenLength(phrase.short), key).toBeLessThanOrEqual(6)
    }
  })

  it('never blames the person, scores them or counts down', () => {
    const banned = ['錯誤', '錯了', '不對', '失敗', '分數', '得分', '逾時', '倒數', '好棒棒', '好乖', '堅持']
    for (const [key, phrase] of entries) {
      for (const word of banned) expect(phrase.zh.includes(word), `${key} contains ${word}`).toBe(false)
    }
  })

  it('keeps every exercise line within the same limits', () => {
    for (const ex of EXERCISES) {
      for (const line of [...ex.speech.purpose, ex.speech.start, ...ex.speech.steps]) {
        expect(spokenLength(line), `${ex.id}: ${line}`).toBeLessThanOrEqual(12)
      }
    }
  })
})

describe('rendering', () => {
  it('fills the name and the count', () => {
    expect(renderPhrase('checkin.greet.morning', { length: 'standard', addressAs: '陳阿嬤' })).toBe('陳阿嬤，早安。')
    expect(renderPhrase('praise.setDone', { length: 'standard', addressAs: '' }, { n: 8 })).toBe('8 下都做完了。')
  })
  it('uses the short wording when asked and falls back when there is none', () => {
    expect(renderPhrase('cue.shrug', { length: 'short', addressAs: '' })).toBe('肩膀放鬆。')
    expect(renderPhrase('rest.start', { length: 'short', addressAs: '' })).toBe('休息一下，喝口水。')
  })
})
