import { createReconnectingSocket, ReconnectingSocket, ReconnectingSocketOptions, SocketStatus } from '../net/reconnectingSocket'

export interface MiniTicker {
  symbol: string
  price: number
  /** 24시간 등락률 (%) */
  changePct: number
  quoteVolume: number
  eventTs: number
  receivedAt: number
}

export interface BinanceMiniTickerOptions {
  url?: string
  socket?: Pick<ReconnectingSocketOptions, 'WebSocketImpl' | 'windowTarget' | 'documentTarget' | 'backoffMs' | 'random'>
}

// 구 /ws 경로는 연결만 되고 시세가 오지 않아 /market/ws를 쓴다 (2026-12-22 실측)
const DEFAULT_URL = 'wss://fstream.binance.com/market/ws/!miniTicker@arr'

export function createBinanceMiniTicker (options: BinanceMiniTickerOptions = {}) {
  const listeners = new Set<(rows: MiniTicker[]) => void>()
  const cache = new Map<string, MiniTicker>()
  const reconnectListeners = new Map<object, () => void>()
  let socket: ReconnectingSocket | null = null

  const handleMessage = (data: unknown): void => {
    let rows: any
    try {
      rows = JSON.parse(String(data))
    } catch {
      return
    }
    if (!Array.isArray(rows)) return
    const receivedAt = Date.now()
    const out: MiniTicker[] = []
    for (const r of rows) {
      const price = parseFloat(r?.c)
      const open = parseFloat(r?.o)
      if (!r?.s || !Number.isFinite(price) || !(open > 0)) continue
      const ticker = {
        symbol: r.s as string,
        price,
        changePct: ((price - open) / open) * 100,
        quoteVolume: parseFloat(r.q) || 0,
        eventTs: Number(r.E) || receivedAt,
        receivedAt
      }
      cache.set(ticker.symbol, ticker)
      out.push(ticker)
    }
    if (out.length > 0) listeners.forEach(listener => listener(out))
  }

  return {
    subscribe (listener: (rows: MiniTicker[]) => void, onReconnected?: () => void): () => void {
      const entry = (rows: MiniTicker[]) => listener(rows)
      listeners.add(entry)
      if (onReconnected) reconnectListeners.set(entry, onReconnected)
      if (!socket) {
        socket = createReconnectingSocket({
          ...options.socket,
          url: options.url ?? DEFAULT_URL,
          staleTimeoutMs: 30_000,
          onMessage: handleMessage,
          onReconnected: () => reconnectListeners.forEach(fn => fn())
        })
      }
      return () => {
        if (!listeners.delete(entry)) return
        reconnectListeners.delete(entry)
        if (listeners.size === 0) {
          socket?.close()
          socket = null
        }
      }
    },
    getTicker (symbol: string, maxAgeMs = 10_000): MiniTicker | undefined {
      const ticker = cache.get(symbol)
      return ticker && Date.now() - ticker.receivedAt < maxAgeMs ? ticker : undefined
    },
    status: (): SocketStatus => socket?.status() ?? 'closed',
    lastMessageAt: (): number => socket?.lastMessageAt() ?? 0
  }
}

export type BinanceMiniTickerStream = ReturnType<typeof createBinanceMiniTicker>

export const binanceMiniTicker: BinanceMiniTickerStream = createBinanceMiniTicker()
