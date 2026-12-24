/**
 * 管-03 整體管理 Dashboard. What needs the therapist's judgement comes first;
 * everyone with nothing to decide is one line at the bottom.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowRight, Check } from 'lucide-react'
import { Link } from 'react-router-dom'
import { api } from '@/data/api'
import { percent } from '@/data/format'
import { Button, Loaded, Notice, PageTitle, StatePanel, Tag, type Tone } from '@/design/kit'
import { useToast } from '@/design/toast'

interface Todo {
  id: string | null
  kind: string
  tag: string
  text: string
  createdAt: string
  sessionId: string | null
}
interface DashboardData {
  summary: { sessions: number; completionRate: number | null; activeClients: number; redAlerts: number }
  totalClients: number
  demoMode: boolean
  role: string
  attention?: { clientId: string; name: string; addressAs: string; tag: string; text: string; items: Todo[] }[]
  quietClients?: number
  reports?: { pending: number; batchable: number; stale: number }
  unresolvedRed?: number
}

const TAG_TONE: Record<string, Tone> = { 安全事件: 'stop', 到達調整上下限: 'info', 連續未達: 'adjust', 出席下降: 'adjust', 長者提問: 'info', 方案待審: 'neutral' }

export default function Dashboard() {
  const qc = useQueryClient()
  const toast = useToast()
  const q = useQuery({ queryKey: ['dashboard'], queryFn: () => api.get<DashboardData>('/dashboard'), refetchInterval: 60_000 })
  const done = useMutation({
    mutationFn: (id: string) => api.post(`/todos/${id}/done`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['dashboard'] }),
    onError: (e) => toast.fail(e),
  })

  return (
    <Loaded query={q}>
      {(d) => {
        const therapist = d.role === 'therapist'
        if (d.totalClients === 0)
          return (
            <>
              <PageTitle title="待辦" />
              <StatePanel
                kind="empty"
                title="還沒有個案"
                detail={d.demoMode ? '系統在示範模式。可以先用示範資料熟悉流程；臨床參數簽核後即可建立真實個案。' : '先建立第一位個案，再為他建立訓練計畫。'}
                action={
                  <Link to={d.demoMode ? '/console/settings' : '/console/clients'}>
                    <Button tone="primary">{d.demoMode ? '前往機構設定' : '建立第一位個案'}</Button>
                  </Link>
                }
              />
            </>
          )
        return (
          <>
            <PageTitle title="待辦" sub={therapist ? '需要您判斷的事排在前面。' : '機構主管看到的是全機構的彙總；個別的專業紀錄由治療師處理。'} />
            <div className="mt-6 grid gap-8 lg:grid-cols-[minmax(0,1fr)_20rem]">
              {therapist ? (
                <section aria-labelledby="attn">
                  <div className="flex items-baseline justify-between">
                    <h2 id="attn" className="text-lg text-ink-900">
                      需要您看的個案
                    </h2>
                    <p className="tabular text-sm text-ink-500">{d.attention?.length ?? 0} 位，依急迫程度排序</p>
                  </div>
                  {d.unresolvedRed ? (
                    <div className="mt-3">
                      <Notice tone="stop" title={`${d.unresolvedRed} 件紅色事件尚未結案`} action={<Link className="self-center text-sm font-[650] underline" to="/console/events">查看</Link>} />
                    </div>
                  ) : null}
                  {d.attention && d.attention.length > 0 ? (
                    <ul className="mt-3 divide-y divide-ink-100 border-y border-ink-100">
                      {d.attention.map((a) => (
                        <li key={a.clientId} className="py-4">
                          <div className="flex items-start gap-4">
                            <div className="min-w-0 flex-1">
                              <p className="flex flex-wrap items-center gap-2">
                                <span className="text-lg font-[650] text-ink-900">{a.addressAs}</span>
                                <span className="text-sm text-ink-500">{a.name}</span>
                              </p>
                              <ul className="mt-2 grid gap-2">
                                {a.items.map((t, i) => (
                                  <li key={t.id ?? `${t.kind}-${i}`} className="flex items-start gap-3 text-sm">
                                    <Tag tone={TAG_TONE[t.tag] ?? 'neutral'}>{t.tag}</Tag>
                                    <span className="min-w-0 flex-1 leading-relaxed text-ink-700">{t.text}</span>
                                    {t.id ? (
                                      <button type="button" onClick={() => done.mutate(t.id!)} className="inline-flex min-h-8 shrink-0 items-center gap-1 rounded-sm px-2 text-xs font-[650] text-ink-600 hover:bg-ink-100" aria-label="標示為已處理">
                                        <Check className="size-3.5" aria-hidden />
                                        已處理
                                      </button>
                                    ) : null}
                                  </li>
                                ))}
                              </ul>
                            </div>
                            <Link to={`/console/clients/${a.clientId}/trends`} className="inline-flex min-h-11 shrink-0 items-center gap-1 rounded-md px-3 text-sm font-[650] text-leaf-700 hover:bg-leaf-50">
                              查看
                              <ArrowRight className="size-4" aria-hidden />
                            </Link>
                          </div>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="mt-3 border-y border-ink-100 py-8 text-center text-ink-600">目前沒有需要您判斷的事。</p>
                  )}
                  {d.quietClients ? <p className="mt-4 text-sm text-ink-500">其餘 {d.quietClients} 位個案沒有需要處理的事。</p> : null}
                </section>
              ) : (
                <section>
                  <Notice title="個別個案的待辦由治療師處理">主管可以在「事件紀錄」檢視安全紀錄，在「機構設定」管理帳號、訓練站與功能開關。</Notice>
                </section>
              )}

              <aside className="grid content-start gap-6">
                {therapist && d.reports ? (
                  <section aria-labelledby="pending" className="rounded-lg bg-mist p-5">
                    <h2 id="pending" className="text-sm font-[650] text-ink-600">
                      待簽核報告
                    </h2>
                    <p className="tabular mt-1 text-4xl font-[700] text-ink-900">
                      {d.reports.pending}
                      <span className="ml-1 text-base font-[500] text-ink-500">份</span>
                    </p>
                    <p className="mt-1 text-sm text-ink-600">
                      {d.reports.batchable} 份沒有例外，可批次簽核
                      {d.reports.stale ? <span className="mt-0.5 block text-persimmon-700">{d.reports.stale} 份超過 7 天未簽核</span> : null}
                    </p>
                    <Link to="/console/reports" className="mt-3 inline-flex min-h-11 items-center gap-1 text-sm font-[650] text-leaf-700 hover:underline">
                      前往審閱
                      <ArrowRight className="size-4" aria-hidden />
                    </Link>
                  </section>
                ) : null}
                <section aria-labelledby="week">
                  <h2 id="week" className="text-sm font-[650] text-ink-600">
                    本週機構摘要
                  </h2>
                  <dl className="mt-2 divide-y divide-ink-100 border-y border-ink-100 text-sm">
                    {[
                      ['訓練人次', `${d.summary.sessions}`],
                      ['完成率', percent(d.summary.completionRate)],
                      ['活躍長者', `${d.summary.activeClients} 位`],
                      ['紅色事件', `${d.summary.redAlerts} 件`],
                    ].map(([k, v]) => (
                      <div key={k} className="flex items-baseline justify-between py-2.5">
                        <dt className="text-ink-600">{k}</dt>
                        <dd className="tabular text-base font-[650] text-ink-900">{v}</dd>
                      </div>
                    ))}
                  </dl>
                  <p className="mt-2 text-xs text-ink-500">完成率＝做完全部排定動作的訓練 ÷ 有開始的訓練。</p>
                </section>
              </aside>
            </div>
          </>
        )
      }}
    </Loaded>
  )
}
