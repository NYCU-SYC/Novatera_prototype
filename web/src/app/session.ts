import { create } from 'zustand'
import { api, credentials, onSignedOut } from '@/data/api'
import type { Me } from '@/data/types'

interface SessionState {
  me: Me | null
  /** `unknown` until the stored token has been checked once. */
  status: 'unknown' | 'signedIn' | 'signedOut'
  restore(): Promise<void>
  signIn(email: string, password: string): Promise<Me>
  signOut(): void
  refresh(): Promise<void>
  /** Sets a new password. The sign-in held here is replaced; every other one stops working. */
  changePassword(current: string, next: string): Promise<Me>
}

export const useSession = create<SessionState>((set, get) => ({
  me: null,
  status: 'unknown',
  async restore() {
    if (!credentials.get('staff')) return set({ status: 'signedOut', me: null })
    try {
      set({ me: await api.get<Me>('/auth/me'), status: 'signedIn' })
    } catch {
      // A network failure must not sign anyone out: keep the token and let the page show "offline".
      if (!credentials.get('staff')) set({ status: 'signedOut', me: null })
      else if (get().status === 'unknown') set({ status: 'signedOut', me: null })
    }
  },
  async signIn(email, password) {
    const out = await api.post<{ token: string; user: Me }>('/auth/login', { email, password })
    credentials.set('staff', out.token)
    set({ me: out.user, status: 'signedIn' })
    return out.user
  },
  signOut() {
    credentials.set('staff', null)
    set({ me: null, status: 'signedOut' })
  },
  async refresh() {
    try {
      set({ me: await api.get<Me>('/auth/me') })
    } catch {
      /* keep what we have */
    }
  },
  async changePassword(current, next) {
    const out = await api.post<{ token: string; user: Me }>('/auth/password', { currentPassword: current, newPassword: next })
    credentials.set('staff', out.token)
    set({ me: out.user, status: 'signedIn' })
    return out.user
  },
}))

onSignedOut((realm) => {
  if (realm === 'staff') useSession.setState({ me: null, status: 'signedOut' })
})

/** Where each role lands after signing in. */
export function homeFor(role: string): string {
  return role === 'staff' ? '/staff' : '/console'
}

export const PASSWORD_PAGE = '/account/password'
