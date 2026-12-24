import { clsx } from 'clsx'
import { BellRing, BookOpen, ClipboardList, FileCheck2, KeyRound, LogOut, Settings, Users } from 'lucide-react'
import { Link, NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { Wordmark } from '@/app/Wordmark'
import { PASSWORD_PAGE, useSession } from '@/app/session'
import { DemoStrip, Spinner, StatePanel, ToastHost } from '@/design/kit'
import Clients from './Clients'
import Dashboard from './Dashboard'
import Events from './Events'
import Library from './Library'
import PlanBuilder from './PlanBuilder'
import Reports from './Reports'
import SettingsPage from './Settings'
import Trends from './Trends'

const NAV = [
  { to: '/console', end: true, icon: ClipboardList, label: '待辦', roles: ['therapist', 'admin'] },
  { to: '/console/clients', icon: Users, label: '個案', roles: ['therapist', 'admin'] },
  { to: '/console/library', icon: BookOpen, label: '動作庫', roles: ['therapist', 'admin'] },
  { to: '/console/events', icon: BellRing, label: '事件紀錄', roles: ['therapist', 'admin'] },
  { to: '/console/reports', icon: FileCheck2, label: '成效報表', roles: ['therapist'] },
  { to: '/console/settings', icon: Settings, label: '機構設定', roles: ['therapist', 'admin'] },
]

export default function ConsoleApp() {
  const { status, me, signOut } = useSession()
  const location = useLocation()
  if (status === 'unknown') return <Spinner />
  if (status !== 'signedIn' || !me) return <Navigate to={`/login?next=${encodeURIComponent(location.pathname)}`} replace />
  if (me.mustChangePassword) return <Navigate to={PASSWORD_PAGE} replace />
  if (me.role === 'staff')
    return <StatePanel kind="forbidden" title="這裡是治療師與機構主管的後台" detail="現場人員請使用人員 App。" action={<a className="font-[650] text-leaf-700 underline" href="/staff">前往人員 App</a>} />

  return (
    <ToastHost>
      <div className="flex min-h-dvh flex-col bg-paper">
        {me.org.demoMode ? <DemoStrip>臨床參數經職能治療師簽核後，才能建立真實個案。</DemoStrip> : null}
        <div className="flex min-h-0 flex-1">
          <nav aria-label="後台" className="sticky top-0 flex h-dvh w-[13.5rem] shrink-0 flex-col border-r border-ink-100 bg-white px-3 py-5 print:hidden">
            <Wordmark className="px-2 text-ink-800" />
            <p className="mt-1 truncate px-2 text-xs text-ink-500">{me.org.name}</p>
            <ul className="mt-6 grid gap-0.5">
              {NAV.filter((n) => n.roles.includes(me.role)).map((n) => (
                <li key={n.to}>
                  <NavLink to={n.to} end={n.end} className={({ isActive }) => clsx('flex min-h-11 items-center gap-3 rounded-md px-3 text-sm font-[600]', isActive ? 'bg-ink-800 text-white' : 'text-ink-700 hover:bg-ink-50')}>
                    <n.icon className="size-[1.15rem]" aria-hidden />
                    {n.label}
                  </NavLink>
                </li>
              ))}
            </ul>
            <div className="mt-auto border-t border-ink-100 pt-3">
              <p className="px-2 text-sm font-[650] text-ink-900">{me.name}</p>
              <p className="px-2 text-xs text-ink-500">{me.role === 'therapist' ? '治療師' : '機構主管'}</p>
              <Link to={PASSWORD_PAGE} className="mt-2 flex min-h-11 w-full items-center gap-3 rounded-md px-3 text-sm font-[600] text-ink-600 hover:bg-ink-50">
                <KeyRound className="size-[1.15rem]" aria-hidden />
                變更密碼
              </Link>
              <button type="button" onClick={signOut} className="flex min-h-11 w-full items-center gap-3 rounded-md px-3 text-sm font-[600] text-ink-600 hover:bg-ink-50">
                <LogOut className="size-[1.15rem]" aria-hidden />
                登出
              </button>
            </div>
          </nav>
          <main className="min-w-0 flex-1 px-8 py-7">
            <div className="mx-auto max-w-[76rem]">
              <Routes>
                <Route index element={<Dashboard />} />
                <Route path="clients" element={<Clients />} />
                <Route path="clients/:id" element={<Clients />} />
                <Route path="clients/:id/plan" element={<PlanBuilder />} />
                <Route path="clients/:id/trends" element={<Trends />} />
                <Route path="library" element={<Library />} />
                <Route path="events" element={<Events />} />
                <Route path="reports" element={<Reports />} />
                <Route path="reports/:id" element={<Reports />} />
                <Route path="settings" element={<SettingsPage />} />
                <Route path="*" element={<Navigate to="/console" replace />} />
              </Routes>
            </div>
          </main>
        </div>
      </div>
    </ToastHost>
  )
}
