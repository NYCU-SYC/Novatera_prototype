import { requireExercise, type ExerciseId } from '@/core/exercises'
import { DEFAULT_PARAMS } from '@/core/params'
import type { HomePlan } from './types'

/**
 * The routines offered at home.
 *
 * Every exercise here is done sitting down and facing the camera. Standing
 * exercises and those that need the chair turned sideways are left out: at
 * home nobody is beside the person. Counts stay inside the range the product
 * plan treats as ordinary (at most 12 per set, 3 sets, 15 minutes).
 *
 * These are general-purpose routines chosen by the person, not prescriptions.
 * They and the targets behind them are product assumptions awaiting review by
 * an occupational therapist.
 */
export const HOME_PLANS: readonly HomePlan[] = [
  {
    id: 'arms',
    name: '肩膀與手臂',
    blurb: '拿高處的東西、穿衣服會用到',
    area: 'arms',
    minutes: 8,
    items: [
      { exerciseId: 'arm-abduction', reps: 8, sets: 2, restSeconds: 20 },
      { exerciseId: 'hand-to-head', reps: 5, sets: 1, restSeconds: 20 },
      { exerciseId: 'hand-to-opposite-shoulder', reps: 5, sets: 1, restSeconds: 20 },
    ],
  },
  {
    id: 'trunk',
    name: '身體與腰',
    blurb: '轉身、彎腰撿東西會用到',
    area: 'trunk',
    minutes: 6,
    items: [
      { exerciseId: 'trunk-side-bend', reps: 5, sets: 2, restSeconds: 20 },
      { exerciseId: 'trunk-rotation', reps: 5, sets: 1, restSeconds: 20 },
    ],
  },
  {
    id: 'legs',
    name: '腿與踏步',
    blurb: '走路、上下樓梯會用到',
    area: 'legs',
    minutes: 5,
    items: [{ exerciseId: 'seated-marching', reps: 8, sets: 2, restSeconds: 25 }],
  },
  {
    id: 'light',
    name: '輕鬆動一動',
    blurb: '今天想少做一點的時候',
    area: 'all',
    minutes: 4,
    items: [
      { exerciseId: 'arm-abduction', reps: 6, sets: 1, restSeconds: 20 },
      { exerciseId: 'hand-to-opposite-shoulder', reps: 4, sets: 1, restSeconds: 20 },
    ],
  },
]

/** Exercises that can be judged from the shoulders and arms alone, with the hips out of the picture. */
export const UPPER_BODY_OK: ReadonlySet<ExerciseId> = new Set(['arm-abduction', 'hand-to-head', 'hand-to-opposite-shoulder'])

/** The three movements offered in the one-minute demonstration. Short, and readable from a laptop camera. */
export const DEMO_EXERCISES: readonly ExerciseId[] = ['arm-abduction', 'hand-to-head', 'hand-to-opposite-shoulder']

export function demoPlan(exerciseId: ExerciseId): HomePlan {
  const def = requireExercise(exerciseId)
  // About twenty-five seconds of movement. Where the sides take turns a repetition is one side, so two each
  // side is four movements; where both arms move together, five.
  const reps = def.laterality === 'alternating' ? 2 : 5
  return { id: `demo-${exerciseId}`, name: '一分鐘體驗', blurb: def.lifeMeaning, area: 'arms', minutes: 1, items: [{ exerciseId, reps, sets: 1, restSeconds: 0 }] }
}

export function getPlan(id: string): HomePlan | undefined {
  return HOME_PLANS.find((p) => p.id === id)
}

/** A rough length for a routine, from the tempo the exercises are taught at. */
export function estimateMs(plan: HomePlan, perRepMs = repMs()): number {
  let ms = 20_000
  plan.items.forEach((item, i) => {
    const def = requireExercise(item.exerciseId)
    const reps = item.reps * (def.laterality === 'alternating' ? 2 : 1)
    ms += 18_000 + item.sets * reps * perRepMs + (item.sets - 1) * item.restSeconds * 1000 + (i < plan.items.length - 1 ? 15_000 : 0)
  })
  return ms
}

/** One repetition at an unhurried pace: people at home move a little quicker than the taught tempo. */
export function repMs(): number {
  return (DEFAULT_PARAMS['tempo.upMs'] + DEFAULT_PARAMS['tempo.holdMs'] + DEFAULT_PARAMS['tempo.downMs']) * 0.8
}
