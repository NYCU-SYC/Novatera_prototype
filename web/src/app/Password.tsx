import { useState, type FormEvent } from 'react'
import { Link, Navigate, useNavigate } from 'react-router-dom'
import { Button, Field, Notice, Spinner, TextInput } from '@/design/kit'
import { ApiError } from '@/data/api'
import { Wordmark } from './Wordmark'
import { homeFor, useSession } from './session'

const MIN_LENGTH = 10

/**
 * Choosing one's own password. Reached two ways: from the account menu, and straight after signing in
 * with a password someone else chose (a new account, or a one-time password from the manager), in which
 * case nothing else in the system opens until this is done.
 */
export default function Password() {
  const { status, me, changePassword, signOut } = useSession()
  const navigate = useNavigate()
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [again, setAgain] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)

  if (status === 'unknown') return <Spinner />
  if (status !== 'signedIn' || !me) return <Navigate to="/login?next=/account/password" replace />
  const forced = me.mustChangePassword
  const tooShort = next.length > 0 && next.length < MIN_LENGTH
  const differs = again.length > 0 && again !== next
  const ready = current.length > 0 && next.length >= MIN_LENGTH && again === next

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!ready || !me) return
    setBusy(true)
    setError(null)
    try {
      const user = await changePassword(current, next)
      navigate(homeFor(user.role), { replace: true })
    } catch (err) {
      setError(err instanceof ApiError ? err : new ApiError('server', '沒有變更成功，請再試一次。', 0))
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="grid min-h-dvh place-items-center bg-mist px-5 py-10">
      <div className="w-full max-w-sm">
        <Wordmark className="text-ink-800" />
        <h1 className="mt-8 text-2xl text-ink-900">{forced ? '請先設定自己的密碼' : '變更密碼'}</h1>
        <p className="mt-1 text-sm leading-relaxed text-ink-600">
          {forced ? '您現在用的密碼是別人幫您設定的，只能用來設定自己的密碼。設定好之後才能開始使用。' : `${me.name}（${me.email}）`}
        </p>
        <form onSubmit={submit} className="mt-6 flex flex-col gap-4" noValidate>
          <Field label={forced ? '拿到的密碼' : '目前的密碼'}>
            {(id) => <TextInput id={id} type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />}
          </Field>
          <Field label="新密碼" hint={`至少 ${MIN_LENGTH} 個字元。一句自己記得住的話，比一串符號好用。`} error={tooShort ? `還差 ${MIN_LENGTH - next.length} 個字元` : null}>
            {(id) => <TextInput id={id} type="password" autoComplete="new-password" required value={next} onChange={(e) => setNext(e.target.value)} />}
          </Field>
          <Field label="再輸入一次新密碼" error={differs ? '兩次輸入的不一樣' : null}>
            {(id) => <TextInput id={id} type="password" autoComplete="new-password" required value={again} onChange={(e) => setAgain(e.target.value)} />}
          </Field>
          {error ? (
            <Notice tone={error.problem === 'offline' ? 'unclear' : 'stop'} title={error.problem === 'offline' ? '連不上伺服器' : '沒有變更成功'}>
              {error.message}
            </Notice>
          ) : null}
          <Button type="submit" tone="primary" size="lg" busy={busy} disabled={!ready}>
            {forced ? '設定密碼' : '變更密碼'}
          </Button>
        </form>
        <p className="mt-6 text-xs leading-relaxed text-ink-500">變更之後，這個帳號在其他裝置上的登入會一起失效，需要用新密碼重新登入。</p>
        <p className="mt-4 text-sm">
          {forced ? (
            <button type="button" onClick={signOut} className="min-h-11 font-[650] text-leaf-700 underline">登出</button>
          ) : (
            <Link to={homeFor(me.role)} className="inline-flex min-h-11 items-center font-[650] text-leaf-700 underline">不變更，回去</Link>
          )}
        </p>
      </div>
    </main>
  )
}
