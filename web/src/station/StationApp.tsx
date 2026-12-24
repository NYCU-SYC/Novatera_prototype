import { ArrowUp, Check, CircleAlert, Minus } from 'lucide-react'
import type { ReactNode } from 'react'
import { useStore } from 'zustand'
import { requireExercise } from '@/core/exercises'
import { DEFAULT_PARAMS } from '@/core/params'
import { SIDES, type Side } from '@/core/pose/types'
import type { CheckState, StationView } from '@/core/session/director'
import { WAITING_FOR_CAMERA } from '@/perception/cameraSource'
import type { SourceStatus } from '@/perception/source'
import { DemoFigure } from './components/DemoFigure'
import { cueLabel, workingPart } from './components/labels'
import { Breath, Caption, Gauge, Lights, LiveLine, SelfPanel, Stage, Stamps } from './components/parts'
import type { StationRuntime, StationState } from './runtime/StationRuntime'
import './station.css'

const PERIOD = DEFAULT_PARAMS['tempo.upMs'] + DEFAULT_PARAMS['tempo.holdMs'] + DEFAULT_PARAMS['tempo.downMs'] + 1500

interface PageProps {
  view: StationView
  state: StationState
  runtime: StationRuntime
}

/** The elder's station: one screen per stage of the session, chosen by the director's view. */
export function StationApp({ runtime }: { runtime: StationRuntime }) {
  const state = useStore(runtime.store)
  const { view } = state
  const flags: string[] = []
  if (state.source.kind === 'replay') flags.push('重播模式：右邊的骨架是測試用的假人，不是即時辨識')
  if (state.voice === 'captionsOnly' && view.stage !== 'standby') flags.push('這台裝置沒有國語語音，目前只有字幕')
  else if (view.stage !== 'standby') flags.push('合成語音，尚未替換為真人錄音')
  if (runtime.aiCoach && (view.stage === 'training' || view.stage === 'demo')) flags.push('AI 教練：本機視覺模型看畫面提醒姿勢，尚未驗證')

  const props: PageProps = { view, state, runtime }
  const onExit = (kind: 'stop' | 'rest' | 'pain' | 'help') => runtime.press(kind)

  if (state.source.status === 'starting' && state.source.detail === WAITING_FOR_CAMERA) {
    return (
      <Stage view={view} onExit={onExit} flags={flags}>
        <SystemProblem status="starting" detail={null} />
      </Stage>
    )
  }
  if (state.source.status !== 'running' && state.source.status !== 'starting' && state.source.status !== 'idle') {
    return (
      <Stage view={view} onExit={onExit} flags={flags}>
        <SystemProblem status={state.source.status} detail={state.source.detail} />
      </Stage>
    )
  }
  if (view.overlay) {
    return (
      <Stage view={view} onExit={onExit} stop={view.overlay.kind !== 'absent'} flags={flags}>
        <StopScreen {...props} />
      </Stage>
    )
  }

  const ex = view.exercise
  const title = ex ? ex.name : view.follow ? (view.follow.kind === 'warmup' ? '暖身' : '緩和') : undefined
  const progress = ex ? `第 ${ex.index} 個動作，共 ${ex.total} 個` : undefined

  return (
    <Stage view={view} onExit={onExit} title={title} progress={progress} flags={flags}>
      {page(props)}
    </Stage>
  )
}

function page(p: PageProps): ReactNode {
  switch (p.view.stage) {
    case 'standby':
      return <Standby {...p} />
    case 'checkin':
      return <Checkin {...p} />
    case 'onboarding':
      return <Onboarding {...p} />
    case 'precheck':
    case 'postcheck':
      return <Question {...p} />
    case 'plan':
      return <Plan {...p} />
    case 'positioning':
      return <Positioning {...p} />
    case 'warmup':
    case 'cooldown':
      return <Follow {...p} />
    case 'turnChair':
      return <Notice title="請等一下" detail="工作人員會過來幫忙轉椅子" caption={p.state.speech.caption} />
    case 'demo':
      return p.view.exercise?.phase === 'watch' ? <Demo {...p} /> : <Training {...p} />
    case 'training':
      return <Training {...p} />
    case 'rest':
      return <Rest {...p} />
    case 'summary':
    case 'trend':
      return <Summary {...p} />
    case 'blocked':
      return <Notice title={p.view.blocked?.title ?? '請等一下'} detail={p.view.blocked?.detail ?? ''} caption={p.state.speech.caption} />
  }
}

