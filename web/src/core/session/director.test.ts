import { describe, expect, it } from 'vitest'
import type { PoseFrame } from '../pose/types'
import { synthFrame, type SynthPose } from '../testing/synth'
import { flush, Harness, HAND_UP, makeClient, makePlan, REST_POSE, STEP } from './harness'

/** Feeds hand-made frames, for cases the harness's ordinary poses do not cover. */
async function feed(h: Harness, ms: number, make: (t: number) => PoseFrame): Promise<void> {
  const end = h.t + ms
  while (h.t < end) {
    h.director.onFrame(make(h.t), 140)
    await flush()
    h.t += STEP
  }
}

/** The same pose seen from about arm's length: shoulders fill the width, and everything below the chest is out of the picture. */
function closeUp(t: number, pose: SynthPose): PoseFrame {
  const f = synthFrame(t, pose)
  const ls = f.landmarks[11]!
  const rs = f.landmarks[12]!
  const cx = (ls.x + rs.x) / 2
  const cy = (ls.y + rs.y) / 2
  const k = 2.6
  return {
    ...f,
    landmarks: f.landmarks.map((l) => {
      const y = 0.78 + (l.y - cy) * k
      return { ...l, x: 0.5 + (l.x - cx) * k, y, visibility: y > 1 ? 0.1 : l.visibility }
    }),
  }
}

/** Walks a session from the staff's "start" to the first counted exercise. */
async function toTraining(h: Harness) {
  h.start()
  await h.run(800)
  await toTrainingFrom(h)
}

/** The same walk for a session that has already been started (with its own plan, say). */
async function toTrainingFrom(h: Harness) {
  await h.raiseHand() // check-in
  await h.until((x) => x.director.view.question?.id === 'wellbeing')
  await h.run(600)
  await h.raiseHand()
  await h.until((x) => x.director.view.question?.id === 'pain')
  await h.run(600)
  await h.raiseHand()
  await h.until('positioning')
  await h.until('warmup')
  await h.until('demo')
  await h.until((x) => x.director.view.exercise?.phase === 'try')
  await h.armReps(2)
  await h.until((x) => x.stage === 'training' && x.director.view.exercise?.phase === 'go')
}

