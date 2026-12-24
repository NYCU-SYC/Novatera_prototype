import { useEffect, useState } from 'react'

/**
 * The demonstration figure.
 *
 * A placeholder for the real thing, which is video of a person the same age
 * as the user doing the exercise (PRD 6.2). Until that footage is shot, this
 * mannequin shows each movement at the prescribed pace so the flow can be
 * built and tested. It is drawn from the same exercise ids the rules use, so
 * swapping in video later touches this file only.
 */
export interface FigureProps {
  /** An exercise id or a warm-up figure name. */
  motion: string
  /** Length of one full cycle. */
  periodMs: number
  /** Changing this restarts the cycle from the beginning. */
  restartKey?: string | number
  paused?: boolean
}

interface FrontPose {
  /** Arm angle out from the trunk. `a` is the arm on the screen's left. */
  abdA: number
  abdB: number
  /** Elbow bend; positive folds the forearm up and over, negative folds it across the chest. */
  flexA: number
  flexB: number
  lean: number
  kneeA: number
  kneeB: number
  turn: number
  shrug: number
  breathe: number
  foot: number
  wrist: number
}

interface SidePose {
  arm: number
  elbow: number
  knee: number
  pitch: number
  stand: number
}

const REST: FrontPose = { abdA: 10, abdB: 10, flexA: 0, flexB: 0, lean: 0, kneeA: 0, kneeB: 0, turn: 0, shrug: 0, breathe: 0, foot: 0, wrist: 0 }
const SIDE_REST: SidePose = { arm: 8, elbow: 12, knee: 0, pitch: 0, stand: 0 }

const SIDE_MOTIONS = new Set(['arm-flexion', 'elbow-flexion', 'forward-reach', 'knee-extension', 'sit-to-stand'])

/** Up, hold, down, pause: the same shape as the prescribed pace. */
function envelope(p: number): number {
  const ease = (x: number) => 0.5 - 0.5 * Math.cos(Math.PI * Math.min(1, Math.max(0, x)))
  if (p < 0.36) return ease(p / 0.36)
  if (p < 0.48) return 1
  if (p < 0.84) return 1 - ease((p - 0.48) / 0.36)
  return 0
}

function frontPose(motion: string, p: number, cycle: number): FrontPose {
  const e = envelope(p)
  const first = cycle % 2 === 0
  switch (motion) {
    case 'arm-abduction':
      return { ...REST, abdA: 10 + e * 80, abdB: 10 + e * 80 }
    case 'hand-to-head':
      return first ? { ...REST, abdA: 10 + e * 138, flexA: e * 104 } : { ...REST, abdB: 10 + e * 138, flexB: e * 104 }
    case 'hand-to-opposite-shoulder':
      return first ? { ...REST, abdA: 10 + e * 24, flexA: -e * 138 } : { ...REST, abdB: 10 + e * 24, flexB: -e * 138 }
    case 'trunk-side-bend':
      return { ...REST, lean: (first ? -1 : 1) * e * 18 }
    case 'trunk-rotation':
      return { ...REST, turn: (first ? -1 : 1) * e }
    case 'seated-marching':
      return first ? { ...REST, kneeA: e } : { ...REST, kneeB: e }
    case 'shoulder-roll':
      return { ...REST, shrug: Math.sin(p * Math.PI * 2) * 0.5 + 0.5 }
    case 'breathe':
      return { ...REST, breathe: Math.sin(p * Math.PI * 2 - Math.PI / 2) * 0.5 + 0.5, abdA: 10 + e * 6, abdB: 10 + e * 6 }
    case 'wrist-circle':
      return { ...REST, abdA: 22, abdB: 22, flexA: 78, flexB: 78, wrist: p }
    case 'ankle-pump':
      return { ...REST, foot: Math.sin(p * Math.PI * 4) * 0.5 + 0.5 }
    case 'reach-stretch':
      return { ...REST, abdA: 10 + e * 150, abdB: 10 + e * 150 }
    default:
      return REST
  }
}

