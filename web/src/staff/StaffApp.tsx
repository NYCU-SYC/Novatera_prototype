import { clsx } from 'clsx'
import { CloudOff, KeyRound, ListChecks, LogOut, MonitorPlay } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { Link, NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { Wordmark } from '@/app/Wordmark'
import { PASSWORD_PAGE, useSession } from '@/app/session'
import { DemoStrip, Spinner, ToastHost } from '@/design/kit'
import { chime, setRinging, unlockAlarm } from './alarm'
import { attachStaffLive, useStaffLive } from './live'
import Monitor from './Monitor'
import PersonSettings from './PersonSettings'
import Today from './Today'

const ORANGE_REMIND_MS = 120_000

/** Rings for red alerts nobody has answered; chimes for new orange ones and again if they sit for two minutes. */
function useAlarm() {
  const alerts = useStaffLive((s) => s.alerts)
  const chimed = useRef(new Map<string, number>())
  useEffect(() => {
    const open = alerts.filter((a) => !a.acknowledgedAt && !a.resolvedAt)
    setRinging(open.some((a) => a.level === 'red'))
    const check = () => {
      const now = Date.now()
      for (const a of open) {
        if (a.level !== 'orange') continue
        const last = chimed.current.get(a.id)
        if (last === undefined || now - last >= ORANGE_REMIND_MS) {
          chimed.current.set(a.id, now)
          chime()
        }
      }
    }
    check()
    const t = setInterval(check, 5000)
    return () => clearInterval(t)
  }, [alerts])
  useEffect(() => () => setRinging(false), [])
}

export default function StaffApp() {
  const { status, me, signOut } = useSession()
  const location = useLocation()
  const link = useStaffLive((s) => s.link)
  const needing = useStaffLive((s) => s.alerts.filter((a) => !a.resolvedAt).length)
  const active = useStaffLive((s) => Object.values(s.stations).filter((st) => st.online && st.stage && st.stage !== 'standby').length)
  const signedIn = status === 'signedIn'

  useEffect(() => (signedIn ? attachStaffLive() : undefined), [signedIn])
  useAlarm()

  if (status === 'unknown') return <Spinner />
  if (!signedIn || !me) return <Navigate to={`/login?next=${encodeURIComponent(location.pathname)}`} replace />
  if (me.mustChangePassword) return <Navigate to={PASSWORD_PAGE} replace />

  const tab = ({ isActive }: { isActive: boolean }) =>
    clsx('relative flex min-h-14 items-center gap-2 whitespace-nowrap px-3 text-base font-[650] sm:px-5', isActive ? 'text-ink-900 after:absolute after:inset-x-3 after:bottom-0 after:h-[3px] after:rounded-full after:bg-leaf-600' : 'text-ink-500 hover:text-ink-800')

  return (
    <ToastHost>
      <div className="flex min-h-dvh flex-col bg-mist" onPointerDown={unlockAlarm}>
        {me.org.demoMode ? <DemoStrip /> : null}
        <header className="flex flex-wrap items-center gap-x-2 border-b border-ink-100 bg-white pl-4 pr-2">
          <Wordmark compact className="text-ink-800" />
          <span className="ml-1 hidden truncate text-sm text-ink-600 sm:block">{me.org.name}</span>
          <nav className="order-last -ml-2 flex w-full border-t border-ink-100 sm:order-none sm:ml-4 sm:w-auto sm:border-t-0" aria-label="人員 App">
            <NavLink to="/staff" end className={tab}>
              <ListChecks className="size-5" aria-hidden />
              今日名單
            </NavLink>
            <NavLink to="/staff/monitor" className={tab}>
              <MonitorPlay className="size-5" aria-hidden />
              進行中
              {active ? <span className="tabular text-ink-500">{active}</span> : null}
              {needing ? (
                <span className="tabular rounded-full bg-vermilion-600 px-2 py-0.5 text-xs text-white" aria-label={`${needing} 件需要處理`}>
                  {needing}
                </span>
              ) : null}
            </NavLink>
          </nav>
          <span className="ml-auto truncate text-sm text-ink-600">{me.name}</span>
          <Link to={PASSWORD_PAGE} className="grid size-11 shrink-0 place-items-center rounded-md text-ink-600 hover:bg-ink-100" aria-label="變更密碼" title="變更密碼">
            <KeyRound className="size-5" aria-hidden />
          </Link>
          <button type="button" onClick={signOut} className="grid size-11 shrink-0 place-items-center rounded-md text-ink-600 hover:bg-ink-100" aria-label="登出">
            <LogOut className="size-5" aria-hidden />
          </button>
        </header>
        {link === 'offline' ? (
          <div role="status" className="flex items-center justify-center gap-2 bg-fog-100 px-4 py-2 text-sm font-[600] text-fog-600">
            <CloudOff className="size-4" aria-hidden />
            離線中，訓練站的警報聲仍有效。恢復連線後這裡會自動更新。
          </div>
        ) : null}
        <main className="min-h-0 flex-1">
          <Routes>
            <Route index element={<Today />} />
            <Route path="monitor" element={<Monitor />} />
            <Route path="person/:id" element={<PersonSettings />} />
            <Route path="*" element={<Navigate to="/staff" replace />} />
          </Routes>
        </main>
      </div>
    </ToastHost>
  )
}
