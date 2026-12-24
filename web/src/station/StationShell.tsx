/**
 * The training station as it runs in an institution: paired to the server,
 * camera and pose model live, sessions started by staff, records sent when
 * the network allows.
 *
 * Order of screens: pair (once) → pre-flight check (staff, once per power-on)
 * → the elder's screens. After a session: one closing page with the personal
 * line and the progress comparison, then standby.
 */
import { Check, CircleAlert, CircleDashed, Maximize2, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { useStore } from 'zustand'
import { Wordmark } from '@/app/Wordmark'
import { HandRaiseDetector } from '@/core/gestures'
import { resolveParams, type Params } from '@/core/params'
import type { SessionContext, StaffCommand, StationConfig, StationView } from '@/core/session/director'
import type { ClientProfile, SessionRecord } from '@/core/session/types'
import { ApiError, api, credentials, fetchBlobUrl } from '@/data/api'
import { LiveLink, type LiveState } from '@/data/live'
import { Button, Field, Notice, Spinner, TextInput } from '@/design/kit'
import { LandmarkCompare } from '@/design/LandmarkCompare'
import { CameraPoseSource } from '@/perception/cameraSource'
import type { PoseSource } from '@/perception/source'
import { StationApp } from './StationApp'
import { HandRing, SelfPanel, Stage } from './components/parts'
import { Outbox } from './runtime/outbox'
import { POSE_HZ, PoseRecorder } from './runtime/poseRecorder'
import { PostureCoach } from './runtime/postureCoach'
import { StationRuntime } from './runtime/StationRuntime'
import './station.css'

interface StationMe {
  id: string
  name: string
  orgName: string
  demoMode: boolean
  config: StationConfig
  voiceKeyword: boolean
  params: Record<string, number>
  features: Record<string, boolean>
  llm: boolean
  vlm: boolean
  /** Posture reminders from a local vision model: whether they are on, and which model. */
  postureCoach?: { enabled: boolean; model: string | null }
}

type Compare = { exerciseId: string; name: string; levels: string[]; enough: boolean; sentence: string; then?: number; now?: number; thenLabel?: string; note?: string | null }
interface After {
  addressAs: string
  clientId: string
  sessionId: string
  completed: boolean
  line: string | null
  trend: Compare[] | null
  weekStamps: boolean[]
}

const RECORDED_STAGES = new Set(['positioning', 'demo', 'training'])

/** Development and automated tests pass a replay source here; production never does. */
export type MakeSource = (getView: () => StationView) => PoseSource

export default function StationShell({ makeSource }: { makeSource?: MakeSource } = {}) {
  const [token, setToken] = useState(() => credentials.get('station'))
  const [me, setMe] = useState<StationMe | null>(null)
  const [problem, setProblem] = useState<ApiError | null>(null)
  const [live, setLive] = useState(false)

  const load = useCallback(
    () =>
      api
        .get<StationMe>('/station/me', 'station')
        .then((next) => {
          setMe(next)
          setProblem(null)
        })
        .catch((e: unknown) => {
          if (e instanceof ApiError && e.problem === 'signedOut') setToken(null)
          else setProblem(e instanceof ApiError ? e : new ApiError('server', '載入失敗', 0))
        }),
    [],
  )
  useEffect(() => {
    if (token) void load()
  }, [token, load])

  if (!token)
    return (
      <Pair
        onPaired={(t) => {
          credentials.set('station', t)
          setToken(t)
        }}
      />
    )
  if (problem)
    return (
      <Board title="連不上伺服器">
        <Notice tone="unclear" title={problem.problem === 'offline' ? '這台訓練站目前離線' : '載入設定時發生問題'}>
          {problem.message} 訓練站需要先連上伺服器取得設定，才能開始待機。
        </Notice>
        <Button tone="primary" size="lg" className="mt-5" onClick={() => void load()}>
          再試一次
        </Button>
      </Board>
    )
  if (!me) return <Spinner label="正在載入訓練站設定" />
  if (!live && !makeSource) return <Preflight me={me} onGo={() => setLive(true)} onUnpair={() => { credentials.set('station', null); setToken(null) }} />
  return <LiveStation me={me} onReload={load} makeSource={makeSource} />
}

// ------------------------------------------------------------------ pairing and pre-flight (staff-facing)

function Board({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <main className="grid min-h-dvh place-items-center bg-mist px-5 py-10">
      <div className="w-full max-w-lg">
        <Wordmark className="text-ink-800" />
        <h1 className="mt-8 text-2xl text-ink-900">{title}</h1>
        <div className="mt-5">{children}</div>
      </div>
    </main>
  )
}

function Pair({ onPaired }: { onPaired: (token: string) => void }) {
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const out = await api.post<{ token: string }>('/station/pair', { code }, 'station')
      onPaired(out.token)
    } catch (err) {
      setError(err instanceof Error ? err.message : '配對沒有成功')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Board title="配對這台訓練站">
      <p className="text-base leading-relaxed text-ink-600">請機構主管在後台「機構設定 → 訓練站」取得 6 碼配對碼。配對一次即可，之後開機會直接進入待機。</p>
      <form onSubmit={submit} className="mt-6 flex flex-col gap-4">
        <Field label="配對碼" error={error}>
          {(id) => <TextInput id={id} value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} autoCapitalize="characters" autoComplete="off" maxLength={8} className="text-center text-2xl tracking-[0.4em] min-h-16" />}
        </Field>
        <Button type="submit" tone="primary" size="lg" busy={busy} disabled={code.trim().length < 6}>
          配對
        </Button>
      </form>
    </Board>
  )
}

