import { Check, CircleDashed, Hand, Leaf, Pause, Play, TriangleAlert } from 'lucide-react'
import { useEffect, useRef, useSyncExternalStore } from 'react'
import { requireExercise, type MetricId } from '@/core/exercises'
import { cuePhrase, type FrameTone } from '@/core/feedback'
import { LM, type PoseFrame } from '@/core/pose/types'
import { renderPhrase } from '@/core/speech/phrases'
import { DemoFigure } from '@/station/components/DemoFigure'
import type { CheckState, HomeExerciseView, HomeView, RepMark } from './engine/types'
import type { HomeRuntime, HomeSnapshot } from './runtime'

const FIGURE_PERIOD_MS = 6500

/**
 * The screen a person looks at while exercising.
 *
 * The camera picture is the main thing, as in a mirror. One instruction at a
 * time sits on the picture itself, because that is where the eyes are; the
 * count, the coach's remark and the two ways out sit beside or under it.
 * Colour is never the only signal: every state is also said in words.
 */
export function SessionScreen({ runtime, onLeave, onWithoutCamera }: { runtime: HomeRuntime; onLeave: () => void; onWithoutCamera?: () => void }) {
  const snap = useSyncExternalStore(runtime.subscribe, () => runtime.snapshot)
  const { view } = snap
  const ex = view.exercise
  const mirror = runtime.opts.profile.mirror

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (runtime.session.view.paused) runtime.session.resume()
      else runtime.session.pause()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [runtime])

  const problem = sourceProblem(snap)
  const live = ex && view.stage === 'training' ? liveLine(ex, view.followAlong) : null
  const stageMsg = view.unclear ? { text: view.unclear.hint ?? '我看不太清楚，請坐正', tone: 'adjust' as const } : view.stage === 'setup' ? { text: view.setup?.hint ?? (view.setup?.framing === 'ok' ? '很好，請保持一下' : '請坐到鏡頭前'), tone: view.setup?.hint ? ('adjust' as const) : ('plain' as const) } : live
  const tone: FrameTone = view.stage === 'training' && !view.unclear ? (ex?.guide?.fix || ex?.tone === 'adjust' ? 'adjust' : ex?.guide?.reached || ex?.tone === 'good' ? 'good' : 'neutral') : 'neutral'
  const minutes = Math.max(1, Math.round(view.progress.remainingMs / 60_000))

  return (
    <div className="hm-session">
      <header className="hm-bar">
        <div className="hm-bar-what">
          <p className="hm-bar-name">{ex?.name ?? view.planName}</p>
          <p className="hm-bar-where">
            {view.exerciseCount > 1 ? `第 ${view.exerciseIndex + 1} 個動作，共 ${view.exerciseCount} 個` : view.planName}
            {!view.demo && view.progress.done < view.progress.total ? `｜大約還有 ${minutes} 分鐘` : ''}
          </p>
          <div className="hm-track" role="progressbar" aria-label="今天的進度" aria-valuemin={0} aria-valuemax={view.progress.total} aria-valuenow={view.progress.done}>
            <b style={{ transform: `scaleX(${view.progress.total ? view.progress.done / view.progress.total : 0})` }} />
          </div>
        </div>
        {view.simulated ? <span className="hm-flag">模擬人形，不是即時辨識</span> : null}
        {view.demo ? <span className="hm-flag" aria-label={`示範已經 ${Math.floor(view.elapsedMs / 1000)} 秒`}>{clock(view.elapsedMs)}</span> : null}
      </header>

      <div className="hm-body" data-stage={view.stage}>
        {view.noPicture ? <FigureStage view={view} message={stageMsg} /> : <Stage runtime={runtime} view={view} mirror={mirror} tone={tone} message={stageMsg} />}
        <div className="hm-side" tabIndex={0} role="region" aria-label="這個動作與教練的提醒">
          <StagePanel view={view} runtime={runtime} />
          <CoachPanel snap={snap} />
          <KeyPoints view={view} />
        </div>
      </div>

      <footer className="hm-foot">
        <p className="hm-caption" aria-live="polite">{snap.caption}</p>
        <div className="hm-row">
          <button type="button" className="hm-btn hm-btn--quiet" onClick={() => runtime.session.pause()}>
            <Pause aria-hidden />暫停
          </button>
          <button type="button" className="hm-btn hm-btn--stop" onClick={() => runtime.session.stop('discomfort')}>
            <Hand aria-hidden />不舒服，先停
          </button>
        </div>
      </footer>

      {problem ? (
        <div className="hm-veil" role="alertdialog" aria-labelledby="hm-problem">
          <div className="hm-card">
            <h2 id="hm-problem">{problem.title}</h2>
            <p>{problem.detail}</p>
            {problem.steps ? <ol className="hm-steps">{problem.steps.map((s) => <li key={s}>{s}</li>)}</ol> : null}
            {problem.withoutCamera && onWithoutCamera ? (
              <>
                <p className="hm-note">沒有鏡頭也可以做：畫面會示範動作、幫您數拍子，但看不到您，所以不會判斷動作做得怎麼樣。</p>
                <button type="button" className="hm-btn hm-btn--big hm-btn--wide" onClick={onWithoutCamera}>
                  <Play aria-hidden />不用鏡頭，跟著做
                </button>
              </>
            ) : null}
            <div className="hm-row">
              {problem.retry ? <button type="button" className="hm-btn hm-btn--quiet" onClick={() => void runtime.opts.source.start()}>再試一次</button> : null}
              <button type="button" className="hm-btn hm-btn--quiet" onClick={onLeave}>回上一頁</button>
            </div>
          </div>
        </div>
      ) : view.paused ? (
        <div className="hm-veil" role="alertdialog" aria-labelledby="hm-paused">
          <div className="hm-card">
            <h2 id="hm-paused">{view.paused.reason === 'absent' ? '我沒看到您' : view.paused.reason === 'hidden' ? '畫面被蓋住了' : view.paused.reason === 'idle' ? '要不要休息一下？' : '已經暫停'}</h2>
            <p>{view.paused.reason === 'absent' ? '回到鏡頭前坐好，就會自動繼續。不用按任何東西。' : view.paused.reason === 'hidden' ? '回到這一頁就會繼續。' : view.paused.reason === 'idle' ? '有一陣子沒有動作了。想繼續、換下一個動作，或今天先到這裡，都可以。' : '想繼續的時候，按下面的「繼續」。'}</p>
            {view.paused.reason === 'user' || view.paused.reason === 'idle' ? (
              <button type="button" className="hm-btn hm-btn--big hm-btn--wide" onClick={() => runtime.session.resume()}>
                <Play aria-hidden />繼續
              </button>
            ) : null}
            <div className="hm-row">
              {view.paused.reason === 'idle' && view.exerciseIndex + 1 < view.exerciseCount ? <button type="button" className="hm-btn hm-btn--quiet" onClick={() => runtime.session.skipExercise()}>換下一個動作</button> : null}
              <button type="button" className="hm-btn hm-btn--quiet" onClick={() => runtime.session.stop('early')}>今天先到這裡</button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}

// ------------------------------------------------------------------ the picture

function Stage({ runtime, view, mirror, tone, message }: { runtime: HomeRuntime; view: HomeView; mirror: boolean; tone: FrameTone; message: { text: string; tone: 'plain' | 'good' | 'adjust' } | null }) {
  const host = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const source = runtime.opts.source
  const status = useSyncExternalStore(runtime.subscribe, () => runtime.snapshot.source.status)
  // What the drawing loop needs, kept where it can read the latest without restarting.
  const drawWith = useRef({ tone, metric: null as MetricId | null })
  useEffect(() => {
    drawWith.current = { tone, metric: view.exercise ? requireExercise(view.exercise.id).metric : null }
  })

  useEffect(() => {
    const video = source.video
    const box = host.current
    if (!video || !box) return
    showPicture(box, video, mirror)
    // Hand the picture back when this screen goes, so that it keeps playing and the pose model keeps getting frames.
    return () => source.park?.(video)
  }, [source, status, mirror])

  useEffect(() => {
    let raf = 0
    const draw = () => {
      const c = canvas.current
      const box = host.current
      if (c && box) {
        const w = box.clientWidth
        const h = box.clientHeight
        const dpr = Math.min(2, window.devicePixelRatio || 1)
        if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
          c.width = Math.round(w * dpr)
          c.height = Math.round(h * dpr)
        }
        const g = c.getContext('2d')
        if (g) {
          g.setTransform(dpr, 0, 0, dpr, 0, 0)
          g.clearRect(0, 0, w, h)
          const frame = runtime.latest
          if (frame && frame.landmarks.length > 0) drawFigure(g, frame, w, h, mirror, drawWith.current.tone, drawWith.current.metric, source.kind === 'replay')
        }
      }
      raf = requestAnimationFrame(draw)
    }
    raf = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(raf)
  }, [runtime, mirror, source])

  const guide = view.stage === 'training' ? view.exercise?.guide : null
  // In a mirror the person's left hand is on the left of the screen.
  const at = (side: 'left' | 'right') => (mirror ? side : side === 'left' ? 'right' : 'left')
  return (
    <div ref={host} className="hm-stage" data-tone={tone} data-sim={source.kind === 'replay'}>
      <canvas ref={canvas} aria-hidden />
      {view.followAlong ? <span className="hm-stage-tag">跟著做，不判斷動作</span> : view.framing === 'upper' && view.stage !== 'setup' ? <span className="hm-stage-tag">看上半身</span> : null}
      {guide
        ? (['left', 'right'] as const).map((side) =>
            guide.sides[side] === undefined ? null : (
              <div key={side} className="hm-gauge" data-at={at(side)} data-reached={guide.sides[side]! >= 1} aria-hidden>
                <b style={{ transform: `scaleY(${Math.min(1, (guide.sides[side] ?? 0) / 1.25)})` }} />
                <i />
              </div>
            ),
          )
        : null}
      {message ? (
        <p className="hm-stage-msg" data-tone={message.tone} aria-live="polite">
          {message.text}
        </p>
      ) : null}
    </div>
  )
}

/**
 * The stage when there is no camera: the demonstration figure, moving in time with the count that is being led.
 * It says plainly that nobody is being watched, so nothing here can be taken for recognition.
 */
function FigureStage({ view, message }: { view: HomeView; message: { text: string; tone: 'plain' | 'good' | 'adjust' } | null }) {
  const ex = view.exercise
  const moving = view.stage === 'training' && !view.paused
  return (
    <div className="hm-stage hm-stage--figure">
      <span className="hm-stage-tag">示範動畫｜沒有用鏡頭，不判斷動作</span>
      {ex ? (
        <div className="hm-stage-figure">
          <DemoFigure motion={ex.id} periodMs={view.stage === 'training' && ex.ledPeriodMs ? ex.ledPeriodMs : FIGURE_PERIOD_MS} restartKey={`${ex.id}-${view.stage === 'training' ? view.starts : 'show'}`} paused={view.stage === 'training' ? !moving : Boolean(view.paused)} />
        </div>
      ) : null}
      {message ? (
        <p className="hm-stage-msg" data-tone={message.tone} aria-live="polite">
          {message.text}
        </p>
      ) : null}
    </div>
  )
}

/** Puts the camera's own video element into the stage, as a mirror or not. */
function showPicture(box: HTMLElement, video: HTMLVideoElement, mirror: boolean): void {
  video.className = 'hm-video'
  video.style.transform = mirror ? 'scaleX(-1)' : ''
  box.prepend(video)
  void video.play().catch(() => undefined)
}

const BONES: readonly [number, number, 'arm' | 'trunk' | 'leg'][] = [
  [LM.leftShoulder, LM.leftElbow, 'arm'], [LM.leftElbow, LM.leftWrist, 'arm'], [LM.rightShoulder, LM.rightElbow, 'arm'], [LM.rightElbow, LM.rightWrist, 'arm'],
  [LM.leftShoulder, LM.rightShoulder, 'trunk'], [LM.leftShoulder, LM.leftHip, 'trunk'], [LM.rightShoulder, LM.rightHip, 'trunk'], [LM.leftHip, LM.rightHip, 'trunk'],
  [LM.leftHip, LM.leftKnee, 'leg'], [LM.rightHip, LM.rightKnee, 'leg'], [LM.leftKnee, LM.leftAnkle, 'leg'], [LM.rightKnee, LM.rightAnkle, 'leg'],
]
const PART: Partial<Record<MetricId, 'arm' | 'trunk' | 'leg'>> = { armElevation: 'arm', reachHeight: 'arm', crossReach: 'arm', elbowFlexion: 'arm', forwardReach: 'arm', trunkSideBend: 'trunk', trunkRotation: 'trunk', kneeLift: 'leg', kneeExtension: 'leg' }
const SEEN = 0.5

/** The skeleton over the picture: the whole figure thin, the part that is working thick and in the colour of how it is going. */
function drawFigure(g: CanvasRenderingContext2D, frame: PoseFrame, w: number, h: number, mirror: boolean, tone: FrameTone, metric: MetricId | null, standIn: boolean): void {
  // The picture fills the box and is cropped to it (object-fit: cover); points follow the same mapping.
  const s = Math.max(w / frame.aspect, h)
  const ox = (w - frame.aspect * s) / 2
  const oy = (h - s) / 2
  const at = (i: number): { x: number; y: number } | null => {
    const lm = frame.landmarks[i]
    if (!lm || lm.visibility < SEEN) return null
    const x = ox + lm.x * frame.aspect * s
    return { x: mirror ? w - x : x, y: oy + lm.y * s }
  }
  const working = metric ? PART[metric] : null
  const colour = tone === 'good' ? '#3fca7f' : tone === 'adjust' ? '#f39a3c' : '#ffffff'
  const unit = Math.max(3, Math.min(w, h) / 110)
  g.lineCap = 'round'
  g.lineJoin = 'round'
  for (const [a, b, part] of BONES) {
    const p = at(a)
    const q = at(b)
    if (!p || !q) continue
    const on = part === working
    g.strokeStyle = on ? colour : standIn ? 'rgba(255,255,255,0.75)' : 'rgba(255,255,255,0.55)'
    g.lineWidth = on ? unit * 2.4 : unit
    g.beginPath()
    g.moveTo(p.x, p.y)
    g.lineTo(q.x, q.y)
    g.stroke()
  }
  for (const i of [LM.leftShoulder, LM.rightShoulder, LM.leftElbow, LM.rightElbow, LM.leftWrist, LM.rightWrist, LM.leftHip, LM.rightHip, LM.leftKnee, LM.rightKnee]) {
    const p = at(i)
    if (!p) continue
    g.fillStyle = '#ffffff'
    g.beginPath()
    g.arc(p.x, p.y, unit * 1.3, 0, Math.PI * 2)
    g.fill()
  }
  if (standIn) {
    const nose = at(LM.nose)
    const ls = at(LM.leftShoulder)
    const rs = at(LM.rightShoulder)
    if (nose && ls && rs) {
      g.strokeStyle = 'rgba(255,255,255,0.75)'
      g.lineWidth = unit
      g.beginPath()
      g.arc(nose.x, nose.y, Math.hypot(ls.x - rs.x, ls.y - rs.y) * 0.3, 0, Math.PI * 2)
      g.stroke()
    }
  }
}

// ------------------------------------------------------------------ beside the picture

function StagePanel({ view, runtime }: { view: HomeView; runtime: HomeRuntime }) {
  const ex = view.exercise
  if (view.stage === 'setup' && view.setup) {
    const s = view.setup
    return (
      <section className="hm-panel" aria-labelledby="hm-setup">
        <h2 id="hm-setup" className="hm-live">先讓我看到您</h2>
        <ul className="hm-checks" style={{ marginTop: '0.6em' }}>
          <CheckRow state={s.person} ok="看到您了" wait="請坐到鏡頭前" />
          <CheckRow state={s.framing} ok={view.framing === 'upper' && !s.needsFull ? '上半身看得清楚' : '位置剛好'} wait={s.needsFull ? '要看到肩膀到腰' : '要看到肩膀和兩隻手'} />
          <CheckRow state={s.light} ok="光線夠亮" wait="有點暗，開燈會更清楚" />
        </ul>
        <div className="hm-track" style={{ marginTop: '0.8em' }} aria-hidden>
          <b style={{ transform: `scaleX(${s.hold})` }} />
        </div>
        {s.stuck ? (
          <div style={{ marginTop: '0.9em', display: 'grid', gap: '0.5em' }}>
            <p className="hm-note">一直看不清楚也沒關係。可以先跟著示範做，這一次不判斷動作，也不計算做得好不好。</p>
            <button type="button" className="hm-btn hm-btn--quiet hm-btn--wide" onClick={() => runtime.session.followAlongNow()}>先跟著做</button>
          </div>
        ) : null}
      </section>
    )
  }
  if (!ex) return null
  if (view.stage === 'intro') {
    return (
      <section className="hm-panel" aria-labelledby="hm-intro">
        <h2 id="hm-intro" className="hm-live">先看示範</h2>
        {/* With no camera the figure is already on the big stage; it is not shown twice. */}
        {view.noPicture ? null : (
          <div className="hm-figure" style={{ margin: '0.3em 0' }}>
            <DemoFigure motion={ex.id} periodMs={FIGURE_PERIOD_MS} restartKey={ex.id} />
          </div>
        )}
        <ol className="hm-steps">
          {ex.steps.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ol>
      </section>
    )
  }
  if (view.stage === 'ready' && view.ready) {
    return (
      <section className="hm-panel" aria-live="polite">
        <p className="hm-big">預備</p>
        <div className="hm-lights" style={{ marginTop: '0.5em' }} aria-hidden>
          {[1, 2, 3].map((n) => (
            <i key={n} data-on={view.ready!.lights >= n} />
          ))}
        </div>
        <p className="hm-note" style={{ marginTop: '0.6em', textAlign: 'center' }}>{ex.start}</p>
      </section>
    )
  }
  if (view.stage === 'rest' && view.rest) {
    const r = view.rest
    return (
      <section className="hm-panel" aria-labelledby="hm-rest">
        <h2 id="hm-rest" className="hm-live">{r.betweenExercises ? '休息一下，換下一個動作' : '休息一下'}</h2>
        <p className="hm-timer" style={{ margin: '0.3em 0' }} aria-label={`還有 ${Math.ceil(r.remainingMs / 1000)} 秒`}>{Math.ceil(r.remainingMs / 1000)}</p>
        <p className="hm-note" style={{ textAlign: 'center' }}>{r.next ? `等等做：${r.next}` : `等等做第 ${ex.set} 組，共 ${ex.sets} 組`}</p>
        <button type="button" className="hm-btn hm-btn--quiet hm-btn--wide" style={{ marginTop: '0.7em' }} disabled={!r.canSkip} onClick={() => runtime.session.skipRest()}>我準備好了</button>
      </section>
    )
  }
  if (view.stage === 'training') {
    const r = 46
    const c = 2 * Math.PI * r
    return (
      <section className="hm-panel">
        <div className="hm-count">
          <div className="hm-ring" data-tone={ex.tone === 'adjust' || ex.guide?.fix ? 'adjust' : 'plain'}>
            <svg viewBox="0 0 110 110" aria-hidden>
              <circle className="hm-ring-bg" cx="55" cy="55" r={r} />
              <circle className="hm-ring-fg" cx="55" cy="55" r={r} strokeDasharray={c} strokeDashoffset={c * (1 - Math.min(1, ex.goal ? ex.count / ex.goal : 0))} />
            </svg>
            <strong aria-live="polite" aria-atomic>{ex.count}</strong>
          </div>
          <div>
            <p className="hm-count-of"><span>做了 <b>{ex.count}</b> 下，</span><span>共 <b>{ex.goal}</b> 下</span></p>
            {ex.sets > 1 ? <p className="hm-count-of"><span>第 {ex.set} 組，</span><span>共 {ex.sets} 組</span></p> : null}
          </div>
        </div>
        <RepMarks marks={view.followAlong ? Array.from({ length: ex.count }, () => 'led' as const) : ex.marks} goal={ex.goal} />
        {ex.showDemo ? (
          <div className="hm-figure" style={{ marginTop: '0.5em' }}>
            <DemoFigure motion={ex.id} periodMs={FIGURE_PERIOD_MS} restartKey={`${ex.id}-again`} />
          </div>
        ) : null}
      </section>
    )
  }
  return null
}

/** The same three steps the demonstration showed, kept in view under the coach where the screen has room to spare (see .hm-keys). */
function KeyPoints({ view }: { view: HomeView }) {
  const ex = view.exercise
  if (view.stage !== 'training' || !ex || ex.showDemo) return null
  return (
    <section className="hm-panel hm-keys" aria-labelledby="hm-keys">
      <h3 id="hm-keys">這個動作的要領</h3>
      <ol className="hm-steps">
        {ex.steps.map((line) => <li key={line}>{line}</li>)}
      </ol>
    </section>
  )
}

/**
 * One mark for each repetition of this set: filled when it reached the target, half when it was counted but came
 * up short, plain when it was only led. What the marks mean is also said in words, for anyone who cannot tell
 * them apart by sight.
 */
function RepMarks({ marks, goal }: { marks: readonly RepMark[]; goal: number }) {
  if (goal <= 0 || goal > 12) return null
  const reached = marks.filter((m) => m === 'reached').length
  const short = marks.filter((m) => m === 'short').length
  const led = marks.filter((m) => m === 'led').length
  const words = marks.length === 0 ? '還沒開始' : led === marks.length ? `跟著做了 ${led} 下` : short === 0 ? `${reached} 下都到位` : `${reached} 下到位，${short} 下還差一點`
  return (
    <div className="hm-marks">
      <div className="hm-marks-row" aria-hidden>
        {Array.from({ length: goal }, (_, i) => <i key={i} data-mark={marks[i] ?? 'todo'} />)}
      </div>
      <p className="hm-marks-words">{words}</p>
    </div>
  )
}

function CheckRow({ state, ok, wait }: { state: CheckState; ok: string; wait: string }) {
  return (
    <li data-state={state}>
      {state === 'ok' ? <Check aria-hidden /> : state === 'fail' ? <TriangleAlert aria-hidden /> : <CircleDashed aria-hidden />}
      <span>{state === 'ok' ? ok : wait}</span>
    </li>
  )
}

function CoachPanel({ snap }: { snap: HomeSnapshot }) {
  const { coach } = snap
  const line = snap.view.coach
  if (line) {
    return (
      <aside className="hm-coach" aria-live="polite">
        <span className="hm-coach-face"><Leaf aria-hidden /></span>
        <div>
          <p className="hm-coach-who">小葉教練｜{line.source === 'vlm' ? 'AI 看了畫面後的提醒' : '固定提醒'}</p>
          <p className="hm-coach-says">{line.text}</p>
        </div>
      </aside>
    )
  }
  const quiet =
    coach.state === 'ready'
      ? coach.thinking
        ? '小葉教練正在看您的動作'
        : '小葉教練在旁邊看著，需要的時候會提醒您'
      : coach.state === 'checking'
        ? '正在叫小葉教練'
        : snap.view.noPicture
          ? '這一次沒有用鏡頭，我看不到您。我會帶著您做、幫您數，但不會說您做得對不對。'
          : coach.state === 'off'
          ? `AI 教練沒有開：${coach.reason ?? ''}。動作由骨架規則判斷，提醒是固定句子。`
          : `AI 教練這次沒有上場${coach.reason ? `：${coach.reason}` : ''}。動作由骨架規則判斷，提醒是固定句子。`
  return (
    <aside className="hm-coach" data-quiet data-thinking={coach.thinking}>
      <span className="hm-coach-face"><Leaf aria-hidden /></span>
      <div>
        <p className="hm-coach-who">小葉教練</p>
        <p className="hm-coach-says">{quiet}</p>
      </div>
    </aside>
  )
}

// ------------------------------------------------------------------ words

/** The one instruction of the moment, from what the rules see right now. */
function liveLine(ex: HomeExerciseView, followAlong: boolean): { text: string; tone: 'plain' | 'good' | 'adjust' } {
  if (followAlong) return { text: ex.ledPeriodMs ? '跟著示範，慢慢做' : '跟著節奏，慢慢做', tone: 'plain' }
  const g = ex.guide
  if (g?.fix === 'safeMax') return { text: '到這裡就好，慢慢放下', tone: 'adjust' }
  if (g?.fix) {
    const key = cuePhrase(g.fix, requireExercise(ex.id).metric)
    if (key) return { text: renderPhrase(key, { length: 'short', addressAs: '' }).replace(/。$/, ''), tone: 'adjust' }
  }
  if (!g) return { text: ex.cueText && ex.tone === 'adjust' ? ex.cueText.replace(/。$/, '') : ex.steps[0].replace(/。$/, ''), tone: ex.tone === 'adjust' ? 'adjust' : 'plain' }
  switch (g.step) {
    case 'start':
      return ex.cueText && ex.tone === 'adjust' ? { text: `這一下：${ex.cueText.replace(/。$/, '')}`, tone: 'adjust' } : { text: ex.steps[0].replace(/。$/, ''), tone: 'plain' }
    case 'more':
      return { text: g.lagging ? `${g.lagging === 'left' ? '左' : '右'}邊再多一點` : '再多一點，快到了', tone: 'plain' }
    case 'hold':
      return { text: `到了，${ex.steps[1].replace(/。$/, '')}`, tone: 'good' }
    case 'back':
      return { text: ex.steps[2].replace(/。$/, ''), tone: 'good' }
  }
}

function clock(ms: number): string {
  const s = Math.floor(ms / 1000)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

interface Problem { title: string; detail: string; steps?: string[]; retry: boolean; /** Offer the guided session that needs no camera. */ withoutCamera?: boolean }

/** A camera or model that is not working, in words a person can act on. Null while everything is fine. */
function sourceProblem(snap: HomeSnapshot): Problem | null {
  const { status, detail, kind } = snap.source
  if (kind !== 'camera' || status === 'running' || status === 'idle') return null
  switch (status) {
    case 'starting':
      return detail ? { title: '鏡頭還沒有打開', detail: '瀏覽器可能正在問您要不要讓這個網頁使用鏡頭。', steps: ['看看畫面上方有沒有跳出詢問', '按「允許」'], retry: false } : null
    case 'denied':
      return { title: '鏡頭沒有打開', detail: '這個網頁沒有得到使用鏡頭的許可。鏡頭畫面只在這台裝置上即時分析，不會被存下來，也不會上傳。', steps: ['按網址列左邊的圖示', '把「攝影機」改成「允許」', '回到這裡按「再試一次」'], retry: true, withoutCamera: true }
    case 'noCamera':
      return { title: '找不到鏡頭', detail: '這台裝置沒有鏡頭，或鏡頭正被別的程式使用。', steps: ['關掉其他正在用鏡頭的程式（例如視訊會議）', '外接鏡頭請確認已經插好', '按「再試一次」'], retry: true, withoutCamera: true }
    case 'modelMissing':
      return { title: '現在沒辦法用鏡頭看動作', detail: '這台裝置還沒有裝好辨識動作的程式。（給安裝的人：在專案資料夾執行 bash scripts/fetch-models.sh，再重新整理這一頁。）', retry: false, withoutCamera: true }
    default:
      return { title: '鏡頭出了一點問題', detail: detail ?? '請再試一次。如果還是不行，重新整理這一頁。', retry: true, withoutCamera: true }
  }
}
