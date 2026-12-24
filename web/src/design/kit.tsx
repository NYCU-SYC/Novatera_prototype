/**
 * Shared controls for the hand-held and desktop surfaces (staff app, therapist
 * console, family view). The station has its own, larger system.
 *
 * Rules these components hold to:
 *  - every state is said in words, never by colour alone;
 *  - every control is at least 44 px tall (48 px in the staff app's `lg` size);
 *  - loading, empty, failed, offline and no-permission each have one shared look.
 */
import { clsx } from 'clsx'
import { AlertTriangle, CheckCircle2, CloudOff, Info, Loader2, Lock, RotateCw, X } from 'lucide-react'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react'
import { ApiError } from '@/data/api'

// ------------------------------------------------------------------ buttons

type ButtonTone = 'primary' | 'quiet' | 'danger' | 'ghost'

const BUTTON_TONES: Record<ButtonTone, string> = {
  primary: 'bg-ink-800 text-white hover:bg-ink-700 active:bg-ink-900 disabled:bg-fog-200 disabled:text-fog-600',
  quiet: 'bg-white text-ink-800 border border-ink-200 hover:border-ink-400 hover:bg-ink-50 disabled:text-fog-500 disabled:border-fog-200',
  danger: 'bg-vermilion-600 text-white hover:bg-vermilion-700 disabled:bg-fog-200 disabled:text-fog-600',
  ghost: 'text-ink-700 hover:bg-ink-100 disabled:text-fog-500',
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  tone?: ButtonTone
  size?: 'md' | 'lg'
  busy?: boolean
  icon?: ReactNode
}

export function Button({ tone = 'quiet', size = 'md', busy = false, icon, className, children, disabled, ...rest }: ButtonProps) {
  return (
    <button
      type="button"
      {...rest}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      className={clsx(
        'inline-flex items-center justify-center gap-2 rounded-md font-[600] transition-colors duration-150 disabled:cursor-not-allowed select-none',
        size === 'lg' ? 'min-h-14 px-6 text-lg' : 'min-h-11 px-4 text-sm',
        BUTTON_TONES[tone],
        className,
      )}
    >
      {busy ? <Loader2 className="size-[1.1em] animate-spin" aria-hidden /> : icon}
      {children}
    </button>
  )
}

// ------------------------------------------------------------------ form fields

export function Field({ label, hint, error, children, className }: { label: string; hint?: ReactNode; error?: string | null; children: (id: string) => ReactNode; className?: string }) {
  const id = useId()
  return (
    <div className={clsx('flex flex-col gap-1.5', className)}>
      <label htmlFor={id} className="text-sm font-[600] text-ink-700">
        {label}
      </label>
      {children(id)}
      {error ? (
        <p role="alert" className="flex items-start gap-1.5 text-sm text-vermilion-700">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
          {error}
        </p>
      ) : hint ? (
        <p className="text-xs text-ink-500">{hint}</p>
      ) : null}
    </div>
  )
}

const CONTROL = 'rounded-md border border-ink-200 bg-white px-3 text-base text-ink-900 placeholder:text-ink-400 hover:border-ink-400 disabled:bg-fog-100 disabled:text-fog-600'
/** Controls fill their container unless the caller gives them a width of their own. */
const fill = (className?: string) => (/(^|\s)!?w-/.test(className ?? '') ? '' : 'w-full')

export function TextInput({ className, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...rest} className={clsx(CONTROL, fill(className), 'min-h-11', className)} />
}

export function TextArea({ className, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...rest} className={clsx(CONTROL, fill(className), 'py-2.5 leading-relaxed', className)} />
}

export function Select({ className, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select {...rest} className={clsx(CONTROL, fill(className), 'min-h-11 pr-8', className)}>
      {children}
    </select>
  )
}

export function Switch({ checked, onChange, label, disabled, describedBy }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean; describedBy?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      aria-describedby={describedBy}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={clsx(
        'relative inline-flex h-8 w-[4.5rem] shrink-0 items-center rounded-full border px-1 text-xs font-[650] transition-colors disabled:cursor-not-allowed disabled:opacity-55',
        checked ? 'justify-start border-leaf-700 bg-leaf-700 text-white' : 'justify-end border-ink-300 bg-ink-100 text-ink-600',
      )}
    >
      <span className={clsx('px-1.5', checked ? 'order-1' : 'order-2')}>{checked ? '開' : '關'}</span>
      <span className={clsx('size-6 rounded-full bg-white shadow-raise', checked ? 'order-2 ml-auto' : 'order-1 mr-auto')} aria-hidden />
    </button>
  )
}