type CheckState = 'ok' | 'warn' | 'fail' | 'pending'

function Preflight({ me, onGo, onUnpair }: { me: StationMe; onGo: () => void; onUnpair: () => void }) {
  const [model, setModel] = useState<CheckState>('pending')
  const [camera, setCamera] = useState<CheckState>('pending')
  const [voice, setVoice] = useState<CheckState>('pending')
  useEffect(() => {
    void fetch('/models/pose_landmarker_lite.task', { method: 'HEAD' })
      .then((r) => setModel(r.ok && !(r.headers.get('content-type') ?? '').includes('text/html') ? 'ok' : 'fail'))
      .catch(() => setModel('fail'))
    void (async () => {
      try {
        if (!navigator.mediaDevices?.enumerateDevices) return setCamera('fail')
        const devices = await navigator.mediaDevices.enumerateDevices()
        if (!devices.some((d) => d.kind === 'videoinput')) return setCamera('fail')
        const perm = await navigator.permissions?.query({ name: 'camera' as PermissionName }).catch(() => null)
        setCamera(perm?.state === 'denied' ? 'fail' : perm?.state === 'granted' ? 'ok' : 'warn')
      } catch {
        setCamera('warn')
      }
    })()
    const voices = () => {
      const list = window.speechSynthesis?.getVoices() ?? []
      setVoice(list.some((v) => v.lang.toLowerCase().startsWith('zh')) ? 'ok' : list.length ? 'warn' : 'pending')
    }
    voices()
    window.speechSynthesis?.addEventListener('voiceschanged', voices)
    const t = setTimeout(() => setVoice((v) => (v === 'pending' ? 'warn' : v)), 2500)
    return () => {
      window.speechSynthesis?.removeEventListener('voiceschanged', voices)
      clearTimeout(t)
    }
  }, [])

  const rows: { label: string; state: CheckState; text: string }[] = [
    { label: '伺服器', state: 'ok', text: `已連線｜${me.orgName}｜${me.name}` },
    {
      label: '姿勢模型',
      state: model,
      text: model === 'ok' ? '已安裝在這台訓練站' : model === 'fail' ? '找不到模型檔。請在專案資料夾執行 bash scripts/fetch-models.sh，再重新整理這一頁。' : '檢查中',
    },
    {
      label: '鏡頭',
      state: camera,
      text: camera === 'ok' ? '已取得使用權限' : camera === 'fail' ? '找不到鏡頭，或瀏覽器的鏡頭權限被封鎖。請接上鏡頭，並在網址列左側把鏡頭設為「允許」。' : camera === 'warn' ? '按下「開始待機」後，瀏覽器會詢問鏡頭權限，請選「允許」。' : '檢查中',
    },
    {
      label: '語音',
      state: voice,
      text: voice === 'ok' ? '這台裝置有中文合成語音' : voice === 'pending' ? '檢查中' : '這台裝置沒有中文合成語音：訓練會以字幕與提示音進行。',
    },
    {
      label: 'AI 教練',
      state: me.postureCoach?.enabled ? 'ok' : 'warn',
      text: me.postureCoach?.enabled
        ? `已設定本機視覺模型（${me.postureCoach.model ?? '未命名'}）。做動作時會看畫面、用一句話提醒姿勢。尚未驗證。`
        : me.features.vlmPostureCoach === false
          ? '已在機構設定關閉。訓練照常進行，姿勢提示只來自骨架規則。'
          : '還沒有設定本機視覺模型（執行 bash scripts/setup-vlm.sh）。訓練照常進行，姿勢提示只來自骨架規則。',
    },
  ]
  const icon = (s: CheckState) =>
    s === 'ok' ? <Check className="size-5 text-leaf-600" aria-label="正常" /> : s === 'fail' ? <X className="size-5 text-vermilion-600" aria-label="有問題" /> : s === 'warn' ? <CircleAlert className="size-5 text-persimmon-600" aria-label="請留意" /> : <CircleDashed className="size-5 animate-spin text-ink-400" aria-label="檢查中" />

  return (
    <Board title={`${me.name}｜開機檢查`}>
      {me.demoMode ? (
        <Notice tone="adjust" title="示範模式">
          臨床參數還沒有經職能治療師簽核。這台訓練站只能替示範個案啟動訓練，畫面會一直標示「示範模式」。
        </Notice>
      ) : null}
      <ul className="mt-4 divide-y divide-ink-100 rounded-lg border border-ink-100 bg-white">
        {rows.map((r) => (
          <li key={r.label} className="flex items-start gap-3 px-4 py-3.5">
            <span className="mt-0.5">{icon(r.state)}</span>
            <span className="w-20 shrink-0 font-[650] text-ink-900">{r.label}</span>
            <span className="text-sm leading-relaxed text-ink-600">{r.text}</span>
          </li>
        ))}
      </ul>
      <p className="mt-4 text-sm leading-relaxed text-ink-600">
        {me.postureCoach?.enabled
          ? '鏡頭畫面不會被儲存。姿勢辨識在這台裝置上進行；AI 教練會把做動作時的單張畫面送到機構內的視覺模型，不會傳到機構外。'
          : '鏡頭畫面只在這台裝置上即時分析，不會被儲存或傳送。'}
        {me.config.buttons === 'one' ? '大按鈕接在空白鍵或 Enter 鍵：按一下就停。' : '三顆按鈕對應數字鍵 1（休息）、2（會痛）、3（找人幫忙）。'}
      </p>
      <div className="mt-6 flex flex-wrap gap-3">
        <Button
          tone="primary"
          size="lg"
          disabled={model !== 'ok' || camera === 'fail'}
          onClick={() => {
            void document.documentElement.requestFullscreen?.().catch(() => undefined)
            onGo()
          }}
          icon={<Maximize2 className="size-5" aria-hidden />}
        >
          開始待機
        </Button>
        <Button tone="ghost" size="lg" onClick={onUnpair}>
          解除配對
        </Button>
      </div>
    </Board>
  )
}

