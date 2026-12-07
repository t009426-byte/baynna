import { lazy, Suspense } from 'react'
import { BrowserRouter, Navigate, Route, Routes, useParams } from 'react-router-dom'
import { Background, Button, Logo, Spinner } from './components/ui'
import { ToastProvider } from './components/Toast'
import { I18nProvider, useI18n } from './i18n'
import { SessionProvider, useSession } from './hooks/session'
import Home from './pages/Home'
import RoomPage from './pages/Room'

const Admin = lazy(() => import('./pages/Admin'))

function Gate({ children }: { children: React.ReactNode }) {
  const { status, error, retry } = useSession()
  const { t, tx } = useI18n()
  if (status === 'loading') {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-6">
        <Logo size="lg" />
        <Spinner className="h-8 w-8" />
      </div>
    )
  }
  if (status === 'error') {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-4 p-6 text-center">
        <Logo size="lg" />
        <p className="mt-4 max-w-sm text-white/75">{tx(`err_${error}`)}</p>
        {error === 'anon_disabled' && (
          <p className="max-w-sm text-xs text-white/45" dir="ltr">Supabase → Authentication → Sign In / Providers → Allow anonymous sign-ins</p>
        )}
        <Button variant="neon" onClick={retry}>{t('retry')}</Button>
      </div>
    )
  }
  return <>{children}</>
}

function JoinRedirect() {
  const { code = '' } = useParams()
  return <Navigate to={`/r/${code.toUpperCase()}`} replace />
}

export default function App() {
  return (
    <I18nProvider>
      <ToastProvider>
        <SessionProvider>
          <Background />
          <BrowserRouter>
            <Gate>
              <Routes>
                <Route path="/" element={<Home />} />
                <Route path="/r/:code" element={<RoomPage />} />
                <Route path="/join/:code" element={<JoinRedirect />} />
                <Route path="/admin" element={<Suspense fallback={<div className="flex min-h-dvh items-center justify-center"><Spinner className="h-8 w-8" /></div>}><Admin /></Suspense>} />
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            </Gate>
          </BrowserRouter>
        </SessionProvider>
      </ToastProvider>
    </I18nProvider>
  )
}
