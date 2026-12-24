/**
 * The live channel to the API: a WebSocket that signs in with its first
 * message, answers nothing it does not understand, and reconnects by itself
 * with a growing pause. Callers are told when the link goes up or down so
 * they can say so on screen.
 *
 * A connection can die without closing: the Wi-Fi drops, a cable is pulled,
 * and the socket goes on looking open for minutes while nothing gets
 * through. So the link asks the server for a sign of life every few seconds
 * and treats a question left unanswered as the connection being gone.
 */
export type LiveState = 'connecting' | 'online' | 'offline'

const PING_EVERY_MS = 5000
/** A ping still unanswered after this long means nothing is getting through. */
const DEAD_AFTER_MS = 8000

export class LiveLink {
  state: LiveState = 'connecting'
  private ws: WebSocket | null = null
  private closed = false
  private retry = 0
  private timer: ReturnType<typeof setTimeout> | null = null
  private ping: ReturnType<typeof setInterval> | null = null
  private handlers = new Set<(msg: Record<string, unknown>) => void>()
  private stateHandlers = new Set<(s: LiveState) => void>()
  private heardAt = 0
  private askedAt = 0
  private readonly onOffline = () => {
    if (this.ws) this.lost(this.ws)
  }
  private readonly onOnline = () => {
    // The device says the network is back: try now, not at the end of the pause.
    if (this.closed || this.ws) return
    if (this.timer) clearTimeout(this.timer)
    this.retry = 0
    this.open()
  }

  constructor(
    private readonly path: '/ws/station' | '/ws/staff',
    private readonly token: () => string | null,
  ) {}

  connect(): void {
    this.closed = false
    window.addEventListener('offline', this.onOffline)
    window.addEventListener('online', this.onOnline)
    this.open()
  }

  close(): void {
    this.closed = true
    window.removeEventListener('offline', this.onOffline)
    window.removeEventListener('online', this.onOnline)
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
      this.heardAt = Date.now()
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
        this.askedAt = 0
        this.ping = setInterval(() => {
          // Judged by the last question actually asked, not by the clock alone: a page in the background
          // has its timers slowed to a crawl, and that must not look like a dead connection.
          if (this.askedAt > this.heardAt && Date.now() - this.askedAt > DEAD_AFTER_MS) {
            this.lost(ws)
            return
          }
          if (this.askedAt <= this.heardAt && this.send({ type: 'ping' })) this.askedAt = Date.now()
        }, PING_EVERY_MS)
      }
      if (msg.type === 'pong') return
      for (const cb of this.handlers) cb(msg)
    }
    ws.onclose = () => this.lost(ws)
    ws.onerror = () => ws.close()
  }

  /** The connection is gone, whether it closed or just went quiet. Say so, and try again after a pause. */
  private lost(ws: WebSocket): void {
    if (this.ws !== ws) return
    if (this.ping) clearInterval(this.ping)
    ws.onclose = null
    ws.onmessage = null
    ws.onerror = null
    try {
      ws.close()
    } catch {
      // Already closing.
    }
    this.ws = null
    this.set('offline')
    if (this.closed) return
    const wait = Math.min(15_000, 1000 * 2 ** this.retry++)
    this.timer = setTimeout(() => this.open(), wait)
  }
}