// ------------------------------------------------------------------ the live station

function statusOf(view: StationView, startedAt: number | null, estimatedMinutes: number | null, clientId: string | null, stats: { captureToPoseMs: number }) {
  const ex = view.exercise
  const elapsedMin = startedAt ? (Date.now() - startedAt) / 60_000 : 0
  return {
    stage: view.stage,
    clientId: view.stage === 'standby' ? null : clientId,
    clientName: view.stage === 'standby' ? null : (view.client?.addressAs ?? null),
    exerciseName: ex?.name ?? null,
    exerciseIndex: ex?.index,
    exerciseCount: ex?.total,
    set: ex?.set,
    sets: ex?.sets,
    rep: ex?.count,
    reps: ex?.goal,
    overlay: view.overlay?.kind ?? null,
    followAlong: view.followAlong,
    minutesLeft: view.stage !== 'standby' && estimatedMinutes ? Math.max(0, Math.round(estimatedMinutes - elapsedMin)) : null,
    tracking: view.clarity.stage,
    latencyMs: Math.round(stats.captureToPoseMs),
    demoData: view.demoData,
    // The page is not in front, so the browser is giving it no camera pictures.
    hidden: document.visibilityState !== 'visible',
  }
}

function LiveStation({ me, onReload, makeSource }: { me: StationMe; onReload: () => Promise<void>; makeSource?: MakeSource }) {
  const params = useMemo(() => resolveParams(me.params as Partial<Params>), [me.params])
  const [runtime, setRuntime] = useState<StationRuntime | null>(null)
  const [link, setLink] = useState<LiveState>('connecting')
  const [pending, setPending] = useState(0)
  const [after, setAfter] = useState<After | null>(null)
  const [coach, setCoach] = useState<ClientProfile | null>(null)
  const coachAsk = useRef<((q: string | null) => void) | null>(null)
  const session = useRef<{ ctx: SessionContext; startedAt: number } | null>(null)
  const wantReload = useRef(false)

  useEffect(() => {
    const model = new URLSearchParams(window.location.search).get('model') === 'full' ? 'full' : 'lite'
    let made: StationRuntime | null = null
    const source: PoseSource = makeSource ? makeSource(() => made!.director.view) : new CameraPoseSource({ model })
    const outbox = new Outbox()
    const recorder = new PoseRecorder()
    const liveLink = new LiveLink('/ws/station', () => credentials.get('station'))
    const post = (path: string, body: unknown) => api.post(path, body, 'station').catch(() => undefined)

    const rt = new StationRuntime(source, me.config, params, {
      alert: (a) => void post('/station/alerts', { level: a.level, code: a.code, text: a.text, clientId: session.current?.ctx.client.id ?? null }),
      clearAlert: (code) => void post('/station/alerts/clear', { code }),
      saveRecord: (record) => {
        const ctx = session.current?.ctx
        // The record is the server's to label: on a demonstration organisation it is demonstration data.
        const stamped: SessionRecord = { ...record, demo: record.demo || me.demoMode || source.kind === 'replay' }
        void recorder.packed().then((pose) => {
          void outbox.add(stamped, recorder.frames > 0 ? pose : null, recorder.frames, POSE_HZ)
          recorder.reset()
        })
        if (ctx && !record.endReason.startsWith('notStarted')) {
          setAfter({ addressAs: ctx.client.addressAs, clientId: ctx.client.id, sessionId: record.id, completed: record.endReason === 'completed', line: null, trend: null, weekStamps: ctx.weekStamps })
        }
        session.current = null
      },
      patchProfile: (clientId, patch) => void api.patch(`/station/clients/${clientId}/profile`, patch, 'station').catch(() => undefined),
      status: (view) => {
        liveLink.send({ type: 'status', status: statusOf(view, session.current?.startedAt ?? null, session.current?.ctx.plan.estimatedMinutes ?? null, session.current?.ctx.client.id ?? null, source.stats) })
      },
    })

    made = rt
    // The AI coach needs a real camera picture and a local vision model; without either it simply is not there.
    const aiCoach = me.postureCoach?.enabled && source.kind === 'camera' ? new PostureCoach(rt, me.postureCoach.model, (path, body) => api.post(path, body, 'station')) : null
    rt.aiCoach = aiCoach ? { model: aiCoach.model } : null
    const offAiCoach = aiCoach ? rt.store.subscribe(() => aiCoach.tick()) : () => undefined
    if (import.meta.env.DEV) (window as unknown as { __nvCoach?: PostureCoach | null }).__nvCoach = aiCoach
    // Tests drive the replay route through this handle.
    // The development server exposes the same handle, for measuring the real camera and model. Production builds never set it.
    if (makeSource || import.meta.env.DEV) (window as unknown as { __nvStation?: StationRuntime }).__nvStation = rt
    const offFrame = source.onFrame((frame) => {
      if (RECORDED_STAGES.has(rt.director.view.stage)) recorder.add(frame)
    })
    const offOutbox = outbox.onChange(setPending)
    const offSent = outbox.onSent((record) => {
      // The personal line and the progress comparison need the record on the server first.
      void api
        .post<{ text: string | null }>(`/station/sessions/${record.id}/line`, {}, 'station')
        .then((out) => {
          if (!out.text) return
          setAfter((a) => (a && a.sessionId === record.id ? { ...a, line: out.text } : a))
        })
        .catch(() => undefined)
      void api
        .get<{ enabled: boolean; items: Compare[] }>(`/station/clients/${record.clientId}/trend`, 'station')
        .then((out) => setAfter((a) => (a && a.sessionId === record.id ? { ...a, trend: out.enabled ? out.items : [] } : a)))
        .catch(() => undefined)
    })
    const offState = liveLink.onState((s) => {
      setLink(s)
      if (s === 'online') void outbox.flush()
    })
    const offMsg = liveLink.on((msg) => {
      const stage = rt.director.view.stage
      if (msg.type === 'start') {
        const ctx = msg.context as SessionContext
        void (async () => {
          let photoUrl: string | null = null
          if (ctx.client.photoUrl) photoUrl = await fetchBlobUrl(ctx.client.photoUrl, 'station').catch(() => null)
          const full = { ...ctx, client: { ...ctx.client, photoUrl } }
          setAfter(null)
          setCoach(null)
          if (rt.begin(full)) {
            session.current = { ctx: full, startedAt: Date.now() }
            recorder.reset()
          }
        })()
      } else if (msg.type === 'command') {
        rt.command(msg.command as StaffCommand)
      } else if (msg.type === 'reload') {
        if (stage === 'standby') void onReload()
        else wantReload.current = true
      } else if (msg.type === 'coach' && stage === 'standby') {
        setAfter(null)
        setCoach(msg.client as ClientProfile)
      } else if (msg.type === 'coachAsk') {
        coachAsk.current?.(String(msg.question))
      } else if (msg.type === 'coachClose') {
        setCoach(null)
      } else if (msg.type === 'sceneCheck') {
        const still = capture(source.video)
        if (still) void post('/station/scene-check', { image: still })
      }
    })

    const idle = rt.store.subscribe((s) => {
      if (s.view.stage === 'standby' && wantReload.current) {
        wantReload.current = false
        void onReload()
      }
    })
    const retry = setInterval(() => void outbox.flush(), 30_000)

    void outbox.pending().then((p) => setPending(p.length))
    void rt.start()
    liveLink.connect()
    setRuntime(rt)
    return () => {
      offFrame()
      offOutbox()
      offSent()
      offState()
      offMsg()
      offAiCoach()
      idle()
      clearInterval(retry)
      liveLink.close()
      rt.stop()
    }
  }, [me, params, onReload, makeSource])

  // Experimental, off unless the organisation switched it on: listening for two words, on this device only.
  useKeywordListener(runtime, me.voiceKeyword)

  if (!runtime) return <Spinner label="正在啟動鏡頭與姿勢模型" />
  return (
    <>
      {coach ? (
        <CoachPage runtime={runtime} client={coach} register={(fn) => (coachAsk.current = fn)} onClose={() => setCoach(null)} demo={me.demoMode} />
      ) : after ? (
        <AfterPage runtime={runtime} after={after} onDone={() => setAfter(null)} demo={me.demoMode} />
      ) : (
        <StationApp runtime={runtime} />
      )}
      <LinkNote link={link} pending={pending} />
      {link !== 'online' && !coach && !after ? <OfflineStaffBar runtime={runtime} /> : null}
    </>
  )
}

