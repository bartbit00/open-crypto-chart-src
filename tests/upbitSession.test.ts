import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchSyntheticTicks, fetchLiveMarketSummary } from '../src/datafeed/MultiExchangeDatafeed'
import { createUpbitLive, upbitLive } from '../src/datafeed/live/upbitLive'
import { createRateLimitedQueue, RateLimitError, upbitQueue } from '../src/datafeed/net/rateLimitedQueue'
import { fetchUpbitJson } from '../src/datafeed/exchanges/upbit'
import {
  readCachedUpbitTicker, resetUpbitMemoryFallback, UPBIT_REST_COOLDOWN_KEY, UPBIT_REST_COOLDOWN_MAX_MS,
  UPBIT_REST_HITS_KEY, UPBIT_REST_MIN_GAP_MS, UPBIT_REST_WINDOW_MS, UPBIT_TICKER_CACHE_KEY, UPBIT_TICKER_TTL_MS,
  UPBIT_WS_COOLDOWN_KEY, upbitRestLimiter, upbitWsCooldown, writeCachedUpbitTickers
} from '../src/datafeed/net/upbitSession'
import { createBackup } from '../src/storage/backup'

const T0 = Date.UTC(2026, 11, 23)

function memoryStorage (): Storage {
  const data = new Map<string, string>()
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value) },
    removeItem: (key: string) => { data.delete(key) },
    clear: () => data.clear(),
    key: (i: number) => Array.from(data.keys())[i] ?? null,
    get length () { return data.size }
  }
}

class FakeSocket {
  static instances: FakeSocket[] = []
  onopen: (() => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  constructor () { FakeSocket.instances.push(this) }
  send (): void {}
  close (): void {}
}

const ticker = (code: string, price: number, receivedAt = Date.now()) => ({
  code, price, changePct: 1, accTradePrice24h: 10, tradeVolume: 1, tradeTs: receivedAt, receivedAt, isSnapshot: false
})

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body })

