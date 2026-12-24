import { describe, expect, it } from 'vitest'
import { SpeechQueue } from './queue'

/** A speech output whose lines finish only when the test says so. */
function rig() {
  let t = 0
  const active: { text: string; done: () => void }[] = []
  const started: string[] = []
  let cancels = 0
  const q = new SpeechQueue(
    {
      speak: (text) =>
        new Promise<void>((resolve) => {
          started.push(text)
          active.push({ text, done: resolve })
        }),
      cancel: () => {
        cancels += 1
        active.splice(0).forEach((a) => a.done())
      },
    },
    () => t,
    async () => undefined,
  )
  const settle = async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve()
  }
  return {
    q,
    started,
    get cancels() {
      return cancels
    },
    at: (ms: number) => (t = ms),
    finish: async () => {
      active.shift()?.done()
      await settle()
    },
    settle,
  }
}

describe('one voice, one line at a time', () => {
  it('never overlaps two lines', async () => {
    const r = rig()
    r.q.say({ text: '坐正。', priority: 'instruction' })
    r.q.say({ text: '我們開始。', priority: 'instruction' })
    await r.settle()
    expect(r.started).toEqual(['坐正。'])
    expect(r.q.state).toMatchObject({ caption: '坐正。', speaking: true, idleSince: null })
    await r.finish()
    expect(r.started).toEqual(['坐正。', '我們開始。'])
    await r.finish()
    expect(r.q.state.speaking).toBe(false)
    expect(r.q.state.idleSince).toBe(0)
  })

  it('lets a safety line cut in and drops what was waiting', async () => {
    const r = rig()
    r.q.say({ text: '慢慢放下來。', priority: 'instruction' })
    r.q.say({ text: '這一下很穩。', priority: 'feedback' })
    await r.settle()
    r.q.say({ text: '先停下來。', priority: 'safety' })
    await r.settle()
    expect(r.cancels).toBe(1)
    expect(r.started).toEqual(['慢慢放下來。', '先停下來。'])
    await r.finish()
    expect(r.started).toHaveLength(2)
    expect(r.q.state.idleSince).not.toBeNull()
  })

  it('does not let feedback interrupt an instruction, and drops it once it has gone stale', async () => {
    const r = rig()
    r.q.say({ text: '雙手慢慢往旁邊舉。', priority: 'instruction' })
    await r.settle()
    r.q.say({ text: '肩膀放鬆。', priority: 'feedback' })
    await r.settle()
    expect(r.cancels).toBe(0)
    r.at(4000)
    await r.finish()
    expect(r.started).toEqual(['雙手慢慢往旁邊舉。'])
  })

  it('says feedback that can still be said promptly', async () => {
    const r = rig()
    r.q.say({ text: '停一下。', priority: 'instruction' })
    await r.settle()
    r.q.say({ text: '對，就是這樣。', priority: 'feedback' })
    r.at(1200)
    await r.finish()
    expect(r.started).toEqual(['停一下。', '對，就是這樣。'])
  })

  it('keeps the caption on screen briefly after the line ends', async () => {
    const r = rig()
    r.q.say({ text: '休息一下，喝口水。', priority: 'instruction' })
    await r.settle()
    r.at(2000)
    await r.finish()
    r.at(3000)
    expect(r.q.state.caption).toBe('休息一下，喝口水。')
    r.at(4500)
    expect(r.q.state.caption).toBeNull()
  })

  it('reports each line as it starts, so the feedback budget sees every voice', async () => {
    const r = rig()
    const seen: string[] = []
    r.q.onSpoken((_t, line) => seen.push(line.text))
    r.q.say({ text: '預備。', priority: 'instruction' })
    await r.settle()
    await r.finish()
    expect(seen).toEqual(['預備。'])
  })

  it('goes quiet when cleared on a stage change', async () => {
    const r = rig()
    r.q.say({ text: '第一句。', priority: 'instruction' })
    r.q.say({ text: '第二句。', priority: 'instruction' })
    await r.settle()
    r.q.clear()
    await r.settle()
    expect(r.started).toEqual(['第一句。'])
    expect(r.q.state.speaking).toBe(false)
  })
})
