import type { HomeResult } from './engine/types'

/**
 * What the home version remembers, kept on this device only.
 *
 * There is no account and nothing is sent to a server: the person's name,
 * their settings and the record of each session live in this browser's own
 * storage. Clearing the browser's data, or pressing "clear" in the settings,
 * removes them. Sessions done in the one-minute demonstration, or with the
 * stand-in figure, are never written here.
 */
export interface HomeProfile {
  /** How the coach addresses the person, for example 阿嬤 or 王伯伯. May be empty. */
  name: string
  textSize: 'standard' | 'large'
  voice: boolean
  speechRate: 'slow' | 'normal'
  mirror: boolean
  highContrast: boolean
  cues: 'few' | 'standard' | 'many'
  /** Ask for a smaller movement than the exercise library's default. */
  gentle: boolean
  /** When the first-use pages were finished and the safety notice agreed to; null until then. */
  onboardedAt: number | null
}

export const DEFAULT_PROFILE: HomeProfile = { name: '', textSize: 'standard', voice: true, speechRate: 'normal', mirror: true, highContrast: false, cues: 'standard', gentle: false, onboardedAt: null }

const PROFILE_KEY = 'nv.home.profile'
const HISTORY_KEY = 'nv.home.history'
const KEEP = 200

// Storage can be unavailable (private windows, blocked by policy) or full. Then the app still works, for this visit only.
const memory = new Map<string, string>()
function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key)
  } catch {
    return memory.get(key) ?? null
  }
}
function write(key: string, value: string | null): boolean {
  try {
    if (value === null) window.localStorage.removeItem(key)
    else window.localStorage.setItem(key, value)
    return true
  } catch {
    if (value === null) memory.delete(key)
    else memory.set(key, value)
    return false
  }
}

export function loadProfile(): HomeProfile {
  try {
    const raw = read(PROFILE_KEY)
    return raw ? { ...DEFAULT_PROFILE, ...(JSON.parse(raw) as Partial<HomeProfile>) } : DEFAULT_PROFILE
  } catch {
    return DEFAULT_PROFILE
  }
}

/** Returns false when the device would not keep it (it is then remembered for this visit only). */
export function saveProfile(profile: HomeProfile): boolean {
  return write(PROFILE_KEY, JSON.stringify(profile))
}

export function loadHistory(): HomeResult[] {
  try {
    const raw = read(HISTORY_KEY)
    const list = raw ? (JSON.parse(raw) as HomeResult[]) : []
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}

/** Keeps a finished session. The demonstration and the stand-in figure are a person's record of nothing, and are not kept. */
export function addResult(result: HomeResult): boolean {
  if (result.demo || result.simulated) return false
  const list = [...loadHistory().filter((r) => r.id !== result.id), result].sort((a, b) => a.startedAt - b.startedAt).slice(-KEEP)
  return write(HISTORY_KEY, JSON.stringify(list))
}

export function updateResult(id: string, patch: Partial<HomeResult>): void {
  const list = loadHistory()
  const i = list.findIndex((r) => r.id === id)
  if (i < 0) return
  list[i] = { ...list[i]!, ...patch }
  write(HISTORY_KEY, JSON.stringify(list))
}

export function clearAll(): void {
  write(PROFILE_KEY, null)
  write(HISTORY_KEY, null)
}

const DAY = 86_400_000
export function dayKey(ms: number): string {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** A day counts when a session on it got as far as at least one counted or led repetition. */
function activeDays(history: readonly HomeResult[]): Set<string> {
  return new Set(history.filter((r) => r.totals.reps + r.totals.led > 0).map((r) => dayKey(r.startedAt)))
}

/** Monday to Sunday of the week containing `now`: which days have a stamp, and which is today. */
export function weekStamps(history: readonly HomeResult[], now: number): { date: number; stamped: boolean; today: boolean; future: boolean }[] {
  const days = activeDays(history)
  const d = new Date(now)
  d.setHours(12, 0, 0, 0)
  const monday = d.getTime() - ((d.getDay() + 6) % 7) * DAY
  return Array.from({ length: 7 }, (_, i) => {
    const date = monday + i * DAY
    return { date, stamped: days.has(dayKey(date)), today: dayKey(date) === dayKey(now), future: date > d.getTime() }
  })
}

/** Days in a row with exercise, ending today or yesterday. */
export function streak(history: readonly HomeResult[], now: number): number {
  const days = activeDays(history)
  const noon = new Date(now)
  noon.setHours(12, 0, 0, 0)
  let cursor = noon.getTime()
  if (!days.has(dayKey(cursor))) cursor -= DAY
  let n = 0
  while (days.has(dayKey(cursor))) {
    n += 1
    cursor -= DAY
  }
  return n
}

export function doneToday(history: readonly HomeResult[], now: number): boolean {
  return activeDays(history).has(dayKey(now))
}