/**
 * With the network down, the staff member's own device cannot reach the
 * station, and some steps wait for staff: turning the chair, coming over
 * after a stop, confirming who is sitting there. So that a session is never
 * stranded, the same answers are offered on the station's own screen, to the
 * person standing at it, only while the station is offline and only on the
 * steps that are waiting for staff.
 */
function OfflineStaffBar({ runtime }: { runtime: StationRuntime }) {
  const view = useStore(runtime.store, (s) => s.view)
  const actions: { label: string; command: StaffCommand }[] = []
  if (view.overlay && view.overlay.kind !== 'absent') {
    if (view.overlay.kind !== 'fall') actions.push({ label: '繼續訓練', command: { type: 'resume' } }, { label: '換下一個動作', command: { type: 'switchExercise' } })
    actions.push({ label: '今天結束', command: { type: 'endToday' } })
  } else if (view.stage === 'turnChair') {
    actions.push({ label: '椅子轉好了', command: { type: 'chairTurned' } }, { label: '今天結束', command: { type: 'endToday' } })
  } else if (view.stage === 'blocked') {
    actions.push({ label: '我在旁邊，繼續', command: { type: 'staffPresent' } }, { label: '今天結束', command: { type: 'endToday' } })
  } else if (view.stage === 'checkin') {
    actions.push({ label: '人員代為確認', command: { type: 'confirmIdentity' } })
  }
  if (actions.length === 0) return null
  return (
    <div className="st-staffbar" role="group" aria-label="離線中，工作人員在這裡操作">
      <span>離線中，工作人員請在這裡操作：</span>
      {actions.map((a) => (
        <button
          key={a.label}
          type="button"
          onClick={() => {
            if (view.overlay && !view.overlay.acknowledgedBy) runtime.command({ type: 'acknowledge', by: '現場人員' })
            runtime.command(a.command)
          }}
        >
          {a.label}
        </button>
      ))}
    </div>
  )
}

