import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_PARAMS } from '@/core/params'
import type { SpeechLine } from '@/core/speech/queue'
import { synthFrame } from '@/core/testing/synth'
import { homeActor, type HomeActorOptions } from '@/perception/replaySource'
import type { PoseSource } from '@/perception/source'
import { HomeCoach } from './coach'
import { HomeSession } from './engine/session'
import type { HomePlan, HomeView } from './engine/types'

/**
 * The plumbing between the session and the local vision model, with the model's HTTP answers faked.
 * This shows when the coach asks, what it sends, and what becomes of each kind of answer. It says
 * nothing about what a real model sees.
 */
const PLAN: HomePlan = { id: 't', name: '測試', blurb: '', area: 'arms', minutes: 1, items: [{ exerciseId: 'arm-abduction', reps: 4, sets: 2, restSeconds: 12 }] }
const STEP = 1000 / 30

interface Call { url: string; body: { mode?: string; exerciseId?: string; image?: string; facts?: Record<string, unknown> } }

function world(actorOpts: HomeActorOptions, answer: (call: Call) => unknown, kind: 'camera' | 'replay' | 'none' = 'camera', warmup?: Record<string, unknown>) {
  const calls: Call[] = []
  const said: SpeechLine[] = []
  let clock = 1000
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  vi.stubGlobal('fetch', async (url: string, init?: { body?: string }) => {
    const call: Call = { url, body: init?.body ? JSON.parse(init.body) : {} }
    calls.push(call)
    const out = url.endsWith('/coach') ? { available: true, checked: false, model: 'test-vlm', reason: null } : url.endsWith('/warmup') ? (warmup ?? { ok: true, model: 'test-vlm', note: null }) : answer(call)
    return { ok: true, json: async () => out }
  })
  const session = new HomeSession(
    { plan: PLAN, addressAs: '', cueFrequency: 'standard', sessionsCompleted: 5, targetFactor: 1, demo: false, simulated: false, params: DEFAULT_PARAMS },
    { say: (l) => said.push(l), speechIdle: () => true, sound: () => undefined, wallClock: () => 0, onPeak: () => coach.notePeak() },
  )
  const source = { kind, video: null } as unknown as PoseSource
  const coach: HomeCoach = new HomeCoach(session, source, () => undefined, () => 'data:image/jpeg;base64,AAAA')
  const actor = homeActor(() => session.view, actorOpts)
  const run = async (pred: (v: HomeView) => boolean, limitMs = 240_000): Promise<HomeView> => {
    const end = clock + limitMs
    for (;;) {
      clock += STEP
      const pose = actor(clock)
      session.onFrame(pose ? synthFrame(clock, pose) : { t: clock, landmarks: [], aspect: 16 / 9, people: 0 }, 140)
      coach.tick(session.view)
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
      const v = session.view
      if (pred(v)) return v
      if (clock > end) throw new Error(`not reached; at ${v.stage}`)
    }
  }
  return { session, coach, calls, said, run }
}

