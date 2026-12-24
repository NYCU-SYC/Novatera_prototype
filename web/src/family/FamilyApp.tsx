/**
 * The family view (家-01 to 家-05): one phone page that answers, in order,
 * "did they exercise today", "how was the week", "what has changed", then
 * anything the institution wants the family to know and do.
 *
 * It shows no picture, no angle, no score, and nothing the elder did not
 * agree to share. Opened with a one-time code handed over by the institution.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { clsx } from 'clsx'
import { Check, Phone, VideoOff } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Wordmark } from '@/app/Wordmark'
import { ApiError, api, credentials } from '@/data/api'
import { dayLabel, hhmm } from '@/data/format'
import { Button, Field, Notice, Problem, Spinner, TextInput, ToastHost } from '@/design/kit'
import { LandmarkCompare } from '@/design/LandmarkCompare'

interface Day { date: string; stamped: boolean; future: boolean; minutes: number | null; exercises: number | null; feeling: string | null; finishedAt: string | null; endedEarly: boolean; absence: string | null }
interface Compare { exerciseId: string; name: string; levels: string[]; enough: boolean; sentence: string; then?: number; now?: number; thenLabel?: string; note?: string | null }
interface Overview {
  elder: string; contact: string; orgName: string; orgPhone: string | null; demo: boolean; updatedAt: string; privacy: string
  scope: Record<'attendance' | 'progress' | 'events' | 'advice', boolean>
  today?: { state: 'done' | 'notYet' | 'none' | 'absent'; finishedAt?: string; minutes?: number; exercises?: number; exercisesPlanned?: number; feeling?: string | null; endedEarly?: boolean; absence?: string | null }
  week?: { days: Day[]; count: number; goal: number }
  progress?: Compare[]
  events?: { id: string; title: string; body: { what: string; did: string; you: string }; at: string | null; read: boolean }[]
  advice?: { id: string; items: string[]; author: string | null; updatedAt: string | null; read: boolean } | null
}
const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日']

export default function FamilyApp() {
  const [token, setToken] = useState(() => credentials.get('family'))
  return (
    <ToastHost>
      <div className="min-h-dvh bg-paper" data-surface="family">
        <div className="mx-auto max-w-md px-5 pb-16 pt-6">{token ? <View onSignedOut={() => setToken(null)} /> : <Activate onDone={(t) => { credentials.set('family', t); setToken(t) }} />}</div>
      </div>
    </ToastHost>
  )
}

function Activate({ onDone }: { onDone: (token: string) => void }) {
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const out = await api.post<{ token: string }>('/family/activate', { code, label: navigator.userAgent.slice(0, 100) }, 'family')
      onDone(out.token)
    } catch (err) {
      setError(err instanceof Error ? err.message : '開通沒有成功')
    } finally {
      setBusy(false)
    }
  }
  return (
    <main className="pt-8">
      <Wordmark className="text-ink-800" />
      <h1 className="mt-10 text-3xl text-ink-900">看看家人的復健</h1>
      <p className="mt-3 text-base leading-relaxed text-ink-600">請輸入機構交給您的 8 碼開通碼。開通後，這支手機會記住 30 天，不需要下載 App。</p>
      <form onSubmit={submit} className="mt-8 flex flex-col gap-4">
        <Field label="開通碼" error={error}>
          {(id) => <TextInput id={id} value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} autoCapitalize="characters" autoComplete="one-time-code" maxLength={10} className="min-h-16 text-center text-2xl tracking-[0.3em]" />}
        </Field>
        <Button type="submit" tone="primary" size="lg" busy={busy} disabled={code.trim().length < 8}>開通</Button>
      </form>
      <p className="mt-8 flex items-start gap-2 text-base leading-relaxed text-ink-500"><VideoOff className="mt-0.5 size-4 shrink-0" aria-hidden />這裡不會出現任何影像。您看到的內容，都是家人本人同意分享的。</p>
    </main>
  )
}

function View({ onSignedOut }: { onSignedOut: () => void }) {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['family'], queryFn: () => api.get<Overview>('/family/overview', 'family'), refetchInterval: 120_000 })
  const [picked, setPicked] = useState<string | null>(null)
  const [exercise, setExercise] = useState(0)
  const read = useMutation({ mutationFn: (id: string) => api.post(`/family/notices/${id}/read`, {}, 'family'), onSuccess: () => void qc.invalidateQueries({ queryKey: ['family'] }) })

  if (q.error instanceof ApiError && q.error.problem === 'signedOut') {
    return (
      <main className="pt-10">
        <Notice tone="unclear" title="需要重新開通">這個連結已經過期或被機構停用。請向機構索取新的開通碼。</Notice>
        <Button tone="primary" size="lg" className="mt-5 w-full" onClick={onSignedOut}>輸入新的開通碼</Button>
      </main>
    )
  }
  if (q.data === undefined) return q.isPending ? <Spinner /> : <Problem error={q.error} onRetry={() => void q.refetch()} />
  const d = q.data
  const t = d.today
  const week = d.week
  const day = week?.days.find((x) => x.date === picked) ?? null
  const comparable = (d.progress ?? []).filter((p) => p.enough)
  const cmp = comparable[Math.min(exercise, comparable.length - 1)] ?? null
  const unread = (d.events ?? []).filter((e) => !e.read)
  const nothingShared = !d.scope.attendance && !d.scope.progress && !d.scope.events && !d.scope.advice

  return (
    <main>
      <header className="flex items-center justify-between">
        <Wordmark compact className="text-ink-800" />
        <p className="text-base text-ink-500">{d.orgName}</p>
      </header>
      {d.demo ? <div className="mt-3"><Notice tone="adjust">示範資料：這不是真實個案的紀錄。</Notice></div> : null}
      <p className="mt-6 text-base text-ink-600">{d.elder}的復健</p>
      {q.isError ? <p className="mt-1 text-base text-fog-600">目前連不上，顯示的是 {hhmm(d.updatedAt)} 的內容。</p> : null}

      {nothingShared ? <div className="mt-6"><Notice title="目前沒有可以顯示的內容">{d.elder}還沒有同意分享任何項目。如有疑問請聯絡機構。</Notice></div> : null}

      {/* 家-04: anything the institution confirmed for the family comes before everything else */}
      {unread.map((e) => (
        <section key={e.id} aria-label="來自機構的通知" className="mt-6 rounded-lg border-l-[6px] border-persimmon-500 bg-persimmon-50 p-5">
          <p className="text-base font-[650] text-persimmon-700">來自{d.orgName}的通知{e.at ? `｜${dayLabel(e.at)}` : ''}</p>
          <dl className="mt-3 grid gap-3">
            {([['發生了什麼', e.body.what], ['我們做了什麼', e.body.did], ['您可以做什麼', e.body.you]] as const).map(([k, v]) => (
              <div key={k}><dt className="text-base font-[650] text-ink-600">{k}</dt><dd className="mt-0.5 text-lg leading-snug text-ink-900">{v}</dd></div>
            ))}
          </dl>
          <div className="mt-4 flex flex-wrap gap-2">
            {d.orgPhone ? <a href={`tel:${d.orgPhone}`} className="inline-flex min-h-12 items-center gap-2 rounded-md bg-ink-800 px-5 text-base font-[650] text-white"><Phone className="size-5" aria-hidden />打電話給機構</a> : null}
            <Button size="lg" onClick={() => read.mutate(e.id)} busy={read.isPending && read.variables === e.id}>我知道了</Button>
          </div>
          <p className="mt-3 text-xs text-ink-500">這則通知經機構人員確認後才發送。</p>
        </section>
      ))}

      {/* 家-01 */}
      {t ? (
        <section aria-label="今天" className="mt-6">
          <h1 className="text-4xl text-ink-900">{t.state === 'done' ? '今天做了運動' : t.state === 'notYet' ? '今天還沒做' : t.state === 'absent' ? '今天休息' : '今天沒有安排'}</h1>
          {t.state === 'done' ? (
            <>
              <p className="mt-2 text-base text-ink-600">{hhmm(t.finishedAt)} 結束{t.endedEarly ? '，今天提早休息' : ''}</p>
              <dl className="mt-5 grid grid-cols-3 gap-3 border-y border-ink-100 py-4 text-center">
                <div><dt className="text-base text-ink-500">運動時間</dt><dd className="tabular mt-1 text-2xl font-[700] text-ink-900">{t.minutes}<span className="ml-0.5 text-base font-[500]">分鐘</span></dd></div>
                <div><dt className="text-base text-ink-500">動作</dt><dd className="tabular mt-1 text-2xl font-[700] text-ink-900">{t.exercises}<span className="ml-0.5 text-base font-[500]">個</span></dd></div>
                <div><dt className="text-base text-ink-500">他自己說</dt><dd className="mt-1 text-2xl font-[700] text-ink-900">{t.feeling ?? '沒有回答'}</dd></div>
              </dl>
            </>
          ) : t.state === 'absent' ? (
            <p className="mt-2 text-base text-ink-600">機構備註：{t.absence ?? '今天休息'}</p>
          ) : t.state === 'notYet' ? (
            <p className="mt-2 text-base text-ink-600">做完之後，這裡會更新。</p>
          ) : null}
        </section>
      ) : null}

      {/* 家-02 */}
      {week ? (
        <section aria-labelledby="fam-week" className="mt-10">
          <h2 id="fam-week" className="text-xl text-ink-900">這星期</h2>
          <div className="mt-3 grid grid-cols-7 gap-1.5">
            {week.days.map((x, i) => (
              <button key={x.date} type="button" disabled={x.future} onClick={() => setPicked(x.date === picked ? null : x.date)} aria-pressed={x.date === picked} aria-label={`週${WEEKDAYS[i]}${x.stamped ? '，有做' : x.future ? '' : '，沒有做'}`}
                className={clsx('grid aspect-square place-items-center rounded-full border-2 text-base font-[650]', x.stamped ? 'border-leaf-600 bg-leaf-600 text-white' : 'border-ink-200 text-ink-400', x.date === picked && 'outline outline-[3px] outline-offset-2 outline-leaf-500', x.future && 'opacity-45')}>
                {x.stamped ? <Check className="size-5" aria-hidden /> : WEEKDAYS[i]}
              </button>
            ))}
          </div>
          <p className="mt-3 text-lg text-ink-900">做了 <b className="tabular">{week.count}</b> 次<span className="ml-2 text-base text-ink-500">目標是每週 {week.goal} 次</span></p>
          {day ? (
            <p className="mt-2 rounded-md bg-mist px-4 py-3 text-base text-ink-800">
              {dayLabel(day.date)}：{day.stamped ? `${day.minutes} 分鐘，${day.exercises} 個動作${day.feeling ? `，感受：${day.feeling}` : ''}` : day.absence ? `沒有來。機構備註：${day.absence}` : '沒有訓練紀錄'}
            </p>
          ) : <p className="mt-2 text-base text-ink-500">點任何一天，看當天摘要。</p>}
          {week.count === 0 && !week.days.some((x) => x.absence) ? <p className="mt-2 text-base text-ink-600">這星期還沒有訓練。想了解原因，請聯絡機構。</p> : null}
        </section>
      ) : null}

      {/* 家-03 */}
      {d.progress ? (
        <section aria-labelledby="fam-trend" className="mt-10">
          <h2 id="fam-trend" className="text-xl text-ink-900">長期的變化</h2>
          {cmp && cmp.then !== undefined && cmp.now !== undefined ? (
            <>
              <p className="mt-2 text-2xl font-[650] leading-snug text-ink-900">{cmp.now < cmp.then ? `這陣子舉到${cmp.levels[cmp.now]}。` : cmp.sentence}</p>
              <div className="mt-3 text-ink-700"><LandmarkCompare compact levels={cmp.levels} then={cmp.then} now={cmp.now} thenLabel={cmp.thenLabel ?? '之前'} /></div>
              {comparable.length > 1 ? (
                <div className="mt-2 flex flex-wrap gap-2">
                  {comparable.map((c, i) => (<button key={c.exerciseId} type="button" onClick={() => setExercise(i)} aria-pressed={i === exercise} className={clsx('min-h-11 rounded-full border px-4 text-base font-[650]', i === exercise ? 'border-ink-800 bg-ink-800 text-white' : 'border-ink-200 text-ink-700')}>{c.name}</button>))}
                </div>
              ) : <p className="mt-1 text-base text-ink-500">{cmp.name}</p>}
              <p className="mt-3 text-base leading-relaxed text-ink-500">身體狀況每天不同，請看整體的方向。圓點是手到達的位置，這是訓練紀錄的整理，不是醫療量測。</p>
            </>
          ) : <p className="mt-2 text-base text-ink-600">再過幾次就能比較了。</p>}
        </section>
      ) : null}

      {/* 家-05 */}
      {d.advice ? (
        <section aria-labelledby="fam-advice" className="mt-10">
          <h2 id="fam-advice" className="text-xl text-ink-900">在家可以做的事</h2>
          <p className="mt-1 text-base text-ink-500">{d.advice.author ?? '治療師'}{d.advice.updatedAt ? `｜${dayLabel(d.advice.updatedAt)}更新` : ''}</p>
          <ol className="mt-3 grid gap-3">
            {d.advice.items.map((it, i) => (<li key={i} className="flex gap-3 text-lg leading-snug text-ink-900"><span className="tabular grid size-8 shrink-0 place-items-center rounded-full bg-leaf-100 text-base font-[700] text-leaf-800">{i + 1}</span>{it}</li>))}
          </ol>
          {d.advice.read ? <p className="mt-4 flex items-center gap-1.5 text-base text-leaf-700"><Check className="size-4" aria-hidden />您已經看過了</p> : <Button size="lg" className="mt-4" onClick={() => read.mutate(d.advice!.id)} busy={read.isPending}>我看過了</Button>}
        </section>
      ) : null}

      {(d.events ?? []).filter((e) => e.read).length ? (
        <section aria-labelledby="fam-past" className="mt-10">
          <h2 id="fam-past" className="text-xl text-ink-900">之前的通知</h2>
          <ul className="mt-2 divide-y divide-ink-100 border-y border-ink-100">
            {(d.events ?? []).filter((e) => e.read).map((e) => (<li key={e.id} className="py-3 text-base text-ink-800"><span className="mr-2 text-base text-ink-500">{e.at ? dayLabel(e.at) : ''}</span>{e.body.what}</li>))}
          </ul>
        </section>
      ) : null}

      <footer className="mt-12 border-t border-ink-100 pt-5 text-base leading-relaxed text-ink-500">
        <p className="flex items-start gap-2"><VideoOff className="mt-0.5 size-4 shrink-0" aria-hidden />{d.privacy}這一頁只顯示{d.elder}同意分享的內容。</p>
        {d.orgPhone ? <p className="mt-3">有問題請聯絡機構：<a className="inline-flex min-h-11 items-center px-1 font-[650] text-leaf-700 underline" href={`tel:${d.orgPhone}`}>{d.orgPhone}</a></p> : <p className="mt-3">有問題請聯絡機構。</p>}
        <button type="button" className="mt-4 min-h-11 text-ink-500 underline" onClick={() => { void api.post('/family/signout', {}, 'family').catch(() => undefined); credentials.set('family', null); onSignedOut() }}>在這支手機上登出</button>
      </footer>
    </main>
  )
}