function sidePose(motion: string, p: number): SidePose {
  const e = envelope(p)
  switch (motion) {
    case 'arm-flexion':
      return { ...SIDE_REST, arm: 8 + e * 84 }
    case 'elbow-flexion':
      return { ...SIDE_REST, elbow: 12 + e * 122 }
    case 'forward-reach':
      return { ...SIDE_REST, arm: 8 + e * 74, elbow: 12 - e * 10, pitch: e * 6 }
    case 'knee-extension':
      return { ...SIDE_REST, knee: e }
    case 'sit-to-stand':
      return { ...SIDE_REST, stand: e, pitch: Math.sin(Math.min(1, e) * Math.PI) * 26 }
    default:
      return SIDE_REST
  }
}

const rad = (d: number) => (d * Math.PI) / 180
const BODY = 'var(--fig-body, var(--color-ink-700))'
const MOVE = 'var(--fig-move, var(--color-leaf-600))'
const CHAIR = 'var(--fig-chair, var(--color-ink-200))'

function Front({ pose, motion }: { pose: FrontPose; motion: string }) {
  const hip = { x: 120, y: 186 }
  const lean = rad(pose.lean)
  const up = { x: Math.sin(lean), y: -Math.cos(lean) }
  const across = { x: Math.cos(lean), y: Math.sin(lean) }
  const torsoLen = 76 + pose.breathe * 3
  const sm = { x: hip.x + up.x * torsoLen, y: hip.y + up.y * torsoLen }
  const half = 33 * (1 - Math.abs(pose.turn) * 0.32)
  const shrugY = pose.shrug * 9
  const shoulder = (s: 1 | -1) => ({ x: sm.x + across.x * half * s, y: sm.y + across.y * half * s - shrugY })
  const head = { x: sm.x + up.x * 34 + pose.turn * 5, y: sm.y + up.y * 34 }

  const arm = (s: 1 | -1, abd: number, flex: number) => {
    const sh = shoulder(s)
    const a = rad(abd) + lean * -s
    const d = { x: s * Math.sin(a), y: Math.cos(a) }
    const el = { x: sh.x + d.x * 40, y: sh.y + d.y * 40 }
    const b = rad(abd + flex) + lean * -s
    const f = { x: s * Math.sin(b), y: Math.cos(b) }
    const wr = { x: el.x + f.x * 36, y: el.y + f.y * 36 }
    return { sh, el, wr }
  }
  const A = arm(-1, pose.abdA, pose.flexA)
  const B = arm(1, pose.abdB, pose.flexB)
  const leg = (s: 1 | -1, lift: number) => {
    const h = { x: hip.x + s * 19, y: hip.y + 2 }
    const k = { x: h.x + s * 5, y: h.y + 16 - lift * 34 }
    const a = { x: k.x + s * 2, y: 246 - lift * 30 }
    return { h, k, a }
  }
  const LA = leg(-1, pose.kneeA)
  const LB = leg(1, pose.kneeB)
  const moving = (which: 'armA' | 'armB' | 'legA' | 'legB' | 'trunk') => {
    const m: Record<string, boolean> = {
      armA: pose.abdA > 14 || Math.abs(pose.flexA) > 4,
      armB: pose.abdB > 14 || Math.abs(pose.flexB) > 4,
      legA: pose.kneeA > 0.03,
      legB: pose.kneeB > 0.03,
      trunk: Math.abs(pose.lean) > 1 || Math.abs(pose.turn) > 0.03 || motion === 'breathe' || motion === 'shoulder-roll',
    }
    return m[which] ? MOVE : BODY
  }
  const wristSpin = (c: { x: number; y: number }) => {
    const a = pose.wrist * Math.PI * 2
    return { x: c.x + Math.cos(a) * 4, y: c.y + Math.sin(a) * 4 }
  }
  const handA = motion === 'wrist-circle' ? wristSpin(A.wr) : A.wr
  const handB = motion === 'wrist-circle' ? wristSpin(B.wr) : B.wr
  const footLift = pose.foot * 7

  return (
    <g strokeLinecap="round" strokeLinejoin="round" fill="none">
      <rect x="76" y="92" width="88" height="100" rx="12" fill={CHAIR} />
      <rect x="62" y="186" width="116" height="14" rx="7" fill={CHAIR} />
      <line x1="72" y1="200" x2="72" y2="252" stroke={CHAIR} strokeWidth="8" />
      <line x1="168" y1="200" x2="168" y2="252" stroke={CHAIR} strokeWidth="8" />

      <line x1={LA.h.x} y1={LA.h.y} x2={LA.k.x} y2={LA.k.y} stroke={moving('legA')} strokeWidth="21" />
      <line x1={LB.h.x} y1={LB.h.y} x2={LB.k.x} y2={LB.k.y} stroke={moving('legB')} strokeWidth="21" />
      <line x1={LA.k.x} y1={LA.k.y} x2={LA.a.x} y2={LA.a.y} stroke={moving('legA')} strokeWidth="16" />
      <line x1={LB.k.x} y1={LB.k.y} x2={LB.a.x} y2={LB.a.y} stroke={moving('legB')} strokeWidth="16" />
      <ellipse cx={LA.a.x - 3} cy={LA.a.y + 6 - footLift} rx="12" ry="6" fill={motion === 'ankle-pump' ? MOVE : moving('legA')} />
      <ellipse cx={LB.a.x + 3} cy={LB.a.y + 6 - footLift} rx="12" ry="6" fill={motion === 'ankle-pump' ? MOVE : moving('legB')} />

      <line x1={hip.x} y1={hip.y} x2={sm.x} y2={sm.y + 10} stroke={moving('trunk')} strokeWidth={50 + pose.breathe * 6} />
      <line x1={shoulder(-1).x + 6} y1={shoulder(-1).y} x2={shoulder(1).x - 6} y2={shoulder(1).y} stroke={moving('trunk')} strokeWidth="22" />
      <circle cx={head.x} cy={head.y} r="20" fill={BODY} />

      <line x1={A.sh.x} y1={A.sh.y} x2={A.el.x} y2={A.el.y} stroke={moving('armA')} strokeWidth="16" />
      <line x1={A.el.x} y1={A.el.y} x2={A.wr.x} y2={A.wr.y} stroke={moving('armA')} strokeWidth="14" />
      <circle cx={handA.x} cy={handA.y} r="9" fill={motion === 'wrist-circle' ? MOVE : moving('armA')} />
      <line x1={B.sh.x} y1={B.sh.y} x2={B.el.x} y2={B.el.y} stroke={moving('armB')} strokeWidth="16" />
      <line x1={B.el.x} y1={B.el.y} x2={B.wr.x} y2={B.wr.y} stroke={moving('armB')} strokeWidth="14" />
      <circle cx={handB.x} cy={handB.y} r="9" fill={motion === 'wrist-circle' ? MOVE : moving('armB')} />
    </g>
  )
}