/** A small set of choices where all options stay visible. */
export function Segmented<T extends string>({ value, options, onChange, label, disabled, size = 'md' }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; label: string; disabled?: boolean; size?: 'md' | 'lg' }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-md border border-ink-200 bg-ink-50 p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          disabled={disabled}
          onClick={() => onChange(o.value)}
          className={clsx(
            'whitespace-nowrap rounded-[5px] px-3.5 font-[600] transition-colors disabled:cursor-not-allowed',
            size === 'lg' ? 'min-h-12 text-base' : 'min-h-10 text-sm',
            o.value === value ? 'bg-white text-ink-900 shadow-raise' : 'text-ink-600 hover:text-ink-900',
            disabled && o.value !== value && 'opacity-50',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

// ------------------------------------------------------------------ status

export type Tone = 'neutral' | 'good' | 'adjust' | 'stop' | 'unclear' | 'info'

const TAG_TONES: Record<Tone, string> = {
  neutral: 'bg-ink-100 text-ink-700',
  good: 'bg-leaf-100 text-leaf-800',
  adjust: 'bg-persimmon-100 text-persimmon-700',
  stop: 'bg-vermilion-100 text-vermilion-700',
  unclear: 'bg-fog-100 text-fog-600',
  info: 'bg-mist text-ink-700 border border-ink-200',
}

export function Tag({ tone = 'neutral', children, className }: { tone?: Tone; children: ReactNode; className?: string }) {
  return <span className={clsx('inline-flex items-center gap-1 whitespace-nowrap rounded-sm px-2 py-0.5 text-xs font-[650]', TAG_TONES[tone], className)}>{children}</span>
}

/** Marks a feature or a number that has not been through validation with real users. */
export function Unvalidated({ label = '尚未驗證' }: { label?: string }) {
  return (
    <Tag tone="adjust">
      <Info className="size-3.5" aria-hidden />
      {label}
    </Tag>
  )
}

/** Shown on every screen while the organisation runs on demonstration data. */
export function DemoStrip({ children }: { children?: ReactNode }) {
  return (
    <div role="note" className="flex items-center justify-center gap-2 bg-persimmon-100 px-4 py-1.5 text-center text-sm font-[600] text-persimmon-700">
      <Info className="size-4 shrink-0" aria-hidden />
      <span>示範模式：畫面上的個案與紀錄都是虛構的示範資料。{children}</span>
    </div>
  )
}

export function Notice({ tone = 'info', title, children, action }: { tone?: Tone; title?: string; children?: ReactNode; action?: ReactNode }) {
  const Icon = tone === 'stop' || tone === 'adjust' ? AlertTriangle : tone === 'good' ? CheckCircle2 : Info
  const tones: Record<Tone, string> = {
    neutral: 'border-ink-200 bg-white text-ink-800',
    info: 'border-ink-200 bg-mist text-ink-800',
    good: 'border-leaf-300 bg-leaf-50 text-leaf-800',
    adjust: 'border-persimmon-500/40 bg-persimmon-50 text-persimmon-700',
    stop: 'border-vermilion-600/40 bg-vermilion-50 text-vermilion-700',
    unclear: 'border-fog-200 bg-fog-100 text-fog-600',
  }
  return (
    <div className={clsx('flex items-start gap-3 rounded-md border px-4 py-3 text-sm', tones[tone])}>
      <Icon className="mt-0.5 size-5 shrink-0" aria-hidden />
      <div className="min-w-0 flex-1">
        {title ? <p className="font-[650]">{title}</p> : null}
        {children ? <div className={clsx(title && 'mt-0.5', 'leading-relaxed')}>{children}</div> : null}
      </div>
      {action}
    </div>
  )
}

// ------------------------------------------------------------------ the five non-happy states, one look

export function Spinner({ label = '載入中' }: { label?: string }) {
  return (
    <div role="status" className="flex items-center justify-center gap-3 py-16 text-ink-600">
      <Loader2 className="size-5 animate-spin" aria-hidden />
      <span className="text-sm">{label}</span>
    </div>
  )
}

export function StatePanel({ kind, title, detail, action }: { kind: 'empty' | 'error' | 'offline' | 'forbidden' | 'done'; title: string; detail?: ReactNode; action?: ReactNode }) {
  const Icon = { empty: Info, error: AlertTriangle, offline: CloudOff, forbidden: Lock, done: CheckCircle2 }[kind]
  const tone = { empty: 'text-ink-500', error: 'text-vermilion-600', offline: 'text-fog-600', forbidden: 'text-ink-500', done: 'text-leaf-600' }[kind]
  return (
    <div role={kind === 'error' ? 'alert' : 'status'} className="mx-auto flex max-w-md flex-col items-center gap-3 px-6 py-14 text-center">
      <Icon className={clsx('size-8', tone)} aria-hidden />
      <p className="text-lg font-[650] text-ink-900">{title}</p>
      {detail ? <p className="text-sm leading-relaxed text-ink-600">{detail}</p> : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  )
}

/** Renders the right panel for a failed request: offline, signed out, not allowed, or broken. */
export function Problem({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const e = error instanceof ApiError ? error : null
  const retry = onRetry ? (
    <Button onClick={onRetry} icon={<RotateCw className="size-4" aria-hidden />}>
      再試一次
    </Button>
  ) : undefined
  if (e?.problem === 'offline') return <StatePanel kind="offline" title="現在連不上伺服器" detail="請確認這台裝置的網路。已經在進行的訓練不受影響，訓練站的警報聲仍然有效。" action={retry} />
  if (e?.problem === 'forbidden') return <StatePanel kind="forbidden" title="您的帳號看不到這一頁" detail={e.message} />
  if (e?.problem === 'notFound') return <StatePanel kind="empty" title="找不到這筆資料" detail="它可能已被封存，或連結不正確。" />
  return <StatePanel kind="error" title="沒有載入成功" detail={e?.message ?? '系統發生問題，請稍後再試。'} action={retry} />
}

interface QueryLike<T> {
  data: T | undefined
  error: unknown
  isPending: boolean
  isFetching?: boolean
  refetch: () => unknown
}

/** One wrapper for "loading, failed, or here is the data", so every page handles them the same way. */
export function Loaded<T>({ query, children, label }: { query: QueryLike<T>; children: (data: T) => ReactNode; label?: string }) {
  if (query.data !== undefined) return <>{children(query.data)}</>
  if (query.isPending) return <Spinner label={label} />
  return <Problem error={query.error} onRetry={() => void query.refetch()} />
}

// ------------------------------------------------------------------ dialog

export function Dialog({ open, onClose, title, children, footer, wide }: { open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  useEffect(() => {
    const el = ref.current
    if (!el) return
    if (open && !el.open) el.showModal()
    if (!open && el.open) el.close()
  }, [open])
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === ref.current) onClose()
      }}
      className={clsx(
        'm-auto w-[calc(100vw-2rem)] rounded-lg bg-white p-0 text-ink-800 shadow-overlay backdrop:bg-ink-950/45 open:animate-[nv-sheet-in_180ms_var(--ease-soft)]',
        wide ? 'max-w-3xl' : 'max-w-lg',
      )}
    >
      {open ? (
        <div className="flex max-h-[calc(100dvh-4rem)] flex-col">
          <header className="flex items-start justify-between gap-4 border-b border-ink-100 px-6 py-4">
            <h2 id={titleId} className="text-xl">
              {title}
            </h2>
            <button type="button" onClick={onClose} aria-label="關閉" className="-mr-2 grid size-10 place-items-center rounded-md text-ink-600 hover:bg-ink-100">
              <X className="size-5" aria-hidden />
            </button>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">{children}</div>
          {footer ? <footer className="flex flex-wrap justify-end gap-3 border-t border-ink-100 px-6 py-4">{footer}</footer> : null}
        </div>
      ) : null}
    </dialog>
  )
}

// ------------------------------------------------------------------ toasts

interface Toast {
  id: number
  tone: 'good' | 'stop' | 'info'
  text: string
}
const ToastContext = createContext<(text: string, tone?: Toast['tone']) => void>(() => undefined)

export function ToastHost({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([])
  const next = useRef(1)
  const push = useCallback((text: string, tone: Toast['tone'] = 'good') => {
    const id = next.current++
    setToasts((t) => [...t.slice(-2), { id, tone, text }])
    // Failures stay longer: they usually ask the person to do something.
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), tone === 'stop' ? 8000 : 4000)
  }, [])
  return (
    <ToastContext.Provider value={push}>
      {children}
      <div aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-5 z-50 flex flex-col items-center gap-2 px-4">
        {toasts.map((t) => (
          <div
            key={t.id}
            role={t.tone === 'stop' ? 'alert' : 'status'}
            className={clsx(
              'pointer-events-auto flex max-w-xl items-start gap-2.5 rounded-md px-4 py-3 text-sm font-[550] shadow-overlay animate-[nv-fade-in_160ms_var(--ease-soft)]',
              t.tone === 'stop' ? 'bg-vermilion-700 text-white' : 'bg-ink-900 text-white',
            )}
          >
            {t.tone === 'stop' ? <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden /> : <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-leaf-300" aria-hidden />}
            {t.text}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  )
}

export function useToast() {
  const push = useContext(ToastContext)
  return useMemo(
    () => ({
      done: (text: string) => push(text, 'good'),
      fail: (error: unknown) => push(error instanceof Error ? error.message : '沒有成功，請再試一次。', 'stop'),
    }),
    [push],
  )
}

// ------------------------------------------------------------------ small layout pieces

export function PageTitle({ title, sub, actions }: { title: string; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div className="min-w-0">
        <h1 className="text-2xl text-ink-900">{title}</h1>
        {sub ? <p className="mt-1 text-sm text-ink-600">{sub}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  )
}

export function Avatar({ name, src, size = 44 }: { name: string; src?: string | null; size?: number }) {
  // Without a photo, the last character of the form of address stands in: 王伯伯 → 伯 would be ambiguous, so the first is used.
  return src ? (
    <img src={src} alt="" width={size} height={size} className="shrink-0 rounded-full object-cover" style={{ width: size, height: size }} />
  ) : (
    <span aria-hidden className="grid shrink-0 place-items-center rounded-full bg-ink-100 font-[650] text-ink-700" style={{ width: size, height: size, fontSize: size * 0.42 }}>
      {name.slice(0, 1)}
    </span>
  )
}