beforeEach(() => vi.useRealTimers())
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('the home coach and the local model', () => {
  it('looks at the room first, then at the movement, then back over the set, and asks for closing words', async () => {
    const w = world({ shrug: 0.5 }, (call) => {
      if (call.url.endsWith('/summary')) return { text: '今天做了8下，慢慢來就很好。' }
      if (call.body.mode === 'setup') return { source: 'vlm', issue: 'setup:fine', advice: '坐得很好，位置也剛好。', ms: 900, rejected: null, modelView: 'none' }
      if (call.body.mode === 'review') return { source: 'vlm', issue: 'comp:shrug', advice: '下一組肩膀放鬆一點。', ms: 900, rejected: null, modelView: null }
      return { source: 'vlm', issue: 'comp:shrug', advice: '肩膀放鬆一點。', ms: 900, rejected: null, modelView: null }
    })
    await w.coach.init(true)
    expect(w.coach.status).toEqual({ state: 'ready', model: 'test-vlm', reason: null, note: null })
    const end = await w.run((v) => v.stage === 'done')
    const looks = w.calls.filter((c) => c.url.endsWith('/look'))
    expect(looks[0]!.body.mode).toBe('setup')
    expect(looks.some((c) => c.body.mode === 'rep')).toBe(true)
    expect(looks.filter((c) => c.body.mode === 'review')).toHaveLength(1)
    // What goes to the model: one small picture and the rules' own facts. No name, no history.
    const rep = looks.find((c) => c.body.mode === 'rep')!
    expect(rep.body.exerciseId).toBe('arm-abduction')
    expect(Object.keys(rep.body).sort()).toEqual(['exerciseId', 'facts', 'image', 'mode'])
    expect(Object.keys(rep.body.facts!).sort()).toEqual(['lagging', 'ruleCue', 'sides', 'step'])
    const review = looks.find((c) => c.body.mode === 'review')!
    expect(review.body.facts).toMatchObject({ reps: 4, issues: expect.arrayContaining(['comp:shrug']) })
    // What the person heard from it, each logged with where it came from.
    const kinds = end.result!.coach.map((c) => `${c.kind}:${c.source}`)
    expect(kinds).toContain('setup:vlm')
    expect(kinds).toContain('reminder:vlm')
    expect(kinds).toContain('review:vlm')
    expect(w.said.map((l) => l.text)).toEqual(expect.arrayContaining(['肩膀放鬆一點。', '下一組肩膀放鬆一點。']))
    expect(w.coach.stats.saidByModel).toBeGreaterThanOrEqual(3)
    expect(await w.coach.summary(end.result!)).toBe('今天做了8下，慢慢來就很好。')
    const sent = w.calls.find((c) => c.url.endsWith('/summary'))!.body.facts as Record<string, unknown>
    expect(sent).toMatchObject({ reps: 8 })
    expect(JSON.stringify(sent)).not.toContain('image')
  })

  it('says nothing when the model points at something the rules do not see', async () => {
    const w = world({}, (call) => (call.body.mode === 'rep' ? { source: 'vlm', issue: 'comp:shrug', advice: '肩膀放鬆一點。', ms: 900, rejected: null, modelView: null } : { source: 'none', issue: null, advice: null, ms: 900, rejected: null, modelView: 'none' }))
    await w.coach.init(true)
    const end = await w.run((v) => v.stage === 'done')
    expect(w.coach.stats.rulesDisagreed).toBeGreaterThan(0)
    expect(w.coach.stats.saidByModel).toBe(0)
    expect(end.result!.coach).toEqual([])
    expect(w.said.some((l) => l.text.includes('肩膀放鬆'))).toBe(false)
    // Nothing recorded in the set, so no review was asked for either.
    expect(w.calls.filter((c) => c.body.mode === 'review')).toHaveLength(0)
  })

  it('carries on by the rules alone when the model does not answer', async () => {
    const w = world({ shrug: 0.5 }, () => {
      throw new Error('model is down')
    })
    await w.coach.init(true)
    const end = await w.run((v) => v.stage === 'done')
    expect(end.result!.endReason).toBe('completed')
    expect(end.result!.totals.reps).toBe(8)
    expect(w.coach.stats.failed).toBeGreaterThan(0)
    expect(end.result!.coach).toEqual([])
    // The rules still said their own fixed sentence about the shoulders.
    expect(w.said.some((l) => l.text.includes('肩膀放鬆'))).toBe(true)
    expect(await w.coach.summary(end.result!)).toBeNull()
  })

  it('is never asked about the stand-in figure, or when switched off', async () => {
    const drawn = world({ shrug: 0.5 }, () => ({}), 'replay')
    await drawn.coach.init(true)
    expect(drawn.coach.status.state).toBe('off')
    await drawn.run((v) => v.stage === 'rest')
    expect(drawn.calls).toEqual([])
    const off = world({ shrug: 0.5 }, () => ({}))
    await off.coach.init(false)
    await off.run((v) => v.stage === 'rest')
    expect(off.calls).toEqual([])
  })

  it('says so when no model is installed', async () => {
    const w = world({}, () => ({}))
    vi.stubGlobal('fetch', async () => ({ ok: true, json: async () => ({ available: false, model: null, reason: '這台電腦還沒有安裝本機視覺模型（執行 scripts/setup-vlm.sh）' }) }))
    await w.coach.init(true)
    expect(w.coach.status.state).toBe('unavailable')
    expect(w.coach.status.reason).toContain('還沒有安裝')
  })

  it('does not pose as a watching coach when the model is installed but cannot answer in time', async () => {
    const w = world({}, () => ({ source: 'vlm', issue: 'amplitude', advice: '手再抬高一點' }), 'camera', { ok: false, model: null, reason: '設定的 AI 模型（slow-thinker）會先寫一長段推理，來不及在幾秒內回答', fix: '改用可以即時回答的模型：bash scripts/setup-vlm.sh good-vlm' })
    await w.coach.init(true)
    expect(w.coach.status).toMatchObject({ state: 'unavailable', model: null, reason: '設定的 AI 模型（slow-thinker）會先寫一長段推理，來不及在幾秒內回答', fix: '改用可以即時回答的模型：bash scripts/setup-vlm.sh good-vlm' })
    await w.run((v) => v.stage === 'done')
    // The session ran by the rules alone; the model was never shown a picture.
    expect(w.calls.filter((c) => c.url.endsWith('/look'))).toHaveLength(0)
    expect(w.said.some((l) => l.text === '手再抬高一點')).toBe(false)
  })

  it('says which model is answering when it is not the configured one', async () => {
    const note = '設定的模型 slow-thinker 會先寫一長段推理，來不及在幾秒內回答，所以改用這台電腦上已經安裝的 good-vlm'
    const w = world({}, () => ({ source: 'none', issue: null, advice: null, ms: 1, rejected: null, modelView: 'none' }), 'camera', { ok: true, model: 'good-vlm', note })
    await w.coach.init(true)
    expect(w.coach.status).toEqual({ state: 'ready', model: 'good-vlm', reason: null, note })
  })

  it('is off, and says why, in a session with no camera', async () => {
    const w = world({}, () => ({}), 'none')
    await w.coach.init(true)
    expect(w.coach.status).toMatchObject({ state: 'off', reason: '這一次沒有用鏡頭' })
    expect(w.calls).toHaveLength(0)
  })
})
