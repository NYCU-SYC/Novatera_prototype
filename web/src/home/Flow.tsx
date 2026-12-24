import { ArrowLeft, Camera, Play, UserRound } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Navigate, useNavigate, useParams } from 'react-router-dom'
import { requireExercise, type ExerciseId } from '@/core/exercises'
import { CameraPoseSource, WAITING_FOR_CAMERA } from '@/perception/cameraSource'
import { NoPictureSource } from '@/perception/noPictureSource'
import { homeActor, ReplayPoseSource } from '@/perception/replaySource'
import type { PoseSource } from '@/perception/source'
import { DEMO_EXERCISES, demoPlan, getPlan } from './engine/plans'
import type { HomePlan, HomeResult } from './engine/types'
import { keepResult, sessionsCompleted, useProfile } from './profileStore'
import { Celebrate, Report } from './Report'
import { HomeRuntime } from './runtime'
import { SessionScreen } from './SessionScreen'

type After = { result: HomeResult; step: 'celebrate' | 'feeling' | 'care' | 'report' }

/**
 * Development and automated tests only: `?source=sim` runs an ordinary routine with the labelled stand-in
 * figure, because a test machine has no camera. It does not exist in a production build, where a routine
 * always uses the camera; the session is flagged as simulated and is never kept as a record.
 */
const DEV_STAND_IN = import.meta.env.DEV && new URLSearchParams(window.location.search).get('source') === 'sim'

/** Starts a session and follows it to its result. The runtime is made inside a tap, which is what lets sound and speech start. */
function useRun() {
  const profile = useProfile()
  const [runtime, setRuntime] = useState<HomeRuntime | null>(null)
  const [after, setAfter] = useState<After | null>(null)
  const live = useRef<HomeRuntime | null>(null)

  const end = useCallback(() => {
    live.current?.stop()
    live.current = null
    setRuntime(null)
  }, [])
  useEffect(() => end, [end])

  const begin = useCallback(
    (plan: HomePlan, source: PoseSource, opts: { demo: boolean; simulated: boolean }) => {
      const rt = new HomeRuntime({ source, plan, profile, sessionsCompleted: sessionsCompleted(), demo: opts.demo, simulated: opts.simulated, aiCoach: true })
      rt.onResult = (result) => {
        keepResult(result)
        setAfter((prev) => (prev && prev.result.id === result.id ? { ...prev, result } : { result, step: result.endReason === 'completed' ? 'celebrate' : result.endReason === 'discomfort' ? 'care' : 'report' }))
      }
      if (source instanceof ReplayPoseSource) source.setActor(homeActor(() => rt.session.view))
      live.current = rt
      // Development only: lets a test on a real device read the frame rate, the model's timings and the session's
      // state without taking a screenshot of the camera picture. Not present in a production build.
      if (import.meta.env.DEV) (window as unknown as { __nvHome?: HomeRuntime }).__nvHome = rt
      setAfter(null)
      setRuntime(rt)
      void rt.start()
    },
    [profile],
  )
  return { runtime, after, setAfter, begin, end }
}

function Care({ onNext }: { onNext: () => void }) {
  return (
    <main className="hm-center">
      <div className="hm-card" style={{ border: '2px solid var(--line)' }}>
        <h2>先停下來，休息一下</h2>
        <p>請慢慢坐好，深呼吸，喝一點水。</p>
        <p>如果疼痛、頭暈、胸悶或喘不過氣<b>沒有好轉</b>，請聯絡家人或醫療人員；情況緊急請打 119。</p>
        <p className="hm-note">今天不用再做了。做到這裡的部分已經記下來。</p>
        <button type="button" className="hm-btn hm-btn--big hm-btn--wide" onClick={onNext}>我休息好了</button>
      </div>
    </main>
  )
}

function Feeling({ onAnswer }: { onAnswer: (f: 'easy' | 'ok' | 'tired') => void }) {
  return (
    <main className="hm-center">
      <div style={{ width: 'min(100%, 28em)', display: 'grid', gap: '0.8em' }}>
        <h1 className="hm-big">做完感覺怎麼樣？</h1>
        <button type="button" className="hm-btn hm-btn--quiet hm-btn--big hm-btn--wide" onClick={() => onAnswer('easy')}>很輕鬆</button>
        <button type="button" className="hm-btn hm-btn--quiet hm-btn--big hm-btn--wide" onClick={() => onAnswer('ok')}>剛剛好</button>
        <button type="button" className="hm-btn hm-btn--quiet hm-btn--big hm-btn--wide" onClick={() => onAnswer('tired')}>有點累</button>
        <p className="hm-note" style={{ textAlign: 'center' }}>只是記下來給您自己看，不會改變運動的內容。</p>
      </div>
    </main>
  )
}

// ------------------------------------------------------------------ an ordinary session

