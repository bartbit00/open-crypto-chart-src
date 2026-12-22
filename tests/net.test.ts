import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRateLimitedQueue, RateLimitError } from '../src/datafeed/net/rateLimitedQueue'
import { createReconnectingSocket } from '../src/datafeed/net/reconnectingSocket'
import { createUpbitLive } from '../src/datafeed/live/upbitLive'
import { resetUpbitMemoryFallback } from '../src/datafeed/net/upbitSession'
import { createTickerHub } from '../src/datafeed/live/tickerHub'
import { createBinanceMiniTicker } from '../src/datafeed/live/binanceMiniTicker'
import MultiExchangeDatafeed from '../src/datafeed/MultiExchangeDatafeed'

class FakeSocket {
  static instances: FakeSocket[] = []
  onopen: (() => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  binaryType = 'blob'
  sent: string[] = []
  closed = false

  constructor (readonly url: string) {
    FakeSocket.instances.push(this)
  }

  send (data: string): void { this.sent.push(data) }
  close (): void { this.closed = true }
  open (): void { this.onopen?.() }
  receive (data: unknown): void { this.onmessage?.({ data }) }
  drop (): void { this.onclose?.() }
}

const latest = (): FakeSocket => FakeSocket.instances[FakeSocket.instances.length - 1]

function fakeTarget () {
  const listeners = new Map<string, Set<() => void>>()
  return {
    visibilityState: 'visible',
    addEventListener (type: string, fn: () => void) {
      listeners.set(type, (listeners.get(type) ?? new Set()).add(fn))
    },
    removeEventListener (type: string, fn: () => void) { listeners.get(type)?.delete(fn) },
    fire (type: string) { Array.from(listeners.get(type) ?? []).forEach(fn => fn()) },
    count: () => Array.from(listeners.values()).reduce((sum, set) => sum + set.size, 0)
  }
}

beforeEach(() => {
  FakeSocket.instances = []
  // 업비트 캐시·쿨다운(oc:upbit:*)은 테스트마다 새 저장소에 둔다
  const data = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value) },
    removeItem: (key: string) => { data.delete(key) }
  })
  resetUpbitMemoryFallback()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('rateLimitedQueue', () => {
  const makeClock = () => {
    let time = 0
    return {
      now: () => time,
      sleep: (ms: number) => {
        time += ms
        return Promise.resolve()
      }
    }
  }

  it('요청 시작 간격을 지정한 값 이상 둔다', async () => {
    const clock = makeClock()
    const queue = createRateLimitedQueue({ minIntervalMs: 10_500, ...clock })
    const starts: number[] = []
    await Promise.all(['a', 'b', 'c'].map(key => queue.schedule(key, async () => { starts.push(clock.now()) })))
    expect(starts).toEqual([0, 10_500, 21_000])
  })

  it('같은 키의 진행 중 요청은 한 번만 실행하고 결과를 공유한다', async () => {
    const queue = createRateLimitedQueue({ minIntervalMs: 10_500, ...makeClock() })
    const task = vi.fn(async () => 'ok')
    const results = await Promise.all([queue.schedule('same', task), queue.schedule('same', task)])
    expect(results).toEqual(['ok', 'ok'])
    expect(task).toHaveBeenCalledTimes(1)
  })

  it('429면 백오프 후 다시 대기해 성공시킨다', async () => {
    const clock = makeClock()
    const queue = createRateLimitedQueue({ minIntervalMs: 10_500, ...clock })
    const starts: number[] = []
    const result = await queue.schedule('k', async () => {
      starts.push(clock.now())
      if (starts.length < 3) throw new RateLimitError()
      return 'done'
    })
    expect(result).toBe('done')
    expect(starts).toEqual([0, 10_500, 31_500])
  })

  it('429가 계속되면 재시도 한도 뒤에 실패한다', async () => {
    const queue = createRateLimitedQueue({ minIntervalMs: 10, maxRetries: 2, ...makeClock() })
    const task = vi.fn(async () => { throw new RateLimitError() })
    await expect(queue.schedule('k', task)).rejects.toThrow('429')
    expect(task).toHaveBeenCalledTimes(3)
  })
})

