/**
 * 管-08 個別患者成效分析. Every chart is drawn against the person's own
 * baseline and shows which points can be trusted. These are single-camera
 * estimates for adjusting a plan, not clinical measurements.
 */
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, ClipboardPen, Download } from 'lucide-react'
import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { api, download } from '@/data/api'
import { monthDay, percent } from '@/data/format'
import type { ClientFile } from '@/data/types'
import { Button, Loaded, Notice, Segmented, StatePanel, Tag } from '@/design/kit'
import { useToast } from '@/design/toast'

interface Point { sessionId: string; at: string; value: number; trusted: boolean; segment: number; planVersion: number; target: number | null }
interface Chart {
  exerciseId: string; name: string; unit: string; recordLabel: string; lifeMeaning: string; reliability: string; judged: boolean
  baseline: number | null; points: Point[]; enough: boolean; needMore: number; direction: 'up' | 'down' | 'flat' | 'unknown'
  compensationEarly: number | null; compensationLate: number | null; sessions: number
}
interface TrendData { weeks: number; lifeGoal: string | null; related: { total: number; up: number; down: number }; charts: Chart[]; completionRate: number | null; perWeek: number; sessions: number; disclaimer: string }

const DIRECTION = { up: '高於個人基線', down: '低於個人基線', flat: '與個人基線相近', unknown: '資料不足' } as const

function TrendChart({ chart }: { chart: Chart }) {
  const W = 520, H = 190, L = 44, R = 12, T = 14, B = 28
  const values = [...chart.points.map((p) => p.value), ...(chart.baseline !== null ? [chart.baseline] : [])]
  const lo = Math.min(...values), hi = Math.max(...values)
  const pad = Math.max((hi - lo) * 0.2, chart.unit === '度' ? 5 : 0.05)
  const min = lo - pad, max = hi + pad
  const t0 = new Date(chart.points[0]?.at ?? 0).getTime()
  const t1 = new Date(chart.points[chart.points.length - 1]?.at ?? 0).getTime()
  const x = (iso: string) => L + ((new Date(iso).getTime() - t0) / Math.max(1, t1 - t0)) * (W - L - R)
  const y = (v: number) => T + (1 - (v - min) / (max - min)) * (H - T - B)
  const fmt = (v: number) => (chart.unit === '度' ? `${Math.round(v)}°` : v.toFixed(2))
  const segments = new Map<number, Point[]>()
  for (const p of chart.points) segments.set(p.segment, [...(segments.get(p.segment) ?? []), p])
  const summary = `${chart.name}，${chart.points.length} 次訓練，最近一次 ${fmt(chart.points[chart.points.length - 1]?.value ?? 0)}${chart.baseline !== null ? `，個人基線 ${fmt(chart.baseline)}` : ''}`
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={summary}>
      {[min + pad * 0.5, (min + max) / 2, max - pad * 0.5].map((v) => (
        <g key={v}>
          <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke="var(--color-ink-100)" />
          <text x={L - 8} y={y(v) + 4} textAnchor="end" fontSize="11" fill="var(--color-ink-500)" className="tabular">{fmt(v)}</text>
        </g>
      ))}
      {chart.baseline !== null ? (
        <g>
          <line x1={L} x2={W - R} y1={y(chart.baseline)} y2={y(chart.baseline)} stroke="var(--color-ink-500)" strokeDasharray="5 5" strokeWidth="1.5" />
          <text x={W - R} y={y(chart.baseline) - 5} textAnchor="end" fontSize="11" fill="var(--color-ink-600)">個人基線 {fmt(chart.baseline)}</text>
        </g>
      ) : null}
      {/* Points from different plan or rule versions are not joined: they are not the same measurement. */}
      {[...segments.values()].map((seg, i) => (
        <polyline key={i} points={seg.map((p) => `${x(p.at)},${y(p.value)}`).join(' ')} fill="none" stroke="var(--color-leaf-600)" strokeWidth="2" strokeLinejoin="round" />
      ))}
      {chart.points.map((p) => (
        <circle key={p.sessionId} cx={x(p.at)} cy={y(p.value)} r="4.5" fill={p.trusted ? 'var(--color-leaf-600)' : 'var(--color-paper)'} stroke="var(--color-leaf-600)" strokeWidth="2">
          <title>{`${monthDay(p.at)}：${fmt(p.value)}${p.trusted ? '' : '（追蹤品質低，僅供參考）'}｜方案第 ${p.planVersion} 版`}</title>
        </circle>
      ))}
      <text x={L} y={H - 8} fontSize="11" fill="var(--color-ink-500)">{monthDay(chart.points[0]?.at)}</text>
      <text x={W - R} y={H - 8} textAnchor="end" fontSize="11" fill="var(--color-ink-500)">{monthDay(chart.points[chart.points.length - 1]?.at)}</text>
    </svg>
  )
}

