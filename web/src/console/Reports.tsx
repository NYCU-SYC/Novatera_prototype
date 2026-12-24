/**
 * 管-09 復健紀錄與報告匯出. Data on the left, wording on the right. Click a
 * sentence and the data it rests on lights up. A sentence that disagrees
 * with the data is marked and the report cannot be signed until it is fixed.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { clsx } from 'clsx'
import { Download, PenLine, Printer, RotateCcw, Signature, Sparkles } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { api, download } from '@/data/api'
import { dayLabel, hhmm, monthDay, percent } from '@/data/format'
import type { ReportDto } from '@/data/types'
import { Button, Loaded, Notice, PageTitle, Segmented, StatePanel, Tag, TextArea, Unvalidated } from '@/design/kit'
import { useToast } from '@/design/toast'

const PAIN: Record<string, string> = { none: '無', mild: '有點痛（短版）', severe: '很痛', noAnswer: '未回答', notAsked: '未詢問' }
const FATIGUE: Record<string, string> = { none: '不累', some: '有點累', very: '很累', noAnswer: '未回答', notAsked: '未詢問' }
const SOURCE = { template: '固定句型', llm: '語言模型草稿', edited: '人工修改' } as const

export default function Reports() {
  const { id } = useParams()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const toast = useToast()
  const [status, setStatus] = useState<'draft' | 'signed'>('draft')
  const list = useQuery({ queryKey: ['reports', status], queryFn: () => api.get<{ reports: ReportDto[]; batchable: number }>(`/reports?status=${status}`) })
  const batch = useMutation({
    mutationFn: () => api.post<{ signed: number; left: number }>('/reports/batch-sign'),
    onSuccess: (out) => {
      toast.done(`已簽核 ${out.signed} 份${out.left ? `；${out.left} 份有例外，請逐份審閱` : ''}`)
      void qc.invalidateQueries({ queryKey: ['reports'] })
      void qc.invalidateQueries({ queryKey: ['dashboard'] })
    },
    onError: (e) => toast.fail(e),
  })
  // Open the first report by default so the page is never half empty.
  useEffect(() => {
    const first = list.data?.reports[0]
    if (!id && first) navigate(`/console/reports/${first.id}`, { replace: true })
  }, [id, list.data, navigate])

  return (
    <>
      <div className="print:hidden">
        <PageTitle
          title="成效報表"
          sub="每次訓練後自動產生。數據由規則計算；敘述是草稿，由您審閱後簽核。"
          actions={
            <>
              <Segmented label="狀態" value={status} options={[{ value: 'draft', label: '待審' }, { value: 'signed', label: '已簽核' }]} onChange={(v) => { setStatus(v); navigate('/console/reports') }} />
              {status === 'draft' ? <Button tone="primary" icon={<Signature className="size-4" aria-hidden />} disabled={!list.data?.batchable} busy={batch.isPending} onClick={() => batch.mutate()}>批次簽核 {list.data?.batchable ?? 0} 份</Button> : null}
            </>
          }
        />
      </div>
      <div className="mt-6 grid gap-8 lg:grid-cols-[16rem_minmax(0,1fr)] print:block">
        <div className="print:hidden">
          <Loaded query={list}>
            {(d) =>
              d.reports.length === 0 ? (
                <p className="text-sm text-ink-600">{status === 'draft' ? '沒有待審的報告。' : '還沒有已簽核的報告。'}</p>
              ) : (
                <ul className="max-h-[calc(100dvh-15rem)] divide-y divide-ink-100 overflow-y-auto border-y border-ink-100">
                  {d.reports.map((r) => (
                    <li key={r.id}>
                      <Link to={`/console/reports/${r.id}`} aria-current={r.id === id ? 'page' : undefined} className={clsx('flex min-h-12 items-center gap-2 px-2 text-sm', r.id === id ? 'bg-leaf-50' : 'hover:bg-ink-50')}>
                        <span className={clsx('size-2 shrink-0 rounded-full', r.exceptions.length || !r.consistent ? 'bg-persimmon-500' : 'bg-transparent')} aria-hidden />
                        <span className="font-[650] text-ink-900">{r.addressAs}</span>
                        <span className="tabular text-ink-500">{monthDay(r.startedAt)}</span>
                        {r.exceptions.length || !r.consistent ? <span className="ml-auto text-xs text-persimmon-700">有例外</span> : null}
                      </Link>
                    </li>
                  ))}
                </ul>
              )
            }
          </Loaded>
          {status === 'draft' ? <p className="mt-3 text-xs text-ink-500">橘點表示這份報告有例外，需要逐份閱讀。批次簽核只會簽沒有例外、敘述與數據一致的報告。</p> : null}
        </div>
        <div className="min-w-0">{id ? <ReportView key={id} id={id} /> : list.data && list.data.reports.length === 0 ? <StatePanel kind="done" title={status === 'draft' ? '都審完了' : '還沒有已簽核的報告'} /> : null}</div>
      </div>
    </>
  )
}

function ReportView({ id }: { id: string }) {
  const qc = useQueryClient()
  const toast = useToast()
  const q = useQuery({ queryKey: ['report', id], queryFn: () => api.get<ReportDto>(`/reports/${id}`) })
  const [focus, setFocus] = useState<string[]>([])
  const [editing, setEditing] = useState<string | null>(null)
  const done = (r: ReportDto) => {
    qc.setQueryData(['report', id], r)
    void qc.invalidateQueries({ queryKey: ['reports'] })
    void qc.invalidateQueries({ queryKey: ['dashboard'] })
  }
  const fail = (e: unknown) => toast.fail(e)
  const save = useMutation({ mutationFn: (text: string) => api.put<ReportDto>(`/reports/${id}/narrative`, { text }), onSuccess: (r) => { done(r); setEditing(null) }, onError: fail })
  const draft = useMutation({ mutationFn: () => api.post<ReportDto>(`/reports/${id}/draft`), onSuccess: done, onError: fail })
  const reset = useMutation({ mutationFn: () => api.post<ReportDto>(`/reports/${id}/reset`), onSuccess: done, onError: fail })
  const sign = useMutation({ mutationFn: () => api.post<ReportDto>(`/reports/${id}/sign`), onSuccess: (r) => { done(r); toast.done('已簽核並鎖定') }, onError: fail })
  const reopen = useMutation({ mutationFn: () => api.post<ReportDto>(`/reports/${id}/reopen`), onSuccess: done, onError: fail })
  const lit = (key: string) => focus.includes(key)

  return (
    <Loaded query={q}>
      {(r) => {
        const d = r.data!
        const signed = r.status === 'signed'
        return (
          <article>
            <header className="flex flex-wrap items-center gap-3">
              <h2 className="text-xl text-ink-900">{r.clientName}｜{dayLabel(r.startedAt)} {hhmm(r.startedAt)}</h2>
              {r.demo ? <Tag tone="adjust">示範資料</Tag> : null}
              <Tag tone={signed ? 'good' : 'neutral'}>{signed ? `已簽核｜${r.signedBy ?? ''}` : '草稿'}</Tag>
              <span className="text-sm text-ink-500">方案第 {r.planVersion} 版</span>
            </header>
            {r.exceptions.length ? (
              <div className="mt-4"><Notice tone="adjust" title="這份報告需要逐份閱讀">{r.exceptions.join('；')}</Notice></div>
            ) : null}

            <div className="mt-6 grid gap-8 xl:grid-cols-2 print:grid-cols-1">
              <section aria-labelledby="rp-data">
                <h3 id="rp-data" className="text-sm font-[650] text-ink-600">數據（由規則計算）</h3>
                <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-1 text-sm">
                  {[
                    ['endReason', '結束原因', d.endReasonText],
                    ['activeMinutes', '活動時間', `${d.activeMinutes} 分鐘`],
                    ['exercisesDone', '完成動作', `${d.exercisesDone} 個（排定 ${d.exercisesPlanned} 個，${percent(d.completionRate)}）`],
                    ['pain', '訓練前疼痛', PAIN[d.pain] ?? d.pain],
                    ['fatigue', '訓練後疲勞', FATIGUE[d.fatigue] ?? d.fatigue],
                    ['cuesSpoken', '糾正', `語音 ${d.cuesSpoken} 句，畫面 ${d.cuesVisual} 次`],
                  ].map(([key, k, v]) => (
                    <div key={key} className={clsx('col-span-2 grid grid-cols-subgrid rounded-sm px-1.5 py-1', lit(key!) || (key === 'exercisesDone' && lit('exercisesPlanned')) || (key === 'cuesSpoken' && lit('cuesVisual')) ? 'bg-leaf-100' : '')}>
                      <dt className="text-ink-500">{k}</dt><dd className="tabular text-ink-900">{v}</dd>
                    </div>
                  ))}
                  <div className="col-span-2 grid grid-cols-subgrid px-1.5 py-1"><dt className="text-ink-500">安全事件</dt><dd className="text-ink-900">{d.safetyEvents.filter((e) => e.type === 'safety' || e.kind === 'pain' || e.kind === 'help').map((e) => ({ pain: '說會痛', help: '求助', fallSuspected: '疑似倒地', absent: '離開畫面', returned: '回到畫面' }[e.kind] ?? e.kind)).join('、') || '無'}</dd></div>
                </dl>
                <div className="mt-4 overflow-x-auto" tabIndex={0} role="region" aria-label="各動作的數據">
                  <table className="w-full min-w-[30rem] border-collapse text-left text-sm">
                    <thead><tr className="border-b border-ink-200 text-ink-500">{['動作', '次數', '達標', '峰值中位數', '較基線', '代償', '可信度'].map((h) => (<th key={h} scope="col" className="py-1.5 pr-3 font-[650]">{h}</th>))}</tr></thead>
                    <tbody>
                      {d.items.map((it) => {
                        const angle = it.unit === '度'
                        const f = (v: number | null) => (v === null ? '—' : angle ? `${Math.round(v)}°` : v.toFixed(2))
                        return (
                          <tr key={it.exerciseId} className={clsx('border-b border-ink-100', lit(`item:${it.exerciseId}`) && 'bg-leaf-100')}>
                            <td className="py-2 pr-3 font-[600] text-ink-900">{it.name}{it.outcome !== 'done' ? <span className="block text-xs font-[500] text-persimmon-700">{it.outcomeText}</span> : null}</td>
                            <td className="tabular py-2 pr-3">{it.sets} 組 {it.repsVerified} 下{it.repsUnverified ? <span className="text-ink-500">（另 {it.repsUnverified} 下未驗證）</span> : null}</td>
                            <td className="tabular py-2 pr-3">{it.judged ? it.achieved : '—'}</td>
                            <td className="tabular py-2 pr-3">{it.judged ? f(it.peakMedian) : '—'}</td>
                            <td className="tabular py-2 pr-3">{it.vsBaseline === null || !it.judged ? '—' : `${it.vsBaseline >= 0 ? '+' : '−'}${f(Math.abs(it.vsBaseline))}`}</td>
                            <td className="tabular py-2 pr-3">{it.compensationReps || '—'}</td>
                            <td className="py-2">{it.confidence}</td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
                <p className="mt-2 text-xs text-ink-500">角度與幅度是單一攝影機的估計，供調整方案參考，不是醫療量測。</p>
                {d.aiCoach && d.aiCoach.length > 0 ? (
                  <div className="mt-5">
                    <div className="flex flex-wrap items-center gap-2">
                      <h4 className="text-sm font-[650] text-ink-600">AI 教練說過的姿勢提醒</h4>
                      <Unvalidated label="本機視覺模型，尚未驗證" />
                    </div>
                    <ul className="mt-2 grid gap-1.5 text-sm">
                      {d.aiCoach.map((c, i) => (
                        <li key={i} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 rounded-sm bg-mist px-2 py-1.5">
                          <span className="text-ink-500">{c.name}</span>
                          <span className="text-ink-900">{c.text}</span>
                          <span className="text-xs text-ink-500">{c.source === 'vlm' ? '視覺模型寫的句子，已通過用語核對' : '模型的用語被擋下，改用固定句'}</span>
                        </li>
                      ))}
                    </ul>
                    <p className="mt-2 text-xs text-ink-500">每一句都只能依據動作庫的要領。內容不合適的話，請在機構設定關閉「VLM 即時姿勢提醒」並回報。</p>
                  </div>
                ) : null}
              </section>

              <section aria-labelledby="rp-text">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 id="rp-text" className="text-sm font-[650] text-ink-600">敘述{signed ? '' : '草稿'}</h3>
                  <Tag tone="info">{SOURCE[r.source]}</Tag>
                  {r.source === 'llm' ? <Unvalidated label="語言模型產生，已通過數字核對" /> : null}
                </div>
                {editing !== null ? (
                  <>
                    <TextArea className="mt-2" rows={10} value={editing} onChange={(e) => setEditing(e.target.value)} aria-label="敘述" />
                    <div className="mt-2 flex gap-2">
                      <Button tone="primary" busy={save.isPending} onClick={() => save.mutate(editing)}>儲存並重新核對</Button>
                      <Button onClick={() => setEditing(null)}>取消</Button>
                    </div>
                  </>
                ) : (
                  <div className="mt-2 text-base leading-relaxed">
                    {(r.sentences ?? []).map((s, i) => (
                      <button key={i} type="button" onClick={() => setFocus(s.refs)} onMouseEnter={() => setFocus(s.refs)} onFocus={() => setFocus(s.refs)}
                        className={clsx('mb-1 block w-full rounded-sm px-1.5 py-0.5 text-left', s.issues.length ? 'bg-vermilion-50 text-vermilion-700 underline decoration-wavy decoration-vermilion-600' : focus.length && s.refs.some((x) => focus.includes(x)) ? 'bg-leaf-100 text-ink-900' : 'text-ink-900 hover:bg-ink-50')}>
                        {s.text}
                        {s.issues.length ? <span className="mt-0.5 block text-sm no-underline">{s.issues.join('；')}</span> : null}
                      </button>
                    ))}
                  </div>
                )}
                <p role="status" className={clsx('mt-3 text-sm font-[600]', r.consistent ? 'text-leaf-700' : 'text-vermilion-700')}>
                  {r.consistent ? '來源檢查：每一句的數字都對得上數據，沒有診斷或預後用語。' : '來源檢查沒有通過：標紅的句子和數據不一致，修正後才能簽核。'}
                </p>
                <div className="mt-4 flex flex-wrap gap-2 print:hidden">
                  {signed ? (
                    <Button icon={<RotateCcw className="size-4" aria-hidden />} busy={reopen.isPending} onClick={() => reopen.mutate()}>重新開啟（保留原版本）</Button>
                  ) : (
                    <>
                      <Button tone="primary" icon={<Signature className="size-4" aria-hidden />} disabled={!r.consistent || editing !== null} busy={sign.isPending} onClick={() => sign.mutate()}>簽核</Button>
                      <Button icon={<PenLine className="size-4" aria-hidden />} onClick={() => setEditing(r.narrative ?? '')} disabled={editing !== null}>修改</Button>
                      <Button icon={<Sparkles className="size-4" aria-hidden />} busy={draft.isPending} disabled={!r.llmAvailable} title={r.llmAvailable ? undefined : '伺服器尚未設定語言模型'} onClick={() => draft.mutate()}>請語言模型起草</Button>
                      {r.source !== 'template' ? <Button tone="ghost" busy={reset.isPending} onClick={() => reset.mutate()}>改回固定句型</Button> : null}
                    </>
                  )}
                  <Button icon={<Download className="size-4" aria-hidden />} onClick={() => void download(`/reports/${id}/export.csv`, `${r.clientName}-${monthDay(r.startedAt).replace('/', '-')}.csv`).catch(fail)}>匯出 CSV</Button>
                  <Button icon={<Printer className="size-4" aria-hidden />} onClick={() => window.print()}>列印／存成 PDF</Button>
                </div>
                {!r.llmAvailable && !signed ? <p className="mt-2 text-xs text-ink-500 print:hidden">語言模型尚未設定，目前使用固定句型。設定方式見 docs/SETUP.md；送出的只有去識別化的數字，沒有姓名與影像。</p> : null}
              </section>
            </div>
          </article>
        )
      }}
    </Loaded>
  )
}
