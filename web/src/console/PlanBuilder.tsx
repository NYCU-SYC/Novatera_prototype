/**
 * 管-05 個人化訓練計畫建立. Three columns, left to right: choose exercises,
 * set each one, set the safe range and read the pre-publish check.
 * The check runs on the server, on what was actually saved.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { clsx } from 'clsx'
import { ArrowDown, ArrowLeft, ArrowUp, Check, CircleAlert, Plus, Trash2, TriangleAlert } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { ApiError, api } from '@/data/api'
import { dayLabel } from '@/data/format'
import type { ClientFile, ExerciseDto, PlanCheck, PlanDto, PlanItemDto } from '@/data/types'
import { Button, Dialog, Loaded, Notice, Segmented, Spinner, Tag, TextInput } from '@/design/kit'
import { useToast } from '@/design/toast'

interface Template {
  key: string
  label: string
  description: string
  items: PlanItemDto[]
}
const VIEW: Record<string, string> = { front: '正面', side: '側面', frontNear: '近拍' }

function NumberBox({ value, onChange, min, max, label, suffix, step = 1 }: { value: number | undefined; onChange: (v: number | undefined) => void; min: number; max: number; label: string; suffix?: string; step?: number }) {
  return (
    <label className="flex items-center gap-1.5 text-sm text-ink-600">
      <span className="sr-only">{label}</span>
      <TextInput
        aria-label={label}
        inputMode="decimal"
        className="tabular !min-h-10 w-[4.25rem] text-center"
        value={value ?? ''}
        placeholder="預設"
        onChange={(e) => {
          const raw = e.target.value.trim()
          if (raw === '') return onChange(undefined)
          const n = Number(raw)
          if (!Number.isNaN(n)) onChange(Math.round(n / step) * step)
        }}
        onBlur={() => {
          if (value !== undefined) onChange(Math.max(min, Math.min(max, value)))
        }}
      />
      {suffix}
    </label>
  )
}

export default function PlanBuilder() {
  const { id } = useParams()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const toast = useToast()
  const client = useQuery({ queryKey: ['client', id], queryFn: () => api.get<ClientFile>(`/clients/${id}`) })
  const library = useQuery({ queryKey: ['exercises'], queryFn: () => api.get<{ exercises: ExerciseDto[] }>('/exercises') })
  const templates = useQuery({ queryKey: ['templates'], queryFn: () => api.get<{ templates: Template[] }>('/plan-templates') })
  const plans = useQuery({ queryKey: ['plans', id], queryFn: () => api.get<{ plans: PlanDto[] }>(`/clients/${id}/plans`) })

  const [draft, setDraft] = useState<PlanDto | null>(null)
  const [check, setCheck] = useState<PlanCheck | null>(null)
  const [saving, setSaving] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle')
  const [picker, setPicker] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lib = useMemo(() => new Map((library.data?.exercises ?? []).map((e) => [e.id, e])), [library.data])
  const published = plans.data?.plans.find((p) => p.status === 'published') ?? null

  // Open the existing draft if there is one. A new draft is only created when the therapist asks for it.
  // Each draft on file is opened once: a draft the therapist has just discarded is not opened again
  // from a list that has not caught up yet.
  const existing = plans.data?.plans.find((p) => p.status === 'draft') ?? null
  const [opened, setOpened] = useState<string | null>(null)
  if (existing && !draft && opened !== existing.id) {
    setOpened(existing.id)
    setDraft(existing)
  }
  useEffect(() => {
    if (opened) void api.get<PlanCheck>(`/plans/${opened}/check`).then(setCheck).catch(() => undefined)
  }, [opened])

  const start = useMutation({
    mutationFn: (template: string | null) => api.post<PlanDto>(`/clients/${id}/plans`, template ? { template, items: null } : {}),
    onSuccess: (p) => {
      setDraft(p)
      void api.get<PlanCheck>(`/plans/${p.id}/check`).then(setCheck)
      void qc.invalidateQueries({ queryKey: ['plans', id] })
    },
    onError: (e) => toast.fail(e),
  })

  function change(next: PlanDto) {
    setDraft(next)
    setSaving('saving')
    if (timer.current) clearTimeout(timer.current)
    // Saved shortly after the last change, so the check always describes what is stored.
    timer.current = setTimeout(() => {
      api
        .put<{ plan: PlanDto; check: PlanCheck }>(`/plans/${next.id}`, { items: next.items, maxMinutes: next.maxMinutes, autoAdjustReps: next.autoAdjustReps, note: next.note })
        .then((out) => {
          setCheck(out.check)
          setSaving('saved')
          // The server groups side-view exercises together; show its order.
          setDraft((d) => (d && d.id === out.plan.id ? { ...d, items: out.plan.items } : d))
        })
        .catch(() => setSaving('failed'))
    }, 600)
  }
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])

  const publish = useMutation({
    mutationFn: (confirmWarnings: boolean) => api.post<PlanDto>(`/plans/${draft?.id}/publish`, { confirmWarnings }),
    onSuccess: (p) => {
      toast.done(`第 ${p.version} 版已發佈，下一次訓練起生效`)
      void qc.invalidateQueries({ queryKey: ['plans', id] })
      void qc.invalidateQueries({ queryKey: ['client', id] })
      navigate(`/console/clients/${id}`)
    },
    onError: (e) => {
      if (e instanceof ApiError && e.detail?.code === 'confirm') {
        setCheck(e.detail.check as PlanCheck)
        setConfirm(true)
      } else {
        if (e instanceof ApiError && e.detail?.check) setCheck(e.detail.check as PlanCheck)
        toast.fail(e)
      }
    },
  })
  const discard = useMutation({
    mutationFn: () => api.del(`/plans/${draft?.id}`),
    onSuccess: () => {
      // Take the draft out of the cached list first, or the stale list would reopen it for a moment.
      const gone = draft?.id
      qc.setQueryData(['plans', id], (old: { plans: PlanDto[] } | undefined) => (old ? { plans: old.plans.filter((p) => p.id !== gone) } : old))
      setDraft(null)
      setCheck(null)
      void qc.invalidateQueries({ queryKey: ['plans', id] })
    },
    onError: (e) => toast.fail(e),
  })

  const setItem = (i: number, patch: Partial<PlanItemDto>) => draft && change({ ...draft, items: draft.items.map((it, j) => (j === i ? { ...it, ...patch } : it)) })
  const move = (i: number, by: number) => {
    if (!draft) return
    const items = [...draft.items]
    const [it] = items.splice(i, 1)
    if (it) items.splice(i + by, 0, it)
    change({ ...draft, items })
  }

  if (client.isPending || library.isPending || plans.isPending) return <Spinner />
  return (
    <Loaded query={client}>
      {(c) => (
        <>
          <Link to={`/console/clients/${id}`} className="inline-flex min-h-11 items-center gap-1.5 text-sm font-[600] text-ink-600 hover:text-ink-900">
            <ArrowLeft className="size-4" aria-hidden />
            回個案檔案
          </Link>
          <div className="mt-1 flex flex-wrap items-end justify-between gap-4">
            <div>
              <h1 className="text-2xl text-ink-900">
                {c.addressAs}｜訓練計畫{draft ? ` 第 ${draft.version} 版（草稿）` : ''}
              </h1>
              <p className="mt-1 text-sm text-ink-600">
                {published ? `目前使用第 ${published.version} 版，${published.publishedAt ? dayLabel(published.publishedAt) : ''}發佈。` : '還沒有已發佈的方案。'}
                {draft ? '發佈後產生新版本，舊版本與當時的訓練紀錄都會保留。' : ''}
              </p>
            </div>
            {draft ? (
              <div className="flex items-center gap-3">
                <span role="status" className={clsx('text-sm', saving === 'failed' ? 'text-vermilion-700' : 'text-ink-500')}>
                  {saving === 'saving' ? '儲存中…' : saving === 'saved' ? '草稿已儲存' : saving === 'failed' ? '沒有存成功，請檢查網路' : ''}
                </span>
                <Button tone="ghost" onClick={() => discard.mutate()} busy={discard.isPending}>捨棄草稿</Button>
                <Button tone="primary" disabled={!check || check.blockers.length > 0 || saving === 'saving'} busy={publish.isPending} onClick={() => publish.mutate(false)}>發佈</Button>
              </div>
            ) : null}
          </div>

          {!draft ? (
            <div className="mt-8 max-w-2xl">
              <h2 className="text-lg text-ink-900">從哪裡開始？</h2>
              <ul className="mt-3 divide-y divide-ink-100 border-y border-ink-100">
                {published ? (
                  <li className="flex items-center gap-4 py-4">
                    <div className="flex-1">
                      <p className="font-[650] text-ink-900">從目前的第 {published.version} 版調整</p>
                      <p className="text-sm text-ink-600">{published.items.map((i) => lib.get(i.exerciseId)?.name ?? i.exerciseId).join('、')}</p>
                    </div>
                    <Button tone="primary" busy={start.isPending && start.variables === null} onClick={() => start.mutate(null)}>開始調整</Button>
                  </li>
                ) : null}
                {(templates.data?.templates ?? []).map((t) => (
                  <li key={t.key} className="flex items-center gap-4 py-4">
                    <div className="flex-1">
                      <p className="font-[650] text-ink-900">範本：{t.label}</p>
                      <p className="text-sm text-ink-600">{t.description} {t.items.map((i) => lib.get(i.exerciseId)?.name ?? i.exerciseId).join('、')}</p>
                    </div>
                    <Button busy={start.isPending && start.variables === t.key} onClick={() => start.mutate(t.key)} disabled={!!published && false}>使用範本</Button>
                  </li>
                ))}
              </ul>
              <p className="mt-3 text-xs text-ink-500">範本的次數與組數是產品預設值，請依個案調整後再發佈。</p>
            </div>
          ) : (
            <div className="mt-6 grid gap-6 xl:grid-cols-[minmax(0,1fr)_21rem]">
              <section aria-labelledby="pb-items">
                <div className="flex items-center justify-between">
                  <h2 id="pb-items" className="text-lg text-ink-900">動作與參數</h2>
                  <Button icon={<Plus className="size-4" aria-hidden />} onClick={() => setPicker(true)}>從動作庫加入</Button>
                </div>
                {draft.items.length === 0 ? (
                  <p className="mt-3 border-y border-ink-100 py-10 text-center text-ink-600">還沒有動作。請從動作庫加入。</p>
                ) : (
                  <ol className="mt-3 divide-y divide-ink-100 border-y border-ink-100">
                    {draft.items.map((it, i) => {
                      const d = lib.get(it.exerciseId)
                      const target = it.target.left ?? it.target.right
                      const safe = it.safeMax?.left ?? it.safeMax?.right
                      const angle = d?.unit === '度'
                      return (
                        <li key={`${it.exerciseId}-${i}`} className="py-4">
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                            <span className="tabular grid size-7 place-items-center rounded-full bg-ink-100 text-sm font-[700] text-ink-700">{i + 1}</span>
                            <p className="text-base font-[650] text-ink-900">{d?.name ?? it.exerciseId}</p>
                            <Tag tone={d?.view === 'side' ? 'adjust' : 'neutral'}>{VIEW[d?.view ?? 'front']}鏡位</Tag>
                            {d && !d.judged ? <Tag tone="unclear">不判斷品質</Tag> : null}
                            <span className="ml-auto flex">
                              <button type="button" aria-label="往前移" disabled={i === 0} onClick={() => move(i, -1)} className="grid size-9 place-items-center rounded-md text-ink-500 hover:bg-ink-100 disabled:opacity-30"><ArrowUp className="size-4" aria-hidden /></button>
                              <button type="button" aria-label="往後移" disabled={i === draft.items.length - 1} onClick={() => move(i, 1)} className="grid size-9 place-items-center rounded-md text-ink-500 hover:bg-ink-100 disabled:opacity-30"><ArrowDown className="size-4" aria-hidden /></button>
                              <button type="button" aria-label={`移除${d?.name ?? ''}`} onClick={() => change({ ...draft, items: draft.items.filter((_, j) => j !== i) })} className="grid size-9 place-items-center rounded-md text-ink-500 hover:bg-ink-100"><Trash2 className="size-4" aria-hidden /></button>
                            </span>
                          </div>
                          <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-3 pl-10">
                            <NumberBox label="每組次數" value={it.reps} min={1} max={30} suffix="下" onChange={(v) => setItem(i, { reps: v ?? 1 })} />
                            <NumberBox label="組數" value={it.sets} min={1} max={4} suffix="組" onChange={(v) => setItem(i, { sets: v ?? 1 })} />
                            <NumberBox label="組間休息秒數" value={it.restSeconds} min={10} max={180} suffix="秒休息" onChange={(v) => setItem(i, { restSeconds: v })} />
                            {d?.laterality !== 'bilateral' ? (
                              <Segmented label="做哪一側" value={it.side} options={[{ value: 'both', label: '兩側' }, { value: 'left', label: '左' }, { value: 'right', label: '右' }]} onChange={(v) => setItem(i, { side: v })} />
                            ) : null}
                          </div>
                          {d?.judged ? (
                            <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-3 pl-10">
                              <span className="text-sm text-ink-600">{d.recordLabel}</span>
                              <NumberBox label="個人目標" value={target} min={0} max={d.maxTarget} step={angle ? 1 : 0.01} suffix={angle ? '度（目標）' : '（目標）'} onChange={(v) => setItem(i, { target: v === undefined ? {} : { left: v, right: v } })} />
                              <NumberBox label="安全上限" value={safe} min={0} max={d.maxTarget} step={angle ? 1 : 0.01} suffix={angle ? '度（安全上限）' : '（安全上限）'} onChange={(v) => setItem(i, { safeMax: v === undefined ? undefined : { left: v, right: v } })} />
                              <span className="text-xs text-ink-500">不填目標：使用預設 {d.defaultTarget}{angle ? '°' : ''}。超過安全上限時，訓練站會立刻提醒放低。</span>
                            </div>
                          ) : null}
                        </li>
                      )
                    })}
                  </ol>
                )}
                <p className="mt-2 text-xs text-ink-500">側面鏡位的動作會自動排在最後，整次訓練最多請人員轉一次椅子。</p>
              </section>

              <aside className="grid content-start gap-6">
                <section aria-labelledby="pb-safe">
                  <h2 id="pb-safe" className="text-lg text-ink-900">安全範圍</h2>
                  <dl className="mt-2 divide-y divide-ink-100 border-y border-ink-100 text-sm">
                    <div className="flex items-center justify-between gap-3 py-3">
                      <dt className="text-ink-700">單次時間上限</dt>
                      <dd><NumberBox label="單次時間上限" value={draft.maxMinutes} min={5} max={30} suffix="分鐘" onChange={(v) => change({ ...draft, maxMinutes: v ?? 15 })} /></dd>
                    </div>
                    <div className="flex items-center justify-between gap-3 py-3">
                      <dt className="text-ink-700">站立許可</dt>
                      <dd className="font-[650] text-ink-900">{c.standingPermit ? '已許可' : '未許可，僅坐姿'}</dd>
                    </div>
                    <div className="py-3">
                      <div className="grid gap-2">
                        <dt className="text-ink-700">系統可自行增減的次數</dt>
                        <dd><Segmented label="系統可自行增減的次數" value={String(draft.autoAdjustReps)} options={[0, 1, 2, 3].map((n) => ({ value: String(n), label: n === 0 ? '不調整' : `±${n}` }))} onChange={(v) => change({ ...draft, autoAdjustReps: Number(v) })} /></dd>
                      </div>
                      <p className="mt-2 text-xs leading-relaxed text-ink-500">規則固定：同一版方案連續 3 次達標加 1 下；連續 2 次吃力或提早停止減 1 下。到達上下限時不再調整，改為列入您的待辦。這組門檻是產品假設，尚待職能治療師簽核。</p>
                    </div>
                  </dl>
                </section>

                <section aria-labelledby="pb-check" aria-live="polite">
                  <h2 id="pb-check" className="text-lg text-ink-900">發佈前檢查</h2>
                  {!check ? (
                    <p className="mt-2 text-sm text-ink-500">檢查中…</p>
                  ) : (
                    <>
                      <p className="mt-1 text-sm text-ink-600">預估 {check.minutes} 分鐘，{check.exerciseCount} 個動作{check.needsChairTurn ? '，需要轉一次椅子' : ''}</p>
                      <ul className="mt-3 grid gap-2 text-sm">
                        {check.blockers.map((b) => (
                          <li key={b} className="flex items-start gap-2 text-vermilion-700"><CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden /><span><b>不能發佈：</b>{b}</span></li>
                        ))}
                        {check.warnings.map((w) => (
                          <li key={w} className="flex items-start gap-2 text-persimmon-700"><TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden /><span><b>需再確認：</b>{w}</span></li>
                        ))}
                        {check.passed.map((p) => (
                          <li key={p} className="flex items-start gap-2 text-ink-700"><Check className="mt-0.5 size-4 shrink-0 text-leaf-600" aria-hidden />{p}</li>
                        ))}
                      </ul>
                    </>
                  )}
                </section>
              </aside>
            </div>
          )}

          <Dialog open={picker} onClose={() => setPicker(false)} title="從動作庫加入" wide>
            <ul className="divide-y divide-ink-100">
              {(library.data?.exercises ?? []).map((e) => {
                const used = draft?.items.some((i) => i.exerciseId === e.id)
                const blocked = !e.available ? '需要手部追蹤，尚未完成' : !e.enabled ? '已在本機構停用' : e.standingPermit && !c.standingPermit ? '需要站立許可' : null
                return (
                  <li key={e.id} className="flex items-center gap-4 py-3">
                    <div className="min-w-0 flex-1">
                      <p className="font-[650] text-ink-900">{e.name} <span className="ml-1 text-sm font-[500] text-ink-500">{VIEW[e.view]}鏡位｜{e.lifeMeaning}</span></p>
                      <p className="text-sm text-ink-600">系統判定：{e.judges.join('｜')}｜單鏡頭可信度 {e.reliability}</p>
                    </div>
                    {blocked ? <Tag tone="unclear">{blocked}</Tag> : (
                      <Button disabled={used} onClick={() => draft && change({ ...draft, items: [...draft.items, { exerciseId: e.id, reps: 8, sets: 1, side: 'both', target: {} }] })}>{used ? '已加入' : '加入'}</Button>
                    )}
                  </li>
                )
              })}
            </ul>
          </Dialog>

          <Dialog
            open={confirm}
            onClose={() => setConfirm(false)}
            title="有數值超出建議範圍"
            footer={
              <>
                <Button onClick={() => setConfirm(false)}>回去修改</Button>
                <Button tone="primary" busy={publish.isPending} onClick={() => { setConfirm(false); publish.mutate(true) }}>我確認，照這樣發佈</Button>
              </>
            }
          >
            <ul className="grid gap-2 text-base text-ink-800">
              {(check?.warnings ?? []).map((w) => (<li key={w} className="flex items-start gap-2"><TriangleAlert className="mt-1 size-4 shrink-0 text-persimmon-600" aria-hidden />{w}</li>))}
            </ul>
            <p className="mt-4 text-sm text-ink-600">確認後，這幾項會連同您的帳號與時間記在這一版方案上。</p>
          </Dialog>
          {!draft && c.plan === undefined ? <Notice>載入方案中。</Notice> : null}
        </>
      )}
    </Loaded>
  )
}
