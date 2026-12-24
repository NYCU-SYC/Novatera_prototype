import { useSyncExternalStore } from 'react'
import type { HomeResult } from './engine/types'
import { addResult, clearAll, loadHistory, loadProfile, saveProfile, updateResult, type HomeProfile } from './store'

/** The profile and the history as the screens see them: read once, and re-read whenever either is changed here. */
let profile = loadProfile()
let history = loadHistory()
const listeners = new Set<() => void>()
const tell = () => listeners.forEach((l) => l())
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

export function useProfile(): HomeProfile {
  return useSyncExternalStore(subscribe, () => profile)
}

export function useHistory(): HomeResult[] {
  return useSyncExternalStore(subscribe, () => history)
}

export function patchProfile(patch: Partial<HomeProfile>): void {
  profile = { ...profile, ...patch }
  saveProfile(profile)
  tell()
}

/** Keeps a finished session (the demonstration and the stand-in figure are not kept), or replaces it when its closing words change. */
export function keepResult(result: HomeResult): void {
  if (history.some((r) => r.id === result.id)) updateResult(result.id, result)
  else addResult(result)
  history = loadHistory()
  tell()
}

export function forgetEverything(): void {
  clearAll()
  profile = loadProfile()
  history = loadHistory()
  tell()
}

/** Sessions that count toward "how many times has this person done this", for how often to praise. */
export function sessionsCompleted(): number {
  return history.filter((r) => r.endReason === 'completed').length
}