function Notice({ title, detail, caption }: { title: string; detail: string; caption: string | null }) {
  return (
    <div className="st-center">
      <div className="st-stack">
        <h1 className="st-name">{title}</h1>
        <p className="st-command st-muted">{detail}</p>
        <Caption text={caption} inline />
      </div>
    </div>
  )
}

/** 長-03. Between two elders the screen names nobody. */
function Standby({ view, runtime }: PageProps) {
  if (view.mode === 'institution') {
    return (
      <div className="st-center">
        <div className="st-stack">
          <h1 className="st-name">{view.orgName}</h1>
          <p className="st-command st-muted">請等工作人員</p>
        </div>
      </div>
    )
  }
  return (
    <div className="st-split">
      <div className="st-stack" style={{ justifyItems: 'start', textAlign: 'left' }}>
        <h1 className="st-name">{view.greeting}</h1>
        <p className="st-command">舉手，我們就開始</p>
        <Stamps days={view.weekStamps} />
      </div>
      <div className="st-center">
        <SelfPanel runtime={runtime} tone="plain" mirror hand={view.handRaise.progress} size={84} />
      </div>
    </div>
  )
}

/**
 * Says so on the person's own picture when the camera has not found them, so
 * that a raised hand that "does nothing" has a visible reason.
 */
function seen(view: StationView): { tone: 'plain' | 'unclear'; label: string | null } {
  if (!view.personVisible) return { tone: 'unclear', label: '還沒看到您' }
  const b = view.handRaise.expected ? view.handRaise.blocked : null
  if (!b) return { tone: 'plain', label: null }
  if (b.reason === 'nobody') return { tone: 'unclear', label: '還沒看到您' }
  if (b.reason === 'severalPeople') return { tone: 'unclear', label: '旁邊有人，請等一下' }
  return { tone: 'unclear', label: '還沒看清楚，請坐正' }
}

/** 長-01. One thing only: is this you? */
function Checkin({ view, state, runtime }: PageProps) {
  const c = view.client
  if (!c) return null
  const face = { width: 'calc(var(--u) * 22)', height: 'calc(var(--u) * 22)', fontSize: 'calc(var(--u) * 10.5)' }
  return (
    <div className="st-split" style={{ gridTemplateColumns: '1.4fr 1fr', gap: 'calc(var(--u) * 5)' }}>
      <div className="st-stack" style={{ justifyItems: 'start', textAlign: 'left', gap: 'calc(var(--u) * 2)', alignContent: 'center' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 'calc(var(--u) * 3.5)' }}>
          {c.photoUrl ? <img className="st-photo" style={face} src={c.photoUrl} alt="" /> : <div className="st-photo" style={face} aria-hidden>{c.addressAs.slice(0, 1)}</div>}
          <div>
            <p className="st-command st-muted">{view.greeting}</p>
            <h1 className="st-name">{c.addressAs}</h1>
          </div>
        </div>
        <p className="st-command">{view.personVisible ? '是您的話，請舉手' : '請坐到椅子上'}</p>
        <p className="st-aux st-muted">不是您？不用舉手</p>
        <Caption text={state.speech.caption} inline />
      </div>
      {/* The person sees their own raised hand and the ring together: without the picture there is no telling whether the camera can see them. */}
      <div className="st-stack" style={{ justifyItems: 'stretch', gap: 'calc(var(--u) * 2)' }}>
        <SelfPanel runtime={runtime} {...seen(view)} mirror={c.mirror} hand={view.handRaise.progress} size="wide" />
        <p className="st-aux st-muted" style={{ textAlign: 'center' }}>舉手 2 秒，圓圈會轉滿</p>
      </div>
    </div>
  )
}

