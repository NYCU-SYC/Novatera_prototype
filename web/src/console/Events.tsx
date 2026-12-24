/**
 * 管-07 異常事件與警示管理. Every alert with who answered, how fast, and how
 * it ended. False alarms are marked here so the rules can be tuned.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { clsx } from 'clsx'
import { useMemo, useState } from 'react'
import { useSession } from '@/app/session'
import { api } from '@/data/api'
import { duration, weekdayTime } from '@/data/format'
import type { AlertItem } from '@/data/types'
import { Button, Loaded, PageTitle, Segmented, StatePanel, Tag } from '@/design/kit'
import { useToast } from '@/design/toast'

const KIND: Record<string, string> = {
  pain: '說會痛', help: '找人幫忙', stopButton: '按了停止', fallSuspected: '疑似倒地', absent: '離開畫面', notConfirmed: '沒有確認身分', unwell: '身體狀況未確認',
  noAnswer: '沒有回答', notFollowing: '連續沒跟上', positioning: '看不清楚', lighting: '光線不足', othersInView: '畫面有其他人', turnChair: '轉椅子',
  restNoResponse: '休息後沒回應', onboardingStuck: '首次引導卡住', standingNeedsStaff: '站姿需陪同', cameraFailed: '鏡頭故障',
}

export default function Events() {
  const qc = useQueryClient()
  const toast = useToast()
  const therapist = useSession((s) => s.me?.role === 'therapist')
  const [days, setDays] = useState<'7' | '30' | '90'>('7')
  const [level, setLevel] = useState<'all' | 'red' | 'orange'>('all')
  const [selected, setSelected] = useState<string | null>(null)
  const q = useQuery({ queryKey: ['events', days], queryFn: () => api.get<{ alerts: AlertItem[] }>(`/alerts?state=all&days=${days}`) })
  const mark = useMutation({
    mutationFn: (a: AlertItem) => api.post(`/alerts/${a.id}/false-alarm`, { falseAlarm: !a.falseAlarm }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['events'] }),
    onError: (e) => toast.fail(e),
  })
  const rows = useMemo(() => {
    const list = (q.data?.alerts ?? []).filter((a) => level === 'all' || a.level === level)
    // A red alert with no outcome recorded stays on top until someone closes it.
    return [...list].sort((a, b) => Number(!(b.level === 'red' && !b.resolution)) - Number(!(a.level === 'red' && !a.resolution)) || b.raisedAt.localeCompare(a.raisedAt))
  }, [q.data, level])
  const current = rows.find((a) => a.id === selected) ?? null

  return (
    <>
      <PageTitle title="事件紀錄" sub="只有系統判斷與人員操作的紀錄，不含影像。" />
      <div className="mt-5 flex flex-wrap gap-4">
        <Segmented label="期間" value={days} options={[{ value: '7', label: '近 7 天' }, { value: '30', label: '近 30 天' }, { value: '90', label: '近 90 天' }]} onChange={setDays} />
        <Segmented label="等級" value={level} options={[{ value: 'all', label: '全部等級' }, { value: 'red', label: '需要馬上處理' }, { value: 'orange', label: '請過去看一下' }]} onChange={setLevel} />
      </div>
      <Loaded query={q}>
        {() =>
          rows.length === 0 ? (
            <StatePanel kind="empty" title="這段期間沒有事件" detail="訓練中發生的求助、疼痛、離開畫面等狀況，都會記錄在這裡。" />
          ) : (
            <>
              <div className="mt-5 overflow-x-auto">
                <table className="w-full min-w-[46rem] border-collapse text-left text-sm">
                  <thead>
                    <tr className="border-b border-ink-200 text-ink-500">
                      {['時間', '個案', '類型', '處理人', '回應', '結果'].map((h) => (<th key={h} scope="col" className="py-2 pr-4 font-[650]">{h}</th>))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((a) => {
                      const open = a.level === 'red' && !a.resolution
                      return (
                        <tr key={a.id} onClick={() => setSelected(a.id)} aria-selected={a.id === selected} tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && setSelected(a.id)} className={clsx('cursor-pointer border-b border-ink-100', a.id === selected ? 'bg-leaf-50' : 'hover:bg-ink-50')}>
                          <td className="tabular whitespace-nowrap py-3 pr-4"><span className={clsx('mr-2 inline-block h-4 w-1 rounded-full align-middle', a.level === 'red' ? 'bg-vermilion-600' : 'bg-persimmon-500')} aria-hidden />{weekdayTime(a.raisedAt)}</td>
                          <td className="py-3 pr-4 font-[600] text-ink-900">{a.clientName ?? '—'}</td>
                          <td className="py-3 pr-4">{KIND[a.code] ?? a.code}<span className="ml-2 text-xs text-ink-500">{a.level === 'red' ? '紅' : '橘'}</span></td>
                          <td className="py-3 pr-4">{a.acknowledgedBy ?? '—'}</td>
                          <td className="tabular py-3 pr-4">{a.acknowledgedAt ? duration(a.raisedAt, a.acknowledgedAt) : '—'}</td>
                          <td className="py-3">{open ? <Tag tone="stop">尚未結案</Tag> : a.falseAlarm ? <Tag tone="unclear">誤報</Tag> : (a.resolution ?? '—')}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
              {current ? (
                <section className="mt-6 rounded-lg bg-mist p-5" aria-label="選定事件的時間軸">
                  <div className="flex flex-wrap items-center gap-3">
                    <h2 className="text-lg text-ink-900">{current.clientName ?? '未指定個案'}｜{weekdayTime(current.raisedAt)}｜{KIND[current.code] ?? current.code}</h2>
                    {therapist ? <Button className="ml-auto" onClick={() => mark.mutate(current)} busy={mark.isPending}>{current.falseAlarm ? '取消誤報標記' : '標記為誤報'}</Button> : null}
                  </div>
                  <ol className="mt-3 grid gap-2 text-sm text-ink-800">
                    <li><span className="tabular mr-3 text-ink-500">{weekdayTime(current.raisedAt)}</span>{current.stationName ? `${current.stationName}：` : ''}{current.text}</li>
                    {current.escalatedAt ? <li><span className="tabular mr-3 text-ink-500">{weekdayTime(current.escalatedAt)}</span>超過 2 分鐘沒有人回應，已向所有人員裝置再次提醒</li> : null}
                    {current.acknowledgedAt ? <li><span className="tabular mr-3 text-ink-500">{weekdayTime(current.acknowledgedAt)}</span>{current.acknowledgedBy ?? '人員'}按下「{current.level === 'red' ? '我去處理' : '我去看看'}」（{duration(current.raisedAt, current.acknowledgedAt)}後）</li> : null}
                    {current.resolvedAt ? <li><span className="tabular mr-3 text-ink-500">{weekdayTime(current.resolvedAt)}</span>結果：{current.resolution}{current.note ? `；備註：${current.note}` : ''}</li> : null}
                  </ol>
                  {current.falseAlarm ? <p className="mt-3 text-sm text-ink-600">已標記為誤報，會列入規則調校清單。</p> : null}
                </section>
              ) : (
                <p className="mt-4 text-sm text-ink-500">點任一列，看這件事的時間軸。</p>
              )}
            </>
          )
        }
      </Loaded>
    </>
  )
}
