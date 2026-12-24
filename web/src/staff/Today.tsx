/**
 * 管-01 今日名單與啟動. Two steps to start someone: tap the name, press Start.
 * Staff see who is due, where each person stands, and the one line the
 * therapist wrote for them. No diagnosis, no trends, no reports.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { clsx } from 'clsx'
import { Camera, ChevronRight, MessageCircleQuestion, Play, Settings2, TriangleAlert } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { ApiError, api } from '@/data/api'
import type { ClientFile, RosterRow, StationInfo } from '@/data/types'
import { Avatar, Button, Dialog, Loaded, Notice, StatePanel, Tag, Unvalidated, type Tone } from '@/design/kit'
import { useToast } from '@/design/toast'
import { useStaffLive } from './live'

interface TodayData {
  day: string
  clients: RosterRow[]
  absenceReasons: string[]
  demoMode: boolean
}
interface StationsData {
  stations: StationInfo[]
  envItems: { key: string; label: string }[]
}

const STATE: Record<RosterRow['state'], { label: string; tone: Tone }> = {
  waiting: { label: '還沒做', tone: 'neutral' },
  inProgress: { label: '進行中', tone: 'info' },
  done: { label: '已完成', tone: 'good' },
  endedEarly: { label: '提早結束', tone: 'adjust' },
  absent: { label: '今天休息', tone: 'unclear' },
}

export default function Today() {
  const qc = useQueryClient()
  const toast = useToast()
  const navigate = useNavigate()
  const live = useStaffLive((s) => s.stations)
  const link = useStaffLive((s) => s.link)
  const today = useQuery({ queryKey: ['today'], queryFn: () => api.get<TodayData>('/today'), refetchInterval: 30_000 })
  const stations = useQuery({ queryKey: ['stations'], queryFn: () => api.get<StationsData>('/stations'), refetchInterval: 30_000 })
  const [selected, setSelected] = useState<string | null>(null)
  const [picked, setStationId] = useState<string | null>(null)
  const [envFor, setEnvFor] = useState<StationInfo | null>(null)
  const [confirmAgain, setConfirmAgain] = useState(false)
  const [absentOpen, setAbsentOpen] = useState(false)
  const [coachOn, setCoachOn] = useState<string | null>(null)

  // A session ending or starting changes the roster; the live status tells us when to look again.
  const liveKey = Object.values(live).map((s) => `${s.stationId}:${s.stage}:${s.online}`).join('|')
  useEffect(() => {
    void qc.invalidateQueries({ queryKey: ['today'] })
    void qc.invalidateQueries({ queryKey: ['stations'] })
  }, [liveKey, qc])

  const row = today.data?.clients.find((c) => c.id === selected) ?? null
  const detail = useQuery({ queryKey: ['client', selected], queryFn: () => api.get<ClientFile>(`/clients/${selected}`), enabled: !!selected })

  const stationList = useMemo(() => {
    return (stations.data?.stations ?? []).map((s) => {
      const st = live[s.id]
      const online = st ? st.online : s.online
      const busy = online && !!st?.stage && st.stage !== 'standby'
      // A station whose page is not in front is not reading its camera: nothing can be started on it.
      const hidden = online && !!st?.hidden
      return { ...s, online, busy, hidden, free: s.paired && online && !busy && !hidden }
    })
  }, [stations.data, live])
  const free = stationList.filter((s) => s.free)
  // With exactly one free station there is nothing to choose; a choice that is no longer free does not stand.
  const stationId = free.length === 1 && free[0] ? free[0].id : picked && free.some((s) => s.id === picked) ? picked : null
  const station = stationList.find((s) => s.id === stationId) ?? null

  const start = useMutation({
    mutationFn: () => api.post(`/stations/${stationId}/start`, { clientId: selected }),
    onSuccess: () => {
      toast.done(`已在${station?.name ?? '訓練站'}為${row?.addressAs ?? ''}啟動訓練`)
      void qc.invalidateQueries({ queryKey: ['today'] })
      navigate('/staff/monitor')
    },
    onError: (e) => toast.fail(e),
  })
  const mark = useMutation({
    mutationFn: (reason: string | null) => (reason ? api.post('/attendance', { clientId: selected, reason }) : api.del(`/attendance/${selected}`)),
    onSuccess: () => {
      setAbsentOpen(false)
      void qc.invalidateQueries({ queryKey: ['today'] })
    },
    onError: (e) => toast.fail(e),
  })

  const coach = useMutation({
    mutationFn: () => api.post(`/stations/${stationId}/coach`, { clientId: selected }),
    onSuccess: () => setCoachOn(stationId),
    onError: (e) => toast.fail(e),
  })
  const coachAsk = useMutation({
    mutationFn: (question: string | null) => api.post(`/stations/${coachOn}/coach/ask`, { question }),
    onSuccess: (_out, question) => {
      if (question === null) setCoachOn(null)
    },
    onError: (e) => toast.fail(e),
  })

  function pressStart() {
    if (!row || !station) return
    if (!station.envCheckedToday) return setEnvFor(station)
    if (row.state === 'done' || row.state === 'endedEarly') return setConfirmAgain(true)
    start.mutate()
  }

  return (
    <Loaded query={today} label="正在載入今日名單">
      {(data) => {
        const done = data.clients.filter((c) => c.state === 'done' || c.state === 'endedEarly').length
        const running = data.clients.filter((c) => c.state === 'inProgress').length
        if (data.clients.length === 0)
          return (
            <StatePanel
              kind="empty"
              title={data.demoMode ? '還沒有示範個案' : '還沒有個案'}
              detail={data.demoMode ? '請在伺服器執行示範資料建立指令，或請治療師完成臨床參數簽核後建立個案。' : '請治療師在後台建立個案與訓練計畫後，名單會出現在這裡。'}
            />
          )
        return (
          <div className="mx-auto grid max-w-6xl gap-6 p-4 md:grid-cols-[minmax(0,1fr)_minmax(20rem,24rem)] md:p-6">
            <section aria-labelledby="roster-title">
              <div className="flex items-baseline justify-between gap-4">
                <h1 id="roster-title" className="text-2xl text-ink-900">
                  今日名單
                </h1>
                <p className="tabular text-sm text-ink-600">
                  已完成 {done} 位，共 {data.clients.length} 位{running ? `｜進行中 ${running}` : ''}
                </p>
              </div>
              <ul className="mt-4 overflow-hidden rounded-lg border border-ink-100 bg-white">
                {data.clients.map((c) => (
                  <li key={c.id} className="border-b border-ink-100 last:border-b-0">
                    <button
                      type="button"
                      onClick={() => setSelected(c.id)}
                      aria-pressed={selected === c.id}
                      className={clsx('flex min-h-[4.5rem] w-full items-center gap-4 px-4 text-left', selected === c.id ? 'bg-leaf-50' : 'hover:bg-ink-50')}
                    >
                      <Avatar name={c.addressAs} />
                      <span className="min-w-0 flex-1">
                        <span className="block break-words text-lg font-[650] text-ink-900">{c.addressAs}</span>
                        <span className="flex flex-wrap gap-x-3 break-words text-sm text-ink-500">
                          <span>{c.name}</span>
                          {c.seat ? <span>{c.seat}</span> : null}
                        </span>
                      </span>
                      {c.blocked ? (
                        <Tag tone="adjust">
                          <TriangleAlert className="size-3.5" aria-hidden />
                          {c.blocked}
                        </Tag>
                      ) : null}
                      <span className="flex flex-col items-end gap-0.5">
                        <Tag tone={STATE[c.state].tone}>{STATE[c.state].label}</Tag>
                        {c.detail ? <span className="text-xs text-ink-500">{c.detail}</span> : null}
                      </span>
                      <ChevronRight className="size-5 shrink-0 text-ink-300" aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
            </section>

            <aside aria-label="啟動訓練" className="md:sticky md:top-4 md:self-start">
              {!row ? (
                <div className="rounded-lg border border-dashed border-ink-200 px-6 py-12 text-center text-ink-500">
                  <p className="text-lg font-[600] text-ink-700">先點一位長者</p>
                  <p className="mt-1 text-sm">再選訓練站，按「開始」。</p>
                </div>
              ) : (
                <div className="rounded-lg border border-ink-100 bg-white p-5">
                  <div className="flex items-center gap-3">
                    <Avatar name={row.addressAs} size={56} />
                    <div className="min-w-0 flex-1">
                      <h2 className="break-words text-xl text-ink-900">{row.addressAs}</h2>
                      <p className="text-sm text-ink-500">{row.name}</p>
                    </div>
                    <Link to={`/staff/person/${row.id}`} className="grid size-11 place-items-center rounded-md text-ink-600 hover:bg-ink-100" aria-label={`${row.addressAs}的設定`}>
                      <Settings2 className="size-5" aria-hidden />
                    </Link>
                  </div>

                  {row.staffNote ? (
                    <div className="mt-4">
                      <Notice tone="adjust" title="注意">
                        {row.staffNote}
                      </Notice>
                    </div>
                  ) : null}

                  <div className="mt-4 text-sm">
                    <p className="font-[650] text-ink-700">今天</p>
                    {detail.isPending ? (
                      <p className="mt-1 text-ink-500">載入中…</p>
                    ) : detail.data?.plan ? (
                      <p className="mt-1 text-ink-800">
                        {detail.data.plan.items.length} 個動作，約 {detail.data.plan.minutes} 分鐘
                        <span className="mt-0.5 block text-ink-500">{detail.data.plan.items.map((i) => i.name).join('、')}</span>
                      </p>
                    ) : (
                      <p className="mt-1 text-persimmon-700">還沒有訓練計畫，請聯絡治療師。</p>
                    )}
                    {row.needsOnboarding ? <p className="mt-2 text-ink-600">第一次使用：訓練站會先帶一次說明，請在旁邊陪同。</p> : null}
                  </div>

                  <fieldset className="mt-5">
                    <legend className="text-sm font-[650] text-ink-700">訓練站</legend>
                    {stations.isPending ? (
                      <p className="mt-2 text-sm text-ink-500">載入中…</p>
                    ) : stationList.length === 0 ? (
                      <p className="mt-2 text-sm text-ink-600">還沒有訓練站。請機構主管在後台新增並配對。</p>
                    ) : (
                      <div className="mt-2 grid gap-2">
                        {stationList.map((s) => {
                          const why = !s.paired ? '尚未配對' : !s.online ? '沒有連線' : s.busy ? `使用中${live[s.id]?.clientName ? `｜${live[s.id]?.clientName}` : ''}` : s.hidden ? '畫面不在最前面，鏡頭沒有在運作' : s.envCheckedToday ? '空' : '空｜今天還沒檢查環境'
                          return (
                            <label key={s.id} className={clsx('flex min-h-12 cursor-pointer items-center gap-3 rounded-md border px-3', stationId === s.id ? 'border-leaf-600 bg-leaf-50' : 'border-ink-200', !s.free && 'cursor-not-allowed opacity-60')}>
                              <input type="radio" name="station" className="size-5 accent-leaf-700" disabled={!s.free} checked={stationId === s.id} onChange={() => setStationId(s.id)} />
                              <span className="font-[650] text-ink-900">{s.name}</span>
                              <span className="ml-auto text-sm text-ink-600">{why}</span>
                            </label>
                          )
                        })}
                      </div>
                    )}
                  </fieldset>

                  {row.blocked ? (
                    <div className="mt-5">
                      <Notice tone="adjust" title="現在不能開始">
                        {row.blocked === '同意書未完成' ? '同意書還沒有完成，請聯絡治療師。' : '還沒有已發佈的訓練計畫，請聯絡治療師。'}
                      </Notice>
                    </div>
                  ) : null}

                  <Button
                    tone="primary"
                    size="lg"
                    className="mt-5 w-full"
                    icon={<Play className="size-5" aria-hidden />}
                    busy={start.isPending}
                    disabled={!!row.blocked || !station || row.state === 'inProgress' || row.state === 'absent' || link === 'offline'}
                    onClick={pressStart}
                  >
                    {row.state === 'inProgress' ? '訓練進行中' : '開始'}
                  </Button>
                  {row.interrupted ? <p className="mt-2 text-sm text-persimmon-700">{row.interrupted}</p> : null}
                  {link === 'offline' ? <p className="mt-2 text-center text-sm text-fog-600">離線中，無法啟動新的訓練。</p> : !station && !row.blocked && stationList.length > 0 ? <p className="mt-2 text-center text-sm text-ink-500">請先選一個空的訓練站。</p> : null}

                  {row.state !== 'inProgress' && !row.blocked ? (
                    <div className="mt-3 flex items-center justify-center gap-2">
                      <Button tone="ghost" icon={<MessageCircleQuestion className="size-4" aria-hidden />} disabled={!station || link === 'offline'} busy={coach.isPending} onClick={() => coach.mutate()}>
                        在訓練站開啟教練問答
                      </Button>
                      <Unvalidated />
                    </div>
                  ) : null}

                  {row.state === 'waiting' || row.state === 'absent' ? (
                    <div className="mt-4 border-t border-ink-100 pt-3 text-center">
                      {row.state === 'absent' ? (
                        <Button tone="ghost" onClick={() => mark.mutate(null)} busy={mark.isPending}>
                          取消「今天休息」
                        </Button>
                      ) : (
                        <Button tone="ghost" onClick={() => setAbsentOpen(true)}>
                          今天不做
                        </Button>
                      )}
                    </div>
                  ) : null}
                </div>
              )}
            </aside>

            {envFor ? (
              <EnvCheck
                station={envFor}
                items={stations.data?.envItems ?? []}
                onClose={() => setEnvFor(null)}
                onDone={() => {
                  setEnvFor(null)
                  void qc.invalidateQueries({ queryKey: ['stations'] }).then(() => start.mutate())
                }}
              />
            ) : null}

            <Dialog
              open={confirmAgain}
              onClose={() => setConfirmAgain(false)}
              title={`${row?.addressAs ?? ''}今天已經做過了`}
              footer={
                <>
                  <Button onClick={() => setConfirmAgain(false)}>不用，取消</Button>
                  <Button
                    tone="primary"
                    onClick={() => {
                      setConfirmAgain(false)
                      start.mutate()
                    }}
                  >
                    再做一次
                  </Button>
                </>
              }
            >
              <p className="text-base leading-relaxed text-ink-700">今天的紀錄是「{row?.detail ?? STATE[row?.state ?? 'done'].label}」。確定要再啟動一次訓練嗎？</p>
            </Dialog>

            <Dialog open={!!coachOn} onClose={() => coachAsk.mutate(null)} title={`${row?.addressAs ?? ''}正在和教練說話`} footer={<Button tone="primary" busy={coachAsk.isPending && coachAsk.variables === null} onClick={() => coachAsk.mutate(null)}>結束對話</Button>}>
              <p className="text-sm leading-relaxed text-ink-600">長者可以舉手選畫面上的問題。您也可以替他點一個問題；教練只回答訓練紀錄與動作說明，身體或用藥的問題會轉給治療師。</p>
              <div className="mt-4 grid gap-2">
                {['我今天做了什麼', '這星期做了幾次', '我有沒有進步', '為什麼要做這個'].map((q) => (
                  <Button key={q} size="lg" disabled={coachAsk.isPending} onClick={() => coachAsk.mutate(q)}>
                    {q}
                  </Button>
                ))}
              </div>
            </Dialog>

            <Dialog open={absentOpen} onClose={() => setAbsentOpen(false)} title={`${row?.addressAs ?? ''}今天不做的原因`}>
              <div className="grid gap-2">
                {data.absenceReasons.map((r) => (
                  <Button key={r} size="lg" onClick={() => mark.mutate(r)} busy={mark.isPending && mark.variables === r}>
                    {r}
                  </Button>
                ))}
              </div>
              <p className="mt-4 text-sm text-ink-500">原因會出現在治療師的出席紀錄。家屬只會看到類別，不會看到細節。</p>
            </Dialog>
          </div>
        )
      }}
    </Loaded>
  )
}

/** The daily environment checklist. Every item has to be looked at; nothing is pre-ticked. */
function EnvCheck({ station, items, onClose, onDone }: { station: StationInfo; items: { key: string; label: string }[]; onClose: () => void; onDone: () => void }) {
  const toast = useToast()
  const [ticked, setTicked] = useState<Record<string, boolean>>({})
  const scene = useStaffLive((s) => s.sceneChecks[station.id])
  const [sceneError, setSceneError] = useState<string | null>(null)
  const save = useMutation({
    mutationFn: () => api.post(`/stations/${station.id}/env-check`, { items: ticked }),
    onSuccess: onDone,
    onError: (e) => toast.fail(e),
  })
  const ask = useMutation({
    mutationFn: () => api.post(`/stations/${station.id}/scene-check`),
    onMutate: () => setSceneError(null),
    onError: (e) => setSceneError(e instanceof ApiError ? e.message : '沒有成功'),
  })
  const all = items.every((i) => ticked[i.key])
  return (
    <Dialog
      open
      onClose={onClose}
      title={`${station.name}｜今天的環境檢查`}
      footer={
        <>
          <Button onClick={onClose}>取消</Button>
          <Button tone="primary" disabled={!all} busy={save.isPending} onClick={() => save.mutate()}>
            都確認了，開始
          </Button>
        </>
      }
    >
      <p className="text-sm text-ink-600">每天第一次使用前，請到訓練站旁邊看過一次。</p>
      <ul className="mt-4 grid gap-2">
        {items.map((i) => (
          <li key={i.key}>
            <label className={clsx('flex min-h-14 cursor-pointer items-center gap-3 rounded-md border px-4 text-base', ticked[i.key] ? 'border-leaf-600 bg-leaf-50' : 'border-ink-200')}>
              <input type="checkbox" className="size-6 accent-leaf-700" checked={!!ticked[i.key]} onChange={(e) => setTicked((t) => ({ ...t, [i.key]: e.target.checked }))} />
              <span className="font-[600] text-ink-900">{i.label}</span>
            </label>
          </li>
        ))}
      </ul>
      <div className="mt-5 rounded-md bg-mist p-4">
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-sm font-[650] text-ink-800">讓訓練站的鏡頭幫忙看一眼</p>
          <Unvalidated />
          <Button className="ml-auto" icon={<Camera className="size-4" aria-hidden />} busy={ask.isPending} onClick={() => ask.mutate()}>
            檢查
          </Button>
        </div>
        {sceneError ? <p className="mt-2 text-sm text-ink-600">{sceneError}</p> : null}
        {scene ? (
          <div className="mt-3 text-sm">
            {scene.readable ? (
              <ul className="grid gap-1">
                {scene.items.map((i) => (
                  <li key={i.key} className="flex justify-between gap-4">
                    <span className="text-ink-700">{i.label}</span>
                    <span className="font-[650] text-ink-900">{i.value === null ? '看不出來' : i.value ? '是' : '否'}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-ink-600">這次沒有判讀成功。</p>
            )}
            <p className="mt-2 text-xs text-ink-500">{scene.note} 這個結果不會替您勾選任何一項。</p>
          </div>
        ) : (
          <p className="mt-2 text-xs text-ink-500">使用機構內的本機視覺模型。一張靜態畫面只在判讀時使用，不會儲存，也不會離開機構網路。</p>
        )}
      </div>
    </Dialog>
  )
}
