/**
 * 管-06 復健動作資料庫. Each card says plainly what the system can judge for
 * that exercise and how far a single camera can be trusted for it.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { useSession } from '@/app/session'
import { api } from '@/data/api'
import type { ExerciseDto } from '@/data/types'
import { Button, Dialog, Loaded, Notice, PageTitle, Segmented, StatePanel, Switch, Tag, Unvalidated } from '@/design/kit'
import { useToast } from '@/design/toast'
import { DemoFigure } from '@/station/components/DemoFigure'
import '@/station/station.css'

const REGION: Record<string, string> = { shoulder: '肩', elbow: '肘', wrist: '手腕', hand: '手', trunk: '軀幹', hip: '髖', knee: '膝', ankle: '踝', neck: '頸' }
const VIEW = { front: '正面', side: '側面', frontNear: '近拍' } as const

export default function Library() {
  const qc = useQueryClient()
  const toast = useToast()
  const therapist = useSession((s) => s.me?.role === 'therapist')
  const q = useQuery({ queryKey: ['exercises'], queryFn: () => api.get<{ exercises: ExerciseDto[] }>('/exercises') })
  const [part, setPart] = useState<'all' | 'upper' | 'trunk' | 'lower'>('all')
  const [view, setView] = useState<'all' | 'front' | 'side'>('all')
  const [open, setOpen] = useState<ExerciseDto | null>(null)
  const toggle = useMutation({
    mutationFn: (e: ExerciseDto) => api.put(`/exercises/${e.id}`, { enabled: !e.enabled, note: e.note }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['exercises'] }),
    onError: (e) => toast.fail(e),
  })
  const shown = useMemo(() => {
    const upper = ['shoulder', 'elbow', 'wrist', 'hand']
    const lower = ['hip', 'knee', 'ankle']
    return (q.data?.exercises ?? []).filter((e) => {
      const p = part === 'all' || (part === 'upper' && e.regions.some((r) => upper.includes(r))) || (part === 'lower' && e.regions.some((r) => lower.includes(r))) || (part === 'trunk' && e.regions.includes('trunk'))
      const v = view === 'all' || (view === 'side' ? e.view === 'side' : e.view !== 'side')
      return p && v
    })
  }, [q.data, part, view])

  return (
    <>
      <PageTitle title="動作庫" sub="動作定義與判定規則由 NOVATERA 維護並標示版本。這個版本共 12 個動作，全部是坐姿或坐到站。" />
      <div className="mt-4">
        <Notice tone="adjust" title="所有動作的判定規則都還沒有經過評測集驗證">
          每張卡片標出的「單鏡頭可信度」是依文獻與鏡位做的事前評估，不是實測結果。正式使用前需要用同意參與者的影片完成驗證。
        </Notice>
      </div>
      <div className="mt-5 flex flex-wrap items-center gap-4">
        <Segmented label="部位" value={part} options={[{ value: 'all', label: '全部部位' }, { value: 'upper', label: '上肢' }, { value: 'trunk', label: '軀幹' }, { value: 'lower', label: '下肢' }]} onChange={setPart} />
        <Segmented label="鏡位" value={view} options={[{ value: 'all', label: '全部鏡位' }, { value: 'front', label: '正面' }, { value: 'side', label: '側面' }]} onChange={setView} />
      </div>
      <Loaded query={q}>
        {() =>
          shown.length === 0 ? (
            <StatePanel kind="empty" title="沒有符合條件的動作" detail="請放寬篩選條件。需要新的動作，請向 NOVATERA 提出；自訂動作在這個版本尚未開放。" />
          ) : (
            <ul className="mt-5 grid gap-x-8 sm:grid-cols-2 xl:grid-cols-3">
              {shown.map((e) => (
                <li key={e.id} className="border-t border-ink-100 py-4">
                  <button type="button" className="block w-full text-left" onClick={() => setOpen(e)}>
                    <p className="flex flex-wrap items-center gap-2">
                      <span className="text-lg font-[650] text-ink-900 underline-offset-4 hover:underline">{e.name}</span>
                      {!e.available ? <Tag tone="unclear">尚未開放</Tag> : !e.enabled ? <Tag tone="unclear">本機構已停用</Tag> : null}
                    </p>
                    <p className="mt-1 text-sm text-ink-700">{e.judges.join('｜')}</p>
                    <p className="mt-1 text-sm text-ink-500">{VIEW[e.view]}鏡位｜{e.regions.map((r) => REGION[r] ?? r).join('、')}｜單鏡頭可信度 {e.reliability}｜規則第 {e.version} 版</p>
                  </button>
                </li>
              ))}
            </ul>
          )
        }
      </Loaded>

      <Dialog open={!!open} onClose={() => setOpen(null)} title={open?.name ?? ''} wide>
        {open ? (
          <div className="grid gap-6 md:grid-cols-[14rem_minmax(0,1fr)]">
            <div>
              <div className="aspect-square rounded-lg bg-mist p-3 text-ink-700"><DemoFigure motion={open.id} periodMs={7000} restartKey={open.id} /></div>
              <p className="mt-2 text-xs text-ink-500">示意動畫，尚未替換為真人示範影片。</p>
            </div>
            <div className="grid content-start gap-4 text-sm">
              <div className="flex flex-wrap gap-2"><Unvalidated label="判定規則尚未驗證" />{open.standingPermit ? <Tag tone="adjust">需要站立許可與人員在旁</Tag> : null}</div>
              <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-4 gap-y-2">
                <dt className="text-ink-500">生活意義</dt><dd className="text-ink-900">{open.lifeMeaning}</dd>
                <dt className="text-ink-500">起始姿勢</dt><dd className="text-ink-900">{open.start}</dd>
                <dt className="text-ink-500">口令</dt><dd className="text-ink-900">{open.steps.join(' ')}</dd>
                <dt className="text-ink-500">系統判定</dt><dd className="text-ink-900">{open.judges.join('｜')}</dd>
                <dt className="text-ink-500">紀錄項目</dt><dd className="text-ink-900">{open.recordLabel}（{open.unit === '度' ? '角度' : '相對身體比例'}）｜預設目標 {open.defaultTarget}｜上限 {open.maxTarget}</dd>
                <dt className="text-ink-500">會提醒的代償</dt><dd className="text-ink-900">{open.compensations.filter((c) => !c.shadow).map((c) => c.name).join('、') || '無'}</dd>
                <dt className="text-ink-500">只記錄不提醒</dt><dd className="text-ink-900">{open.compensations.filter((c) => c.shadow).map((c) => c.name).join('、') || '無'}<span className="block text-xs text-ink-500">這個鏡位下判斷不穩的代償只寫進紀錄，不對長者發出糾正。</span></dd>
                <dt className="text-ink-500">鏡位</dt><dd className="text-ink-900">{VIEW[open.view]}{open.view === 'side' ? '：需要人員協助把椅子轉 90 度' : ''}</dd>
              </dl>
              {!open.available ? (
                <Notice tone="unclear" title="這個動作尚未開放">它需要手部追蹤，這個版本還沒有完成，所以不能排入方案。</Notice>
              ) : therapist ? (
                <div className="flex items-center gap-3 border-t border-ink-100 pt-4">
                  <Switch label="在本機構啟用" checked={open.enabled} onChange={() => { toggle.mutate(open); setOpen({ ...open, enabled: !open.enabled }) }} />
                  <span className="text-ink-700">{open.enabled ? '可以排入方案' : '已停用：不能排入新的方案'}</span>
                </div>
              ) : null}
            </div>
          </div>
        ) : null}
      </Dialog>
      <div className="mt-8"><Button tone="ghost" disabled>申請新增動作（尚未開放）</Button></div>
    </>
  )
}
