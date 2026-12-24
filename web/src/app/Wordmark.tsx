import { clsx } from 'clsx'

/**
 * The NOVATERA name set in type, with a leaf mark drawn here. This is a
 * placeholder for the brand's own logo file, which has not been supplied yet.
 */
export function Wordmark({ className, compact = false }: { className?: string; compact?: boolean }) {
  return (
    <span className={clsx('inline-flex items-center gap-2 font-[700] tracking-[0.14em]', className)}>
      <svg viewBox="0 0 24 24" className="size-6 shrink-0" aria-hidden>
        <path d="M4 20c0-9 5-15 16-16-1 11-7 16-16 16Z" fill="var(--color-leaf-500)" />
        <path d="M4 20c3-6 7-9 12-11" fill="none" stroke="var(--color-paper)" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
      {compact ? null : <span className="text-lg leading-none">NOVATERA</span>}
    </span>
  )
}
