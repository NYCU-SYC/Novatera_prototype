import { createContext, useContext, useMemo } from 'react'

/**
 * The brief confirmation at the foot of the screen after an action.
 * `ToastHost` (in kit.tsx) shows them; any component under it reports with `useToast`.
 */
export type ToastTone = 'good' | 'stop' | 'info'

export const ToastContext = createContext<(text: string, tone?: ToastTone) => void>(() => undefined)

export function useToast() {
  const push = useContext(ToastContext)
  return useMemo(
    () => ({
      done: (text: string) => push(text, 'good'),
      fail: (error: unknown) => push(error instanceof Error ? error.message : '沒有成功，請再試一次。', 'stop'),
    }),
    [push],
  )
}
