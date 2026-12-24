import { describe, expect, it } from 'vitest'
import { DEFAULT_PARAMS } from '@/core/params'
import { LM, type PoseFrame } from '@/core/pose/types'
import type { SpeechLine } from '@/core/speech/queue'
import { synthFrame } from '@/core/testing/synth'
import { homeActor, type HomeActorOptions } from '@/perception/replaySource'
import { demoPlan, HOME_PLANS } from './plans'
import { HomeSession, type HomeSessionOptions } from './session'
import type { HomePlan, HomeView } from './types'

/**
 * These tests drive the home session with the geometric stand-in figure. They
 * show that the flow and the rules behave as designed. They say nothing about
 * how well a pose model reads a real person.
 */
const STEP = 1000 / 30

function hipsHidden(frame: PoseFrame): PoseFrame {
  return { ...frame, landmarks: frame.landmarks.map((lm, i) => (i === LM.leftHip || i === LM.rightHip || i >= LM.leftKnee ? { ...lm, y: 1.08, visibility: 0.1 } : lm)) }
}

function setup(plan: HomePlan, over: Partial<HomeSessionOptions> = {}, actorOpts: HomeActorOptions = {}, mod: (f: PoseFrame, t: number) => PoseFrame = (f) => f) {
  const said: SpeechLine[] = []
  const sounds: string[] = []
  let peaks = 0
  let t = 1000
  const session = new HomeSession(
    { plan, addressAs: '阿嬤', cueFrequency: 'standard', sessionsCompleted: 5, targetFactor: 1, demo: false, simulated: true, params: DEFAULT_PARAMS, ...over },
    { say: (l) => said.push(l), speechIdle: () => true, sound: (k) => sounds.push(k), wallClock: () => 1_800_000_000_000, onPeak: () => (peaks += 1) },
  )
  const actor = homeActor(() => session.view, actorOpts)
  const stages: string[] = []
  const step = (): HomeView => {
    t += STEP
    const pose = actor(t)
    session.onFrame(pose ? mod(synthFrame(t, pose), t) : { t, landmarks: [], aspect: 16 / 9, people: 0 }, 140)
    const v = session.view
    const tag = v.paused ? `paused:${v.paused.reason}` : v.stage
    if (stages[stages.length - 1] !== tag) stages.push(tag)
    return v
  }
  const until = (pred: (v: HomeView) => boolean, limitMs = 900_000): HomeView => {
    const end = t + limitMs
    let v = step()
    while (!pred(v)) {
      if (t > end) throw new Error(`not reached within ${limitMs} ms; at ${v.paused ? 'paused' : v.stage}, count ${v.exercise?.count}`)
      v = step()
    }
    return v
  }
  return { session, said, sounds, stages, step, until, time: () => t - 1000, peaks: () => peaks }
}

const SHORT: HomePlan = { id: 't', name: '測試', blurb: '', area: 'arms', minutes: 1, items: [{ exerciseId: 'arm-abduction', reps: 3, sets: 2, restSeconds: 8 }, { exerciseId: 'hand-to-head', reps: 2, sets: 1, restSeconds: 8 }] }
const done = (v: HomeView) => v.stage === 'done' || v.stage === 'stopped'