function LinkNote({ link, pending }: { link: LiveState; pending: number }) {
  if (link === 'online' && pending === 0) return null
  return (
    <div className="st-linknote" role="status">
      {link !== 'online' ? '離線中：訓練可以繼續，紀錄會先存在這台裝置' : null}
      {pending > 0 ? `${link !== 'online' ? '｜' : ''}${pending} 筆紀錄等待上傳` : null}
    </div>
  )
}

/** One small still for the local vision model. Nothing is kept on the station. */
function capture(video: HTMLVideoElement | null): string | null {
  if (!video || !video.videoWidth) return null
  const w = 384
  const h = Math.round((video.videoHeight / video.videoWidth) * w)
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  canvas.getContext('2d')?.drawImage(video, 0, 0, w, h)
  return canvas.toDataURL('image/jpeg', 0.7)
}

/** Calls `onRaise` when a hand has been held up for the usual two seconds. Returns the ring's fill, 0..1. */
function useHandRaise(runtime: StationRuntime, onRaise: () => void, active = true): number {
  const [progress, setProgress] = useState(0)
  const cb = useRef(onRaise)
  useEffect(() => {
    cb.current = onRaise
  })
  useEffect(() => {
    if (!active) return
    const detector = new HandRaiseDetector(runtime.params)
    return runtime.source.onFrame((frame) => {
      const out = detector.update(frame, true)
      setProgress(out.progress)
      if (out.confirmed) cb.current()
    })
  }, [runtime, active])
  return progress
}

