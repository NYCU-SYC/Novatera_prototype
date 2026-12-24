import type { CompensationId } from './compensation'
import type { LandmarkName } from './pose/types'

/**
 * The exercise library: the twelve seated exercises of PRD 9.3.
 *
 * A definition says what to measure, from which camera view, which
 * compensations to watch, and what the coach says. It holds no judgement
 * thresholds of its own; those come from the person's plan (target, safe
 * range) and from the parameter table.
 *
 * Definitions are versioned. A session records the id and version it ran
 * with, so a later rule change never rewrites what an old record meant.
 *
 * The whole list is a starting point pending review by an occupational
 * therapist, as PRD 9.3 marks it.
 */
export type ExerciseId =
  | 'arm-abduction'
  | 'hand-to-head'
  | 'hand-to-opposite-shoulder'
  | 'trunk-side-bend'
  | 'trunk-rotation'
  | 'seated-marching'
  | 'fist-open-close'
  | 'arm-flexion'
  | 'elbow-flexion'
  | 'forward-reach'
  | 'knee-extension'
  | 'sit-to-stand'

export type CameraView = 'front' | 'side' | 'frontNear'

export type BodyRegion = 'shoulder' | 'elbow' | 'hand' | 'trunk' | 'hip' | 'knee'

export type MetricId =
  | 'armElevation'
  | 'reachHeight'
  | 'crossReach'
  | 'trunkSideBend'
  | 'trunkRotation'
  | 'kneeLift'
  | 'handOpenness'
  | 'elbowFlexion'
  | 'forwardReach'
  | 'kneeExtension'
  | 'standUp'

/** How the two sides take part. */
export type Laterality =
  /** Both sides move together; a rep needs both. */
  | 'bilateral'
  /** One side at a time, taking turns; each side's movement is a rep. */
  | 'alternating'
  /** Only the side facing the camera (side views) or the prescribed side. */
  | 'single'

export interface WatchedCompensation {
  id: CompensationId
  /**
   * Shadow rules are measured and logged but never shown or spoken, until a
   * therapist has reviewed their behaviour on real sessions (PRD 10.4).
   */
  shadow: boolean
}

export interface ExerciseSpeech {
  /** Why this exercise matters in daily life. Two short sentences. */
  purpose: readonly [string, string]
  /** Starting posture. */
  start: string
  /** At most three step cues, in order: move, pause, return. */
  steps: readonly [string, string, string]
}

export interface ExerciseDef {
  id: ExerciseId
  version: number
  /** Full name, for staff and reports. */
  name: string
  /** Short name the coach says and the elder reads. */
  spokenName: string
  view: CameraView
  input: 'pose' | 'hand'
  laterality: Laterality
  metric: MetricId
  unit: '度' | '比例'
  /** What the therapist's report calls the main measure. */
  recordLabel: string
  /** Target used until the person has a baseline. Clinical default. */
  defaultTarget: number
  /** Value at rest when the neutral posture cannot provide one. */
  fallbackRest: number
  /** The largest target a plan may set. Clinical default. */
  maxTarget: number
  /** Landmarks the quality gate insists on for this exercise. */
  required: readonly LandmarkName[]
  compensations: readonly WatchedCompensation[]
  /** False for exercises that are counted and paced but not judged for quality. */
  judged: boolean
  /** Single-camera reliability of the main measure, from PRD 9.7. Shown with every chart. */
  reliability: '高' | '中' | '低'
  lifeMeaning: string
  /** Body regions the exercise loads; used to leave it out when the person reports pain there. */
  regions: readonly BodyRegion[]
  /** Needs the therapist's standing permit and a staff member present. */
  standingPermit: boolean
  speech: ExerciseSpeech
}

const ARMS: readonly LandmarkName[] = [
  'leftShoulder', 'rightShoulder', 'leftElbow', 'rightElbow', 'leftWrist', 'rightWrist', 'leftHip', 'rightHip',
]
const ARMS_AND_HEAD: readonly LandmarkName[] = [...ARMS, 'nose', 'leftEar', 'rightEar']
const TRUNK: readonly LandmarkName[] = ['leftShoulder', 'rightShoulder', 'leftHip', 'rightHip']
const LEGS: readonly LandmarkName[] = [...TRUNK, 'leftKnee', 'rightKnee']

