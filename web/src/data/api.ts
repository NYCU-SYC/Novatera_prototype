/**
 * The one place the web app talks to the API.
 *
 * Three kinds of caller sign in three different ways, and each keeps its own
 * credential under its own key: staff (a session token), a station (a device
 * token) and a family device (a device token). They never share storage.
 */
export type Realm = 'staff' | 'station' | 'family'

const KEYS: Record<Realm, string> = { staff: 'nv.staff', station: 'nv.station', family: 'nv.family' }
const memory = new Map<string, string>()

function store(): Storage | null {
  try {
    return window.localStorage
  } catch {
    return null
  }
}

export const credentials = {
  get(realm: Realm): string | null {
    try {
      return store()?.getItem(KEYS[realm]) ?? memory.get(KEYS[realm]) ?? null
    } catch {
      return memory.get(KEYS[realm]) ?? null
    }
  },
  set(realm: Realm, token: string | null): void {
    if (token === null) memory.delete(KEYS[realm])
    else memory.set(KEYS[realm], token)
    try {
      if (token === null) store()?.removeItem(KEYS[realm])
      else store()?.setItem(KEYS[realm], token)
    } catch {
      /* private browsing: the token lives for this tab only */
    }
  },
}

export type ApiProblem = 'offline' | 'signedOut' | 'forbidden' | 'notFound' | 'conflict' | 'invalid' | 'tooMany' | 'server'

export class ApiError extends Error {
  constructor(
    readonly problem: ApiProblem,
    message: string,
    readonly status: number,
    /** Structured detail from the API, when it sent one (for example a pre-publish check). */
    readonly detail: Record<string, unknown> | null = null,
  ) {
    super(message)
  }
}

const PROBLEMS: Record<number, ApiProblem> = { 401: 'signedOut', 403: 'forbidden', 404: 'notFound', 409: 'conflict', 413: 'invalid', 422: 'invalid', 429: 'tooMany' }
const FALLBACK: Record<ApiProblem, string> = {
  offline: '連不上伺服器。請確認網路後再試一次。',
  signedOut: '登入已過期，請重新登入。',
  forbidden: '您的帳號沒有這項權限。',
  notFound: '找不到這筆資料。',
  conflict: '現在不能這樣做。',
  invalid: '資料有誤，請檢查後再試。',
  tooMany: '嘗試太多次，請稍後再試。',
  server: '系統發生問題，請稍後再試。',
}

type Listener = (realm: Realm) => void
const signedOutListeners = new Set<Listener>()
export function onSignedOut(cb: Listener): () => void {
  signedOutListeners.add(cb)
  return () => signedOutListeners.delete(cb)
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  body?: unknown
  /** Raw body (a file or bytes) instead of JSON. */
  raw?: BodyInit
  realm?: Realm
  signal?: AbortSignal
  timeoutMs?: number
}

export async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const realm = opts.realm ?? 'staff'
  const headers: Record<string, string> = {}
  const token = credentials.get(realm)
  if (token) headers.Authorization = `Bearer ${token}`
  let body: BodyInit | undefined
  if (opts.raw !== undefined) body = opts.raw
  else if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(opts.body)
  }
  const timeout = AbortSignal.timeout(opts.timeoutMs ?? 20_000)
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout
  let res: Response
  try {
    res = await fetch(`/api/v1${path}`, { method: opts.method ?? (body === undefined ? 'GET' : 'POST'), headers, body, signal })
  } catch (e) {
    if (opts.signal?.aborted) throw e
    throw new ApiError('offline', FALLBACK.offline, 0)
  }
  if (res.ok) {
    const type = res.headers.get('content-type') ?? ''
    if (type.includes('application/json')) return (await res.json()) as T
    return res as unknown as T
  }
  const problem: ApiProblem = PROBLEMS[res.status] ?? 'server'
  let message = FALLBACK[problem]
  let detail: Record<string, unknown> | null = null
  try {
    const data = (await res.json()) as { detail?: unknown }
    if (typeof data.detail === 'string') message = data.detail
    else if (data.detail && typeof data.detail === 'object' && !Array.isArray(data.detail)) {
      detail = data.detail as Record<string, unknown>
      if (typeof detail.message === 'string') message = detail.message
    }
  } catch {
    /* not JSON: keep the plain message */
  }
  if (problem === 'signedOut' && token) {
    credentials.set(realm, null)
    for (const cb of signedOutListeners) cb(realm)
  }
  throw new ApiError(problem, message, res.status, detail)
}

export const api = {
  get: <T>(path: string, realm: Realm = 'staff', signal?: AbortSignal) => request<T>(path, { realm, signal }),
  post: <T>(path: string, body?: unknown, realm: Realm = 'staff') => request<T>(path, { method: 'POST', body: body ?? {}, realm }),
  put: <T>(path: string, body: unknown, realm: Realm = 'staff') => request<T>(path, { method: 'PUT', body, realm }),
  patch: <T>(path: string, body: unknown, realm: Realm = 'staff') => request<T>(path, { method: 'PATCH', body, realm }),
  del: <T>(path: string, realm: Realm = 'staff') => request<T>(path, { method: 'DELETE', realm }),
}

/** Fetches something that needs the caller's credential (a photo, a CSV) and hands back a local object URL. */
export async function fetchBlobUrl(path: string, realm: Realm = 'staff'): Promise<string> {
  const res = await request<Response>(path.replace(/^\/api\/v1/, ''), { realm })
  return URL.createObjectURL(await res.blob())
}

export async function download(path: string, filename: string): Promise<void> {
  const url = await fetchBlobUrl(path)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