describe('a session at home', () => {
  it('runs from the position check to the result without anyone else', () => {
    const s = setup(SHORT)
    const v = s.until(done)
    const r = v.result!
    expect(s.stages).toEqual(['setup', 'intro', 'ready', 'training', 'rest', 'ready', 'training', 'rest', 'intro', 'ready', 'training', 'done'])
    expect(r.endReason).toBe('completed')
    expect(r.totals).toMatchObject({ reps: 10, goal: 10, reached: 10, steady: 10, paced: 10, led: 0 })
    expect(r.exercises.map((e) => [e.id, e.reps, e.setsDone])).toEqual([['arm-abduction', 6, 2], ['hand-to-head', 4, 1]])
    expect(r.summary).toEqual({ headline: '10 下都做到位了。', tip: '動作很穩，照這樣繼續就好。', source: 'template' })
    const text = s.said.map((l) => l.text)
    expect(text[0]).toBe('請坐好，讓我看到您的肩膀和兩隻手。')
    expect(text).toContain('接下來是手摸頭頂。')
    expect(text[text.length - 1]).toBe('阿嬤，今天的運動做完了，辛苦了。')
    expect(s.sounds.filter((k) => k === 'rep')).toHaveLength(10)
    expect(s.peaks()).toBeGreaterThanOrEqual(10)
    // Progress is said in repetitions done, and ends full.
    expect(v.progress).toMatchObject({ done: 10, total: 10, remainingMs: 0 })
  })

  it('every offered routine can be completed, inside its stated length', () => {
    for (const plan of HOME_PLANS) {
      const s = setup(plan)
      const v = s.until(done, 20 * 60_000)
      expect(v.result!.endReason, plan.id).toBe('completed')
      expect(v.result!.totals.reps, plan.id).toBe(v.result!.totals.goal)
      expect(s.time() / 60_000, plan.id).toBeLessThan(plan.minutes + 1.5)
      expect(Math.max(...plan.items.map((i) => i.reps)), plan.id).toBeLessThanOrEqual(12)
      expect(Math.max(...plan.items.map((i) => i.sets)), plan.id).toBeLessThanOrEqual(3)
    }
  })

  it('counts from the shoulders and arms when the hips are out of the picture', () => {
    const s = setup({ ...SHORT, items: [SHORT.items[0]!] }, {}, {}, hipsHidden)
    const v = s.until(done)
    expect(v.result!.framing).toBe('upper')
    expect(v.result!.totals).toMatchObject({ reps: 6, reached: 6 })
    expect(s.said.map((l) => l.text)).toContain('這個距離可以，我看您的上半身。')
  })

  it('asks for more room when an exercise needs the hips, and offers to lead when that does not work', () => {
    const plan: HomePlan = { ...SHORT, items: [{ exerciseId: 'trunk-side-bend', reps: 2, sets: 1, restSeconds: 5 }] }
    const s = setup(plan, {}, {}, hipsHidden)
    let v = s.until((x) => x.setup?.hint != null)
    expect(v.setup).toMatchObject({ needsFull: true, framing: 'fail', hint: '這個動作要看到腰，請坐遠一點。' })
    v = s.until((x) => Boolean(x.setup?.stuck))
    expect(v.stage).toBe('setup')
    expect(s.time()).toBeGreaterThan(24_000)
    s.session.followAlongNow()
    v = s.until(done)
    // Led, not judged: nothing is reported as done properly.
    expect(v.result).toMatchObject({ followAlong: true, endReason: 'completed' })
    expect(v.result!.totals).toMatchObject({ reps: 0, reached: 0, led: 4 })
    expect(v.result!.summary.headline).toBe('跟著做了 4 下。')
  })

  it('waits when the person leaves the picture, and carries on from the same count when they are back', () => {
    const s = setup({ ...SHORT, items: [{ exerciseId: 'arm-abduction', reps: 4, sets: 1, restSeconds: 5 }] }, {}, { leaveAfterMs: 8000, awayMs: 9000 })
    const away = s.until((v) => v.paused?.reason === 'absent')
    const countWhenLeft = away.exercise!.count
    expect(countWhenLeft).toBeGreaterThan(0)
    const v = s.until(done)
    expect(s.stages).toContain('paused:absent')
    expect(v.result!.totals.reps).toBe(4)
    const text = s.said.map((l) => l.text)
    expect(text).toContain('我沒看到您。回到鏡頭前，就會繼續。')
    expect(text).toContain('歡迎回來，我們繼續。')
  })

  it('ends by itself when nobody comes back', () => {
    const s = setup({ ...SHORT, items: [SHORT.items[0]!] }, {}, { leaveAfterMs: 6000, awayMs: 10 * 60_000 })
    const v = s.until(done, 5 * 60_000)
    expect(v.result!.endReason).toBe('absent')
    expect(v.stage).toBe('stopped')
  })

  it('stops at once when the person says they do not feel well, and keeps what was done', () => {
    const s = setup(SHORT)
    s.until((v) => v.stage === 'training' && (v.exercise?.count ?? 0) >= 2)
    const before = s.said.length
    s.session.stop('discomfort')
    const v = s.session.view
    expect(v.stage).toBe('stopped')
    expect(s.said[before]).toEqual({ text: '好，我們先停下來。請慢慢坐好，深呼吸。', priority: 'safety' })
    expect(v.result).toMatchObject({ endReason: 'discomfort' })
    expect(v.result!.totals.reps).toBe(2)
    // Nothing more happens afterwards.
    for (let i = 0; i < 300; i++) s.step()
    expect(s.session.view.stage).toBe('stopped')
    expect(s.said.slice(before + 1).map((l) => l.text)).toEqual([])
  })

  it('pauses and resumes at the person\'s word, and when the page is covered', () => {
    const s = setup({ ...SHORT, items: [{ exerciseId: 'arm-abduction', reps: 4, sets: 1, restSeconds: 5 }] })
    s.until((v) => (v.exercise?.count ?? 0) >= 1)
    s.session.pause()
    for (let i = 0; i < 200; i++) s.step()
    expect(s.session.view).toMatchObject({ paused: { reason: 'user' }, stage: 'training' })
    expect(s.session.view.exercise!.count).toBe(1)
    s.session.resume()
    s.until((v) => (v.exercise?.count ?? 0) >= 2)
    s.session.hidden(true)
    for (let i = 0; i < 60; i++) s.step()
    expect(s.session.view.paused?.reason).toBe('hidden')
    s.session.hidden(false)
    const v = s.until(done)
    expect(v.result!.totals.reps).toBe(4)
    expect(s.stages.filter((x) => x.startsWith('paused'))).toEqual(['paused:user', 'paused:hidden'])
  })

  it('shows what to put right, and reports it afterwards in the exercise\'s own words', () => {
    const s = setup({ ...SHORT, items: [{ exerciseId: 'arm-abduction', reps: 4, sets: 1, restSeconds: 5 }] }, {}, { shrug: 0.5 })
    const mid = s.until((v) => v.exercise?.cue === 'comp:shrug' || v.exercise?.guide?.fix === 'comp:shrug')
    expect(mid.stage).toBe('training')
    const v = s.until(done)
    expect(v.result!.totals.steady).toBeLessThan(v.result!.totals.reps)
    expect(v.result!.exercises[0]!.topCue).toBe('comp:shrug')
    expect(v.result!.summary.tip).toBe('下次可以留意：肩膀放鬆，不要聳起來。')
    expect(s.said.some((l) => l.text.includes('肩膀放鬆'))).toBe(true)
  })

  it('says so plainly when the movement stopped short of the target', () => {
    const s = setup({ ...SHORT, items: [{ exerciseId: 'arm-abduction', reps: 4, sets: 1, restSeconds: 5 }] }, {}, { effort: 0.75 })
    const v = s.until(done)
    const { reps, reached } = v.result!.totals
    expect(reps).toBeGreaterThan(0)
    expect(reached).toBeLessThan(reps)
    expect(v.result!.summary.headline).toBe(`做了 ${reps} 下，其中 ${reached} 下到位。`)
  })

  it('keeps a mark for each repetition of the set in hand, and starts the next set clean', () => {
    const s = setup(SHORT)
    const mid = s.until((v) => v.stage === 'training' && v.exercise!.count === 2)
    expect(mid.exercise!.marks).toEqual(['reached', 'reached'])
    const rest = s.until((v) => v.stage === 'rest')
    expect(rest.exercise!.marks).toEqual([])
    const again = s.until((v) => v.stage === 'training' && v.exercise!.count === 1)
    expect(again.exercise!.marks).toEqual(['reached'])
    // A movement that stops short is still counted, and is marked as short.
    const low = setup({ ...SHORT, items: [{ exerciseId: 'arm-abduction', reps: 3, sets: 1, restSeconds: 8 }] }, {}, { effort: 0.75 })
    const v = low.until((x) => x.stage === 'training' && x.exercise!.count === 2)
    expect(v.exercise!.marks).toEqual(['short', 'short'])
  })

  it('never asks for more than the exercise library\'s own target', () => {
    const easy = setup({ ...SHORT, items: [{ exerciseId: 'arm-abduction', reps: 3, sets: 1, restSeconds: 5 }] }, { targetFactor: 0.8 }, { effort: 0.82 })
    expect(easy.until(done).result!.totals).toMatchObject({ reps: 3, reached: 3 })
    // A factor above 1 is ignored: the same movement that is on target at 1 stays on target.
    const pushed = setup({ ...SHORT, items: [{ exerciseId: 'arm-abduction', reps: 3, sets: 1, restSeconds: 5 }] }, { targetFactor: 1.4 })
    expect(pushed.until(done).result!.totals).toMatchObject({ reps: 3, reached: 3 })
  })
})