describe('a whole session, start to finish', () => {
  it('runs the nine stages in order and saves one record', async () => {
    const h = new Harness()
    expect(h.stage).toBe('standby')
    h.start()
    expect(h.stage).toBe('checkin')
    expect(h.spoken[0]).toBe('王伯伯，早安。')

    await h.run(800)
    await h.raiseHand()
    expect(h.stage).toBe('precheck')
    expect(h.director.view.question).toMatchObject({ id: 'wellbeing', index: 1, total: 2 })

    await h.run(600)
    await h.raiseHand()
    expect(h.director.view.question?.id).toBe('pain')
    await h.run(600)
    await h.raiseHand()
    expect(h.stage).toBe('plan')
    expect(h.director.view.plan?.items.map((i) => i.name)).toEqual(['雙手側舉', '坐著踏步'])
    expect(h.director.view.plan?.items[1]?.detail).toBe('左右各 2 下')

    await h.until('positioning')
    await h.until('warmup')
    expect(h.spoken).toContain('坐正，看前面，維持一下。')
    expect(h.spoken).toContain('好，我看得很清楚。')

    await h.until('demo')
    expect(h.spoken).toContain('接下來是雙手側舉。')
    await h.until((x) => x.director.view.exercise?.phase === 'try')
    expect(h.director.view.exercise?.demoPlay).toBe(2)

    await h.armReps(2)
    await h.until((x) => x.stage === 'training' && x.director.view.exercise?.phase === 'go')
    expect(h.spoken).toContain('預備。')
    expect(h.spoken.at(-1)).toBe('開始。')

    await h.armReps(3)
    expect(h.stage).toBe('rest')
    expect(h.spoken).toContain('休息一下，喝口水。')
    await h.run(7000)
    expect(h.director.view.rest?.canResume).toBe(true)
    await h.raiseHand()
    await h.until((x) => x.stage === 'training' && x.director.view.exercise?.phase === 'go')
    expect(h.director.view.exercise).toMatchObject({ set: 2, sets: 2, count: 0, goal: 3 })

    await h.armReps(3)
    expect(h.stage).toBe('rest')
    expect(h.director.view.rest?.next).toBe('坐著踏步')
    await h.run(7000)
    await h.raiseHand()
    await h.until('demo')
    await h.until((x) => x.director.view.exercise?.phase === 'try')
    await h.marchReps(2)
    await h.until((x) => x.stage === 'training' && x.director.view.exercise?.phase === 'go')
    expect(h.director.view.exercise).toMatchObject({ name: '坐著踏步', goal: 4, index: 2, total: 2 })
    await h.marchReps(4)
    expect(h.stage).toBe('rest')
    await h.run(7000)
    await h.raiseHand()
    expect(h.stage).toBe('cooldown')

    await h.until('summary')
    expect(h.director.view.summary).toMatchObject({ exercises: 2, reps: 10, early: false, lifeGoal: '自己拿櫃子上的碗' })
    expect(h.spoken).toContain('今天做了 2 個動作。')
    expect(h.spoken).toContain('一共 10 下。')
    expect(h.spoken).toContain('這是在練自己拿櫃子上的碗。')

    await h.until('postcheck')
    expect(h.director.view.question).toMatchObject({ id: 'fatigue', index: 1, total: 3 })
    await h.run(500)
    await h.raiseHand()
    expect(h.stage).toBe('standby')

    const r = h.record!
    expect(r).toMatchObject({ clientId: 'c1', planVersion: 3, endReason: 'completed', fatigue: 'none', demo: true, shortened: false })
    expect(r.precheck).toEqual({ wellbeing: 'ok', pain: 'none' })
    expect(r.exercises.map((e) => [e.exerciseId, e.outcome, e.sets.length])).toEqual([
      ['arm-abduction', 'done', 2],
      ['seated-marching', 'done', 1],
    ])
    expect(r.exercises[0]!.sets[0]!.reps).toHaveLength(3)
    expect(r.exercises[0]!.sets[0]!.reps.every((x) => x.grade === 'achieved' && x.verified)).toBe(true)
    expect(r.activeMinutes).toBeGreaterThan(4)
    expect(h.alerts).toEqual([])
  })
})

describe('guidance while the movement is under way', () => {
  it('shows how far there is to go, when the target is reached, and when to come back', async () => {
    const h = new Harness()
    await toTraining(h)
    await h.run(800)
    expect(h.director.view.exercise?.guide).toMatchObject({ step: 'start', reached: false })

    // Half way up, both arms.
    await h.run(1500, { leftArm: 50, rightArm: 50 })
    const half = h.director.view.exercise?.guide
    expect(half?.step).toBe('more')
    expect(half?.sides.left).toBeGreaterThan(0.3)
    expect(half?.sides.left).toBeLessThan(0.8)

    // One arm at the target, the other well short: the weaker side is named.
    await h.run(1200, { leftArm: 84, rightArm: 52 })
    expect(h.director.view.exercise?.guide).toMatchObject({ step: 'more', lagging: 'right', reached: false })

    // Both at the target: hold, then come back. (The pose is smoothed, so the change takes a moment to show.)
    await h.until((x) => x.director.view.exercise?.guide?.reached === true, { leftArm: 86, rightArm: 86 }, 3000)
    expect(h.director.view.exercise?.guide).toMatchObject({ step: 'hold', reached: true, lagging: null })
    await h.run(1500, { leftArm: 86, rightArm: 86 })
    expect(h.director.view.exercise?.guide?.step).toBe('back')
    expect(h.director.view.exercise?.steps).toEqual(['雙手慢慢往旁邊舉。', '停一下。', '慢慢放下來。'])
  })

  it('gives none in follow-along, where nothing is judged', async () => {
    const h = new Harness()
    await toTraining(h)
    h.director.staff({ type: 'skipStep' })
    await h.run(200)
    // Whatever the stage now, a follow-along exercise never carries guidance.
    if (h.director.view.followAlong) expect(h.director.view.exercise?.guide ?? null).toBeNull()
  })
})