function Side({ pose, motion }: { pose: SidePose; motion: string }) {
  // Facing the screen's right.
  const seatY = 186
  const hip = { x: 104, y: seatY - pose.stand * 56 }
  const pitch = rad(pose.pitch)
  const sh = { x: hip.x + Math.sin(pitch) * 78, y: hip.y - Math.cos(pitch) * 78 }
  const head = { x: sh.x + Math.sin(pitch) * 34 + 3, y: sh.y - Math.cos(pitch) * 34 }
  const armA = rad(pose.arm) + pitch
  const el = { x: sh.x + Math.sin(armA) * 40, y: sh.y + Math.cos(armA) * 40 }
  const foreA = rad(pose.arm + pose.elbow) + pitch
  const wr = { x: el.x + Math.sin(foreA) * 36, y: el.y + Math.cos(foreA) * 36 }
  // Thigh swings from horizontal (sitting) to vertical (standing).
  const thighA = rad(90 - pose.stand * 88)
  const knee = { x: hip.x + Math.sin(thighA) * 50, y: hip.y + Math.cos(thighA) * 50 }
  const shankA = rad(pose.knee * 76)
  const shankLen = 256 - 10 - knee.y > 20 ? Math.min(56, Math.max(20, (246 - knee.y) / Math.max(0.3, Math.cos(shankA)))) : 20
  const ankle = { x: knee.x + Math.sin(shankA) * Math.min(56, shankLen), y: knee.y + Math.cos(shankA) * Math.min(56, shankLen) }
  const armMoves = motion === 'arm-flexion' || motion === 'elbow-flexion' || motion === 'forward-reach'
  const legMoves = motion === 'knee-extension' || motion === 'sit-to-stand'
  const armC = armMoves ? MOVE : BODY
  const legC = legMoves ? MOVE : BODY
  return (
    <g strokeLinecap="round" strokeLinejoin="round" fill="none">
      <rect x="62" y="96" width="14" height="96" rx="7" fill={CHAIR} />
      <rect x="62" y="186" width="92" height="14" rx="7" fill={CHAIR} />
      <line x1="70" y1="200" x2="70" y2="252" stroke={CHAIR} strokeWidth="8" />
      <line x1="146" y1="200" x2="146" y2="252" stroke={CHAIR} strokeWidth="8" />

      <line x1={hip.x} y1={hip.y} x2={knee.x} y2={knee.y} stroke={legC} strokeWidth="22" />
      <line x1={knee.x} y1={knee.y} x2={ankle.x} y2={ankle.y} stroke={legC} strokeWidth="16" />
      <ellipse cx={ankle.x + 8} cy={ankle.y + 5} rx="13" ry="6" fill={legC} />
      <line x1={hip.x} y1={hip.y} x2={sh.x} y2={sh.y + 8} stroke={motion === 'sit-to-stand' ? MOVE : BODY} strokeWidth="44" />
      <circle cx={head.x} cy={head.y} r="20" fill={BODY} />
      <line x1={sh.x} y1={sh.y} x2={el.x} y2={el.y} stroke={armC} strokeWidth="16" />
      <line x1={el.x} y1={el.y} x2={wr.x} y2={wr.y} stroke={armC} strokeWidth="14" />
      <circle cx={wr.x} cy={wr.y} r="9" fill={armC} />
    </g>
  )
}

