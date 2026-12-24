/**
 * 管-02 多人即時復健監控. One card per station, the ones that need someone
 * first. The page carries status and next steps only: there is no picture of
 * anyone here, and no angle or score.
 */
import { useMutation } from '@tanstack/react-query'
import { clsx } from 'clsx'
import { BellRing, CircleCheck, Eye, UserRoundPlus, WifiOff, EyeOff } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useSession } from '@/app/session'
import { api } from '@/data/api'
import { ago } from '@/data/format'
import type { AlertItem, StationStatus } from '@/data/types'
import { Button, StatePanel, TextInput } from '@/design/kit'
import { useToast } from '@/design/toast'
import { stageLine, useStaffLive } from './live'

type Command = 'confirmIdentity' | 'chairTurned' | 'staffPresent' | 'resume' | 'switchExercise' | 'endToday' | 'skipStep'

/** What staff can tell the station to do next, for each kind of alert. The words say what will happen. */
const NEXT_STEPS: Record<string, { command: Command; label: string; resolution: string }[]> = {
  pain: [
    { command: 'switchExercise', label: '換動作繼續', resolution: '換動作繼續' },
    { command: 'endToday', label: '今天結束', resolution: '今天結束' },
  ],
  help: [
    { command: 'resume', label: '沒事了，繼續', resolution: '誤觸' },
    { command: 'endToday', label: '今天結束', resolution: '今天結束' },
  ],
  stopButton: [
    { command: 'resume', label: '沒事了，繼續', resolution: '誤觸' },
    { command: 'endToday', label: '今天結束', resolution: '今天結束' },
  ],
  fallSuspected: [
    { command: 'resume', label: '沒事，繼續', resolution: '誤觸' },
    { command: 'endToday', label: '今天結束', resolution: '今天結束' },
  ],
  absent: [{ command: 'endToday', label: '今天結束', resolution: '今天結束' }],
  turnChair: [{ command: 'chairTurned', label: '椅子轉好了', resolution: '擺位' }],
  standingNeedsStaff: [{ command: 'staffPresent', label: '我在旁邊了', resolution: '其他' }],
  onboardingStuck: [{ command: 'skipStep', label: '跳過這一步', resolution: '沒聽懂' }],
  restNoResponse: [
    { command: 'skipStep', label: '繼續訓練', resolution: '其他' },
    { command: 'endToday', label: '今天結束', resolution: '不想做' },
  ],
  notFollowing: [{ command: 'endToday', label: '今天結束', resolution: '不想做' }],
}

interface Card {
  stationId: string
  name: string
  status: StationStatus | null
  alerts: AlertItem[]
}

