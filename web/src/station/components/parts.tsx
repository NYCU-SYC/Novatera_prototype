import { ArrowDown, Check, EyeOff, Hand, MessageSquare, VideoOff } from 'lucide-react'
import { useEffect, useRef, type ReactNode } from 'react'
import { requireExercise } from '@/core/exercises'
import { cuePhrase, type CueId, type FrameTone } from '@/core/feedback'
import { LM, type PoseFrame } from '@/core/pose/types'
import type { StationView } from '@/core/session/director'
import { renderPhrase } from '@/core/speech/phrases'
import type { StationRuntime } from '../runtime/StationRuntime'

export function Trust() {
  return (
    <span className="st-trust st-aux">
      <VideoOff className="st-icon" aria-hidden />
      影像不會被儲存
    </span>
  )
}

/** The frame every station page sits in: where you are on top, the way out at the bottom. */
export function Stage({
  view,
  title,
  progress,
  children,
  onExit,
  stop = false,
  flags = [],
}: {
  view: StationView
  title?: ReactNode
  progress?: ReactNode
  children: ReactNode
  onExit: (kind: 'stop' | 'rest' | 'pain' | 'help') => void
  stop?: boolean
  flags?: string[]
}) {
  return (
    <div className="st-root">
      <div
        className="st-stage"
        data-distance={view.distance}
        data-contrast={view.client?.highContrast ? 'high' : 'normal'}
        data-stop={stop}
        data-stage={view.stage}
      >
        <header className="st-top">
          <div className="st-top-left">
            {title ? <span className="st-aux" style={{ fontWeight: 750 }}>{title}</span> : null}
            {progress ? <span className="st-aux st-muted">{progress}</span> : null}
          </div>
          <Trust />
        </header>
        <main className="st-main">{children}</main>
        <Exits view={view} onExit={onExit} />
        {view.demoData || flags.length > 0 ? (
          <div className="st-system">
            {view.demoData ? <b>示範模式</b> : null}
            {view.demoData ? <span>使用示範資料，不是真實個案</span> : null}
            {flags.map((f) => (
              <span key={f}>{f}</span>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  )
}

/**
 * The way out. In far mode these are reminders of what the big button does;
 * in table mode they are the buttons themselves.
 */
function Exits({ view, onExit }: { view: StationView; onExit: (kind: 'stop' | 'rest' | 'pain' | 'help') => void }) {
  if (view.stage === 'standby') {
    return (
      <footer className="st-exits">
        <span className="st-aux st-muted">{view.orgName}</span>
      </footer>
    )
  }
  const touch = view.distance === 'table'
  const items: { kind: 'rest' | 'pain' | 'help'; label: string }[] = [
    { kind: 'rest', label: '休息一下' },
    { kind: 'pain', label: '會痛' },
    { kind: 'help', label: '找人幫忙' },
  ]
  if (!touch && view.mode === 'institution' && view.stage !== 'training' && view.stage !== 'demo' && view.stage !== 'warmup' && view.stage !== 'cooldown') {
    // Outside the exercises there is nothing to rest from; one way to call a person is enough.
    return (
      <footer className="st-exits">
        <span className="st-exit st-aux" data-kind="help">
          <span className="st-exit-dot" aria-hidden />
          找人幫忙，請按大按鈕
        </span>
      </footer>
    )
  }
  return (
    <footer className="st-exits">
      <div className="st-exit-group">
        {touch ? (
          items.map((it) => (
            <button key={it.kind} type="button" className="st-exit st-aux" data-kind={it.kind} onClick={() => onExit(it.kind)}>
              <span className="st-exit-dot" aria-hidden />
              {it.label}
            </button>
          ))
        ) : (
          items.map((it) => (
            <span key={it.kind} className="st-exit st-aux" data-kind={it.kind}>
              <span className="st-exit-dot" aria-hidden />
              {it.label}
            </span>
          ))
        )}
      </div>
      {!touch ? <span className="st-aux st-muted">要停下來，請按大按鈕</span> : null}
    </footer>
  )
}

/** Raise a hand for two seconds. The ring fills while the hand is up and empties when it comes down. */
export function HandRing({ progress, size = 30 }: { progress: number; size?: number }) {
  const r = 44
  const c = 2 * Math.PI * r
  return (
    <div
      className="st-ring"
      data-active={progress > 0}
      style={{ width: `calc(var(--u) * ${size})`, height: `calc(var(--u) * ${size})` }}
      role="progressbar"
      aria-label="舉手確認"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(progress * 100)}
    >
      <svg viewBox="0 0 100 100" aria-hidden>
        <circle className="st-ring-track" cx="50" cy="50" r={r} strokeWidth="7" />
        <circle
          className="st-ring-fill"
          cx="50"
          cy="50"
          r={r}
          strokeWidth="7"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - Math.min(1, Math.max(0, progress)))}
        />
      </svg>
      <div className="st-ring-inner">
        <Hand aria-hidden />
      </div>
    </div>
  )
}

export function Caption({ text, inline = false }: { text: string | null; inline?: boolean }) {
  if (inline) {
    return (
      <div className="st-caption-inline st-aux" aria-live="polite">
        {text ? (
          <>
            <MessageSquare className="st-icon" aria-hidden />
            <span>{text}</span>
          </>
        ) : null}
      </div>
    )
  }
  return (
    <div className="st-caption st-command" aria-live="polite">
      {text}
    </div>
  )
}

/** The short on-screen form of a cue. The spoken form may be longer. */
export function cueLabel(cue: CueId, exerciseId: string): string {
  const key = cuePhrase(cue, requireExercise(exerciseId).metric)
  return key ? renderPhrase(key, { length: 'short', addressAs: '' }).replace(/。$/, '') : '再調整'
}

type PanelTone = FrameTone | 'unclear' | 'stop' | 'plain'

/**
 * The person's own picture, mirrored, inside the frame that carries the
 * state: green with a tick, orange with an arrow, grey when the camera cannot
 * see. Colour is never alone; the label says it in words.
 */
export function SelfPanel({
  runtime,
  tone,
  label,
  cue,
  mirror,
  outline = false,
  hand = null,
  size,
}: {
  runtime: StationRuntime
  tone: PanelTone
  label?: string | null
  cue?: CueId | null
  mirror: boolean
  outline?: boolean
  /** Ring progress 0..1 on pages that are waiting for a raised hand; the ring sits on the person's own picture. */
  hand?: number | null
  /**
   * For pages where the picture is an aid, not the subject: a width in units,
   * or `wide` for the full width of its column. Either way the panel keeps the
   * camera's own shape, so a raised hand is not cropped away. Omit to fill the
   * space given.
   */
  size?: number | 'wide'
}) {
  const host = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const cueRef = useRef<CueId | null>(null)
  cueRef.current = cue ?? null

  useEffect(() => {
    const el = host.current
    const video = runtime.source.video
    if (el && video && video.parentElement !== el) el.prepend(video)
    return () => {
      // Hand the picture back instead of dropping it: a video taken out of
      // the page is paused by the browser, and recognition would stop.
      if (video && video.parentElement === el) {
        if (runtime.source.park) runtime.source.park(video)
        else video.remove()
      }
    }
  }, [runtime, runtime.source.video])

  useEffect(() => {
    let raf = 0
    const draw = () => {
      const cv = canvas.current
      const frame = runtime.lastFrame
      if (cv) {
        const w = cv.clientWidth
        const h = cv.clientHeight
        const dpr = Math.min(2, window.devicePixelRatio || 1)
        if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
          cv.width = Math.round(w * dpr)
          cv.height = Math.round(h * dpr)
        }
        const g = cv.getContext('2d')
        if (g) {
          g.setTransform(dpr, 0, 0, dpr, 0, 0)
          g.clearRect(0, 0, w, h)
          if (frame && frame.landmarks.length > 0) {
            const map = cover(frame.aspect, w, h)
            if (runtime.source.kind === 'replay') drawSkeleton(g, frame, map)
            if (cueRef.current) drawCue(g, frame, map, cueRef.current, w)
          }
        }
      }
      raf = requestAnimationFrame(draw)
    }
    raf = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(raf)
  }, [runtime])

  return (
    <div
      ref={host}
      className="st-panel st-self"
      data-tone={tone === 'plain' ? 'neutral' : tone}
      data-mirror={mirror}
      data-fixed={size !== undefined}
      style={size !== undefined ? { width: size === 'wide' ? '100%' : `calc(var(--u) * ${size})` } : undefined}
    >
      <canvas ref={canvas} aria-hidden />
      {outline ? <Outline /> : null}
      <span className="st-panel-tag">您</span>
      {hand !== null ? (
        <div className="st-self-hand">
          <HandRing progress={hand} size={typeof size === 'number' && size < 50 ? 11 : 17} />
        </div>
      ) : null}
      {label && tone !== 'neutral' && tone !== 'plain' ? (
        <span className="st-state" data-tone={tone}>
          {tone === 'good' ? <Check className="st-icon" aria-hidden /> : tone === 'adjust' ? <ArrowDown className="st-icon" aria-hidden /> : <EyeOff className="st-icon" aria-hidden />}
          {label}
        </span>
      ) : null}
    </div>
  )
}

/** The "sit inside this shape" guide used while positioning. */
function Outline() {
  return (
    <svg viewBox="0 0 160 90" preserveAspectRatio="xMidYMid meet" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', zIndex: 1 }} aria-hidden>
      <g fill="none" stroke="#ffffff" strokeOpacity="0.75" strokeWidth="1.1" strokeDasharray="3 2.4" strokeLinecap="round">
        <circle cx="80" cy="24" r="8.5" />
        <path d="M58 86 V52 Q58 38 72 37 H88 Q102 38 102 52 V86" />
      </g>
    </svg>
  )
}

type Mapper = (x: number, y: number) => [number, number]

/** Maps normalised image coordinates to canvas pixels the same way `object-fit: cover` lays out the video. */
function cover(aspect: number, w: number, h: number): Mapper {
  const scale = Math.max(w / aspect, h)
  const vw = scale * aspect
  const vh = scale
  const ox = (w - vw) / 2
  const oy = (h - vh) / 2
  return (x, y) => [ox + x * vw, oy + y * vh]
}

const BONES: [number, number][] = [
  [LM.leftShoulder, LM.rightShoulder], [LM.leftShoulder, LM.leftElbow], [LM.leftElbow, LM.leftWrist],
  [LM.rightShoulder, LM.rightElbow], [LM.rightElbow, LM.rightWrist], [LM.leftShoulder, LM.leftHip],
  [LM.rightShoulder, LM.rightHip], [LM.leftHip, LM.rightHip], [LM.leftHip, LM.leftKnee], [LM.leftKnee, LM.leftAnkle],
  [LM.rightHip, LM.rightKnee], [LM.rightKnee, LM.rightAnkle],
]

function drawSkeleton(g: CanvasRenderingContext2D, frame: PoseFrame, map: Mapper): void {
  g.lineCap = 'round'
  g.strokeStyle = 'rgba(241,246,242,0.92)'
  g.lineWidth = Math.max(4, g.canvas.clientHeight * 0.022)
  for (const [a, b] of BONES) {
    const p = frame.landmarks[a]
    const q = frame.landmarks[b]
    if (!p || !q) continue
    const [x1, y1] = map(p.x, p.y)
    const [x2, y2] = map(q.x, q.y)
    g.beginPath()
    g.moveTo(x1, y1)
    g.lineTo(x2, y2)
    g.stroke()
  }
  const nose = frame.landmarks[LM.nose]
  const ear = frame.landmarks[LM.leftEar]
  if (nose && ear) {
    const [x, y] = map(nose.x, nose.y)
    const [ex] = map(ear.x, ear.y)
    g.fillStyle = 'rgba(241,246,242,0.92)'
    g.beginPath()
    g.arc(x, y, Math.max(10, Math.abs(ex - x) * 1.25), 0, Math.PI * 2)
    g.fill()
  }
}

const CUE_SPOT: Record<string, number[]> = {
  'comp:shrug': [LM.leftShoulder, LM.rightShoulder],
  'comp:trunkLean': [LM.leftShoulder, LM.rightShoulder, LM.leftHip, LM.rightHip],
  'comp:headDown': [LM.nose],
  'comp:trunkRotation': [LM.leftShoulder, LM.rightShoulder],
  'comp:hipLift': [LM.leftHip, LM.rightHip],
  'comp:trunkBack': [LM.leftShoulder, LM.rightShoulder, LM.leftHip, LM.rightHip],
  'comp:trunkForward': [LM.leftShoulder, LM.rightShoulder, LM.leftHip, LM.rightHip],
  'comp:shoulderForward': [LM.leftShoulder, LM.rightShoulder],
}

/** A ring on the body part the cue is about, with an arrow pointing at it. */
function drawCue(g: CanvasRenderingContext2D, frame: PoseFrame, map: Mapper, cue: CueId, w: number): void {
  const idx = CUE_SPOT[cue]
  if (!idx) return
  const pts = idx.map((i) => frame.landmarks[i]).filter((p): p is NonNullable<typeof p> => Boolean(p))
  if (pts.length === 0) return
  const groups = cue === 'comp:shrug' || cue === 'comp:shoulderForward' || cue === 'comp:hipLift' ? pts.map((p) => [p]) : [pts]
  const r = w * 0.055
  g.strokeStyle = '#D9730D'
  g.fillStyle = '#D9730D'
  g.lineWidth = Math.max(4, w * 0.012)
  for (const group of groups) {
    const cx = group.reduce((s, p) => s + p.x, 0) / group.length
    const cy = group.reduce((s, p) => s + p.y, 0) / group.length
    const [x, y] = map(cx, cy)
    g.beginPath()
    g.arc(x, y, r, 0, Math.PI * 2)
    g.stroke()
    // Arrow above the ring, pointing down at it.
    const top = y - r * 2.6
    g.beginPath()
    g.moveTo(x, top)
    g.lineTo(x, y - r * 1.35)
    g.stroke()
    g.beginPath()
    g.moveTo(x, y - r * 1.1)
    g.lineTo(x - r * 0.42, y - r * 1.62)
    g.lineTo(x + r * 0.42, y - r * 1.62)
    g.closePath()
    g.fill()
  }
}

export function Lights({ on }: { on: number }) {
  return (
    <div className="st-lights" aria-hidden>
      {[1, 2, 3].map((i) => (
        <span key={i} className="st-light" data-on={on >= i} />
      ))}
    </div>
  )
}

/** Breathing rhythm: in for four seconds, out for six. The word changes with the circle. */
export function Breath() {
  const ref = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const start = performance.now()
    const id = setInterval(() => {
      const t = (performance.now() - start) % 10_000
      if (ref.current) ref.current.textContent = t < 4000 ? '吸氣' : '吐氣'
    }, 200)
    return () => clearInterval(id)
  }, [])
  return (
    <div className="st-breath st-aux">
      <span ref={ref}>吸氣</span>
    </div>
  )
}

export function Stamps({ days }: { days: boolean[] }) {
  const names = ['一', '二', '三', '四', '五', '六', '日']
  return (
    <div className="st-stamps" aria-label="這星期的出席">
      {names.map((n, i) => (
        <span key={n} className="st-stamp" data-done={Boolean(days[i])}>
          {days[i] ? <Check className="st-icon" aria-hidden /> : n}
        </span>
      ))}
    </div>
  )
}