function quietView(runtime: StationRuntime, client: { addressAs: string; captionSize: 'large' | 'xlarge'; highContrast: boolean; mirror: boolean } | null, demo: boolean): StationView {
  // The shell's own pages borrow the station frame; they are shown only while the session flow is idle.
  return { ...runtime.director.view, stage: 'summary', client: client ? { ...client, photoUrl: null } : null, demoData: demo }
}

// ------------------------------------------------------------------ after a session: the personal line and 長-10

function AfterPage({ runtime, after, onDone, demo }: { runtime: StationRuntime; after: After; onDone: () => void; demo: boolean }) {
  const items = (after.trend ?? []).filter((t) => t.enough)
  const [index, setIndex] = useState(0)
  const [since, setSince] = useState(() => Date.now())
  const spokenLine = useRef(false)
  const spokenTrend = useRef(-1)
  const current = items[index] ?? null
  const flat = current && current.then !== undefined && current.now !== undefined && current.now < current.then

  // The generated line is spoken only if it arrives while this page is still fresh.
  useEffect(() => {
    if (after.line && !spokenLine.current && Date.now() - since < 6000) {
      spokenLine.current = true
      runtime.speech.say({ text: after.line, priority: 'instruction' })
    }
  }, [after.line, runtime, since])
  useEffect(() => {
    if (current && spokenTrend.current !== index && !flat) {
      spokenTrend.current = index
      runtime.speech.say({ text: `${current.name}。${current.sentence}`, priority: 'instruction' })
    }
  }, [current, index, flat, runtime])

  // Twenty quiet seconds and the station goes back to waiting.
  useEffect(() => {
    const t = setInterval(() => {
      if (Date.now() - since > 20_000) onDone()
    }, 500)
    return () => clearInterval(t)
  }, [since, onDone])

  const progress = useHandRaise(runtime, () => {
    if (index + 1 < items.length) {
      setIndex(index + 1)
      setSince(Date.now())
    } else onDone()
  })

  const view = quietView(runtime, runtime.director.view.client, demo)
  const flags = after.line ? ['上面那句話由語言模型依本次紀錄產生，已通過數字核對'] : []
  return (
    <Stage view={view} onExit={(k) => runtime.press(k)} title="看看您的進步" flags={flags}>
      <div className="st-split">
        <div className="st-stack" style={{ justifyItems: 'start', textAlign: 'left' }}>
          <p className="st-aux" style={{ fontWeight: 750 }}>{after.line ?? (after.completed ? `${after.addressAs}，今天辛苦了` : `${after.addressAs}，有來做就是在保養`)}</p>
          {after.trend === null ? (
            <p className="st-command st-muted">正在整理紀錄</p>
          ) : current && !flat ? (
            <>
              <p className="st-aux st-muted">{current.name}</p>
              <p className="st-command">{current.sentence}</p>
            </>
          ) : current && flat ? (
            <p className="st-command">有來做，就是在保養</p>
          ) : (
            <p className="st-command">再來幾次，就能比給您看</p>
          )}
          <p className="st-aux st-muted">這星期來了 {after.weekStamps.filter(Boolean).length + 1} 天</p>
        </div>
        <div className="st-center">
          {current && !flat && current.then !== undefined && current.now !== undefined ? (
            <LandmarkCompare levels={current.levels} then={current.then} now={current.now} thenLabel={current.thenLabel ?? '之前'} />
          ) : null}
          <div className="st-row" style={{ marginTop: 'calc(3 * var(--u))' }}>
            <SelfPanel runtime={runtime} tone="plain" mirror={view.client?.mirror ?? true} hand={progress} size={34} />
            <span className="st-aux st-muted">{index + 1 < items.length ? '舉手看下一個動作' : '舉手結束'}</span>
          </div>
        </div>
      </div>
    </Stage>
  )
}

