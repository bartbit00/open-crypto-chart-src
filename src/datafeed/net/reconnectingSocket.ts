export type SocketStatus = 'connecting' | 'open' | 'reconnecting' | 'closed'

export interface EventTargetLike {
  addEventListener (type: string, listener: () => void): void
  removeEventListener (type: string, listener: () => void): void
}

export interface ReconnectingSocketOptions {
  url: string
  WebSocketImpl?: any
  binaryType?: 'arraybuffer' | 'blob'
  backoffMs?: number[]
  jitter?: number
  random?: () => number
  heartbeat?: { intervalMs: number, message: string }
  /** 이 시간 동안 수신이 없으면 죽은 연결로 보고 다시 붙는다 */
  staleTimeoutMs?: number
  windowTarget?: EventTargetLike
  documentTarget?: EventTargetLike & { visibilityState?: string }
  onOpen?: (send: (data: string) => void) => void
  onMessage: (data: any) => void
  onReconnected?: () => void
  /** 첫 연결을 이만큼 늦춘다 (직전 페이지의 실패 쿨다운) */
  initialDelayMs?: number
  onRetryScheduled?: (delayMs: number) => void
}

export interface ReconnectingSocket {
  send (data: string): boolean
  close (): void
  status (): SocketStatus
  lastMessageAt (): number
  /** 첫 연결을 미루는 중이면 남은 시간, 아니면 0 */
  deferredRemainingMs (): number
}

const DEFAULT_BACKOFF = [1000, 2000, 5000, 10_000, 30_000]

export function createReconnectingSocket (options: ReconnectingSocketOptions): ReconnectingSocket {
  const Impl = options.WebSocketImpl ?? (typeof WebSocket !== 'undefined' ? WebSocket : undefined)
  const backoff = options.backoffMs ?? DEFAULT_BACKOFF
  const jitter = options.jitter ?? 0.2
  const random = options.random ?? Math.random
  const windowTarget = options.windowTarget ?? (typeof window !== 'undefined' ? window : undefined)
  const documentTarget = options.documentTarget ?? (typeof document !== 'undefined' ? document : undefined)

  let ws: any = null
  let status: SocketStatus = Impl ? 'connecting' : 'closed'
  let closed = !Impl
  let attempts = 0
  let needsResync = false
  let deferred = false
  let deferredUntil = 0
  let lastMessageAt = 0
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null
  let staleTimer: ReturnType<typeof setTimeout> | null = null

  const clearTimers = (): void => {
    if (reconnectTimer) clearTimeout(reconnectTimer)
    if (heartbeatTimer) clearInterval(heartbeatTimer)
    if (staleTimer) clearTimeout(staleTimer)
    reconnectTimer = null
    heartbeatTimer = null
    staleTimer = null
  }

  const detach = (): void => {
    const old = ws
    ws = null
    if (!old) return
    old.onopen = null
    old.onmessage = null
    old.onclose = null
    old.onerror = null
    try {
      old.close()
    } catch {
      // ignore
    }
  }

  const send = (data: string): boolean => {
    if (!ws || status !== 'open') return false
    try {
      ws.send(data)
      return true
    } catch {
      return false
    }
  }

  const armStaleTimer = (): void => {
    if (!options.staleTimeoutMs) return
    if (staleTimer) clearTimeout(staleTimer)
    staleTimer = setTimeout(reconnectNow, options.staleTimeoutMs)
  }

  const scheduleReconnect = (): void => {
    clearTimers()
    detach()
    status = 'reconnecting'
    needsResync = true
    const base = backoff[Math.min(attempts, backoff.length - 1)]
    attempts += 1
    const delay = Math.round(base * (1 + (random() * 2 - 1) * jitter))
    reconnectTimer = setTimeout(connect, delay)
    options.onRetryScheduled?.(delay)
  }

  const connect = (): void => {
    if (closed) return
    deferred = false
    clearTimers()
    detach()
    let socket: any
    try {
      socket = new Impl(options.url)
    } catch {
      scheduleReconnect()
      return
    }
    ws = socket
    if (options.binaryType) socket.binaryType = options.binaryType
    armStaleTimer()

    socket.onopen = () => {
      status = 'open'
      lastMessageAt = Date.now()
      if (options.heartbeat) {
        const { intervalMs, message } = options.heartbeat
        heartbeatTimer = setInterval(() => { send(message) }, intervalMs)
      }
      options.onOpen?.(data => { send(data) })
      if (needsResync) {
        needsResync = false
        options.onReconnected?.()
      }
    }
    socket.onmessage = (event: { data: unknown }) => {
      attempts = 0
      lastMessageAt = Date.now()
      armStaleTimer()
      options.onMessage(event.data)
    }
    socket.onclose = () => {
      if (!closed) scheduleReconnect()
    }
    socket.onerror = () => {
      // onclose에서 재연결
    }
  }

  function reconnectNow (): void {
    if (closed) return
    attempts = 0
    needsResync = true
    status = 'reconnecting'
    connect()
  }

  // 네트워크가 바뀌면 OPEN으로 보이는 소켓도 죽어 있을 수 있어 항상 새로 붙는다
  const onOnline = (): void => { reconnectNow() }
  const onVisibility = (): void => {
    if (documentTarget?.visibilityState === 'hidden' || deferred) return
    const stale = options.staleTimeoutMs !== undefined && Date.now() - lastMessageAt > options.staleTimeoutMs
    if (status !== 'open' || stale) reconnectNow()
  }

  if (!closed) {
    windowTarget?.addEventListener('online', onOnline)
    documentTarget?.addEventListener('visibilitychange', onVisibility)
    if (options.initialDelayMs && options.initialDelayMs > 0) {
      deferred = true
      deferredUntil = Date.now() + options.initialDelayMs
      reconnectTimer = setTimeout(connect, options.initialDelayMs)
    } else {
      connect()
    }
  }

  return {
    send,
    status: () => status,
    lastMessageAt: () => lastMessageAt,
    deferredRemainingMs: () => deferred && !closed ? Math.max(0, deferredUntil - Date.now()) : 0,
    close () {
      if (closed) return
      closed = true
      status = 'closed'
      clearTimers()
      detach()
      windowTarget?.removeEventListener('online', onOnline)
      documentTarget?.removeEventListener('visibilitychange', onVisibility)
    }
  }
}