/** 長-02. Three steps that teach everything the product asks of an elder. */
function Onboarding({ view, state, runtime }: PageProps) {
  const o = view.onboarding
  if (!o) return null
  const names = ['聽', '看', '動']
  const lines = ['聽得到我說話嗎？', '請坐好，讓身體在框裡', o.alt ? '跟我做：手摸肚子' : '跟我做：手摸頭頂']
  return (
    <div style={{ display: 'grid', gridTemplateRows: 'auto auto 1fr', gap: 'calc(var(--u) * 2.5)', minHeight: 0 }}>
      <div className="st-steps st-aux">
        {names.map((n, i) => (
          <span key={n} className="st-step" data-state={i < o.step ? 'done' : i === o.step ? 'now' : 'todo'}>
            {i < o.step ? <Check className="st-icon" aria-hidden /> : <span>{i + 1}</span>}
            {n}
            {i < o.step ? '：完成' : ''}
          </span>
        ))}
      </div>
      <h1 className="st-command" style={{ textAlign: 'center' }}>{lines[o.step]}</h1>
      {o.step === 0 ? (
        <div className="st-panels">
          <div className="st-center">
            <div className="st-stack">
              <p className="st-command st-muted">聽得到，請舉手</p>
              <Caption text={state.speech.caption} inline />
            </div>
          </div>
          <SelfPanel runtime={runtime} {...seen(view)} mirror={view.client?.mirror ?? true} hand={view.handRaise.progress} />
        </div>
      ) : (
        <div className="st-panels">
          {o.step === 2 ? (
            <div className="st-panel">
              <span className="st-panel-tag">示範</span>
              <DemoFigure motion={o.alt ? 'hand-to-opposite-shoulder' : 'hand-to-head'} periodMs={PERIOD} />
            </div>
          ) : (
            <div className="st-center">
              <Caption text={state.speech.caption} inline />
            </div>
          )}
          <SelfPanel runtime={runtime} tone="plain" mirror={view.client?.mirror ?? true} outline={o.step === 1} />
        </div>
      )}
    </div>
  )
}

/** 長-13. Every option says how to answer it, so there is no rule to remember. */
function Question({ view, runtime }: PageProps) {
  const q = view.question
  if (!q) return <div className="st-center"><p className="st-command">謝謝您</p></div>
  return (
    <div style={{ display: 'grid', gridTemplateRows: 'auto 1fr auto', gap: 'calc(var(--u) * 2)', minHeight: 0 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 'calc(var(--u) * 4)' }}>
        <h1 className="st-command">{q.text}</h1>
        <span className="st-aux st-muted" style={{ whiteSpace: 'nowrap' }}>{q.id === 'fatigue' ? '最後一題' : `第 ${q.index} 題，共 ${q.total} 題`}</span>
      </div>
      <div className="st-split" style={{ gridTemplateColumns: '1fr auto', gap: 'calc(var(--u) * 6)' }}>
        <div style={{ display: 'grid', gap: 'calc(var(--u) * 2.2)' }}>
          {q.options.map((o, i) => (
            // Each answer can also be touched or clicked; it does what the raised hand or the button would.
            <button key={o.label} type="button" className="st-card st-answer" disabled={!o.active} onClick={() => runtime.tap(i)}
              data-active={o.active && q.options.length > 2} data-dim={!o.active} data-via={o.via}>
              <span className="st-command">{o.label}</span>
              <span className="st-aux st-muted">{o.how}</span>
            </button>
          ))}
        </div>
        <SelfPanel runtime={runtime} {...seen(view)} mirror={view.client?.mirror ?? true} hand={view.handRaise.progress} size={62} />
      </div>
      <p className="st-aux st-muted" style={{ textAlign: 'center' }}>不急，慢慢來</p>
    </div>
  )
}

/** 長-04. What, how long, and what for, before anything starts. */
function Plan({ view }: PageProps) {
  const p = view.plan
  if (!p) return null
  return (
    <div style={{ display: 'grid', gridTemplateRows: 'auto 1fr auto', gap: 'calc(var(--u) * 2.5)', minHeight: 0 }}>
      <h1 className="st-command">{p.shortened ? '今天做短一點' : `今天 ${p.items.length} 個動作，約 ${p.minutes} 分鐘`}</h1>
      <div style={{ display: 'grid', gridTemplateColumns: `repeat(${Math.min(4, Math.max(1, p.items.length))}, 1fr)`, gap: 'calc(var(--u) * 2.5)', alignContent: 'center' }}>
        {p.items.slice(0, 4).map((it, i) => (
          <div key={it.name + i} className="st-card" style={{ display: 'grid', gap: 'calc(var(--u) * 1)' }}>
            <span className="st-aux st-muted">{i + 1}</span>
            <span className="st-aux" style={{ fontSize: 'calc(var(--u) * 7.4)', fontWeight: 750, lineHeight: 1.2 }}>{it.name}</span>
            <span className="st-aux st-muted">{it.detail}</span>
          </div>
        ))}
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 'calc(var(--u) * 4)' }}>
        <p className="st-aux">{p.lifeGoal ? `為了：${p.lifeGoal}` : ''}</p>
        <p className="st-aux st-muted">馬上開始</p>
      </div>
    </div>
  )
}