// ------------------------------------------------------------------ 長-11 the coach

interface CoachAnswer {
  answer: string
  intent: string
  source: 'rule' | 'llm'
  referred: boolean
  action: 'callStaff' | null
  suggestions: string[]
}

const END = '結束對話'

function CoachPage({ runtime, client, register, onClose, demo }: { runtime: StationRuntime; client: ClientProfile; register: (fn: ((q: string | null) => void) | null) => void; onClose: () => void; demo: boolean }) {
  const [said, setSaid] = useState(`${client.addressAs}，想問什麼？`)
  const [state, setState] = useState<'listening' | 'thinking' | 'speaking'>('speaking')
  const [options, setOptions] = useState<string[]>(['我今天做了什麼', '這星期做了幾次', '我有沒有進步'])
  const [cursor, setCursor] = useState(0)
  const [source, setSource] = useState<'rule' | 'llm' | null>(null)
  const misses = useRef(0)
  const lastTouch = useRef(0)
  const choices = useMemo(() => [...options.slice(0, 3), END], [options])

  const speak = useCallback(
    (text: string, then?: () => void) => {
      setSaid(text)
      setState('speaking')
      runtime.speech.say({ text, priority: 'instruction', onDone: () => { setState('listening'); then?.() } })
      // Captions-only devices never call onDone late; this keeps the page moving.
      setTimeout(() => setState((s) => (s === 'speaking' ? 'listening' : s)), 6000)
    },
    [runtime],
  )

  const ask = useCallback(
    async (question: string | null) => {
      lastTouch.current = Date.now()
      if (!question || question === END) {
        speak('好，下次再聊。', onClose)
        setTimeout(onClose, 3500)
        return
      }
      setState('thinking')
      try {
        const out = await api.post<CoachAnswer>('/station/coach', { clientId: client.id, question }, 'station')
        setSource(out.source)
        if (out.suggestions.length) setOptions(out.suggestions)
        if (out.intent === 'unknown') misses.current += 1
        else misses.current = 0
        if (misses.current >= 2 || out.action === 'callStaff') {
          // Never make someone repeat themselves a third time: a person comes instead.
          if (out.action !== 'callStaff') void api.post('/station/alerts', { level: 'orange', code: 'notFollowing', text: '教練問答連續兩次沒聽懂，請過去看一下', clientId: client.id }, 'station').catch(() => undefined)
          speak(out.action === 'callStaff' ? out.answer : '我請工作人員來幫您。')
          setTimeout(onClose, 8000)
          return
        }
        speak(out.answer)
      } catch {
        speak('現在連不上，我請工作人員來幫您。')
        setTimeout(onClose, 6000)
      }
    },
    [client.id, onClose, speak],
  )

  useEffect(() => {
    lastTouch.current = Date.now()
    register((q) => void ask(q))
    // The opening question is already on screen (the initial state); only the voice is started here.
    runtime.speech.say({ text: `${client.addressAs}，想問什麼？`, priority: 'instruction', onDone: () => setState('listening') })
    return () => register(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // One suggestion is offered at a time, the same way every yes-or-no on the station works.
  useEffect(() => {
    if (state !== 'listening') return
    const t = setInterval(() => setCursor((c) => (c + 1) % choices.length), 6000)
    return () => clearInterval(t)
  }, [state, choices.length])
  useEffect(() => {
    const t = setInterval(() => {
      if (Date.now() - lastTouch.current > 90_000) onClose()
    }, 1000)
    return () => clearInterval(t)
  }, [onClose])

  const progress = useHandRaise(runtime, () => void ask(choices[cursor] ?? null), state === 'listening')
  const view = quietView(runtime, { addressAs: client.addressAs, captionSize: client.captionSize, highContrast: client.highContrast, mirror: client.mirror }, demo)
  const flags = ['AI 教練：尚未驗證。只回答訓練紀錄與動作說明，醫療問題一律轉給治療師']
  if (source === 'llm') flags.push('這句回答由語言模型依紀錄改寫，已通過核對')

  return (
    <Stage view={view} onExit={(k) => runtime.press(k)} title="教練" flags={flags}>
      <div className="st-split">
        <div className="st-stack" style={{ justifyItems: 'start', textAlign: 'left' }}>
          <p className="st-command" aria-live="polite">{said}</p>
          <p className="st-aux st-muted">{state === 'thinking' ? '我想一下' : state === 'speaking' ? '我在說' : '想問哪一個，請舉手'}</p>
          <SelfPanel runtime={runtime} tone="plain" mirror={client.mirror} size={44} />
        </div>
        <div className="st-stack" style={{ justifyItems: 'stretch' }}>
          {choices.map((c, i) => (
            <button key={c} type="button" className="st-choice st-aux" data-active={i === cursor && state === 'listening'} onClick={() => void ask(c)}>
              {i === cursor && state === 'listening' ? <HandRing progress={progress} size={9} /> : <span className="st-choice-gap" aria-hidden />}
              {c}
            </button>
          ))}
        </div>
      </div>
    </Stage>
  )
}

// ------------------------------------------------------------------ experimental: two spoken words, recognised on the device

interface LocalRecognition extends EventTarget {
  lang: string
  continuous: boolean
  interimResults: boolean
  processLocally?: boolean
  start(): void
  stop(): void
  onresult: ((e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null
  onend: (() => void) | null
  onerror: (() => void) | null
}

/**
 * Listens for 「會痛」 and 「休息」 during a session. It runs only when the browser can recognise
 * speech on the device itself; if that is not available it stays off, because the ordinary
 * browser recogniser sends audio to a cloud service and that is not acceptable here.
 */
function useKeywordListener(runtime: StationRuntime | null, enabled: boolean): void {
  useEffect(() => {
    if (!runtime || !enabled) return
    const Ctor = (window as unknown as { SpeechRecognition?: (new () => LocalRecognition) & { available?: (o: { langs: string[]; processLocally: boolean }) => Promise<string> } }).SpeechRecognition
    if (!Ctor?.available) return
    let rec: LocalRecognition | null = null
    let stopped = false
    void Ctor.available({ langs: ['cmn-Hant-TW'], processLocally: true })
      .then((status) => {
        if (status !== 'available' || stopped) return
        rec = new Ctor()
        rec.lang = 'cmn-Hant-TW'
        rec.continuous = true
        rec.interimResults = false
        rec.processLocally = true
        rec.onresult = (e) => {
          const stage = runtime.director.view.stage
          if (stage === 'standby') return
          for (let i = e.resultIndex; i < e.results.length; i++) {
            const text = e.results[i]?.[0]?.transcript ?? ''
            if (/會痛|好痛|很痛/.test(text)) runtime.director.voice('pain')
            else if (/休息/.test(text)) runtime.director.voice('rest')
          }
        }
        rec.onend = () => {
          if (!stopped) try { rec?.start() } catch { /* already running */ }
        }
        rec.start()
      })
      .catch(() => undefined)
    return () => {
      stopped = true
      try { rec?.stop() } catch { /* not started */ }
    }
  }, [runtime, enabled])
}