describe('check-in', () => {
  it('asks again, then returns to standby and tells staff when nobody confirms', async () => {
    const h = new Harness()
    h.start()
    await h.run(10_500)
    expect(h.spoken.filter((s) => s === '是您的話，請舉手。')).toHaveLength(2)
    expect(h.spoken).toContain('不急，準備好再舉手。')
    await h.run(10_500)
    expect(h.stage).toBe('standby')
    expect(h.alerts.map((a) => a.code)).toEqual(['notConfirmed'])
    expect(h.record).toBeUndefined()
  })

  it('does not run the clock while the seat is empty', async () => {
    const h = new Harness()
    h.start()
    await h.run(40_000, null)
    expect(h.stage).toBe('checkin')
    expect(h.director.view.personVisible).toBe(false)
  })

  it('empties the ring when the hand comes down early', async () => {
    const h = new Harness()
    h.start()
    await h.run(800)
    await h.run(1200, HAND_UP)
    expect(h.director.view.handRaise.progress).toBeGreaterThan(0.4)
    await h.run(600, REST_POSE)
    expect(h.director.view.handRaise.progress).toBe(0)
    expect(h.stage).toBe('checkin')
  })

  it('reads a raised hand from close up, where the hips and the resting hand are out of the picture', async () => {
    // First real-camera run: a person at a laptop is "too close" for a station set up
    // for a television across the room, and their lap is below the picture. Answering
    // by hand must still work; only the exercises need the whole body in view.
    const h = new Harness()
    const still = closeUp(0, REST_POSE)
    // The case is what it claims to be: wider than the far-distance limit of 0.27, hips below the picture.
    expect((still.landmarks[11]!.x - still.landmarks[12]!.x) * still.aspect).toBeGreaterThan(0.27)
    expect(still.landmarks[23]!.y).toBeGreaterThan(1)
    h.start()
    await feed(h, 800, (t) => closeUp(t, REST_POSE))
    expect(h.director.view.handRaise.blocked).toBeNull()
    await feed(h, 2400, (t) => closeUp(t, HAND_UP))
    expect(h.stage).toBe('precheck')
  })

  it('says why on the screen when someone else is beside the person, and does not take their hand', async () => {
    const h = new Harness()
    h.start()
    await feed(h, 2400, (t) => ({ ...synthFrame(t, HAND_UP), people: 2 }))
    expect(h.stage).toBe('checkin')
    expect(h.director.view.handRaise.progress).toBe(0)
    expect(h.director.view.handRaise.blocked).toEqual({ reason: 'severalPeople', hint: 'askOthersToLeave' })
    // Alone again: the reason goes away and the hand is read.
    await h.run(300)
    expect(h.director.view.handRaise.blocked).toBeNull()
    await h.raiseHand()
    expect(h.stage).toBe('precheck')
  })

  it('lets staff confirm for someone who cannot raise a hand', async () => {
    const h = new Harness()
    h.start()
    h.director.staff({ type: 'confirmIdentity' })
    expect(h.stage).toBe('precheck')
  })

  it('runs the first-use walkthrough for a new person and remembers the volume they answered at', async () => {
    const h = new Harness()
    h.start({ client: makeClient({ needsOnboarding: true }) })
    await h.run(800)
    await h.raiseHand()
    expect(h.stage).toBe('onboarding')
    expect(h.director.view.onboarding?.step).toBe(0)
    await h.run(6500) // no answer at the quietest level
    await h.raiseHand() // answers at the middle level
    expect(h.director.view.onboarding?.step).toBe(1)
    await h.run(2500)
    expect(h.director.view.onboarding?.step).toBe(2)
    await h.run(1500, { leftArm: 172, leftElbow: 20 })
    expect(h.stage).toBe('precheck')
    const patches = h.effects.filter((e) => e.type === 'profilePatch').map((e) => (e.type === 'profilePatch' ? e.patch : {}))
    expect(patches).toContainEqual({ volume: 0.7 })
    expect(patches).toContainEqual({ needsOnboarding: false })
  })
})

