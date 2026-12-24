/**
 * The approved phrase library: every sentence the coach can say to an elder.
 *
 * Nothing spoken to an elder is generated on the fly. The fast loop picks a
 * key from this file; the text is fixed, short, and reviewable line by line
 * by a therapist. `{name}` and `{n}` are the only slots, filled with the
 * person's chosen form of address and with counts.
 *
 * House rules, enforced by a unit test:
 *  - a standard line is at most 12 characters and holds one action;
 *  - a short line is at most 6 characters (for people who do better with less);
 *  - the system takes the blame ("I could not see"), never the person;
 *  - no "wrong", no scores, no countdowns.
 *
 * `nan` holds Taiwanese drafts taken from PRD 10.6. They are placeholders for
 * a native speaker and a therapist to revise before any recording; the
 * station does not speak them until that review is recorded.
 */
export interface Phrase {
  zh: string
  /** Shorter wording for the "short sentences" setting. */
  short?: string
  /** Taiwanese draft, unreviewed. */
  nan?: string
}

const P = (zh: string, extra: Omit<Phrase, 'zh'> = {}): Phrase => ({ zh, ...extra })

export const PHRASES = {
  // Check-in and consent to start
  'checkin.greet': P('{name}，您好。'),
  'checkin.confirm': P('是您的話請舉手。'),
  'handRaise.hold': P('手舉著，再一下下。'),
  'prompt.noRush': P('不急，準備好再舉手。', { nan: '免趕緊，準備好才夯手。' }),
  'prompt.callStaff': P('我請工作人員過來。'),

  // First-use onboarding
  'onboard.intro': P('我們先試三件事。'),
  'onboard.hear': P('聽得到請舉手。'),
  'onboard.see': P('請坐進框框裡。'),
  'onboard.try': P('一隻手摸頭頂。'),
  'onboard.done': P('很好，您都會了。'),

  // Today's condition
  'pre.wellbeing': P('今天身體還好嗎？'),
  'pre.wellbeing.how': P('還好請舉手。'),
  'pre.unwell': P('是不是哪裡不舒服？'),
  'pre.pain': P('現在有哪裡會痛嗎？'),
  'pre.pain.how': P('不會痛請舉手。'),
  'pre.pain.button': P('會痛請按按鈕。'),
  'pre.pain.mild': P('只有一點痛嗎？'),
  'pre.pain.mild.how': P('一點點痛請舉手。'),
  'pre.restToday': P('今天先休息。'),
  'pre.shorter': P('今天我們做短一點。'),

  // Today's plan
  'plan.count': P('今天做 {n} 個動作。'),
  'plan.minutes': P('大概 {n} 分鐘。'),

  // Positioning
  'pos.moveBack': P('請往後坐一點。', { nan: '請你退後一步。' }),
  'pos.moveCloser': P('請往前坐一點。'),
  'pos.moveLeft': P('請往左邊移一點。'),
  'pos.moveRight': P('請往右邊移一點。'),
  'pos.faceCamera': P('請面對螢幕坐正。'),
  'pos.frame': P('請回到框框裡。'),
  'pos.dark': P('這裡有點暗。'),
  'pos.dark.staff': P('請工作人員幫忙開燈。'),
  'pos.others': P('請其他人先離開畫面。'),
  'pos.neutral': P('坐正，看前面。'),
  'pos.neutral.hold': P('維持一下。'),
  'pos.ok': P('好，我看得很清楚。'),
  'pos.turnChair': P('請工作人員幫忙轉椅子。'),
  'unclear': P('我沒看清楚。', { nan: '我看無清楚。' }),
  'followAlong': P('我們改成跟著做。'),
  'welcomeBack': P('歡迎回來，我們繼續。'),

  // Warm-up and cool-down
  'warmup.start': P('先動一動。'),
  'warmup.follow': P('跟著我慢慢做。'),
  'cooldown.start': P('最後伸展一下。'),
  'breath.in': P('吸氣。'),
  'breath.out': P('吐氣。'),

  // Each exercise
  'ex.ordinal': P('現在是第 {n} 個動作。'),
  'ex.watch': P('先看我做。'),
  'ex.try': P('換您試試看。'),
  'ex.begin': P('我們開始。', { nan: '咱來開始囉。' }),
  'ex.otherSide': P('換另一邊。'),
  'ex.next': P('接下來第 {n} 個。'),
  'ex.replay': P('我再做一次給您看。', { short: '再看一次。' }),

  // Corrections: compensations
  'cue.shrug': P('肩膀放鬆，不要聳起來。', { short: '肩膀放鬆。', nan: '肩胛頭放輕鬆。' }),
  'cue.trunkLean': P('身體坐正，不要歪一邊。', { short: '身體坐正。' }),
  'cue.headDown': P('頭不要低，手再上來。', { short: '頭抬起來。' }),
  'cue.trunkRotation': P('身體朝前面，只動手。', { short: '身體朝前。' }),
  'cue.hipLift': P('屁股不要離開椅子。', { short: '屁股坐好。' }),
  'cue.trunkBack': P('身體不要往後倒。', { short: '身體坐直。' }),
  'cue.trunkForward': P('背靠椅背，只有手往前。', { short: '背靠椅背。' }),
  'cue.shoulderForward': P('肩膀不要跟著往前。', { short: '肩膀別動。' }),

  // Corrections: amplitude, pace, safe range
  'cue.higher': P('差一點點，手再高一點。', { short: '再高一點。', nan: '賰一點仔，手閣夯較懸咧。' }),
  'cue.further': P('差一點點，手再過去。', { short: '再過去。' }),
  'cue.bendMore': P('身體再彎一點點。', { short: '再彎一點。' }),
  'cue.kneeHigher': P('腳再抬高一點。', { short: '再抬高。' }),
  'cue.elbowMore': P('手肘再彎一點。', { short: '再彎一點。' }),
  'cue.reachMore': P('手再往前伸一點。', { short: '再往前。' }),
  'cue.kneeStraighter': P('腳再伸直一點。', { short: '再伸直。' }),
  'cue.standTaller': P('再站直一點。', { short: '站直。' }),
  'cue.slower': P('慢慢來，不用急。', { short: '慢慢來。' }),
  'cue.enough': P('到這裡就好。', { short: '這樣就好。' }),

  // Praise: specific and believable, never childish
  'praise.right': P('對，就是這樣。', { nan: '著，就是按呢。' }),
  'praise.steady': P('這一下很穩。'),
  'praise.setDone': P('{n} 下都做完了。'),
  'praise.best': P('這是最近最高的一次。'),
  'praise.effort': P('這樣就很好。'),

  // Rest and fatigue
  'rest.start': P('休息一下，喝口水。', { nan: '歇睏一下，啉一喙水。' }),
  'rest.ready': P('準備好了請舉手。'),
  'rest.tired': P('看起來有點累了。', { nan: '看起來有淡薄仔忝矣。' }),
  'rest.suggest': P('我們休息一下。', { nan: '咱歇睏一下。' }),
  'rest.ask': P('要不要休息一下？'),
  'rest.ask.how': P('要休息請舉手。'),

  // Changing difficulty
  'adapt.easier': P('我們換一個方式。'),
  'adapt.skip': P('我們換下一個動作。'),

  // Stops
  'stop.now': P('先停下來。'),
  'stop.staffComing': P('工作人員馬上過來。'),
  'stop.painAck': P('會痛就停。'),
  'stop.restAck': P('好，休息一下。'),
  'stop.helpAck': P('好，我請人過來。'),
  'stop.continue': P('可以繼續請舉手。'),
  'stop.endAck': P('好，今天先到這裡。', { nan: '今仔日先到遮。' }),

  // Results
  'result.done': P('今天做完了。'),
  'result.count': P('今天做了 {n} 個動作。'),
  'result.reps': P('一共 {n} 下。'),
  'result.enough': P('今天先到這裡，這樣就很好。', { nan: '今仔日先到遮，按呢就真好矣。' }),
  'result.progress.higher': P('手比上週舉得高。', { nan: '手比頂禮拜夯較懸。' }),
  'result.progress.steadier': P('動作比上週穩。'),
  'result.progress.more': P('比上週多做了幾下。'),
  'result.bodyCare': P('有來做就是在保養。'),

  // After the session
  'post.tired.none': P('今天不累請舉手。'),
  'post.tired.some': P('有點累請舉手。'),
  'post.tired.very': P('很累請舉手。'),
  'post.thanks': P('好，我知道了。'),
  'post.bye': P('明天同一時間見。'),
} as const satisfies Record<string, Phrase>

export type PhraseKey = keyof typeof PHRASES

export type SentenceLength = 'short' | 'standard'

export interface SpeechSettings {
  length: SentenceLength
  /** How the person asked to be addressed, e.g. 陳阿嬤. */
  addressAs: string
}

/** The text to show as a caption and to speak, with slots filled. */
export function renderPhrase(key: PhraseKey, settings: SpeechSettings, slots: { n?: number } = {}): string {
  const phrase: Phrase = PHRASES[key]
  const base = settings.length === 'short' && phrase.short ? phrase.short : phrase.zh
  return base.replace('{name}', settings.addressAs).replace('{n}', slots.n === undefined ? '' : String(slots.n))
}

/** Characters that count toward sentence length: everything but punctuation, spaces and slots. */
export function spokenLength(text: string): number {
  return text.replace(/\{name\}|\{n\}/g, '').replace(/[，。？！、；：\s]/g, '').length
}