describe('reconnectingSocket', () => {
  const make = (extra: Record<string, unknown> = {}) => {
    const windowTarget = fakeTarget()
    const documentTarget = fakeTarget()
    const onReconnected = vi.fn()
    const socket = createReconnectingSocket({
      url: 'wss://example.test',
      WebSocketImpl: FakeSocket,
      random: () => 0.5,
      windowTarget,
      documentTarget,
      onMessage: () => {},
      onReconnected,
      ...extra
    })
    return { socket, windowTarget, documentTarget, onReconnected }
  }

  it('1·2·5·10·30초 백오프로 7회 넘게 계속 재연결한다', () => {
    vi.useFakeTimers()
    const { socket, onReconnected } = make()
    latest().open()
    const delays = [1000, 2000, 5000, 10_000, 30_000, 30_000, 30_000, 30_000]
    delays.forEach((delay, i) => {
      latest().drop()
      vi.advanceTimersByTime(delay - 1)
      expect(FakeSocket.instances).toHaveLength(i + 1)
      vi.advanceTimersByTime(1)
      expect(FakeSocket.instances).toHaveLength(i + 2)
    })
    latest().open()
    expect(onReconnected).toHaveBeenCalledTimes(1)
    socket.close()
  })

  it('지터는 ±20% 범위다', () => {
    vi.useFakeTimers()
    const { socket } = make({ random: () => 1 })
    latest().drop()
    vi.advanceTimersByTime(1199)
    expect(FakeSocket.instances).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(FakeSocket.instances).toHaveLength(2)
    socket.close()
  })

  it('online 이벤트와 화면 복귀는 백오프를 기다리지 않는다', () => {
    vi.useFakeTimers()
    const { socket, windowTarget, documentTarget } = make()
    latest().drop()
    windowTarget.fire('online')
    expect(FakeSocket.instances).toHaveLength(2)
    latest().drop()
    documentTarget.fire('visibilitychange')
    expect(FakeSocket.instances).toHaveLength(3)
    latest().open()
    documentTarget.fire('visibilitychange')
    expect(FakeSocket.instances).toHaveLength(3)
    socket.close()
  })

  it('close()는 타이머·리스너·소켓을 모두 정리한다', () => {
    vi.useFakeTimers()
    const { socket, windowTarget, documentTarget } = make({
      heartbeat: { intervalMs: 1000, message: 'ping' },
      staleTimeoutMs: 5000
    })
    const first = latest()
    first.open()
    socket.close()
    expect(first.closed).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    expect(windowTarget.count() + documentTarget.count()).toBe(0)
    windowTarget.fire('online')
    expect(FakeSocket.instances).toHaveLength(1)
    expect(socket.status()).toBe('closed')
  })

  it('수신이 끊기면 새로 연결한다', () => {
    vi.useFakeTimers()
    const { socket } = make({ staleTimeoutMs: 5000 })
    latest().open()
    vi.advanceTimersByTime(4000)
    latest().receive('x')
    vi.advanceTimersByTime(4999)
    expect(FakeSocket.instances).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(FakeSocket.instances).toHaveLength(2)
    socket.close()
  })
})