describe('posture reminders from the AI coach', () => {
  const short = { source: 'vlm' as const, issue: 'amplitude', text: '手再慢慢舉高一點。' }

  /** One counted repetition that stops well short of the target, so the rules themselves see "not high enough". */
  const shortRep = (h: Harness) => h.armReps(1, 45)

  it('says a reminder the rules agree with, shows whose words they are, and keeps them for the therapist', async () => {
    const h = new Harness()
    await toTraining(h)
    await shortRep(h)
    await h.run(1500)
    expect(h.director.coach(short)).toBe('said')
    await h.run(100)
    expect(h.spoken.at(-1)).toBe(short.text)
    expect(h.director.view.exercise?.coach).toEqual({ text: short.text, source: 'vlm' })
    // Not again straight away, however many answers come back from the model.
    await h.run(3000)
    expect(h.director.coach({ ...short, text: '手再高一點點。' })).toBe('notNow')
    // After the gap, the next one is said; the first is no longer on screen.
    await h.run(6000)
    expect(h.director.view.exercise?.coach).toBeNull()
    expect(h.director.coach({ source: 'rule', issue: 'amplitude', text: '差一點點，手再高一點。' })).toBe('said')
    // Finish the session and read the record: both sentences are there, word for word, with their source.
    h.director.staff({ type: 'endToday' })
    await h.until(() => h.record !== undefined, REST_POSE, 120_000)
    const said = h.record!.events.filter((e) => e.type === 'coach')
    expect(said.map((e) => (e.type === 'coach' ? [e.source, e.issue, e.text] : null))).toEqual([
      ['vlm', 'amplitude', short.text],
      ['rule', 'amplitude', '差一點點，手再高一點。'],
    ])
  })

  it('does not say what the rules do not see', async () => {
    const h = new Harness()
    await toTraining(h)
    // A full repetition, sitting straight: nothing for the rules to remark on.
    await h.armReps(1)
    await h.run(1500)
    // The model may be right or wrong; either way its late, unconfirmed remark is not passed on.
    expect(h.director.coach(short)).toBe('rulesDisagree')
    expect(h.director.coach({ source: 'vlm', issue: 'comp:trunkLean', text: '身體坐正一點。' })).toBe('rulesDisagree')
    expect(h.director.coach({ source: 'vlm', issue: 'made-up', text: '肩膀放鬆。' })).toBe('rulesDisagree')
    expect(h.spoken).not.toContain(short.text)
  })

  it('stays silent outside a counted exercise, over other speech, and when the person has stopped', async () => {
    const h = new Harness()
    expect(h.director.coach(short)).toBe('notNow') // standby
    h.start()
    await h.run(800)
    expect(h.director.coach(short)).toBe('notNow') // check-in
    await toTrainingFrom(h)
    await shortRep(h)
    // The rules have just said something about that repetition, or are about to: the coach does not talk over it.
    await h.run(200)
    const first = h.director.coach(short)
    expect(['notNow', 'said']).toContain(first)
    await h.run(9000)
    h.director.button('stop')
    expect(h.director.coach(short)).toBe('notNow') // stopped: only the stop screen speaks
  })

  it('does not ask for anything while the person is past the therapist’s safe range', async () => {
    const h = new Harness()
    h.start({ plan: makePlan({ items: [{ exerciseId: 'arm-abduction', reps: 3, sets: 1, side: 'both', target: { left: 80, right: 80 }, safeMax: { left: 95, right: 95 } }] }) })
    await h.run(800)
    await toTrainingFrom(h)
    await h.run(2500)
    await h.until((x) => x.director.view.exercise?.guide?.fix === 'safeMax', { leftArm: 120, rightArm: 120 }, 4000)
    expect(h.director.coach({ source: 'vlm', issue: 'amplitude', text: '手再舉高一點。' })).toBe('notNow')
  })
})