export default function Trends() {
  const { id } = useParams()
  const toast = useToast()
  const [weeks, setWeeks] = useState<'4' | '12'>('4')
  const client = useQuery({ queryKey: ['client', id], queryFn: () => api.get<ClientFile>(`/clients/${id}`) })
  const q = useQuery({ queryKey: ['trends', id, weeks], queryFn: () => api.get<TrendData>(`/clients/${id}/trends?weeks=${weeks}`) })
  return (
    <>
      <Link to={`/console/clients/${id}`} className="inline-flex min-h-11 items-center gap-1.5 text-sm font-[600] text-ink-600 hover:text-ink-900"><ArrowLeft className="size-4" aria-hidden />回個案檔案</Link>
      <div className="mt-1 flex flex-wrap items-end justify-between gap-4">
        <h1 className="text-2xl text-ink-900">{client.data?.addressAs ?? ''}｜成效分析</h1>
        <div className="flex flex-wrap items-center gap-3">
          <Segmented label="期間" value={weeks} options={[{ value: '4', label: '4 週' }, { value: '12', label: '12 週' }]} onChange={setWeeks} />
          <Button icon={<Download className="size-4" aria-hidden />} onClick={() => void download(`/clients/${id}/export.csv`, `${client.data?.fullName ?? 'client'}-訓練紀錄.csv`).catch((e) => toast.fail(e))}>匯出 CSV</Button>
          <Link to={`/console/clients/${id}/plan`}><Button tone="primary" icon={<ClipboardPen className="size-4" aria-hidden />}>調整方案</Button></Link>
        </div>
      </div>
      <Loaded query={q}>
        {(d) =>
          d.sessions === 0 ? (
            <StatePanel kind="empty" title="這段期間還沒有訓練紀錄" detail="完成訓練後，趨勢會出現在這裡。每個動作需要 4 次有效紀錄才會畫出趨勢。" />
          ) : (
            <>
              <div className="mt-4"><Notice>{d.disclaimer}實心點可信；空心點的追蹤品質低，僅供參考。換過方案版本或判定規則的資料點不連線。</Notice></div>
              <dl className="mt-6 grid grid-cols-2 gap-x-8 gap-y-4 border-y border-ink-100 py-4 md:grid-cols-4">
                <div><dt className="text-sm text-ink-500">生活目標</dt><dd className="mt-0.5 font-[650] text-ink-900">{d.lifeGoal ?? '尚未設定'}</dd><dd className="text-sm text-ink-600">{d.related.total ? `可比較的動作 ${d.related.total} 個，${d.related.up} 個高於基線` : '尚無可比較的動作'}</dd></div>
                <div><dt className="text-sm text-ink-500">完成率</dt><dd className="tabular mt-0.5 text-2xl font-[700] text-ink-900">{percent(d.completionRate)}</dd></div>
                <div><dt className="text-sm text-ink-500">出席</dt><dd className="tabular mt-0.5 text-2xl font-[700] text-ink-900">每週 {d.perWeek} 次</dd></div>
                <div><dt className="text-sm text-ink-500">訓練次數</dt><dd className="tabular mt-0.5 text-2xl font-[700] text-ink-900">{d.sessions}</dd></div>
              </dl>
              <div className="mt-6 grid gap-x-10 gap-y-8 lg:grid-cols-2">
                {d.charts.map((c) => (
                  <section key={c.exerciseId} aria-label={c.name}>
                    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                      <h2 className="text-lg text-ink-900">{c.name}</h2>
                      <span className="text-sm text-ink-500">{c.recordLabel}｜單鏡頭可信度 {c.reliability}</span>
                      {c.enough ? <Tag tone={c.direction === 'up' ? 'good' : c.direction === 'down' ? 'adjust' : 'neutral'}>{DIRECTION[c.direction]}</Tag> : null}
                    </div>
                    {!c.judged ? (
                      <p className="mt-3 text-sm text-ink-600">這個動作只計次，系統不判斷動作品質，所以沒有幅度趨勢。共 {c.sessions} 次訓練。</p>
                    ) : c.points.length < 2 || !c.enough ? (
                      <p className="mt-3 rounded-md bg-mist px-4 py-6 text-center text-sm text-ink-600">還需要 {Math.max(1, c.needMore)} 次有效訓練才能畫出趨勢（目前 {c.points.length} 次）。</p>
                    ) : (
                      <div className="mt-2"><TrendChart chart={c} /></div>
                    )}
                    {c.compensationEarly !== null && c.compensationLate !== null ? <p className="mt-1 text-sm text-ink-600">出現代償的次數比例：前半段 {percent(c.compensationEarly)}，後半段 {percent(c.compensationLate)}</p> : null}
                  </section>
                ))}
              </div>
            </>
          )
        }
      </Loaded>
    </>
  )
}