const stubFetch = () => {
  const fetchMock = vi.fn(async (url: string) => {
    if (url.includes('api.upbit.com')) {
      return ok([{ market: 'KRW-BTC', trade_price: 101000 }, { market: 'KRW-USDT', trade_price: 1010 }])
    }
    if (url.includes('er-api')) return ok({ rates: { KRW: 1000 } })
    return ok({ price: '100', lastPrice: '100' })
  })
  vi.stubGlobal('fetch', fetchMock)
  return () => fetchMock.mock.calls.filter(([url]) => url.includes('api.upbit.com')).length
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(T0)
  vi.stubGlobal('localStorage', memoryStorage())
  resetUpbitMemoryFallback()
  vi.stubGlobal('WebSocket', undefined)
  FakeSocket.instances = []
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('업비트 티커 공유 캐시', () => {
  it('TTL 안에서는 REST를 부르지 않고, 만료되면 다시 부른다', async () => {
    vi.spyOn(upbitQueue, 'schedule').mockImplementation((_key, task) => task())
    const upbitCalls = stubFetch()
    writeCachedUpbitTickers([ticker('KRW-BTC', 100000), ticker('KRW-USDT', 1005)])

    const cached = await fetchLiveMarketSummary({ ticker: 'KRW-BTC', exchange: 'UPBIT_KRW' })
    expect(cached.lastPrice).toBe(100000)
    await fetchSyntheticTicks(['KIMP:BTC'])
    expect(upbitCalls()).toBe(0)

    vi.setSystemTime(T0 + 26_000)
    const fresh = await fetchLiveMarketSummary({ ticker: 'KRW-BTC', exchange: 'UPBIT_KRW' })
    expect(fresh.lastPrice).toBe(101000)
    expect(upbitCalls()).toBe(1)
    expect(readCachedUpbitTicker('KRW-BTC')?.price).toBe(101000)
  })

  it('동시에 들어온 시세 요청은 REST 1회를 공유한다', async () => {
    vi.spyOn(upbitQueue, 'schedule').mockImplementation((_key, task) => task())
    const upbitCalls = stubFetch()
    vi.setSystemTime(T0 + 120_000)

    await Promise.all([
      fetchSyntheticTicks(['KIMP:BTC']),
      fetchSyntheticTicks(['KIMP:BTC']),
      fetchLiveMarketSummary({ ticker: 'KRW-BTC', exchange: 'UPBIT_KRW' })
    ])
    expect(upbitCalls()).toBe(1)
  })

  it('TTL이 지난 항목과 손상된 캐시는 무시한다', () => {
    writeCachedUpbitTickers([ticker('KRW-BTC', 1)])
    vi.setSystemTime(T0 + UPBIT_TICKER_TTL_MS)
    expect(readCachedUpbitTicker('KRW-BTC')).toBeUndefined()
    localStorage.setItem(UPBIT_TICKER_CACHE_KEY, '{broken')
    expect(readCachedUpbitTicker('KRW-BTC')).toBeUndefined()
  })

  it('새 페이지는 구독 즉시 캐시로 시드한다', () => {
    writeCachedUpbitTickers([ticker('KRW-BTC', 123)])
    const live = createUpbitLive({ socket: { WebSocketImpl: FakeSocket } })
    const seen: number[] = []
    live.subscribeTicker('KRW-BTC', t => seen.push(t.price))
    expect(seen).toEqual([123])
    live.close()
  })

  it('저장소가 막혀 있으면 이 탭의 메모리로 동작한다', () => {
    const blocked = () => { throw new Error('SecurityError') }
    vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked, removeItem: blocked })
    expect(() => writeCachedUpbitTickers([ticker('KRW-BTC', 1)])).not.toThrow()
    expect(readCachedUpbitTicker('KRW-BTC')?.price).toBe(1)
    upbitRestLimiter.hit()
    expect(upbitRestLimiter.nextAllowedAt()).toBe(T0 + UPBIT_REST_MIN_GAP_MS)
    expect(() => upbitLive.getTicker('KRW-NONE')).not.toThrow()
  })

  it('다른 탭이 받아 둔 시세를 오래된 메모리 값 대신 쓴다', () => {
    const tabA = createUpbitLive({ socket: { WebSocketImpl: FakeSocket } })
    const tabB = createUpbitLive({ socket: { WebSocketImpl: FakeSocket } })
    tabA.seedTickers([ticker('KRW-BTC', 1)])
    expect(tabB.getTicker('KRW-BTC')?.price).toBe(1)
    vi.setSystemTime(T0 + 30_000)
    tabA.seedTickers([ticker('KRW-BTC', 2)])
    expect(tabB.getTicker('KRW-BTC')?.price).toBe(2)
  })

  it('업비트 단기 상태는 백업에 담기지 않는다', () => {
    writeCachedUpbitTickers([ticker('KRW-BTC', 1)])
    upbitRestLimiter.hit()
    upbitRestLimiter.backoff(T0 + 5000)
    upbitWsCooldown.write(T0 + 5000)
    expect(localStorage.length).toBe(4)
    expect(JSON.stringify(createBackup('oc', localStorage))).not.toMatch(/oc:upbit|KRW-BTC|restHits/)
  })
})