describe('answers touched on the screen', () => {
  it('takes a touched answer exactly as a raised hand, and a touched "it hurts" exactly as the button', async () => {
    const h = new Harness()
    h.start()
    await h.run(800)
    await h.raiseHand()
    expect(h.director.view.question?.id).toBe('wellbeing')
    h.director.tap(0)
    expect(h.director.view.question?.id).toBe('pain')
    expect(h.director.view.question?.options.map((o) => o.via)).toEqual(['hand', 'button'])
    h.director.tap(1)
    expect(h.director.view.question?.id).toBe('painLevel')
    h.director.tap(0)
    await h.run(200)
    expect(h.record ?? null).toBeNull()
    expect(h.stage).not.toBe('precheck')
  })

  it('ignores a touch on an answer that is not being asked', async () => {
    const h = new Harness()
    h.start()
    await h.run(800)
    h.director.tap(0) // no question yet: check-in is confirmed by hand or by staff, not here
    expect(h.stage).toBe('checkin')
  })
})

describe('today’s condition', () => {
  it('does not start when the person does not answer, and waits for staff', async () => {
    const h = new Harness()
    h.start()
    await h.run(800)
    await h.raiseHand()
    await h.run(14_000)
    expect(h.stage).toBe('blocked')
    expect(h.alerts.map((a) => [a.level, a.code])).toEqual([['orange', 'unwell']])
    h.director.staff({ type: 'answer', value: 'yes' })
    expect(h.director.view.question?.id).toBe('pain')
  })

  it('shortens the session for mild pain and leaves out the region staff names', async () => {
    const h = new Harness()
    h.start({
      plan: makePlan({
        items: [
          { exerciseId: 'arm-abduction', reps: 3, sets: 1, side: 'both', target: {} },
          { exerciseId: 'hand-to-head', reps: 3, sets: 1, side: 'both', target: {} },
          { exerciseId: 'seated-marching', reps: 3, sets: 1, side: 'both', target: {} },
          { exerciseId: 'trunk-side-bend', reps: 3, sets: 1, side: 'both', target: {} },
        ],
      }),
    })
    await h.run(800)
    await h.raiseHand()
    await h.run(600)
    await h.raiseHand()
    await h.until((x) => x.director.view.question?.id === 'pain')
    h.director.button('stop')
    expect(h.director.view.question?.id).toBe('painLevel')
    expect(h.director.view.overlay).toBeNull()
    h.director.staff({ type: 'avoidRegion', region: 'hip' })
    await h.run(600)
    await h.raiseHand()
    expect(h.stage).toBe('plan')
    expect(h.director.view.plan).toMatchObject({ shortened: true })
    // Marching is out (hip); half of the remaining three, rounded up, stay.
    expect(h.director.view.plan?.items.map((i) => i.name)).toEqual(['雙手側舉', '手摸頭頂'])
    expect(h.spoken).toContain('今天做短一點。')
  })

  it('treats no answer about how bad the pain is as the worse case', async () => {
    const h = new Harness()
    h.start()
    await h.run(800)
    await h.raiseHand()
    await h.run(600)
    await h.raiseHand()
    await h.until((x) => x.director.view.question?.id === 'pain')
    h.director.voice('pain')
    await h.run(14_000)
    expect(h.stage).toBe('blocked')
    expect(h.alerts.at(-1)).toMatchObject({ level: 'red', code: 'pain' })
    h.director.staff({ type: 'endToday' })
    expect(h.stage).toBe('standby')
    expect(h.record).toMatchObject({ endReason: 'early:staff', precheck: { wellbeing: 'ok', pain: 'severe' } })
  })
})