export const EXERCISES: readonly ExerciseDef[] = [
  {
    id: 'arm-abduction',
    version: 1,
    name: '坐姿雙手側舉',
    spokenName: '雙手側舉',
    view: 'front',
    input: 'pose',
    laterality: 'bilateral',
    metric: 'armElevation',
    unit: '度',
    recordLabel: '肩外展峰值',
    defaultTarget: 80,
    fallbackRest: 15,
    maxTarget: 150,
    required: ARMS_AND_HEAD,
    compensations: [
      { id: 'shrug', shadow: false },
      { id: 'trunkLean', shadow: false },
    ],
    judged: true,
    reliability: '中',
    lifeMeaning: '穿衣、梳頭',
    regions: ['shoulder'],
    standingPermit: false,
    speech: {
      purpose: ['這個動作練把手打開。', '穿衣服、梳頭會用到。'],
      start: '坐正，雙手放在大腿上。',
      steps: ['雙手慢慢往旁邊舉。', '停一下。', '慢慢放下來。'],
    },
  },
  {
    id: 'hand-to-head',
    version: 1,
    name: '手摸頭頂',
    spokenName: '手摸頭頂',
    view: 'front',
    input: 'pose',
    laterality: 'alternating',
    metric: 'reachHeight',
    unit: '比例',
    recordLabel: '手到達的身體地標',
    defaultTarget: 0.95,
    fallbackRest: 0.05,
    maxTarget: 1.2,
    required: [...ARMS_AND_HEAD, 'leftEye', 'rightEye', 'mouthLeft', 'mouthRight'],
    compensations: [
      { id: 'headDown', shadow: false },
      { id: 'shrug', shadow: false },
    ],
    judged: true,
    reliability: '中',
    lifeMeaning: '梳頭、洗頭',
    regions: ['shoulder', 'elbow'],
    standingPermit: false,
    speech: {
      purpose: ['這個動作練把手舉到頭上。', '梳頭、洗頭會用到。'],
      start: '坐正，雙手放在大腿上。',
      steps: ['一隻手慢慢摸頭頂。', '停一下。', '慢慢放下來。'],
    },
  },
  {
    id: 'hand-to-opposite-shoulder',
    version: 1,
    name: '手摸對側肩',
    spokenName: '手摸肩膀',
    view: 'front',
    input: 'pose',
    laterality: 'alternating',
    metric: 'crossReach',
    unit: '比例',
    recordLabel: '是否到達對側肩',
    defaultTarget: 1,
    fallbackRest: 0,
    maxTarget: 1,
    required: ARMS,
    compensations: [{ id: 'trunkRotation', shadow: false }],
    judged: true,
    reliability: '中',
    lifeMeaning: '穿衣、洗澡',
    regions: ['shoulder', 'elbow'],
    standingPermit: false,
    speech: {
      purpose: ['這個動作練手伸到另一邊。', '穿衣服、洗澡會用到。'],
      start: '坐正，雙手放在大腿上。',
      steps: ['一隻手摸另一邊的肩膀。', '停一下。', '慢慢放下來。'],
    },
  },
  {
    id: 'trunk-side-bend',
    version: 1,
    name: '坐姿軀幹側彎',
    spokenName: '身體側彎',
    view: 'front',
    input: 'pose',
    laterality: 'alternating',
    metric: 'trunkSideBend',
    unit: '度',
    recordLabel: '側彎幅度',
    defaultTarget: 15,
    fallbackRest: 0,
    maxTarget: 30,
    required: TRUNK,
    compensations: [{ id: 'hipLift', shadow: false }],
    judged: true,
    reliability: '中',
    lifeMeaning: '撿東西、坐姿平衡',
    regions: ['trunk'],
    standingPermit: false,
    speech: {
      purpose: ['這個動作練身體往旁邊彎。', '撿東西時會用到。'],
      start: '坐正，屁股坐滿椅子。',
      steps: ['身體慢慢往旁邊彎。', '停一下。', '慢慢回到中間。'],
    },
  },
  {
    id: 'trunk-rotation',
    version: 1,
    name: '坐姿軀幹旋轉',
    spokenName: '身體轉一轉',
    view: 'front',
    input: 'pose',
    laterality: 'alternating',
    metric: 'trunkRotation',
    unit: '比例',
    recordLabel: '次數與節奏',
    defaultTarget: 0.2,
    fallbackRest: 0,
    maxTarget: 0.45,
    required: [...TRUNK, 'nose'],
    compensations: [],
    judged: false,
    reliability: '中',
    lifeMeaning: '轉身拿東西',
    regions: ['trunk'],
    standingPermit: false,
    speech: {
      purpose: ['這個動作練轉身。', '轉身拿東西會用到。'],
      start: '坐正，雙手放在大腿上。',
      steps: ['上半身慢慢轉向旁邊。', '停一下。', '慢慢轉回來。'],
    },
  },
  {
    id: 'seated-marching',
    version: 1,
    name: '坐姿抬膝踏步',
    spokenName: '坐著踏步',
    view: 'front',
    input: 'pose',
    laterality: 'alternating',
    metric: 'kneeLift',
    unit: '比例',
    recordLabel: '次數、節奏、左右對稱',
    defaultTarget: 0.1,
    fallbackRest: 0,
    maxTarget: 0.35,
    required: LEGS,
    compensations: [{ id: 'trunkLean', shadow: false }],
    judged: true,
    reliability: '高',
    lifeMeaning: '行走、上下樓梯',
    regions: ['hip', 'knee'],
    standingPermit: false,
    speech: {
      purpose: ['這個動作練把腳抬起來。', '走路、上樓梯會用到。'],
      start: '坐正，手扶著椅子。',
      steps: ['一隻腳慢慢抬起來。', '停一下。', '慢慢放下來。'],
    },
  },
  {
    id: 'fist-open-close',
    version: 1,
    name: '握拳張開',
    spokenName: '動動手指',
    view: 'frontNear',
    input: 'hand',
    laterality: 'bilateral',
    metric: 'handOpenness',
    unit: '比例',
    recordLabel: '次數、張開幅度',
    defaultTarget: 1.75,
    fallbackRest: 1.1,
    maxTarget: 2.2,
    required: [],
    compensations: [],
    judged: false,
    reliability: '中',
    lifeMeaning: '抓握',
    regions: ['hand'],
    standingPermit: false,
    speech: {
      purpose: ['這個動作練手指張開。', '拿東西會用到。'],
      start: '雙手放在桌上，手心朝上。',
      steps: ['手指慢慢張開。', '停一下。', '慢慢握起來。'],
    },
  },
  {
    id: 'arm-flexion',
    version: 1,
    name: '坐姿雙手前舉',
    spokenName: '雙手前舉',
    view: 'side',
    input: 'pose',
    laterality: 'single',
    metric: 'armElevation',
    unit: '度',
    recordLabel: '肩屈曲峰值',
    defaultTarget: 90,
    fallbackRest: 15,
    maxTarget: 160,
    required: ['leftShoulder', 'rightShoulder', 'leftHip', 'rightHip'],
    compensations: [
      { id: 'shrug', shadow: false },
      { id: 'trunkBack', shadow: false },
    ],
    judged: true,
    reliability: '中',
    lifeMeaning: '拿高處的物品',
    regions: ['shoulder'],
    standingPermit: false,
    speech: {
      purpose: ['這個動作練把手舉高。', '拿櫃子上的東西會用到。'],
      start: '坐正，雙手放在大腿上。',
      steps: ['手慢慢往前舉高。', '停一下。', '慢慢放下來。'],
    },
  },
  {
    id: 'elbow-flexion',
    version: 1,
    name: '肘屈伸',
    spokenName: '手肘彎一彎',
    view: 'side',
    input: 'pose',
    laterality: 'single',
    metric: 'elbowFlexion',
    unit: '度',
    recordLabel: '次數與節奏',
    defaultTarget: 110,
    fallbackRest: 15,
    maxTarget: 150,
    required: ['leftShoulder', 'rightShoulder', 'leftHip', 'rightHip'],
    compensations: [{ id: 'shoulderForward', shadow: false }],
    judged: true,
    reliability: '低',
    lifeMeaning: '進食',
    regions: ['elbow'],
    standingPermit: false,
    speech: {
      purpose: ['這個動作練手肘彎起來。', '吃飯時會用到。'],
      start: '坐正，手臂放在身體旁邊。',
      steps: ['手慢慢彎到肩膀。', '停一下。', '慢慢伸直。'],
    },
  },
  {
    id: 'forward-reach',
    version: 1,
    name: '坐姿向前伸手',
    spokenName: '往前伸手',
    view: 'side',
    input: 'pose',
    laterality: 'single',
    metric: 'forwardReach',
    unit: '比例',
    recordLabel: '伸手距離（以軀幹長度為單位）',
    defaultTarget: 0.8,
    fallbackRest: 0.15,
    maxTarget: 1.3,
    required: ['leftShoulder', 'rightShoulder', 'leftHip', 'rightHip'],
    compensations: [{ id: 'trunkForward', shadow: false }],
    judged: true,
    reliability: '中',
    lifeMeaning: '拿桌上的物品',
    regions: ['shoulder', 'elbow', 'trunk'],
    standingPermit: false,
    speech: {
      purpose: ['這個動作練把手伸出去。', '拿桌上的東西會用到。'],
      start: '坐正，背靠著椅背。',
      steps: ['手慢慢往前伸。', '停一下。', '慢慢收回來。'],
    },
  },
  {
    id: 'knee-extension',
    version: 1,
    name: '坐姿膝伸直',
    spokenName: '把腳伸直',
    view: 'side',
    input: 'pose',
    laterality: 'single',
    metric: 'kneeExtension',
    unit: '度',
    recordLabel: '膝伸直幅度',
    defaultTarget: 155,
    fallbackRest: 95,
    maxTarget: 180,
    required: ['leftHip', 'rightHip', 'leftShoulder', 'rightShoulder'],
    compensations: [{ id: 'trunkBack', shadow: false }],
    judged: true,
    reliability: '中',
    lifeMeaning: '站起、行走',
    regions: ['knee'],
    standingPermit: false,
    speech: {
      purpose: ['這個動作練大腿的力氣。', '站起來、走路會用到。'],
      start: '坐正，手扶著椅子。',
      steps: ['一隻腳慢慢伸直。', '停一下。', '慢慢放下來。'],
    },
  },
  {
    id: 'sit-to-stand',
    version: 1,
    name: '坐到站',
    spokenName: '站起來再坐下',
    view: 'side',
    input: 'pose',
    laterality: 'single',
    metric: 'standUp',
    unit: '度',
    recordLabel: '次數、每次時間',
    defaultTarget: 160,
    fallbackRest: 95,
    maxTarget: 180,
    required: ['leftHip', 'rightHip', 'leftShoulder', 'rightShoulder'],
    compensations: [{ id: 'trunkBack', shadow: true }],
    judged: true,
    reliability: '中',
    lifeMeaning: '起身、如廁',
    regions: ['hip', 'knee', 'trunk'],
    standingPermit: true,
    speech: {
      purpose: ['這個動作練站起來。', '起身、上廁所會用到。'],
      start: '雙腳往後收，身體往前。',
      steps: ['鼻子超過腳尖，站起來。', '站穩。', '慢慢坐，不要用跌的。'],
    },
  },
]

const BY_ID = new Map(EXERCISES.map((e) => [e.id, e]))

export function getExercise(id: string): ExerciseDef | undefined {
  return BY_ID.get(id as ExerciseId)
}

export function requireExercise(id: string): ExerciseDef {
  const def = getExercise(id)
  if (!def) throw new Error(`Unknown exercise: ${id}`)
  return def
}

/**
 * Orders a plan so that exercises sharing a camera view sit together, which
 * means the chair is turned at most once (PRD 9.3). Order within a view is
 * kept as the therapist set it.
 */
export function groupByView<T extends { exerciseId: string }>(items: readonly T[]): T[] {
  const rank: Record<CameraView, number> = { front: 0, frontNear: 1, side: 2 }
  return items
    .map((item, index) => ({ item, index, view: requireExercise(item.exerciseId).view }))
    .sort((a, b) => rank[a.view] - rank[b.view] || a.index - b.index)
    .map((x) => x.item)
}
