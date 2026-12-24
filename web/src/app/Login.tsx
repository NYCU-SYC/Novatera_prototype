import { useState, type FormEvent } from 'react'
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom'
import { Button, Field, Notice, TextInput } from '@/design/kit'
import { ApiError } from '@/data/api'
import { Wordmark } from './Wordmark'
import { homeFor, PASSWORD_PAGE, useSession } from './session'

export default function Login() {
  const { status, me, signIn } = useSession()
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const next = params.get('next')

  if (status === 'signedIn' && me) return <Navigate to={me.mustChangePassword ? PASSWORD_PAGE : next && next.startsWith('/') ? next : homeFor(me.role)} replace />

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const user = await signIn(email.trim(), password)
      navigate(user.mustChangePassword ? PASSWORD_PAGE : next && next.startsWith('/') ? next : homeFor(user.role), { replace: true })
    } catch (err) {
      setError(err instanceof ApiError ? err : new ApiError('server', '登入沒有成功，請再試一次。', 0))
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="grid min-h-dvh place-items-center bg-mist px-5 py-10">
      <div className="w-full max-w-sm">
        <Wordmark className="text-ink-800" />
        <h1 className="mt-8 text-2xl text-ink-900">工作人員登入</h1>
        <p className="mt-1 text-sm text-ink-600">現場人員、治療師與機構主管使用同一個入口。</p>
        <form onSubmit={submit} className="mt-6 flex flex-col gap-4" noValidate>
          <Field label="電子郵件">
            {(id) => <TextInput id={id} type="email" autoComplete="username" inputMode="email" required value={email} onChange={(e) => setEmail(e.target.value)} />}
          </Field>
          <Field label="密碼">
            {(id) => <TextInput id={id} type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />}
          </Field>
          {error ? (
            <Notice tone={error.problem === 'offline' ? 'unclear' : 'stop'} title={error.problem === 'offline' ? '連不上伺服器' : '沒有登入成功'}>
              {error.message}
            </Notice>
          ) : null}
          <Button type="submit" tone="primary" size="lg" busy={busy} disabled={!email || !password}>
            登入
          </Button>
        </form>
        <p className="mt-6 text-xs leading-relaxed text-ink-500">忘記密碼時，請機構主管在「機構設定」裡重設，您會拿到一組一次性的密碼。連續輸入錯誤 5 次會暫停 1 分鐘。</p>
      </div>
    </main>
  )
}