describe('positioning', () => {
  it('gives one direction at a time and switches to follow-along after three failed tries', async () => {
    const h = new Harness()
    h.start()
    await h.run(800)
    await h.raiseHand()
    await h.run(600)
    await h.raiseHand()
    await h.run(600)
    await h.raiseHand()
    await h.until('positioning')
    const before = h.spoken.length
    await h.run(12_000, { scale: 2.6, dy: -0.25 })
    expect(h.director.view.positioning).toMatchObject({ distance: 'fail', hint: 'moveBack' })
    const said = h.spoken.slice(before)
    expect(said.every((s) => s === '請往後坐一點。')).toBe(true)
    expect(said.length).toBeGreaterThanOrEqual(2)
    expect(said.length).toBeLessThanOrEqual(3)
    await h.run(50_000, { scale: 2.6, dy: -0.25 })
    expect(h.stage).toBe('warmup')
    expect(h.director.view.followAlong).toBe(true)
    expect(h.alerts.map((a) => a.code)).toContain('positioning')
  })

  it('tells staff, not the elder, to fix the lighting', async () => {
    const h = new Harness()
    h.start()
    await h.run(800)
    await h.raiseHand()
    await h.run(600)
    await h.raiseHand()
    await h.run(600)
    await h.raiseHand()
    await h.until('positioning')
    await h.run(5000, REST_POSE, 25)
    expect(h.director.view.positioning?.light).toBe('fail')
    expect(h.alerts.map((a) => a.code)).toContain('lighting')
    expect(h.stage).toBe('positioning')
    await h.run(7000, REST_POSE, 140)
    expect(h.stage).toBe('warmup')
  })
})

describe('the three exits', () => {
  it('stops at once on pain, sounds the alarm, and moves on to another exercise when the elder agrees', async () => {
    const h = new Harness({ buttons: 'three' })
    await toTraining(h)
    await h.armReps(1)
    h.director.button('pain')
    expect(h.director.view.overlay).toMatchObject({ kind: 'pain', exerciseSkipped: true, asking: true })
    expect(h.effects).toContainEqual({ type: 'alarm', on: true })
    expect(h.alerts.at(-1)).toMatchObject({ level: 'red', code: 'pain' })
    await h.run(300)
    expect(h.spoken.slice(-4)).toEqual(['先停下來。', '工作人員馬上過來。', '還可以做別的動作嗎？', '可以請舉手。'])
    await h.raiseHand()
    expect(h.director.view.overlay).toBeNull()
    expect(h.effects).toContainEqual({ type: 'alarm', on: false })
    await h.until('demo')
    expect(h.director.view.exercise?.name).toBe('坐著踏步')
  })

  it('waits for staff when the elder does not raise a hand after pain', async () => {
    const h = new Harness({ buttons: 'three' })
    await toTraining(h)
    h.director.voice('pain')
    await h.run(20_000)
    expect(h.director.view.overlay).toMatchObject({ kind: 'pain', asking: false })
    h.director.staff({ type: 'acknowledge', by: '小芳' })
    expect(h.director.view.overlay?.acknowledgedBy).toBe('小芳')
    h.director.staff({ type: 'endToday' })
    expect(h.stage).toBe('summary')
    await h.until('standby', REST_POSE)
    expect(h.record).toMatchObject({ endReason: 'stopped:pain' })
    expect(h.record!.exercises.map((e) => e.outcome)).toEqual(['skipped:pain', 'notReached'])
  })

  it('with one button, asks only whether it hurts and otherwise waits for staff', async () => {
    const h = new Harness({ buttons: 'one' })
    await toTraining(h)
    await h.armReps(1)
    h.director.button('stop')
    expect(h.director.view.overlay).toMatchObject({ kind: 'help', asking: true })
    expect(h.alerts.at(-1)).toMatchObject({ level: 'red', code: 'stopButton' })
    await h.run(9000)
    expect(h.director.view.overlay).toMatchObject({ kind: 'help', asking: false })
    h.director.staff({ type: 'resume' })
    expect(h.director.view.overlay).toBeNull()
    expect(h.stage).toBe('training')
  })

  it('takes "rest" straight to the rest screen and keeps what was done', async () => {
    const h = new Harness({ buttons: 'three' })
    await toTraining(h)
    await h.armReps(2)
    h.director.button('rest')
    expect(h.stage).toBe('rest')
    expect(h.director.view.overlay).toBeNull()
    await h.run(7000)
    await h.raiseHand()
    await h.until((x) => x.stage === 'training' && x.director.view.exercise?.phase === 'go')
    expect(h.director.view.exercise?.set).toBe(2)
  })

  it('on the third rest asks whether to go on, and ends early if there is no answer', async () => {
    const h = new Harness({ buttons: 'three' })
    await toTraining(h)
    h.director.button('rest')
    await h.run(7000)
    await h.raiseHand()
    await h.until((x) => x.stage === 'training' && x.director.view.exercise?.phase === 'go')
    h.director.button('rest')
    await h.run(7000)
    await h.raiseHand()
    await h.until('demo')
    h.director.button('rest')
    await h.run(400)
    expect(h.spoken).toContain('還想繼續的話，請舉手。')
    await h.until('summary')
    expect(h.director.view.summary?.early).toBe(true)
    expect(h.spoken).toContain('這樣就很好。')
    await h.until('standby')
    expect(h.record).toMatchObject({ endReason: 'early:tired' })
  })
})