const CHECK_TEXT: Record<'body' | 'light' | 'distance', Record<CheckState, string>> = {
  body: { ok: '可以', fail: '還沒進來', pending: '調整中' },
  light: { ok: '可以', fail: '太暗', pending: '檢查中' },
  distance: { ok: '可以', fail: '要調整', pending: '檢查中' },
}
const HINT_TEXT: Record<string, string> = {
  moveBack: '請往後坐一點',
  moveCloser: '請往前坐一點',
  moveLeft: '請往左邊一點',
  moveRight: '請往右邊一點',
  faceCamera: '請坐正',
  askOthersToLeave: '請等一下',
}

/** 長-05. One direction at a time until the camera can see properly. */
function Positioning({ view, state, runtime }: PageProps) {
  const p = view.positioning
  if (!p) return null
  const allOk = p.body === 'ok' && p.light === 'ok' && p.distance === 'ok'
  const headline = p.neutral > 0 || allOk ? '坐正，看前面' : p.hint ? HINT_TEXT[p.hint] : p.light === 'fail' ? '這裡有點暗' : '請坐進框框裡'
  const checks: ['body' | 'light' | 'distance', string][] = [['body', '全身'], ['light', '光線'], ['distance', '距離']]
  return (
    <div className="st-split" style={{ gridTemplateColumns: '1fr 1.15fr', alignItems: 'stretch' }}>
      <div className="st-stack" style={{ justifyItems: 'start', textAlign: 'left', alignContent: 'center' }}>
        <h1 className="st-command">{headline}</h1>
        <div style={{ display: 'grid', gap: 'calc(var(--u) * 1.6)' }}>
          {checks.map(([key, name]) => (
            <span key={key} className="st-check st-aux" data-state={p[key]}>
              {p[key] === 'ok' ? <Check className="st-icon" aria-hidden /> : p[key] === 'fail' ? <CircleAlert className="st-icon" aria-hidden /> : <Minus className="st-icon" aria-hidden />}
              {name}：{CHECK_TEXT[key][p[key]]}
            </span>
          ))}
        </div>
        <Caption text={state.speech.caption} inline />
      </div>
      <SelfPanel runtime={runtime} tone={allOk ? 'good' : 'plain'} label={allOk ? '看得很清楚' : null} mirror={view.client?.mirror ?? true} outline />
    </div>
  )
}

/** Warm-up and cool-down: the training layout with nothing judged. */
function Follow({ view, state, runtime }: PageProps) {
  const f = view.follow
  if (!f) return null
  return (
    <div className="st-train" style={{ gridTemplateRows: 'minmax(0, 1fr) calc(var(--u) * 20)' }}>
      <div className="st-panels">
        <div className="st-panel">
          <span className="st-panel-tag">示範</span>
          <DemoFigure motion={f.figure} periodMs={f.figure === 'breathe' ? 10_000 : PERIOD - 1500} restartKey={f.figure} />
        </div>
        <SelfPanel runtime={runtime} tone="plain" mirror={view.client?.mirror ?? true} />
      </div>
      <div className="st-bottom" style={{ gridTemplateColumns: 'auto 1fr' }}>
        <span className="st-command" style={{ whiteSpace: 'nowrap' }}>{f.title}</span>
        <Caption text={state.speech.caption ?? f.line} />
      </div>
    </div>
  )
}

