/**
 * The live channel to the API: a WebSocket that signs in with its first
 * message, answers nothing it does not understand, and reconnects by itself
 * with a growing pause. Callers are told when the link goes up or down so
 * they can say so on screen.
 */
export type LiveState = 'connecting' | 'online' | 'offline'

export class LiveLink {
  state: LiveState = 'connecting'
  private ws: WebSocket | null = null
  private closed = false
  private retry = 0
  private timer: ReturnType<typeof setTimeout> | null = null
  private ping: ReturnType<typeof setInterval> | null = null
  private handlers = new Set<(msg: Record<string, unknown>) => void>()
  private stateHandlers = new Set<(s: LiveState) => void>()

  constructor(
    private readonly path: '/ws/station' | '/ws/staff',
    private readonly token: () => string | null,
  ) {}

  connect(): void {
    this.closed = false
    this.open()
  }

  close(): void {
    this.closed = true
    if (this.timer) clearTimeout(this.timer)
    if (this.ping) clearInterval(this.ping)
    this.ws?.close()
    this.ws = null
  }

  send(msg: Record<string, unknown>): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN || this.state !== 'online') return false
    this.ws.send(JSON.stringify(msg))
    return true
  }

  on(cb: (msg: Record<string, unknown>) => void): () => void {
    this.handlers.add(cb)
    return () => this.handlers.delete(cb)
  }

  onState(cb: (s: LiveState) => void): () => void {
    this.stateHandlers.add(cb)
    cb(this.state)
    return () => this.stateHandlers.delete(cb)
  }

  private set(state: LiveState): void {
    if (this.state === state) return
    this.state = state
    for (const cb of this.stateHandlers) cb(state)
  }

  private open(): void {
    const token = this.token()
    if (!token || this.closed) return
    const proto = window.location.protocol === 'https:' ? 'wss' : 'ws'
    const ws = new WebSocket(`${proto}://${window.location.host}${this.path}`)
    this.ws = ws
    ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', token }))
    ws.onmessage = (e) => {
      let msg: Record<string, unknown>
      try {
        msg = JSON.parse(String(e.data)) as Record<string, unknown>
      } catch {
        return
      }
      // The server's first message after a good sign-in is `ready` (stations) or `snapshot` (staff).
      if (msg.type === 'ready' || msg.type === 'snapshot') {
        this.retry = 0
        this.set('online')
        if (this.ping) clearInterval(this.ping)
        this.ping = setInterval(() => this.send({ type: 'ping' }), 20_000)
      }
      if (msg.type === 'pong') return
      for (const cb of this.handlers) cb(msg)
    }
    ws.onclose = () => {
      if (this.ping) clearInterval(this.ping)
      if (this.ws !== ws) return
      this.ws = null
      this.set('offline')
      if (this.closed) return
      const wait = Math.min(15_000, 1000 * 2 ** this.retry++)
      this.timer = setTimeout(() => this.open(), wait)
    }
    ws.onerror = () => ws.close()
  }
}