export function PlanFlow() {
  const { planId } = useParams()
  const navigate = useNavigate()
  const plan = getPlan(planId ?? '')
  const { runtime, after, setAfter, begin, end } = useRun()
  const [unwell, setUnwell] = useState(false)
  const summary = useSummary(runtime, after?.result ?? null)

  if (!plan) return <Navigate to="/home" replace />
  const home = () => {
    end()
    navigate('/home')
  }

  if (after) {
    const { result, step } = after
    if (step === 'celebrate') return <Celebrate result={result} autoMs={6000} onDone={() => setAfter({ result, step: 'feeling' })} />
    if (step === 'feeling')
      return (
        <Feeling
          onAnswer={(feeling) => {
            const next = { ...result, feeling }
            keepResult(next)
            setAfter({ result: next, step: 'report' })
          }}
        />
      )
    if (step === 'care') return <Care onNext={() => setAfter({ result, step: 'report' })} />
    return <Report result={result} summary={summary ?? result.summary} onHome={home} />
  }
  if (runtime)
    return (
      <SessionScreen
        runtime={runtime}
        onLeave={home}
        onWithoutCamera={() => {
          end()
          begin(plan, new NoPictureSource(), { demo: false, simulated: false })
        }}
      />
    )

  if (unwell) {
    return (
      <main className="hm-center">
        <div className="hm-card" style={{ border: '2px solid var(--line)' }}>
          <h2>今天先休息</h2>
          <p>身體不舒服的時候，休息比運動重要。</p>
          <p>如果頭暈、胸悶、喘，或疼痛<b>沒有好轉</b>，請聯絡家人或醫療人員；情況緊急請打 119。</p>
          <button type="button" className="hm-btn hm-btn--big hm-btn--wide" onClick={home}>回首頁</button>
        </div>
      </main>
    )
  }
  return (
    <main className="hm-page">
      <header className="hm-top">
        <button type="button" className="hm-back" onClick={home} aria-label="回首頁"><ArrowLeft aria-hidden /></button>
        <h1>{plan.name}</h1>
      </header>
      <p className="hm-lead">約 {plan.minutes} 分鐘，都是坐著做的動作。</p>
      <ul className="hm-list" style={{ marginTop: '0.8em' }}>
        {plan.items.map((item) => {
          const def = requireExercise(item.exerciseId)
          return (
            <li key={item.exerciseId}>
              <b>{def.name}</b>
              <span>{def.laterality === 'alternating' ? `每邊 ${item.reps} 下` : `${item.reps} 下`}{item.sets > 1 ? `，做 ${item.sets} 組` : ''}</span>
              <small>{def.lifeMeaning}</small>
            </li>
          )
        })}
      </ul>
      <h2 className="hm-h">開始之前</h2>
      <ol className="hm-steps" style={{ marginTop: '0.5em' }}>
        <li>坐在穩固、有靠背的椅子上</li>
        <li>把這台裝置放在看得到您上半身的地方</li>
        <li>兩邊留出伸手的空間</li>
      </ol>
      <h2 className="hm-h">現在有沒有頭暈、胸悶、喘，或哪裡特別痛？</h2>
      <div className="hm-row" style={{ marginTop: '0.6em' }}>
        <button type="button" className="hm-btn hm-btn--big" onClick={() => (DEV_STAND_IN ? begin(plan, new ReplayPoseSource(() => null), { demo: false, simulated: true }) : begin(plan, new CameraPoseSource({ model: 'lite' }), { demo: false, simulated: false }))}>
          <Play aria-hidden />沒有，開始
        </button>
        <button type="button" className="hm-btn hm-btn--quiet hm-btn--big" onClick={() => setUnwell(true)}>有，不太舒服</button>
      </div>
      <p className="hm-fine">鏡頭畫面只在這台裝置上即時分析，不會被存下來，也不會上傳。運動中隨時可以按「暫停」或「不舒服，先停」。</p>
    </main>
  )
}

/** The closing words as they stand now: the fixed ones at first, the model's if it writes ones that pass the check. */
function useSummary(runtime: HomeRuntime | null, result: HomeResult | null): HomeResult['summary'] | null {
  const live = useSyncExternalStore(runtime?.subscribe ?? noSubscribe, () => runtime?.snapshot.summary ?? null)
  return live ?? result?.summary ?? null
}
const noSubscribe = () => () => undefined

// ------------------------------------------------------------------ the one-minute demonstration

