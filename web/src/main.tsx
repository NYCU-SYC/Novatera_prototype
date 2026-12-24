import { StrictMode, Suspense, lazy } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Route, Routes } from 'react-router-dom'
import './styles/index.css'

// Development-only routes are compiled out of production builds.
const devRoutes = import.meta.env.DEV || import.meta.env.VITE_ENABLE_DEV_ROUTES === '1'
const StationReplay = devRoutes ? lazy(() => import('./dev/StationReplay')) : null

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <Suspense fallback={null}>
        <Routes>
          {StationReplay ? <Route path="/dev/station" element={<StationReplay />} /> : null}
          <Route path="*" element={<div />} />
        </Routes>
      </Suspense>
    </BrowserRouter>
  </StrictMode>,
)
