/**
 * Every tunable number in the product lives here, with where it came from.
 *
 * Two kinds of provenance, matching the PRD's own markers:
 *  - `assumption`: a product-design assumption (timings, sizes, counts). To be
 *    corrected by usability testing on site.
 *  - `clinician`: a value with clinical meaning (ranges, thresholds, stop
 *    conditions). It ships as a starting point only and must be signed off by
 *    an occupational therapist before the system leaves demonstration mode.
 *
 * The API stores per-organisation overrides and the sign-off record; this file
 * is the built-in default and the single list of what can be tuned.
 */
export type ParamStatus = 'assumption' | 'clinician'

export interface ParamDef {
  key: string
  /** Shown in the clinical parameter table. */
  label: string
  value: number
  unit: string
  status: ParamStatus
  /** PRD or page-spec section the default comes from. */
  source: string
  min: number
  max: number
}

function p<K extends string>(
  key: K,
  label: string,
  value: number,
  unit: string,
  status: ParamStatus,
  source: string,
  min: number,
  max: number,
): ParamDef & { key: K } {
  return { key, label, value, unit, status, source, min, max }
}

export const PARAM_DEFS = [
  // Interaction timing
  p('handRaise.holdMs', '舉手確認需維持的時間', 2000, '毫秒', 'assumption', '頁面規格 1.2', 1000, 4000),
  p('prompt.waitMs', '提問後等待回應的時間', 6000, '毫秒', 'assumption', 'PRD 10.4', 4000, 15000),
  p('prompt.maxAsks', '同一題最多問幾次', 2, '次', 'assumption', '頁面規格 1.2', 1, 3),
  p('plan.autoAdvanceMs', '今日計畫頁自動前進的時間', 8000, '毫秒', 'assumption', '頁面規格 2.3', 5000, 20000),
  p('checkin.wrongPersonMs', '報到頁沒有人確認時回到待機的時間', 20000, '毫秒', 'assumption', '頁面規格 2.7', 10000, 60000),

  // Tracking quality
  p('quality.minVisibility', '關鍵點可用的最低信心值', 0.55, '', 'assumption', 'PRD 10.3', 0.3, 0.9),
  p('quality.unclearAfterMs', '看不清楚多久後暫停計次', 2000, '毫秒', 'assumption', 'PRD 10.5', 1000, 5000),
  p('quality.voiceAfterMs', '看不清楚多久後加一句語音', 5000, '毫秒', 'assumption', 'PRD 10.5', 3000, 10000),
  p('quality.absentNotifyMs', '離開畫面多久後通知人員', 20000, '毫秒', 'clinician', 'PRD 10.4', 10000, 60000),
  p('quality.followAlongAfter', '同一次訓練第幾次看不清楚後改為跟做模式', 3, '次', 'assumption', 'PRD 10.5', 2, 5),
  p('quality.minBrightness', '畫面平均亮度下限（0 至 255）', 60, '', 'assumption', 'PRD 9.1', 30, 120),
  p('calibration.neutralMs', '記錄中立姿勢的時間', 3000, '毫秒', 'assumption', 'PRD 9.1', 2000, 5000),
  p('calibration.maxAttempts', '站位校準最多嘗試幾次後改為跟做模式', 3, '次', 'assumption', '頁面規格 2.3', 2, 5),

  // Rep judgement
  p('rep.achievedRatio', '達標：峰值達個人目標的比例', 0.9, '', 'clinician', 'PRD 9.2', 0.7, 1),
  p('rep.nearRatio', '接近：峰值達個人目標的比例', 0.7, '', 'clinician', 'PRD 9.2', 0.5, 0.9),
  p('rep.attemptRatio', '算作一下的最低幅度', 0.35, '', 'assumption', '開發時新增', 0.2, 0.6),
  p('rep.restRatio', '回到起始姿勢的幅度', 0.15, '', 'assumption', '開發時新增', 0.05, 0.3),
  p('rep.minDurationMs', '一下的最短時間', 700, '毫秒', 'assumption', '開發時新增', 300, 2000),
  p('rep.maxDurationMs', '一下的最長時間', 20000, '毫秒', 'assumption', '開發時新增', 8000, 60000),
  p('tempo.upMs', '節奏：上', 3000, '毫秒', 'clinician', 'PRD 9.2', 1500, 6000),
  p('tempo.holdMs', '節奏：停', 1000, '毫秒', 'clinician', 'PRD 9.2', 0, 5000),
  p('tempo.downMs', '節奏：下', 3000, '毫秒', 'clinician', 'PRD 9.2', 1500, 6000),
  p('tempo.tooFastRatio', '明顯太快：一下的時間低於建議節奏的比例', 0.5, '', 'assumption', 'PRD 10.4', 0.3, 0.8),
  p('notFollowing.afterDemoMs', '示範後多久沒有動作算沒跟上', 8000, '毫秒', 'assumption', 'PRD 10.4', 5000, 20000),

  // Speech budget
  p('feedback.maxCorrectionsPerMin', '每分鐘糾正語音上限', 2, '句', 'assumption', 'PRD 10.4', 1, 4),
  p('feedback.minGapMs', '兩句語音的最短間隔', 8000, '毫秒', 'assumption', 'PRD 10.4', 4000, 20000),
  p('feedback.cueCooldownMs', '同一提示的冷卻時間', 20000, '毫秒', 'assumption', 'PRD 10.4', 10000, 60000),
  p('feedback.persistWindow', '持續性判斷看最近幾下', 3, '下', 'assumption', 'PRD 10.4', 2, 5),
  p('feedback.persistCount', '其中幾下出現才提示', 2, '下', 'assumption', 'PRD 10.4', 1, 5),
  p('feedback.praiseEarlySessions', '前幾次訓練每組都稱讚', 3, '次', 'assumption', 'PRD 10.4', 0, 10),
  p('feedback.praiseEverySets', '之後每幾組稱讚一次', 2, '組', 'assumption', 'PRD 10.4', 1, 5),

  // Rest, fatigue and session limits
  p('rest.betweenSetsMs', '組間休息', 30000, '毫秒', 'clinician', 'PRD 9.2', 15000, 120000),
  p('rest.fatigueExtraMs', '偵測到變慢時多休息', 15000, '毫秒', 'clinician', 'PRD 9.2', 0, 60000),
  p('fatigue.slowdownRatio', '變慢：一下的時間比前幾下長出的比例', 0.4, '', 'clinician', 'PRD 9.2', 0.2, 1),
  p('session.maxMinutes', '單次訓練時間上限', 15, '分鐘', 'clinician', 'PRD 10.4', 5, 30),
  p('downgrade.afterSetsBelow', '連續幾組未達後降一階', 2, '組', 'clinician', 'PRD 9.2', 1, 4),
  p('downgrade.targetFactor', '降一階時目標幅度乘上的比例', 0.85, '', 'clinician', 'PRD 9.2', 0.6, 0.95),

  // Compensation thresholds, relative to the person's own neutral posture
  p('comp.shrug.yellow', '聳肩（黃）：肩到耳的距離縮短比例', 0.22, '', 'clinician', 'PRD 10.2', 0.1, 0.5),
  p('comp.shrug.red', '聳肩（紅）：肩到耳的距離縮短比例', 0.38, '', 'clinician', 'PRD 10.2', 0.2, 0.7),
  p('comp.trunkLean.yellow', '軀幹側傾（黃）', 8, '度', 'clinician', 'PRD 10.2', 3, 20),
  p('comp.trunkLean.red', '軀幹側傾（紅）', 15, '度', 'clinician', 'PRD 10.2', 6, 35),
  p('comp.headDown.yellow', '低頭（黃）：鼻到肩的高度縮短比例', 0.25, '', 'clinician', 'PRD 10.2', 0.1, 0.5),
  p('comp.headDown.red', '低頭（紅）：鼻到肩的高度縮短比例', 0.45, '', 'clinician', 'PRD 10.2', 0.2, 0.8),
  p('comp.trunkRotation.yellow', '軀幹旋轉（黃）：肩寬縮短比例', 0.15, '', 'clinician', 'PRD 10.2', 0.05, 0.4),
  p('comp.trunkRotation.red', '軀幹旋轉（紅）：肩寬縮短比例', 0.3, '', 'clinician', 'PRD 10.2', 0.1, 0.6),
  p('comp.hipLift.yellow', '臀部離開椅面（黃）：髖上移占軀幹長度的比例', 0.06, '', 'clinician', 'PRD 10.2', 0.02, 0.2),
  p('comp.hipLift.red', '臀部離開椅面（紅）：髖上移占軀幹長度的比例', 0.12, '', 'clinician', 'PRD 10.2', 0.04, 0.3),
  p('comp.trunkPitch.yellow', '軀幹前後傾（黃，側面鏡位）', 10, '度', 'clinician', 'PRD 10.2', 4, 25),
  p('comp.trunkPitch.red', '軀幹前後傾（紅，側面鏡位）', 20, '度', 'clinician', 'PRD 10.2', 8, 40),
  p('comp.shoulderForward.yellow', '肩前突（黃，側面鏡位）：肩前移占軀幹長度的比例', 0.08, '', 'clinician', 'PRD 9.3', 0.03, 0.25),
  p('comp.shoulderForward.red', '肩前突（紅，側面鏡位）：肩前移占軀幹長度的比例', 0.15, '', 'clinician', 'PRD 9.3', 0.06, 0.4),

  // Data and access
  p('data.poseSeriesRetentionDays', '骨架關鍵點序列保留天數', 90, '天', 'assumption', '開發前決策 題 11', 7, 365),
  p('family.rememberDeviceDays', '家屬裝置記住的天數', 30, '天', 'assumption', '開發前決策 題 9', 1, 180),
] satisfies readonly ParamDef[]

export type ParamKey = (typeof PARAM_DEFS)[number]['key']

export type Params = Record<ParamKey, number>

export const DEFAULT_PARAMS: Params = Object.fromEntries(PARAM_DEFS.map((d) => [d.key, d.value])) as Params

/** Applies stored overrides, ignoring unknown keys and clamping to each parameter's allowed range. */
export function resolveParams(overrides: Partial<Record<string, number>> = {}): Params {
  const out: Record<string, number> = { ...DEFAULT_PARAMS }
  for (const def of PARAM_DEFS) {
    const v = overrides[def.key]
    if (typeof v === 'number' && Number.isFinite(v)) {
      out[def.key] = Math.min(def.max, Math.max(def.min, v))
    }
  }
  return out as Params
}