export function DemoFlow() {
  const navigate = useNavigate()
  const { runtime, after, setAfter, begin, end } = useRun()
  const [exercise, setExercise] = useState<ExerciseId>(DEMO_EXERCISES[0]!)
  const [kind, setKind] = useState<'camera' | 'sim'>('camera')
  const summary = useSummary(runtime, after?.result ?? null)
  // The camera is opened as soon as this page is, so that "start" is not followed by a wait.
  const warm = useRef<CameraPoseSource | null>(null)
  const [camera, setCamera] = useState<string>('idle')
  useEffect(() => {
    if (kind !== 'camera' || runtime || after) return
    const source = new CameraPoseSource({ model: 'lite' })
    warm.current = source
    const off = source.onStatus((s) => setCamera(s === 'starting' && source.detail === WAITING_FOR_CAMERA ? 'asking' : s))
    void source.start()
    return () => {
      off()
      // Still unused when the page goes or the choice changes: close it. Once a session has taken it, the session closes it.
      if (warm.current === source) {
        source.stop()
        warm.current = null
      }
    }
  }, [kind, runtime, after])

  const start = () => {
    if (kind === 'sim') return begin(demoPlan(exercise), new ReplayPoseSource(() => null), { demo: true, simulated: true })
    const source = warm.current ?? new CameraPoseSource({ model: 'lite' })
    warm.current = null
    begin(demoPlan(exercise), source, { demo: true, simulated: false })
  }
  const again = () => {
    end()
    setAfter(null)
  }
  const home = () => {
    end()
    navigate('/home')
  }

  if (after) {
    const { result, step } = after
    if (step === 'celebrate') return <Celebrate result={result} autoMs={3200} onDone={() => setAfter({ result, step: 'report' })} />
    if (step === 'care') return <Care onNext={() => setAfter({ result, step: 'report' })} />
    return <Report result={result} summary={summary ?? result.summary} onHome={home} onAgain={again} againLabel="再示範一次" />
  }
  if (runtime)
    return (
      <SessionScreen
        runtime={runtime}
        onLeave={again}
        onWithoutCamera={() => {
          end()
          begin(demoPlan(exercise), new NoPictureSource(), { demo: true, simulated: false })
        }}
      />
    )

  const cameraLine = camera === 'running' ? '鏡頭已經準備好' : camera === 'denied' ? '鏡頭沒有得到許可，可以改用模擬人形' : camera === 'noCamera' ? '找不到鏡頭，可以改用模擬人形' : camera === 'modelMissing' ? '這台裝置還沒有安裝辨識模型，可以改用模擬人形' : camera === 'error' ? '鏡頭出了問題，可以改用模擬人形' : camera === 'asking' ? '瀏覽器正在問要不要讓這個網頁使用鏡頭，請在畫面上方按「允許」' : '正在打開鏡頭'
  return (
    <main className="hm-page">
      <header className="hm-top">
        <button type="button" className="hm-back" onClick={home} aria-label="回首頁"><ArrowLeft aria-hidden /></button>
        <h1>一分鐘體驗</h1>
      </header>
      <p className="hm-lead">選一個動作，跟著做幾下，看看 AI 怎麼陪您運動。全程大約一分鐘。</p>

      <h2 className="hm-h" id="hm-demo-move">做哪一個動作</h2>
      <div className="hm-plans" role="radiogroup" aria-labelledby="hm-demo-move">
        {DEMO_EXERCISES.map((id) => {
          const def = requireExercise(id)
          return (
              <button key={id} type="button" role="radio" aria-checked={exercise === id} className="hm-plan" onClick={() => setExercise(id)}>
                <span className="hm-plan-pic" aria-hidden><UserRound /></span>
                <span>
                  <span className="hm-plan-name">{def.name}</span>
                  <span className="hm-plan-what">{def.lifeMeaning}</span>
                </span>
              </button>
          )
        })}
      </div>

      <h2 className="hm-h" id="hm-demo-source">畫面來源</h2>
      <div className="hm-choice" role="radiogroup" aria-labelledby="hm-demo-source" style={{ marginTop: '0.6em' }}>
        <button type="button" role="radio" aria-checked={kind === 'camera'} onClick={() => setKind('camera')}>
          <Camera aria-hidden style={{ width: '1.2em', height: '1.2em', verticalAlign: '-0.2em', marginRight: '0.3em' }} />鏡頭（真實辨識）
        </button>
        <button type="button" role="radio" aria-checked={kind === 'sim'} onClick={() => setKind('sim')}>模擬人形（沒有鏡頭時）</button>
      </div>
      <p className="hm-note" style={{ marginTop: '0.5em' }} aria-live="polite">
        {kind === 'camera' ? `${cameraLine}。請坐或站在離鏡頭大約一個手臂加一步的地方，讓肩膀和兩隻手都在畫面裡。` : '模擬人形是預先設定好的動作，用來在沒有鏡頭的場地展示流程。畫面會一直標示，結果不會存進紀錄，AI 教練也不會看它。'}
      </p>

      <button type="button" className="hm-btn hm-btn--big hm-btn--wide" style={{ marginTop: '1em' }} onClick={start}>
        <Play aria-hidden />開始
      </button>
      <p className="hm-fine">鏡頭畫面只在這台裝置上即時分析，不會被存下來，也不會上傳。體驗的結果不會存進紀錄。</p>
    </main>
  )
}