export default function Monitor() {
  const stations = useStaffLive((s) => s.stations)
  const alerts = useStaffLive((s) => s.alerts)
  const [, tick] = useState(0)
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 15_000)
    return () => clearInterval(t)
  }, [])

  const cards = useMemo(() => {
    const byStation = new Map<string, Card>()
    for (const st of Object.values(stations)) {
      if (!st.online && (!st.stage || st.stage === 'standby')) continue
      byStation.set(st.stationId, { stationId: st.stationId, name: st.stationName ?? '訓練站', status: st, alerts: [] })
    }
    const loose: AlertItem[] = []
    for (const a of alerts) {
      if (a.resolvedAt) continue
      const card = a.stationId ? byStation.get(a.stationId) : undefined
      if (card) card.alerts.push(a)
      else if (a.stationId) byStation.set(a.stationId, { stationId: a.stationId, name: a.stationName ?? '訓練站', status: null, alerts: [a] })
      else loose.push(a)
    }
    const rank = (c: Card) => (c.alerts.some((a) => a.level === 'red') ? 0 : c.alerts.length ? 1 : c.status?.online === false ? 2 : c.status?.stage === 'standby' ? 4 : 3)
    return [...byStation.values()].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, 'zh-Hant'))
  }, [stations, alerts])

  const running = cards.filter((c) => c.status?.online && c.status.stage && c.status.stage !== 'standby').length
  const needing = cards.filter((c) => c.alerts.length > 0).length

  return (
    <div className="mx-auto max-w-4xl p-4 md:p-6">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h1 className="text-2xl text-ink-900">進行中</h1>
        <p className="tabular text-sm text-ink-600">{running ? `${running} 站進行中${needing ? `，${needing} 站需要處理` : ''}` : needing ? `${needing} 站需要處理` : '目前沒有訓練在進行'}</p>
      </div>
      {cards.length === 0 ? (
        <StatePanel
          kind="empty"
          title="目前沒有訓練在進行"
          detail="啟動訓練後，每一站的狀態會出現在這裡。這一頁只顯示狀態，不顯示影像。"
          action={
            <Link to="/staff">
              <Button tone="primary" icon={<UserRoundPlus className="size-4" aria-hidden />}>
                選下一位長者
              </Button>
            </Link>
          }
        />
      ) : (
        <>
          <ul className="mt-4 grid gap-3">
            {cards.map((c) => (
              <li key={c.stationId}>
                <StationCard card={c} />
              </li>
            ))}
          </ul>
          <div className="mt-6 flex justify-center">
            <Link to="/staff">
              <Button size="lg" icon={<UserRoundPlus className="size-5" aria-hidden />}>
                選下一位長者
              </Button>
            </Link>
          </div>
        </>
      )}
      <p className="mt-8 text-center text-xs text-ink-500">「疑似倒地」與「離開畫面」是輔助警示，可能誤判，請一律到現場確認。</p>
    </div>
  )
}

function StationCard({ card }: { card: Card }) {
  const s = card.status
  const top = card.alerts[0] ?? null
  const level: 'red' | 'orange' | 'ok' | 'offline' = top ? top.level : s && !s.online ? 'offline' : 'ok'
  const who = s?.clientName ?? top?.clientName ?? null
  const frame = { red: 'border-vermilion-600 bg-vermilion-50', orange: 'border-persimmon-500 bg-persimmon-50', ok: 'border-ink-100 bg-white', offline: 'border-fog-200 bg-fog-100' }[level]
  const Icon = { red: BellRing, orange: Eye, ok: CircleCheck, offline: WifiOff }[level]
  const label = { red: '需要馬上處理', orange: '請過去看一下', ok: '正常', offline: '訓練站離線' }[level]
  const tone = { red: 'text-vermilion-700', orange: 'text-persimmon-700', ok: 'text-leaf-700', offline: 'text-fog-600' }[level]
  return (
    <article className={clsx('rounded-lg border-l-[6px] border-y border-r p-4 sm:p-5', frame)} aria-label={`${card.name}${who ? `，${who}` : ''}，${label}`}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <h2 className="text-xl text-ink-900">
          {card.name}
          {who ? <span className="font-[500] text-ink-600">｜{who}</span> : null}
        </h2>
        <p className={clsx('ml-auto flex items-center gap-1.5 text-base font-[700]', tone)}>
          <Icon className="size-5" aria-hidden />
          {label}
        </p>
      </div>
      {level === 'offline' ? <p className="mt-2 text-sm text-fog-600">這一站和伺服器斷線了。如果訓練還在進行，它會繼續，紀錄會先存在訓練站上。訓練站自己的警報聲不受影響。</p> : null}
      {/* A warning from a station that has since gone offline: the warning stands, and so does the fact that the screen may be off. */}
      {level !== 'offline' && s && !s.online ? (
        <p className="mt-2 flex items-center gap-1.5 text-sm font-[600] text-fog-600">
          <WifiOff className="size-4" aria-hidden />
          這一站現在離線（畫面可能已經關掉）。下面是離線前的警示，請到現場確認。
        </p>
      ) : null}
      {s && s.online ? (
        <p className="mt-1.5 text-base text-ink-700">
          {stageLine(s)}
          {s.followAlong ? '｜跟做模式' : ''}
          {typeof s.minutesLeft === 'number' && s.stage !== 'standby' ? <span className="text-ink-500">｜約 {Math.max(1, s.minutesLeft)} 分鐘後結束</span> : null}
        </p>
      ) : null}
      {s && s.online && s.hidden ? (
        <p className="mt-1.5 flex items-center gap-1.5 text-sm font-[600] text-persimmon-700">
          <EyeOff className="size-4" aria-hidden />
          這一站的畫面不在最前面（被切到別的分頁，或視窗被蓋住），鏡頭沒有在運作。
        </p>
      ) : null}
      {card.alerts.map((a) => (
        <AlertRow key={a.id} alert={a} stationId={card.stationId} />
      ))}
    </article>
  )
}

