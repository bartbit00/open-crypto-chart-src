import { ExtendedKLineData } from '../../types'
import { MARKET_CAPABILITIES } from '../marketCapabilities'
import { createReconnectingSocket, ReconnectingSocket, ReconnectingSocketOptions, SocketStatus } from '../net/reconnectingSocket'
import { readCachedUpbitTicker, UPBIT_TICKER_TTL_MS, upbitWsCooldown, writeCachedUpbitTickers } from '../net/upbitSession'

export interface UpbitTicker {
  code: string
  price: number
  /** 전일 종가 대비 (%) */
  changePct: number
  accTradePrice24h: number
  tradeVolume: number
  tradeTs: number
  receivedAt: number
  isSnapshot: boolean
}

export interface UpbitLiveOptions {
  url?: string
  debounceMs?: number
  idleCloseMs?: number
  socket?: Pick<ReconnectingSocketOptions, 'WebSocketImpl' | 'windowTarget' | 'documentTarget' | 'backoffMs' | 'random'>
}

const CACHE_MAX_AGE_MS = 25_000
const PERSIST_INTERVAL_MS = 2000
const UPBIT_DEFAULT_BACKOFF = [3000, 10_000, 30_000, 60_000]

export function createUpbitLive (options: UpbitLiveOptions = {}) {
  const capability = MARKET_CAPABILITIES.UPBIT_KRW.ws
  const url = options.url ?? capability.url!
  const debounceMs = options.debounceMs ?? 250
  const idleCloseMs = options.idleCloseMs ?? 30_000

  const candleSubs = new Map<string, Map<string, Set<(bar: ExtendedKLineData) => void>>>()
  const tickerSubs = new Map<string, Set<(ticker: UpbitTicker) => void>>()
  const reconnectListeners = new Set<() => void>()
  const tickers = new Map<string, UpbitTicker>()
  const decoder = new TextDecoder()
  /** 직전 페이지의 캐시에서 되살린 종목 */
  const restored = new Set<string>()
  const persistedAt = new Map<string, number>()
  let wsCooling = false

  const applyTicker = (ticker: UpbitTicker): void => {
    tickers.set(ticker.code, ticker)
    restored.delete(ticker.code)
    tickerSubs.get(ticker.code)?.forEach(listener => listener(ticker))
  }

  const restore = (code: string): UpbitTicker | undefined => {
    const cached = readCachedUpbitTicker(code)
    if (!cached) return undefined
    tickers.set(code, cached)
    restored.add(code)
    return cached
  }

  let socket: ReconnectingSocket | null = null
  let debounceTimer: ReturnType<typeof setTimeout> | null = null
  let idleTimer: ReturnType<typeof setTimeout> | null = null
  let lastSent = ''

  const hasSubscribers = (): boolean => candleSubs.size > 0 || tickerSubs.size > 0

  const buildPayload = (): string => {
    const parts: unknown[] = [{ ticket: 'open-crypto-chart' }]
    for (const [type, codes] of Array.from(candleSubs.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
      parts.push({ type, codes: Array.from(codes.keys()).sort() })
    }
    if (tickerSubs.size > 0) parts.push({ type: 'ticker', codes: Array.from(tickerSubs.keys()).sort() })
    parts.push({ format: 'DEFAULT' })
    return JSON.stringify(parts)
  }

  const sendSubscriptions = (): void => {
    if (!socket || !hasSubscribers()) return
    const payload = buildPayload()
    if (payload !== lastSent && socket.send(payload)) lastSent = payload
  }

  const handleMessage = (data: unknown): void => {
    let msg: any
    try {
      msg = JSON.parse(typeof data === 'string' ? data : decoder.decode(data as ArrayBuffer))
    } catch {
      return
    }
    if (wsCooling) {
      wsCooling = false
      upbitWsCooldown.clear()
    }
    if (msg?.type === 'ticker') {
      const ticker: UpbitTicker = {
        code: msg.code,
        price: Number(msg.trade_price),
        changePct: Number(msg.signed_change_rate) * 100,
        accTradePrice24h: Number(msg.acc_trade_price_24h),
        tradeVolume: Number(msg.trade_volume),
        tradeTs: Number(msg.trade_timestamp),
        receivedAt: Date.now(),
        isSnapshot: msg.stream_type === 'SNAPSHOT'
      }
      if (!Number.isFinite(ticker.price)) return
      applyTicker(ticker)
      if (ticker.receivedAt - (persistedAt.get(ticker.code) ?? 0) >= PERSIST_INTERVAL_MS) {
        persistedAt.set(ticker.code, ticker.receivedAt)
        writeCachedUpbitTickers([ticker])
      }
    } else if (typeof msg?.type === 'string' && msg.type.startsWith('candle.')) {
      const bar: ExtendedKLineData = {
        timestamp: Date.parse(`${msg.candle_date_time_utc}Z`),
        open: Number(msg.opening_price),
        high: Number(msg.high_price),
        low: Number(msg.low_price),
        close: Number(msg.trade_price),
        volume: Number(msg.candle_acc_trade_volume),
        turnover: Number(msg.candle_acc_trade_price)
      }
      if (!Number.isFinite(bar.timestamp) || !Number.isFinite(bar.close)) return
      candleSubs.get(msg.type)?.get(msg.code)?.forEach(listener => listener({ ...bar }))
    }
  }

  const openSocket = (): void => {
    lastSent = ''
    const retryAt = upbitWsCooldown.read()
    wsCooling = retryAt > 0
    socket = createReconnectingSocket({
      backoffMs: UPBIT_DEFAULT_BACKOFF,
      ...options.socket,
      url,
      binaryType: 'arraybuffer',
      heartbeat: capability.heartbeat,
      staleTimeoutMs: capability.staleTimeoutMs,
      onOpen: send => {
        if (!hasSubscribers()) return
        lastSent = buildPayload()
        send(lastSent)
      },
      onMessage: handleMessage,
      initialDelayMs: retryAt > 0 ? retryAt - Date.now() : 0,
      onRetryScheduled: delayMs => {
        wsCooling = true
        upbitWsCooldown.write(Date.now() + delayMs)
      },
      onReconnected: () => reconnectListeners.forEach(listener => listener())
    })
  }

  const closeSocket = (): void => {
    socket?.close()
    socket = null
    lastSent = ''
  }

  const onSubscriptionsChanged = (): void => {
    if (idleTimer) {
      clearTimeout(idleTimer)
      idleTimer = null
    }
    if (!socket) {
      if (hasSubscribers()) openSocket()
      return
    }
    if (debounceTimer) clearTimeout(debounceTimer)
    debounceTimer = setTimeout(() => {
      debounceTimer = null
      if (hasSubscribers()) sendSubscriptions()
      // 종목 전환 사이의 짧은 공백에 소켓을 새로 만들지 않도록 잠시 유지
      else idleTimer = setTimeout(closeSocket, idleCloseMs)
    }, debounceMs)
  }

  const addTo = <T>(set: Set<T>, listener: T, remove: () => void): (() => void) => {
    set.add(listener)
    onSubscriptionsChanged()
    return () => {
      if (!set.delete(listener)) return
      if (set.size === 0) remove()
      onSubscriptionsChanged()
    }
  }

  const getTicker = (code: string): UpbitTicker | undefined => {
    const ticker = tickers.get(code)
    if (ticker) {
      const streaming = tickerSubs.has(code) && socket?.status() === 'open'
      if (streaming || Date.now() - ticker.receivedAt < CACHE_MAX_AGE_MS) return ticker
    }
    // 새 페이지이거나 다른 탭이 더 최근에 받아 둔 시세
    return restore(code)
  }

  const subscribeTicker = (code: string, listener: (ticker: UpbitTicker) => void = () => {}): (() => void) => {
    const set = tickerSubs.get(code) ?? new Set()
    tickerSubs.set(code, set)
    // 같은 함수를 두 번 넘겨도 구독이 따로 해제되도록 감싼다
    const wrapped = (t: UpbitTicker): void => listener(t)
    const off = addTo(set, wrapped, () => tickerSubs.delete(code))
    const known = tickers.get(code)
    const cached = known && Date.now() - known.receivedAt < UPBIT_TICKER_TTL_MS ? known : restore(code)
    if (cached && restored.has(code)) wrapped(cached)
    return off
  }

  const seedTickers = (rows: UpbitTicker[]): void => {
    writeCachedUpbitTickers(rows)
    for (const ticker of rows) {
      if (!Number.isFinite(ticker.price)) continue
      const existing = tickers.get(ticker.code)
      if (existing && existing.receivedAt >= ticker.receivedAt) continue
      applyTicker(ticker)
    }
  }

  return {
    getTicker,
    seedTickers,
    subscribeTicker,
    subscribeCandle (code: string, unit: number, listener: (bar: ExtendedKLineData) => void): () => void {
      const type = `candle.${unit}m`
      const codes = candleSubs.get(type) ?? new Map()
      candleSubs.set(type, codes)
      const set = codes.get(code) ?? new Set()
      codes.set(code, set)
      return addTo(set, (bar: ExtendedKLineData) => listener(bar), () => {
        codes.delete(code)
        if (codes.size === 0) candleSubs.delete(type)
      })
    },
    onReconnected (listener: () => void): () => void {
      reconnectListeners.add(listener)
      return () => { reconnectListeners.delete(listener) }
    },
    /** 캐시에 없는 종목의 스냅샷이 올 때까지 잠시 기다린다 (REST 호출 한도 절약) */
    async waitForTickers (codes: string[], timeoutMs: number): Promise<void> {
      const missing = codes.filter(code => !getTicker(code))
      if (missing.length === 0) return
      const unsubscribers: Array<() => void> = []
      await new Promise<void>(resolve => {
        const remaining = new Set(missing)
        const timer = setTimeout(resolve, timeoutMs)
        for (const code of missing) {
          unsubscribers.push(subscribeTicker(code, () => {
            remaining.delete(code)
            if (remaining.size === 0) {
              clearTimeout(timer)
              resolve()
            }
          }))
        }
        // 끊겼거나, 첫 연결이 대기 시간 안에 시작되지 않으면 기다리지 않는다
        if (!socket || socket.status() === 'closed' || socket.status() === 'reconnecting' || socket.deferredRemainingMs() >= timeoutMs) {
          clearTimeout(timer)
          resolve()
        }
      })
      unsubscribers.forEach(off => off())
    },
    status: (): SocketStatus => socket?.status() ?? 'closed',
    lastMessageAt: (): number => socket?.lastMessageAt() ?? 0,
    close (): void {
      if (debounceTimer) clearTimeout(debounceTimer)
      if (idleTimer) clearTimeout(idleTimer)
      debounceTimer = null
      idleTimer = null
      candleSubs.clear()
      tickerSubs.clear()
      reconnectListeners.clear()
      closeSocket()
    }
  }
}

export type UpbitLive = ReturnType<typeof createUpbitLive>

export const upbitLive: UpbitLive = createUpbitLive()