describe('a session with no camera at all', () => {
  /** Nothing but the clock: no frame is ever delivered. */
  function clockOnly(plan: HomePlan, over: Partial<HomeSessionOptions> = {}) {
    const said: SpeechLine[] = []
    const sounds: string[] = []
    let t = 1000
    const session = new HomeSession(
      { plan, addressAs: '', cueFrequency: 'standard', sessionsCompleted: 0, targetFactor: 1, demo: false, simulated: false, noPicture: true, params: DEFAULT_PARAMS, ...over },
      { say: (l) => said.push(l), speechIdle: () => true, sound: (k) => sounds.push(k), wallClock: () => 1_800_000_000_000 },
    )
    const stages: string[] = []
    const until = (pred: (v: HomeView) => boolean, limitMs = 900_000): HomeView => {
      const end = t + limitMs
      for (;;) {
        t += 100
        session.tick(t)
        const v = session.view
        const tag = v.paused ? `paused:${v.paused.reason}` : v.stage
        if (stages[stages.length - 1] !== tag) stages.push(tag)
        if (pred(v)) return v
        if (t > end) throw new Error(`not reached; at ${tag}, count ${v.exercise?.count}`)
      }
    }
    return { session, said, sounds, stages, until, time: () => t - 1000 }
  }

  it('leads the whole routine by the clock, judges nothing, and says so in the result', () => {
    const s = clockOnly(SHORT)
    const v = s.until(done)
    const r = v.result!
    // No position check: there is nothing to check a position with.
    expect(s.stages).toEqual(['intro', 'ready', 'training', 'rest', 'ready', 'training', 'rest', 'intro', 'ready', 'training', 'done'])
    expect(r.endReason).toBe('completed')
    expect(r.noPicture).toBe(true)
    expect(r.followAlong).toBe(true)
    expect(r.totals).toMatchObject({ reps: 0, reached: 0, steady: 0, paced: 0, led: 10 })
    expect(r.summary).toEqual({ headline: '跟著做了 10 下。', tip: null, source: 'template' })
    expect(r.coach).toEqual([])
    expect(s.said[0]!.text).toBe('這一次不用鏡頭。請看著畫面上的示範，跟著慢慢做。')
    // A tick for each repetition, so the pace can be heard.
    expect(s.sounds.filter((k) => k === 'rep')).toHaveLength(10)
  })

  it('never claims a repetition reached its target', () => {
    const s = clockOnly(SHORT)
    const v = s.until((x) => x.stage === 'training' && x.exercise!.count === 2)
    expect(v.noPicture).toBe(true)
    expect(v.exercise!.marks).toEqual([])
    expect(v.exercise!.guide).toBeNull()
    expect(v.exercise!.ledPeriodMs).toBeGreaterThan(3000)
    expect(s.session.coachSnapshot().active).toBe(false)
  })

  it('does not count the time spent paused', () => {
    const s = clockOnly({ ...SHORT, items: [{ exerciseId: 'arm-abduction', reps: 4, sets: 1, restSeconds: 8 }] })
    s.until((x) => x.stage === 'training' && x.exercise!.count === 1)
    s.session.pause()
    // A long pause: far longer than the rest of the set would take.
    s.until(() => s.time() > 200_000)
    expect(s.session.view.paused?.reason).toBe('user')
    s.session.resume()
    const back = s.until((x) => x.stage === 'training')
    expect(back.exercise!.count).toBe(1)
    const v = s.until(done)
    expect(v.result!.totals.led).toBe(4)
  })

  it('still stops at once on "I don\'t feel well"', () => {
    const s = clockOnly(SHORT)
    s.until((x) => x.stage === 'training' && x.exercise!.count === 2)
    s.session.stop('discomfort')
    const r = s.session.view.result!
    expect(r.endReason).toBe('discomfort')
    expect(r.totals.led).toBe(2)
    expect(s.said[s.said.length - 1]).toMatchObject({ text: '好，我們先停下來。請慢慢坐好，深呼吸。', priority: 'safety' })
  })
})