function AlertRow({ alert, stationId }: { alert: AlertItem; stationId: string }) {
  const toast = useToast()
  const me = useSession((s) => s.me)
  const reload = useStaffLive((s) => s.loadAlerts)
  const resolutions = useStaffLive((s) => s.resolutions)
  const [note, setNote] = useState('')
  const ack = useMutation({ mutationFn: () => api.post(`/alerts/${alert.id}/ack`), onSuccess: reload, onError: (e) => toast.fail(e) })
  const finish = useMutation({
    mutationFn: async (v: { resolution: string; command?: Command }) => {
      // The station is told first. If it cannot be reached the alert stays open, so nothing is closed that was not acted on.
      if (v.command) await api.post(`/stations/${stationId}/command`, { type: v.command })
      await api.post(`/alerts/${alert.id}/resolve`, { resolution: v.resolution, note: note.trim() || null })
    },
    onSuccess: reload,
    onError: (e) => toast.fail(e),
  })
  const steps = NEXT_STEPS[alert.code] ?? []
  const plain = (alert.level === 'red' ? resolutions.red : resolutions.orange).filter((r) => !steps.some((s) => s.resolution === r))
  const mine = alert.acknowledgedBy && alert.acknowledgedBy === me?.name

  return (
    <div className="mt-3 border-t border-ink-900/10 pt-3">
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1">
          <p className="text-lg font-[650] text-ink-900">{alert.text}</p>
          <p className="mt-0.5 text-sm text-ink-600">
            {ago(alert.raisedAt)}
            {alert.acknowledgedBy ? `｜${mine ? '您' : alert.acknowledgedBy}已接手` : ''}
            {alert.escalatedAt && !alert.acknowledgedAt ? '｜超過 2 分鐘沒有人回應' : ''}
          </p>
        </div>
        {!alert.acknowledgedAt ? (
          <Button tone={alert.level === 'red' ? 'danger' : 'primary'} size="lg" busy={ack.isPending} onClick={() => ack.mutate()}>
            {alert.level === 'red' ? '我去處理' : '我去看看'}
          </Button>
        ) : null}
      </div>
      {alert.acknowledgedAt ? (
        <div className="mt-3">
          <p className="text-sm font-[650] text-ink-700">處理完了嗎？選一個結果</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {steps.map((s) => (
              <Button key={s.label} tone="primary" size="lg" busy={finish.isPending && finish.variables?.command === s.command} disabled={finish.isPending} onClick={() => finish.mutate({ resolution: s.resolution, command: s.command })}>
                {s.label}
              </Button>
            ))}
            {plain.map((r) => (
              <Button key={r} size="lg" disabled={finish.isPending} busy={finish.isPending && finish.variables?.resolution === r && !finish.variables.command} onClick={() => finish.mutate({ resolution: r })}>
                {r}
              </Button>
            ))}
          </div>
          <TextInput className="mt-2" value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} placeholder="備註（可不填），例如：右肩" aria-label="備註" />
        </div>
      ) : null}
    </div>
  )
}