describe('업비트 REST 한도', () => {
  /** 탭 하나 또는 새로고침한 페이지의 큐 */
  const make = (maxRetries = 3) => createRateLimitedQueue({
    minIntervalMs: UPBIT_REST_MIN_GAP_MS,
    backoffMs: 3000,
    maxBackoffMs: UPBIT_REST_COOLDOWN_MAX_MS,
    maxRetries,
    limiter: upbitRestLimiter
  })

  const run = (queue: ReturnType<typeof make>, key: string, starts: number[]) =>
    queue.schedule(key, async () => { starts.push(Date.now() - T0) })

  it('분당 6회 미만이면 새로고침해도 초당 간격만 둔다', async () => {
    const starts: number[] = []
    for (let i = 0; i < 5; i += 1) {
      const done = run(make(), `k${i}`, starts)
      await vi.advanceTimersByTimeAsync(UPBIT_REST_MIN_GAP_MS)
      await done
    }
    expect(starts).toEqual([0, 1150, 2300, 3450, 4600])
  })

  it('6회를 채우면 가장 오래된 요청이 분 창을 벗어날 때까지 기다린다', async () => {
    const starts: number[] = []
    const queue = make()
    const all = Array.from({ length: 8 }, (_, i) => run(queue, `k${i}`, starts))
    await vi.advanceTimersByTimeAsync(UPBIT_REST_WINDOW_MS + 2000)
    await Promise.all(all)
    expect(starts).toEqual([0, 1150, 2300, 3450, 4600, 5750, UPBIT_REST_WINDOW_MS, UPBIT_REST_WINDOW_MS + 1150])
  })

  it('두 탭이 분당 6회 한도를 함께 쓰고, 지난 기록은 지운다', async () => {
    const starts: number[] = []
    const tabs = [make(), make()]
    for (let i = 0; i < 6; i += 1) {
      const done = run(tabs[i % 2], `k${i}`, starts)
      await vi.advanceTimersByTimeAsync(UPBIT_REST_MIN_GAP_MS)
      await done
    }
    const seventh = run(tabs[0], 'k6', starts)
    await vi.advanceTimersByTimeAsync(UPBIT_REST_WINDOW_MS - 6 * UPBIT_REST_MIN_GAP_MS - 1)
    expect(starts).toHaveLength(6)
    await vi.advanceTimersByTimeAsync(1)
    await seventh
    expect(starts[6]).toBe(UPBIT_REST_WINDOW_MS)
    expect(JSON.parse(localStorage.getItem(UPBIT_REST_HITS_KEY)!)).toHaveLength(6)
  })

  it('429 백오프는 새로고침한 페이지도 지킨다', async () => {
    await expect(make(0).schedule('a', async () => { throw new RateLimitError() })).rejects.toThrow('429')
    expect(Number(localStorage.getItem(UPBIT_REST_COOLDOWN_KEY))).toBe(T0 + 3000)

    vi.setSystemTime(T0 + 2000)
    const task = vi.fn(async () => 'ok')
    const result = make().schedule('a', task)
    await vi.advanceTimersByTimeAsync(999)
    expect(task).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await expect(result).resolves.toBe('ok')
  })

  it('Retry-After가 길어도 백오프는 상한까지만 저장한다', async () => {
    const limited = async () => { throw new RateLimitError('HTTP 429', { retryAfterMs: 120_000 }) }
    await expect(make(0).schedule('a', limited)).rejects.toThrow('429')
    expect(Number(localStorage.getItem(UPBIT_REST_COOLDOWN_KEY))).toBe(T0 + UPBIT_REST_COOLDOWN_MAX_MS)
  })

  it('네트워크 단절은 백오프를 저장하지 않아 새로고침이 막히지 않는다', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    await expect(make(0).schedule('a', () => fetchUpbitJson('https://api.upbit.com/v1/x'))).rejects.toThrow('Upbit fetch failed')
    expect(localStorage.getItem(UPBIT_REST_COOLDOWN_KEY)).toBeNull()
    expect(upbitRestLimiter.nextAllowedAt()).toBe(T0 + UPBIT_REST_MIN_GAP_MS)
  })

  it('저장된 시각이 비정상으로 멀어도 상한까지만 기다린다', () => {
    localStorage.setItem(UPBIT_REST_COOLDOWN_KEY, String(T0 + 3_600_000))
    expect(upbitRestLimiter.nextAllowedAt()).toBe(T0 + UPBIT_REST_COOLDOWN_MAX_MS)
  })

  it('필요 없어진 요청은 보내지 않고 한도도 쓰지 않는다', async () => {
    const skipped = vi.fn(async () => 'x')
    await expect(make().schedule('a', skipped, 0, () => true)).resolves.toBeNull()
    expect(skipped).not.toHaveBeenCalled()
    expect(localStorage.getItem(UPBIT_REST_HITS_KEY)).toBeNull()
  })

  it('분 창을 기다리는 중에 캐시가 채워지면 바로 끝낸다', async () => {
    for (let i = 0; i < 6; i += 1) upbitRestLimiter.hit()
    let filled = false
    const task = vi.fn(async () => 'x')
    const result = make().schedule('a', task, 2, () => filled)
    await vi.advanceTimersByTimeAsync(3000)
    filled = true
    await vi.advanceTimersByTimeAsync(1000)
    await expect(result).resolves.toBeNull()
    expect(task).not.toHaveBeenCalled()
  })

  it('건너뛸 수 없는 호출이 합류하면 실제로 요청한다', async () => {
    upbitRestLimiter.hit()
    const queue = make()
    const task = vi.fn(async () => 'x')
    let filled = false
    const optional = queue.schedule('a', task, 0, () => filled)
    const required = queue.schedule('a', task)
    filled = true
    await vi.advanceTimersByTimeAsync(UPBIT_REST_MIN_GAP_MS)
    await expect(Promise.all([optional, required])).resolves.toEqual(['x', 'x'])
  })

  it('먼저 들어온 카탈로그 조회보다 화면의 캔들 조회가 앞선다', async () => {
    const queue = createRateLimitedQueue({ minIntervalMs: UPBIT_REST_MIN_GAP_MS, backgroundDelayMs: 50, limiter: upbitRestLimiter })
    const order: string[] = []
    const catalog = queue.schedule('catalog', async () => { order.push('catalog') })
    const candles = queue.schedule('candles', async () => { order.push('candles') }, 11)
    await vi.advanceTimersByTimeAsync(UPBIT_REST_MIN_GAP_MS)
    await Promise.all([catalog, candles])
    expect(order).toEqual(['candles', 'catalog'])
  })
})