describe('the one-minute demonstration', () => {
  it('goes from the position check to the result in under fifty seconds, with the same counting and rules', () => {
    for (const id of ['arm-abduction', 'hand-to-head', 'hand-to-opposite-shoulder'] as const) {
      const s = setup(demoPlan(id), { demo: true })
      const v = s.until(done, 70_000)
      const r = v.result!
      expect(r, id).toMatchObject({ demo: true, endReason: 'completed' })
      expect(r.totals.reps, id).toBe(id === 'arm-abduction' ? 5 : 4)
      expect(r.totals.reached, id).toBe(r.totals.reps)
      expect(s.time(), id).toBeGreaterThan(25_000)
      expect(s.time(), id).toBeLessThan(50_000)
      expect(s.stages, id).toEqual(['setup', 'intro', 'ready', 'training', 'done'])
    }
  })

  it('still finishes on time when the presenter does nothing at all', () => {
    const s = setup(demoPlan('arm-abduction'), { demo: true }, { effort: 0 })
    const v = s.until(done, 70_000)
    expect(s.time()).toBeLessThan(50_000)
    expect(v.result!.totals.reps).toBe(0)
    expect(v.result!.summary.headline).toBe('今天有開始，就很好。')
  })
})

describe('the AI coach at home', () => {
  const one: HomePlan = { ...SHORT, items: [{ exerciseId: 'arm-abduction', reps: 4, sets: 2, restSeconds: 12 }] }

  it('is heard only when the rules see the same thing', () => {
    const steady = setup(one)
    steady.until((v) => v.stage === 'training' && (v.exercise?.count ?? 0) >= 1 && (v.exercise?.progress ?? 0) > 0.5)
    expect(steady.session.coach({ source: 'vlm', issue: 'comp:shrug', text: '肩膀放鬆一點。' })).toBe('rulesDisagree')
    expect(steady.session.view.coach).toBeNull()

    const shrugging = setup(one, {}, { shrug: 0.5 })
    shrugging.until((v) => v.stage === 'training' && (v.exercise?.count ?? 0) >= 1 && (v.exercise?.progress ?? 0) > 0.5)
    expect(shrugging.session.coach({ source: 'vlm', issue: 'comp:shrug', text: '肩膀放鬆一點。' })).toBe('said')
    expect(shrugging.session.view.coach).toMatchObject({ kind: 'reminder', source: 'vlm', text: '肩膀放鬆一點。' })
    expect(shrugging.said[shrugging.said.length - 1]).toEqual({ text: '肩膀放鬆一點。', priority: 'feedback' })
    // Not again straight away, whatever comes back.
    expect(shrugging.session.coach({ source: 'vlm', issue: 'comp:shrug', text: '肩膀放鬆。' })).toBe('notNow')
    const r = shrugging.until(done).result!
    expect(r.coach.filter((c) => c.kind === 'reminder')).toHaveLength(1)
    expect(r.coach[0]).toMatchObject({ source: 'vlm', issue: 'comp:shrug', text: '肩膀放鬆一點。' })
  })

  it('reviews a set during the rest, about something the rules recorded in that set', () => {
    const s = setup(one, {}, { shrug: 0.5 })
    expect(s.session.reviewFacts()).toBeNull()
    s.until((v) => v.stage === 'rest')
    const facts = s.session.reviewFacts()!
    expect(facts).toMatchObject({ exerciseId: 'arm-abduction', set: 1, reps: 4 })
    expect(facts.issues).toContain('comp:shrug')
    expect(s.session.review({ source: 'vlm', issue: 'comp:trunkLean', text: '身體坐正。' })).toBe('rulesDisagree')
    expect(s.session.review({ source: 'vlm', issue: 'comp:shrug', text: '下一組肩膀放鬆一點。' })).toBe('said')
    expect(s.session.view.coach).toMatchObject({ kind: 'review', text: '下一組肩膀放鬆一點。' })
    // One remark per set.
    expect(s.session.reviewFacts()).toBeNull()
    expect(s.until(done).result!.coach.map((c) => c.kind)).toContain('review')
  })

  it('is asked nothing when the person is being led without judging', () => {
    const s = setup({ ...SHORT, items: [{ exerciseId: 'trunk-side-bend', reps: 2, sets: 1, restSeconds: 5 }] }, {}, {}, hipsHidden)
    s.until((v) => Boolean(v.setup?.stuck))
    s.session.followAlongNow()
    s.until((v) => v.stage === 'training')
    expect(s.session.coachSnapshot().active).toBe(false)
    expect(s.session.coach({ source: 'vlm', issue: 'amplitude', text: '再彎一點。' })).toBe('notNow')
  })
})