/** 長-06. Watch first. The demonstration takes most of the screen. */
function Demo({ view, state }: PageProps) {
  const ex = view.exercise
  if (!ex) return null
  return (
    <div className="st-split" style={{ gridTemplateColumns: '1.5fr 1fr', alignItems: 'stretch' }}>
      <div className="st-panel">
        <span className="st-panel-tag">示範</span>
        <DemoFigure motion={ex.id} periodMs={PERIOD} restartKey={`${ex.id}-${ex.demoPlay}`} paused={ex.demoPlay === 0} />
      </div>
      <div className="st-stack" style={{ justifyItems: 'start', textAlign: 'left', alignContent: 'center' }}>
        <h1 className="st-command">{ex.name}</h1>
        <p className="st-aux">為了{ex.lifeMeaning}</p>
        <p className="st-aux st-muted">看兩次，然後換您</p>
        <p className="st-aux" style={{ fontWeight: 750 }}>{ex.demoPlay > 0 ? `第 ${ex.demoPlay} 次` : '準備好了'}</p>
        <Caption text={state.speech.caption} inline />
      </div>
    </div>
  )
}

/** What the person should do this moment, from the live guidance: one short line and its state. */
function liveLine(ex: NonNullable<StationView['exercise']>): { text: string; tone: 'plain' | 'good' | 'adjust' } | null {
  const g = ex.guide
  if (!g) return null
  const bare = (line: string) => line.replace(/。$/, '')
  if (g.fix) return { text: cueLabel(g.fix, ex.id), tone: 'adjust' }
  if (g.step === 'hold') return { text: '到了，停一下', tone: 'good' }
  if (g.step === 'back') return { text: bare(ex.steps[2]), tone: 'plain' }
  if (g.step === 'start') return { text: bare(ex.steps[0]), tone: 'plain' }
  const more = cueLabel('amplitude', ex.id)
  return { text: g.lagging ? `${g.lagging === 'left' ? '左邊' : '右邊'}${more}` : more, tone: 'plain' }
}

/**
 * 長-07. Demonstration left, yourself right, the count below.
 *
 * The person can tell how it is going without waiting to be told: the part
 * of the body that is working is drawn on their own picture and turns green
 * at the target, a bar shows how far there is still to go, and one line says
 * what to do this moment. Anything to put right is pointed out as it happens.
 */
function Training({ view, state, runtime }: PageProps) {
  const ex = view.exercise
  if (!ex) return null
  const unclear = view.clarity.stage === 'unclear' || view.clarity.stage === 'unclearSpoken'
  const trying = ex.phase === 'try'
  const guide = unclear || view.followAlong ? null : ex.guide
  const live = guide ? liveLine(ex) : null
  const mirror = view.client?.mirror ?? true

  // The picture's frame and label: what is wrong now comes first, then having arrived, then the verdict on the last one.
  const fix = guide?.fix ?? null
  const arrived = Boolean(guide && guide.step === 'hold')
  const reminder = !trying && !fix && ex.tone === 'adjust' && ex.cue && (!guide || guide.step === 'start') ? ex.cue : null
  const tone = unclear ? 'unclear' : view.followAlong ? 'plain' : fix || reminder ? 'adjust' : arrived || (!trying && ex.tone === 'good') ? 'good' : 'plain'
  const label = unclear
    ? '我沒看清楚'
    : fix
      ? cueLabel(fix, ex.id)
      : reminder
        ? cueLabel(reminder, ex.id)
        : arrived
          ? '到了'
          : tone === 'good'
            ? '做得好'
            : null

  const part = workingPart(requireExercise(ex.id).metric)
  const sides = guide ? (Object.keys(guide.sides) as Side[]) : ex.side === 'both' ? SIDES : [ex.side]
  const body = unclear || view.followAlong ? null : { part, sides, state: fix ? ('adjust' as const) : guide?.reached && guide.step !== 'start' ? ('good' as const) : ('plain' as const) }
  // In the mirror the person's left is on the left of the screen; the bars follow the picture.
  const order: readonly Side[] = mirror ? ['left', 'right'] : ['right', 'left']
  const showGauge = !view.followAlong && ex.phase !== 'ready'

  return (
    <div className="st-train">
      <div className="st-panels" data-gauge={showGauge}>
        <div className="st-panel">
          <span className="st-panel-tag">示範</span>
          <DemoFigure motion={ex.id} periodMs={PERIOD} restartKey={`${ex.id}-${ex.set}-${ex.phase === 'go'}`} paused={ex.phase === 'ready'} />
        </div>
        <SelfPanel runtime={runtime} tone={tone} label={label} cue={!unclear ? (fix ?? reminder) : null} mirror={mirror} body={body} />
        {showGauge ? <Gauge sides={guide?.sides ?? Object.fromEntries(sides.map((side) => [side, 0]))} order={order} /> : null}
      </div>
      <div className="st-bottom">
        {trying ? (
          <div className="st-countbox"><span className="st-command">試做</span></div>
        ) : ex.phase === 'ready' ? (
          <div className="st-countbox" style={{ alignItems: 'center' }}><Lights on={ex.lights} /></div>
        ) : (
          <div className="st-countbox" data-bump={ex.justCounted}>
            <span className="st-count"><span aria-hidden>{ex.count}</span><span className="sr-only">第 {ex.count} 下</span></span>
            <span className="st-of">{view.followAlong ? '跟著做' : `/ ${ex.goal} 下`}</span>
          </div>
        )}
        {live ? (
          <div className="st-live-stack">
            <LiveLine text={live.text} tone={live.tone} />
            {ex.coach ? (
              // The AI coach is speaking: its sentence is shown as its own, so nobody takes it for the rules' verdict.
              <div className="st-coach st-aux" aria-live="polite">
                <span className="st-coach-tag">AI 教練</span>
                <span>{ex.coach.text}</span>
              </div>
            ) : (
              <Caption text={state.speech.caption ?? (trying ? '做兩下，不計次' : null)} inline />
            )}
          </div>
        ) : view.followAlong && ex.phase === 'go' ? (
          <div className="st-live-stack">
            <LiveLine text="跟著示範做" tone="plain" />
            <Caption text={state.speech.caption ?? '這次不判斷動作，也不計次'} inline />
          </div>
        ) : (
          <Caption text={state.speech.caption ?? (trying ? '做兩下，不計次' : ex.phase === 'ready' ? '預備' : null)} />
        )}
      </div>
    </div>
  )
}