describe('upbitLive', () => {
  const frame = (value: unknown): ArrayBuffer => new TextEncoder().encode(JSON.stringify(value)).buffer as ArrayBuffer

  it('바이너리 프레임을 디코딩해 candle·ticker를 전달하고 캐시한다', () => {
    vi.useFakeTimers()
    const live = createUpbitLive({ socket: { WebSocketImpl: FakeSocket } })
    const bars: any[] = []
    const ticks: any[] = []
    live.subscribeCandle('KRW-BTC', 1, bar => bars.push(bar))
    live.subscribeTicker('KRW-BTC', tick => ticks.push(tick))
    expect(latest().binaryType).toBe('arraybuffer')
    latest().open()
    latest().receive(frame({
      type: 'candle.1m',
      code: 'KRW-BTC',
      candle_date_time_utc: '2026-12-22T06:01:00',
      opening_price: 100,
      high_price: 120,
      low_price: 90,
      trade_price: 110,
      candle_acc_trade_volume: 3,
      candle_acc_trade_price: 330
    }))
    latest().receive(frame({ type: 'ticker', code: 'KRW-BTC', trade_price: 111, signed_change_rate: 0.01, trade_timestamp: 1, stream_type: 'REALTIME' }))
    expect(bars[0]).toMatchObject({ timestamp: Date.UTC(2026, 11, 22, 6, 1), open: 100, high: 120, low: 90, close: 110, volume: 3 })
    expect(ticks[0].price).toBe(111)
    expect(live.getTicker('KRW-BTC')?.changePct).toBeCloseTo(1)
    live.close()
  })

  it('구독이 바뀌면 250ms 뒤 같은 소켓에 전체 목록을 다시 보낸다', () => {
    vi.useFakeTimers()
    const live = createUpbitLive({ socket: { WebSocketImpl: FakeSocket } })
    live.subscribeTicker('KRW-BTC')
    live.subscribeCandle('KRW-BTC', 60, () => {})
    latest().open()
    expect(JSON.parse(latest().sent[0])).toEqual([
      { ticket: 'open-crypto-chart' },
      { type: 'candle.60m', codes: ['KRW-BTC'] },
      { type: 'ticker', codes: ['KRW-BTC'] },
      { format: 'DEFAULT' }
    ])
    const offEth = live.subscribeTicker('KRW-ETH')
    vi.advanceTimersByTime(249)
    expect(latest().sent).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(JSON.parse(latest().sent[1])[2]).toEqual({ type: 'ticker', codes: ['KRW-BTC', 'KRW-ETH'] })
    offEth()
    vi.advanceTimersByTime(250)
    expect(JSON.parse(latest().sent[2])[2]).toEqual({ type: 'ticker', codes: ['KRW-BTC'] })
    expect(FakeSocket.instances).toHaveLength(1)
    vi.advanceTimersByTime(60_000)
    expect(latest().sent).toContain('PING')
    live.close()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('seedTickers로 REST 폴백 시세를 공유 캐시와 구독자에 즉시 반영하고, 재연결 중에는 waitForTickers가 바로 돌아온다', async () => {
    vi.useFakeTimers()
    const live = createUpbitLive({ socket: { WebSocketImpl: FakeSocket } })
    const seen: number[] = []
    live.subscribeTicker('KRW-BTC', t => seen.push(t.price))
    latest().drop()
    expect(live.status()).toBe('reconnecting')

    // 재연결 상태에서는 3초를 헛되이 기다리지 않고 즉시 반환한다
    const waited = live.waitForTickers(['KRW-BTC'], 3000)
    await expect(waited).resolves.toBeUndefined()

    live.seedTickers([{
      code: 'KRW-BTC',
      price: 130_000_000,
      changePct: 1.2,
      accTradePrice24h: 100,
      tradeVolume: 1,
      tradeTs: Date.now(),
      receivedAt: Date.now(),
      isSnapshot: true
    }])
    expect(live.getTicker('KRW-BTC')?.price).toBe(130_000_000)
    expect(seen).toEqual([130_000_000])
    live.close()
  })
})

describe('tickerHub 시드 및 합성 일괄 조회', () => {
  it('BINANCE_PERP 구독 시 기존 캐시를 즉시 내보내고 syntheticPrices 배치 리졸버로 합성 종목을 채운다', async () => {
    const received: Record<string, number> = {}
    const hub = createTickerHub({
      binance: {
        subscribe: () => () => {},
        getTicker: sym => sym === 'XRPUSDT'
          ? { symbol: 'XRPUSDT', price: 2.5, changePct: 3.1, quoteVolume: 1000, eventTs: 1, receivedAt: Date.now() }
          : undefined
      },
      upbit: {
        subscribeTicker: () => () => {},
        getTicker: () => undefined
      },
      isHidden: () => false
    })
    hub.setSyntheticPrices(async tickers => tickers.map(t => [t, { price: t === 'KIMP:BTC' ? 1.85 : 0.032, pct24h: 0, updatedAt: Date.now() }]))

    const off = hub.watch(['BINANCE_PERP:XRPUSDT', 'SYNTHETIC:KIMP:BTC', 'SYNTHETIC:RATIO:ETHBTC'], rows => {
      for (const [k, v] of Object.entries(rows)) if (v) received[k] = v.price
    })
    // BINANCE_PERP 캐시는 동기 즉시 반영
    expect(received['BINANCE_PERP:XRPUSDT']).toBe(2.5)
    await vi.waitFor(() => {
      expect(received['SYNTHETIC:KIMP:BTC']).toBe(1.85)
      expect(received['SYNTHETIC:RATIO:ETHBTC']).toBe(0.032)
    })
    off()
  })
})

describe('binanceMiniTicker', () => {
  it('구독자가 0명이 되면 소켓을 닫는다', () => {
    vi.useFakeTimers()
    const stream = createBinanceMiniTicker({ socket: { WebSocketImpl: FakeSocket } })
    const rows: any[] = []
    const offA = stream.subscribe(batch => rows.push(...batch))
    const offB = stream.subscribe(() => {})
    expect(FakeSocket.instances).toHaveLength(1)
    expect(latest().url).toBe('wss://fstream.binance.com/market/ws/!miniTicker@arr')
    latest().open()
    latest().receive(JSON.stringify([{ s: 'BTCUSDT', c: '110', o: '100', q: '1', E: 5 }]))
    expect(rows[0]).toMatchObject({ symbol: 'BTCUSDT', price: 110, eventTs: 5 })
    expect(rows[0].changePct).toBeCloseTo(10)
    offA()
    expect(latest().closed).toBe(false)
    offB()
    expect(latest().closed).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('MultiExchangeDatafeed 실시간 연결', () => {
  const period = { multiplier: 1, timespan: 'minute', text: '1m' }

  it('거래소별 WebSocket 경로와 하트비트를 쓰고 재연결 시 onResync를 호출한다', () => {
    vi.useFakeTimers()
    vi.stubGlobal('WebSocket', FakeSocket)
    const datafeed = new MultiExchangeDatafeed()
    const onResync = vi.fn()

    datafeed.subscribe({ ticker: 'BTCUSDT', exchange: 'BINANCE_PERP' }, period, () => {}, { onResync })
    expect(latest().url).toBe('wss://fstream.binance.com/market/ws/btcusdt@kline_1m')
    latest().open()
    latest().drop()
    vi.advanceTimersByTime(1500)
    latest().open()
    expect(onResync).toHaveBeenCalledTimes(1)

    datafeed.subscribe({ ticker: 'BTC-USDT-SWAP', exchange: 'OKX_PERP' }, period, () => {})
    expect(latest().url).toBe('wss://ws.okx.com/ws/v5/business')
    latest().open()
    vi.advanceTimersByTime(25_000)
    expect(latest().sent).toContain('ping')

    datafeed.subscribe({ ticker: 'BTCUSDT', exchange: 'BYBIT_PERP' }, period, () => {})
    latest().open()
    vi.advanceTimersByTime(20_000)
    expect(latest().sent).toContain('{"op":"ping"}')

    datafeed.unsubscribe({ ticker: 'BTCUSDT', exchange: 'BYBIT_PERP' }, period)
    expect(latest().closed).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })
})