describe('when the camera cannot see', () => {
  it('pauses counting, speaks once after five seconds, and recovers by itself', async () => {
    const h = new Harness()
    await toTraining(h)
    await h.armReps(1)
    const before = h.spoken.length
    await h.run(3000, { visibility: 0.2 })
    expect(h.director.view.clarity.stage).toBe('unclear')
    expect(h.spoken.length).toBe(before)
    await h.run(3000, { visibility: 0.2 })
    expect(h.spoken.slice(before)).toEqual(['我沒看清楚。', '請坐正。'])
    await h.run(1500)
    expect(h.director.view.clarity.stage).toBe('clear')
    await h.armReps(2)
    expect(h.stage).toBe('rest')
    expect(h.alerts).toEqual([])
  })

  it('switches to follow-along the third time and marks the record', async () => {
    const h = new Harness()
    await toTraining(h)
    for (let i = 0; i < 3; i++) {
      await h.run(2800, { visibility: 0.2 })
      await h.run(1500)
    }
    expect(h.director.view.followAlong).toBe(true)
    expect(h.alerts.map((a) => a.code)).toContain('positioning')
    expect(h.spoken).toContain('我們改成跟著做。')
  })

  it('pauses and calls staff when the person leaves, then welcomes them back and re-checks the position', async () => {
    const h = new Harness()
    await toTraining(h)
    await h.armReps(1)
    await h.run(21_000, null)
    expect(h.director.view.overlay?.kind).toBe('absent')
    expect(h.alerts.at(-1)).toMatchObject({ level: 'red', code: 'absent' })
    await h.run(1500)
    expect(h.director.view.overlay).toBeNull()
    expect(h.spoken).toContain('歡迎回來，我們繼續。')
    expect(h.stage).toBe('positioning')
    await h.until((x) => x.stage === 'training' && x.director.view.exercise?.phase === 'go')
    // The rep done before leaving is still there.
    expect(h.director.view.exercise?.count).toBe(1)
  })
})