/** 長-08. No countdown. The elder decides when to go on. */
function Rest({ view, state, runtime }: PageProps) {
  const r = view.rest
  if (!r) return null
  return (
    <div className="st-split" style={{ gridTemplateColumns: '1fr auto 1fr', gap: 'calc(var(--u) * 5)' }}>
      <div className="st-stack" style={{ justifyItems: 'start', textAlign: 'left' }}>
        <h1 className="st-command">休息一下</h1>
        {r.praise ? <p className="st-aux">{r.praise}</p> : null}
        <Caption text={state.speech.caption} inline />
      </div>
      <Breath />
      <div className="st-stack" style={{ justifyItems: 'end', textAlign: 'right' }}>
        {r.next ? (
          <div className="st-card" style={{ textAlign: 'right' }}>
            <p className="st-aux st-muted">接下來</p>
            <p className="st-aux" style={{ fontSize: 'calc(var(--u) * 7.4)', fontWeight: 750 }}>{r.next}</p>
          </div>
        ) : null}
        <p className="st-aux">{r.canResume ? '準備好就舉手' : '先喘口氣'}</p>
        <SelfPanel runtime={runtime} {...seen(view)} mirror={view.client?.mirror ?? true} hand={r.canResume ? view.handRaise.progress : null} size={44} />
      </div>
    </div>
  )
}

/** 長-09. Three things: what was done, one real improvement, what it is for. */
function Summary({ view, state }: PageProps) {
  const s = view.summary
  if (!s) return null
  const cards: { head: string; big: string; small: string }[] = [
    { head: '完成了', big: `${s.exercises} 個動作`, small: `一共 ${s.reps} 下，${s.minutes} 分鐘` },
  ]
  if (s.progress) cards.push({ head: '一個進步', big: s.progress.replace(/。$/, ''), small: '和上週的自己比' })
  if (s.lifeGoal) cards.push({ head: '為了什麼', big: s.lifeGoal, small: '您訂的生活目標' })
  return (
    <div style={{ display: 'grid', gridTemplateRows: 'auto 1fr auto', gap: 'calc(var(--u) * 2.5)', minHeight: 0 }}>
      <h1 className="st-command">{s.early ? '今天先到這裡，這樣就很好' : '今天做完了'}</h1>
      <div style={{ display: 'grid', gridTemplateColumns: `repeat(${cards.length}, 1fr)`, gap: 'calc(var(--u) * 2.5)', alignContent: 'center' }}>
        {cards.map((c) => (
          <div key={c.head} className="st-card" style={{ display: 'grid', gap: 'calc(var(--u) * 1.2)' }}>
            <span className="st-aux st-muted">{c.head}</span>
            <span className="st-aux" style={{ fontSize: 'calc(var(--u) * 7.4)', fontWeight: 750, lineHeight: 1.25 }}>{c.big}</span>
            <span className="st-aux st-muted">{c.small}</span>
          </div>
        ))}
      </div>
      <Caption text={state.speech.caption} inline />
    </div>
  )
}

