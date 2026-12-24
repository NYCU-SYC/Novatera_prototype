import { requireExercise, type MetricId } from '@/core/exercises'
import { cuePhrase, type CueId } from '@/core/feedback'
import { renderPhrase } from '@/core/speech/phrases'
import type { BodyMark } from './parts'

/** The short on-screen form of a cue. The spoken form may be longer. */
export function cueLabel(cue: CueId, exerciseId: string): string {
  const key = cuePhrase(cue, requireExercise(exerciseId).metric)
  return key ? renderPhrase(key, { length: 'short', addressAs: '' }).replace(/。$/, '') : '再調整'
}

/** Which part of the body an exercise's main measure is about. */
export function workingPart(metric: MetricId): BodyMark['part'] {
  if (metric === 'kneeLift' || metric === 'kneeExtension' || metric === 'standUp') return 'legs'
  if (metric === 'trunkSideBend' || metric === 'trunkRotation') return 'trunk'
  return 'arms'
}
