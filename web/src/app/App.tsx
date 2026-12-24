import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Suspense, lazy, useEffect } from 'react'
import { BrowserRouter, Route, Routes } from 'react-router-dom'
import { ApiError } from '@/data/api'
import { useSession } from './session'
import { Spinner, StatePanel } from '@/design/kit'

// Each surface loads only its own code: the family's phone never downloads the pose model's glue.
const Landing = lazy(() => import('./Landing'))
const Login = lazy(() => import('./Login'))
const Password = lazy(() => import('./Password'))
const HomeApp = lazy(() => import('@/home/HomeApp'))
const StaffApp = lazy(() => import('@/staff/StaffApp'))
const ConsoleApp = lazy(() => import('@/console/ConsoleApp'))
const FamilyApp = lazy(() => import('@/family/FamilyApp'))
const StationShell = lazy(() => import('@/station/StationShell'))

// Development-only routes are compiled out of production builds.
const devRoutes = import.meta.env.DEV || import.meta.env.VITE_ENABLE_DEV_ROUTES === '1'
const StationReplay = devRoutes ? lazy(() => import('@/dev/StationReplay')) : null
const Styleguide = devRoutes ? lazy(() => import('@/dev/Styleguide')) : null
const StationLiveReplay = devRoutes ? lazy(() => import('@/dev/StationLiveReplay')) : null

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      refetchOnWindowFocus: true,
      // Being told "no" is an answer; only network and server trouble is worth another try.
      retry: (count, error) => count < 2 && error instanceof ApiError && (error.problem === 'offline' || error.problem === 'server'),
    },
  },
})

function Root() {
  const restore = useSession((s) => s.restore)
  useEffect(() => {
    void restore()
  }, [restore])
  return (
    <Suspense fallback={<Spinner />}>
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="/login" element={<Login />} />
        <Route path="/account/password" element={<Password />} />
        <Route path="/home/*" element={<HomeApp />} />
        <Route path="/staff/*" element={<StaffApp />} />
        <Route path="/console/*" element={<ConsoleApp />} />
        <Route path="/family/*" element={<FamilyApp />} />
        <Route path="/station" element={<StationShell />} />
        {StationReplay ? <Route path="/dev/station" element={<StationReplay />} /> : null}
        {Styleguide ? <Route path="/dev/styleguide" element={<Styleguide />} /> : null}
        {StationLiveReplay ? <Route path="/dev/station-live" element={<StationLiveReplay />} /> : null}
        <Route path="*" element={<StatePanel kind="empty" title="找不到這一頁" detail="網址可能打錯了，或這一頁已經移走。" action={<a className="font-[650] text-leaf-700 underline" href="/">回首頁</a>} />} />
      </Routes>
    </Suspense>
  )
}

/** The whole web app: one bundle, four surfaces, each loading only its own code. */
export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Root />
      </BrowserRouter>
    </QueryClientProvider>
  )
}
