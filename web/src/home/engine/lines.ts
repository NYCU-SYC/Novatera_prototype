import type { PositionHint, QualityReason } from '@/core/pose/quality'

/**
 * Everything the home coach says that is not already in the exercise library
 * or the shared phrase book. Fixed wording: short, one thing at a time, no
 * numbers to remember, never a judgement of the person.
 */
export const LINES = {
  setupStart: '請坐好，讓我看到您的肩膀和兩隻手。',
  setupFull: '這個動作要看到腰，請坐遠一點。',
  setupOk: '好，我看得很清楚。',
  setupUpper: '這個距離可以，我看您的上半身。',
  setupDark: '這裡有點暗，開個燈會看得更清楚。',
  followAlong: '看不清楚沒關係，我帶著您一起做。',
  /** A session started without a camera at all. */
  noPicture: '這一次不用鏡頭。請看著畫面上的示範，跟著慢慢做。',
  introNext: (name: string) => `接下來是${name}。`,
  introDemo: (name: string) => `我們做${name}。`,
  lastOne: '最後一下。',
  setDone: '這一組做完了。',
  restSet: '休息一下，等等再做一組。',
  restNext: (name: string) => `休息一下，等等做${name}。`,
  restOver: '好，我們繼續。',
  idle: '準備好再開始，不用急。',
  idlePause: '先休息一下，想繼續的時候按「繼續」。',
  absent: '我沒看到您。回到鏡頭前，就會繼續。',
  back: '歡迎回來，我們繼續。',
  hidden: '畫面被蓋住了，回到這一頁就會繼續。',
  pausedByUser: '已經暫停。想繼續的時候按「繼續」。',
  discomfort: '好，我們先停下來。請慢慢坐好，深呼吸。',
  endedEarly: '今天先做到這裡，有做就很好。',
  done: (name: string) => (name ? `${name}，今天的運動做完了，辛苦了。` : '今天的運動做完了，辛苦了。'),
  doneDemo: '做完了，做得很好。',
  enough: '到這裡就好，慢慢放下。',
} as const

const HINTS: Record<PositionHint, string> = {
  moveBack: '請坐遠一點。',
  moveCloser: '請坐近一點。',
  moveLeft: '請往您的左邊移一點。',
  moveRight: '請往您的右邊移一點。',
  faceCamera: '請面向鏡頭坐正。',
  askOthersToLeave: '旁邊有人，請他先離開鏡頭。',
}

const REASONS: Partial<Record<QualityReason, string>> = {
  nobody: '我還沒看到您，請坐到鏡頭前。',
  lowConfidence: '我看不太清楚，請面向鏡頭坐正。',
  jump: '請先坐穩。',
}

/** One thing to do about a picture that cannot be read, or null when there is nothing to say yet. */
export function hintLine(reason: QualityReason | null, hint: PositionHint | null): string | null {
  if (hint) return HINTS[hint]
  return reason ? (REASONS[reason] ?? null) : null
}