/** 長-14. Two things only: stop, and someone is coming. */
function StopScreen({ view, state, runtime }: PageProps) {
  const o = view.overlay
  if (!o) return null
  if (o.kind === 'absent') {
    return <Notice title="訓練先暫停" detail="回到座位就會繼續" caption={state.speech.caption} />
  }
  const coming = o.acknowledgedBy ? `${o.acknowledgedBy}正在過來` : '已通知工作人員'
  return (
    <div className="st-split" style={{ gridTemplateColumns: '1fr auto', gap: 'calc(var(--u) * 6)' }}>
      <div className="st-stack" style={{ justifyItems: 'start', textAlign: 'left', gap: 'calc(var(--u) * 2.4)' }}>
        <h1 className="st-name st-stop-title">先停下來</h1>
        <p className="st-command">工作人員馬上過來</p>
        <p className="st-aux st-muted">{coming}</p>
        {o.exerciseSkipped ? <p className="st-aux st-muted">這個動作今天不再做</p> : null}
      </div>
      {o.asking && o.kind !== 'fall' ? (
        <div className="st-stack">
          <SelfPanel runtime={runtime} {...seen(view)} mirror={view.client?.mirror ?? true} hand={view.handRaise.progress} size={56} />
          <p className="st-aux" style={{ maxWidth: 'calc(var(--u) * 56)' }}>{o.kind === 'pain' ? '還可以做別的動作，請舉手' : '會痛的話，請舉手'}</p>
        </div>
      ) : (
        <ArrowUp aria-hidden style={{ visibility: 'hidden' }} />
      )}
    </div>
  )
}

const PROBLEM: Partial<Record<SourceStatus, { title: string; fix: string }>> = {
  starting: { title: '鏡頭還沒有啟動', fix: '請看瀏覽器網址列旁邊有沒有鏡頭的詢問，按「允許」。沒有詢問的話，請重新整理這一頁；還是不行，請確認沒有別的程式正在使用鏡頭。' },
  modelMissing: { title: '姿勢模型還沒安裝', fix: '請管理人員在專案資料夾執行 scripts/fetch-models.sh，再重新整理這一頁。' },
  denied: { title: '鏡頭權限沒有開', fix: '請在瀏覽器網址列左邊允許這個網站使用鏡頭，再重新整理這一頁。' },
  noCamera: { title: '找不到鏡頭', fix: '請確認鏡頭已經接上，再重新整理這一頁。' },
  error: { title: '鏡頭或辨識中斷了', fix: '請重新整理這一頁。問題持續的話，請聯絡管理人員。' },
}

/** The station cannot see. This is for staff to fix; an elder is only asked to wait. */
function SystemProblem({ status, detail }: { status: SourceStatus; detail: string | null }) {
  const p = PROBLEM[status] ?? { title: '訓練站還不能使用', fix: '請聯絡管理人員。' }
  return (
    <div className="st-center">
      <div className="st-stack" style={{ maxWidth: 'calc(var(--u) * 150)' }}>
        <h1 className="st-command">請等工作人員</h1>
        <p className="st-aux">{p.title}</p>
        <p className="st-aux st-muted" style={{ fontSize: 'calc(var(--u) * 3.6)' }}>{p.fix}</p>
        {detail ? <p className="st-aux st-muted" style={{ fontSize: 'calc(var(--u) * 3)' }}>{detail}</p> : null}
      </div>
    </div>
  )
}