describe('limits set by the therapist', () => {
  it('stops adding exercises once the time cap is reached', async () => {
    const h = new Harness()
    h.start({ plan: makePlan({ maxMinutes: 2.5 }) })
    await h.run(800)
    await h.raiseHand()
    await h.run(600)
    await h.raiseHand()
    await h.run(600)
    await h.raiseHand()
    await h.until('demo')
    await h.until((x) => x.director.view.exercise?.phase === 'try')
    await h.armReps(2)
    await h.until((x) => x.stage === 'training' && x.director.view.exercise?.phase === 'go')
    await h.armReps(3)
    await h.run(7000)
    await h.raiseHand()
    await h.until('summary')
    await h.until('standby', HAND_UP)
    expect(h.record!.endReason).toBe('early:timeCap')
    expect(h.record!.exercises.map((e) => e.outcome)).toEqual(['done', 'notReached'])
  })

  it('leaves out a standing exercise without the standing permit', async () => {
    const h = new Harness()
    h.start({ plan: makePlan({ items: [{ exerciseId: 'sit-to-stand', reps: 3, sets: 1, side: 'both', target: {} }] }) })
    await h.run(800)
    await h.raiseHand()
    await h.run(600)
    await h.raiseHand()
    await h.run(600)
    await h.raiseHand()
    await h.until('cooldown')
    await h.until('standby', HAND_UP)
    expect(h.record!.exercises.map((e) => e.outcome)).toEqual(['skipped:noPermit'])
  })
})

describe('how tired, asked one yes-or-no at a time', () => {
  it('moves to the next question when no hand goes up and records the one answered', async () => {
    const h = new Harness()
    h.start({ plan: makePlan({ items: [{ exerciseId: 'arm-abduction', reps: 2, sets: 1, side: 'both', target: {} }] }) })
    await h.run(800)
    await h.raiseHand()
    await h.run(600)
    await h.raiseHand()
    await h.run(600)
    await h.raiseHand()
    await h.until((x) => x.director.view.exercise?.phase === 'try')
    await h.armReps(2)
    await h.until((x) => x.stage === 'training' && x.director.view.exercise?.phase === 'go')
    await h.armReps(2)
    await h.run(7000)
    await h.raiseHand()
    await h.until('postcheck')
    expect(h.spoken.at(-1)).toBe('今天不累請舉手。')
    await h.run(6500)
    expect(h.director.view.question).toMatchObject({ index: 2 })
    expect(h.spoken.at(-1)).toBe('有點累請舉手。')
    await h.raiseHand()
    expect(h.record).toMatchObject({ fatigue: 'some' })
  })
})

describe('a person who does not move after the demonstration', () => {
  it('replays, calls staff and offers a rest, then leads the exercise; after the rest it waits for staff', async () => {
    const h = new Harness()
    h.start({ plan: makePlan({ items: [{ exerciseId: 'arm-abduction', reps: 2, sets: 1, side: 'both', target: {} }] }) })
    await h.run(800)
    await h.raiseHand()
    await h.run(600)
    await h.raiseHand()
    await h.run(600)
    await h.raiseHand()
    await h.until((x) => x.director.view.exercise?.phase === 'try')
    // Sitting still from here on: no attempt at all.
    await h.until((x) => x.alerts.some((a) => a.code === 'notFollowing'), undefined, 120_000)
    expect(h.director.view.followAlong).toBe(false)
    await h.until((x) => x.director.view.followAlong, undefined, 120_000)
    expect(h.alerts.map((a) => a.code)).toContain('positioning')
    // The coach leads the set, then rests. With still no sign from the person it does not push on:
    // it tells staff and waits for them.
    await h.until('rest', undefined, 120_000)
    await h.until((x) => x.alerts.some((a) => a.code === 'restNoResponse'), undefined, 300_000)
    expect(h.stage).toBe('rest')
    h.director.staff({ type: 'endToday' })
    await h.until('standby', HAND_UP, 200_000)
    expect(h.record!.exercises[0]).toMatchObject({ outcome: 'followAlong' })
    expect(h.record!.exercises[0]!.sets.flatMap((s) => s.reps)).toHaveLength(0)
    expect(h.record!.exercises[0]!.sets.reduce((n, s) => n + s.ledReps, 0)).toBeGreaterThan(0)
  })
})
