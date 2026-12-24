/** Shapes the API returns. Kept next to the client so pages share one definition. */
export type Role = 'admin' | 'therapist' | 'staff'

export interface Me {
  id: string
  name: string
  email: string
  role: Role
  /** True while the password is one that someone else chose: only choosing one's own is possible. */
  mustChangePassword: boolean
  org: { id: string; name: string; demoMode: boolean }
}

export interface StationStatus {
  stationId: string
  stationName?: string
  online: boolean
  at: string
  stage?: string
  clientId?: string | null
  clientName?: string | null
  exerciseName?: string | null
  exerciseIndex?: number
  exerciseCount?: number
  set?: number
  sets?: number
  rep?: number
  reps?: number
  overlay?: string | null
  prompt?: string | null
  followAlong?: boolean
  needsStaff?: string | null
  minutesLeft?: number | null
  tracking?: string | null
  latencyMs?: number | null
  /** The station's page is not in front, so its camera is not being read. */
  hidden?: boolean
}

export interface StationInfo {
  id: string
  name: string
  distance: 'far' | 'table'
  buttons: 'one' | 'three'
  gestureStop: boolean
  voiceKeyword: boolean
  paired: boolean
  online: boolean
  status: StationStatus | null
  envCheckedToday: boolean
  lastSeenAt: string | null
}

export interface AlertItem {
  id: string
  level: 'orange' | 'red'
  code: string
  text: string
  stationId: string | null
  stationName: string | null
  clientId: string | null
  clientName: string | null
  raisedAt: string
  acknowledgedBy: string | null
  acknowledgedAt: string | null
  escalatedAt: string | null
  resolvedAt: string | null
  resolution: string | null
  note: string | null
  falseAlarm: boolean
}

export interface RosterRow {
  id: string
  name: string
  addressAs: string
  seat: string | null
  hasPhoto: boolean
  state: 'waiting' | 'inProgress' | 'done' | 'endedEarly' | 'absent'
  detail: string | null
  blocked: string | null
  staffNote: string | null
  needsOnboarding: boolean
  demo: boolean
  /** Set when the station this person was on went away in the middle of a session. */
  interrupted?: string | null
}

export interface ClientFile {
  id: string
  fullName: string
  addressAs: string
  seat: string | null
  hasPhoto: boolean
  active: boolean
  demo: boolean
  consented: boolean
  staffNote: string | null
  needsOnboarding: boolean
  language?: 'zh' | 'nan'
  speechRate?: 'slow' | 'normal'
  volume?: number
  captionSize?: 'large' | 'xlarge'
  highContrast?: boolean
  mirror?: boolean
  musicEra?: string | null
  consentAt?: string | null
  birthYear?: number | null
  consentBy?: string | null
  consentFamily?: Record<string, boolean>
  affectedSide?: 'none' | 'left' | 'right'
  cueFrequency?: 'few' | 'standard' | 'many'
  raiseLevel?: 'shoulder' | 'chest'
  sentenceLength?: 'short' | 'standard'
  promptWaitMs?: number
  lifeGoal?: string | null
  aids?: string | null
  sensoryNote?: string | null
  standingPermit?: boolean
  weeklyGoal?: number
  precautions?: string | null
  familyHiddenExercises?: string[]
  plan?: { id: string; version: number; minutes: number; items: { name: string; reps: number; sets: number }[]; publishedAt: string | null } | null
}

export interface PlanItemDto {
  exerciseId: string
  reps: number
  sets: number
  side: 'left' | 'right' | 'both'
  target: { left?: number; right?: number }
  safeMax?: { left?: number; right?: number }
  restSeconds?: number
}

export interface PlanDto {
  id: string
  clientId: string
  version: number
  status: 'draft' | 'published' | 'archived'
  template: string | null
  items: PlanItemDto[]
  standingPermit: boolean
  maxMinutes: number
  autoAdjustReps: number
  confirmedWarnings: string[]
  note: string | null
  createdAt: string
  publishedAt: string | null
  reviewedAt: string | null
}

export interface PlanCheck {
  blockers: string[]
  warnings: string[]
  passed: string[]
  minutes: number
  needsChairTurn: boolean
  exerciseCount: number
}

export interface ExerciseDto {
  id: string
  name: string
  version: number
  view: 'front' | 'side' | 'frontNear'
  input: 'pose' | 'hand'
  laterality: string
  unit: string
  recordLabel: string
  defaultTarget: number
  maxTarget: number
  judged: boolean
  judges: string[]
  reliability: '高' | '中' | '低'
  lifeMeaning: string
  standingPermit: boolean
  regions: string[]
  compensations: { id: string; name: string; shadow: boolean }[]
  purpose: string[]
  start: string
  steps: string[]
  enabled: boolean
  note: string | null
  validation: string
  available: boolean
}

export interface ReportItem {
  exerciseId: string
  name: string
  recordLabel: string
  unit: string
  judged: boolean
  outcome: string
  outcomeText: string
  sets: number
  repsVerified: number
  repsUnverified: number
  repsLed: number
  achieved: number
  near: number
  below: number
  peakMedian: number | null
  baseline: number | null
  vsBaseline: number | null
  compensations: Record<string, { yellow: number; red: number }>
  compensationReps: number
  confidence: string
  downgraded: boolean
}

export interface ReportDto {
  id: string
  sessionId: string
  clientId: string
  clientName: string
  addressAs: string
  startedAt: string
  status: 'draft' | 'signed'
  exceptions: string[]
  consistent: boolean
  source: 'template' | 'llm' | 'edited'
  signedAt: string | null
  signedBy: string | null
  planVersion: number
  demo: boolean
  data?: {
    endReasonText: string
    activeMinutes: number
    exercisesPlanned: number
    exercisesDone: number
    completionRate: number
    repsVerified: number
    repsLed: number
    pain: string
    fatigue: string
    cuesSpoken: number
    cuesVisual: number
    safetyEvents: { type: string; kind: string; via?: string }[]
    /** Posture reminders the AI coach said during the session, word for word. Absent on reports made before the feature existed. */
    aiCoach?: { exerciseId: string; name: string; source: 'vlm' | 'rule'; issue: string; text: string }[]
    items: ReportItem[]
  }
  narrative?: string
  sentences?: { text: string; refs: string[]; issues: string[] }[]
  issues?: string[]
  llmAvailable?: boolean
}