describe('업비트 WebSocket 쿨다운', () => {
  it('실패 직후 다시 열면 남은 시간만큼 늦게 붙고, 수신하면 해제한다', () => {
    const options = { socket: { WebSocketImpl: FakeSocket, random: () => 0.5 } }
    const before = createUpbitLive(options)
    before.subscribeTicker('KRW-BTC')
    FakeSocket.instances[0].onclose?.()
    expect(Number(localStorage.getItem(UPBIT_WS_COOLDOWN_KEY))).toBe(T0 + 3000)
    before.close()

    vi.setSystemTime(T0 + 1000)
    const after = createUpbitLive(options)
    after.subscribeTicker('KRW-BTC')
    expect(FakeSocket.instances).toHaveLength(1)
    vi.advanceTimersByTime(2000)
    expect(FakeSocket.instances).toHaveLength(2)

    FakeSocket.instances[1].onopen?.()
    FakeSocket.instances[1].onmessage?.({ data: JSON.stringify({ type: 'ticker', code: 'KRW-BTC', trade_price: 5 }) })
    expect(localStorage.getItem(UPBIT_WS_COOLDOWN_KEY)).toBeNull()
    after.close()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('첫 연결이 대기 시간보다 늦으면 waitForTickers는 바로 돌아온다', async () => {
    upbitWsCooldown.write(T0 + 8000)
    const live = createUpbitLive({ socket: { WebSocketImpl: FakeSocket } })
    let done = false
    void live.waitForTickers(['KRW-BTC'], 3000).then(() => { done = true })
    await vi.advanceTimersByTimeAsync(0)
    expect(done).toBe(true)
    expect(FakeSocket.instances).toHaveLength(0)
    live.close()
  })

  it('대기 시간 안에 연결될 수 있으면 시세를 기다린다', async () => {
    upbitWsCooldown.write(T0 + 1000)
    const live = createUpbitLive({ socket: { WebSocketImpl: FakeSocket } })
    let done = false
    void live.waitForTickers(['KRW-BTC'], 3000).then(() => { done = true })
    await vi.advanceTimersByTimeAsync(1000)
    expect(done).toBe(false)
    expect(FakeSocket.instances).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(2000)
    expect(done).toBe(true)
    live.close()
  })
})
