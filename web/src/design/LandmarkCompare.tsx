import { clsx } from 'clsx'

/** Two figures side by side: where the hand reached then and now, against named parts of the body. No angles. */
export function LandmarkCompare({ levels, then, now, thenLabel, compact = false }: { levels: string[]; then: number; now: number; thenLabel: string; compact?: boolean }) {
  const top = levels.length - 1
  const y = (level: number) => 20 + ((top - level) / top) * 120
  const figure = (level: number, label: string, x: number, strong: boolean) => (
    <g transform={`translate(${x} 0)`}>
      <text x="0" y="10" textAnchor="middle" className="lm-label" style={{ fontWeight: 750 }}>{label}</text>
      {/* head, trunk, the raised arm */}
      <circle cx="0" cy={y(top) + 10} r="11" className="lm-body" />
      <path d={`M0 ${y(top) + 21} V${y(0) + 26}`} className="lm-body" />
      <path d={`M0 ${y(2)} L26 ${y(level)}`} className={strong ? 'lm-arm lm-arm-now' : 'lm-arm'} />
      <circle cx="26" cy={y(level)} r={strong ? 8 : 6} className={strong ? 'lm-dot lm-dot-now' : 'lm-dot'} />
      <text x="0" y={y(0) + 46} textAnchor="middle" className="lm-label">{levels[level]}</text>
    </g>
  )
  const lines = [...new Set([then, now])]
  return (
    <svg viewBox="0 0 240 190" className={clsx('lm-compare', compact && 'lm-compact')} role="img" aria-label={`${thenLabel}到${levels[then]}，現在到${levels[now]}`}>
      {lines.map((l) => (
        <line key={l} x1="14" x2="226" y1={y(l)} y2={y(l)} className="lm-line" />
      ))}
      {figure(then, thenLabel, 64, false)}
      {figure(now, '現在', 168, true)}
    </svg>
  )
}