function Hands({ p }: { p: number }) {
  // Open and close: fingers lengthen and shorten.
  const open = envelope(p)
  const finger = (cx: number, cy: number, angle: number, len: number) => {
    const a = rad(angle)
    const l = len * (0.35 + open * 0.65)
    return <line x1={cx} y1={cy} x2={cx + Math.sin(a) * l} y2={cy - Math.cos(a) * l} stroke={MOVE} strokeWidth="11" strokeLinecap="round" />
  }
  const hand = (cx: number, flip: 1 | -1) => (
    <g>
      {[-28, -12, 3, 18].map((a, i) => (
        <g key={a}>{finger(cx + flip * (i * 9 - 14), 132, flip * a * 0.55, 46 - Math.abs(i - 1.3) * 5)}</g>
      ))}
      {finger(cx - flip * 26, 152, -flip * 58, 34)}
      <rect x={cx - 26} y={128} width={52} height={50} rx={16} fill={BODY} />
    </g>
  )
  return (
    <g>
      {hand(76, 1)}
      {hand(164, -1)}
      <rect x="20" y="186" width="200" height="10" rx="5" fill={CHAIR} />
    </g>
  )
}

/** Phase 0..1 of a repeating cycle, restarted whenever `restartKey` changes. */
function useCycle(periodMs: number, restartKey: unknown, paused: boolean): { phase: number; cycle: number } {
  const [state, setState] = useState<{ phase: number; cycle: number; key: unknown }>({ phase: 0, cycle: 0, key: restartKey })
  useEffect(() => {
    if (paused) return
    const start = performance.now()
    let raf = 0
    const loop = () => {
      const elapsed = performance.now() - start
      setState({ phase: (elapsed % periodMs) / periodMs, cycle: Math.floor(elapsed / periodMs), key: restartKey })
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [periodMs, restartKey, paused])
  // Paused, or restarted and not yet drawn once: the figure stands at the beginning.
  return paused || state.key !== restartKey ? START : state
}
const START = { phase: 0, cycle: 0 }

export function DemoFigure({ motion, periodMs, restartKey, paused = false }: FigureProps) {
  const { phase, cycle } = useCycle(periodMs, restartKey, paused)
  return (
    <svg className="st-figure" viewBox="0 0 240 260" role="img" aria-label="動作示意">
      {motion === 'fist-open-close' ? (
        <Hands p={phase} />
      ) : SIDE_MOTIONS.has(motion) ? (
        <Side pose={sidePose(motion, phase)} motion={motion} />
      ) : (
        <Front pose={frontPose(motion, phase, cycle)} motion={motion} />
      )}
    </svg>
  )
}
