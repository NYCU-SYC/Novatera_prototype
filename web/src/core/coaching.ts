import type { ExerciseDef } from './exercises'
import { cuePhrase, type CueId } from './feedback'
import { renderPhrase } from './speech/phrases'

/**
 * The coaching points of an exercise: everything that may be said to a
 * person about how to do it.
 *
 * They are the exercise's own approved wording (starting posture, the three
 * steps, and the fixed correction for each thing the rules watch for), listed
 * in one place. The vision model that comments on posture is given this list
 * and nothing else to draw on, and what it writes is checked against it. So
 * the list is the boundary of what the model can ask of anyone, and it is the
 * thing a therapist reviews.
 */
export type CoachingId = 'start' | 'move' | 'hold' | 'return' | CueId

export interface CoachingPoint {
  id: CoachingId
  text: string
}

/** The corrections a posture reminder may be about, for one exercise. Shadow rules are left out, as everywhere. */
export function correctionIds(def: ExerciseDef): CueId[] {
  const ids: CueId[] = []
  if (cuePhrase('amplitude', def.metric)) ids.push('amplitude')
  for (const c of def.compensations) if (!c.shadow) ids.push(`comp:${c.id}`)
  ids.push('pace')
  return ids
}

export function coachingPoints(def: ExerciseDef): CoachingPoint[] {
  const full = (cue: CueId): string => {
    const key = cuePhrase(cue, def.metric)
    return key ? renderPhrase(key, { length: 'standard', addressAs: '' }) : ''
  }
  const points: CoachingPoint[] = [
    { id: 'start', text: def.speech.start },
    { id: 'move', text: def.speech.steps[0] },
    { id: 'hold', text: def.speech.steps[1] },
    { id: 'return', text: def.speech.steps[2] },
  ]
  for (const id of correctionIds(def)) {
    const text = full(id)
    if (text) points.push({ id, text })
  }
  return points
}
