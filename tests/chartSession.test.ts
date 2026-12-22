import { afterEach, describe, expect, it, vi } from 'vitest'
import { createChartSession } from '../src/chart/chartSession'
import { parseMarketKey, toMarketKey } from '../src/datafeed/marketKey'
import { upbitQueue } from '../src/datafeed/net/rateLimitedQueue'
import MultiExchangeDatafeed, {
  fetchBinanceOpenInterest,
  fetchLiveMarketSummary,
  fetchUsdKrwRate,
  getCachedOpenInterest
} from '../src/datafeed/MultiExchangeDatafeed'

const MIN = 60_000
const T0 = Date.UTC(2026, 11, 22, 0, 0)
const flat = (i: number, price = 1) => ({ timestamp: T0 + i * MIN, open: price, high: price, low: price, close: price, volume: 1 })
const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body })
const period = { multiplier: 1, timespan: 'minute', text: '1m' }

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('MarketKey', () => {
  it('같은 티커라도 현물·선물·타거래소를 구분한다', () => {
    const keys = ['BINANCE_PERP', 'BINANCE_SPOT', 'BYBIT_PERP'].map(exchange => toMarketKey({ exchange, ticker: 'BTCUSDT' }))
    expect(new Set(keys).size).toBe(3)
    expect(toMarketKey({ ticker: 'btcusdt.P' })).toBe('BINANCE_PERP:BTCUSDT')
    expect(parseMarketKey('SYNTHETIC:KIMP:BTC')).toEqual({ exchange: 'SYNTHETIC', ticker: 'KIMP:BTC' })
    expect(parseMarketKey('NOPE:BTC')).toBeNull()
  })
})

describe('chartSession', () => {
  it('종목을 바꾼 뒤 도착한 이전 generation 응답은 버린다', () => {
    const session = createChartSession()
    const first = session.begin()
    const second = session.begin()
    expect(session.setBars(first, [flat(0)])).toBe(false)
    expect(session.setBars(second, [flat(0, 2)])).toBe(true)
    expect(session.applyTick(first, flat(1, 9), MIN)).toBe('discard')
    expect(session.prependBars(first, [flat(-1)])).toEqual([])
    expect(session.bars.map(b => b.close)).toEqual([2])
  })

  it('KLineChart에 넘긴 복사본을 바꿔도 원본은 그대로다', () => {
    const session = createChartSession()
    const gen = session.begin()
    session.setBars(gen, [flat(0)])
    const view = session.chartData()
    view.push(flat(1))
    view[0].close = 99
    expect(session.bars).toEqual([flat(0)])
  })

  it('리플레이 중에는 실시간 틱과 재조회가 데이터를 건드리지 않는다', () => {
    const session = createChartSession()
    const gen = session.begin()
    session.setBars(gen, [flat(0)])
    session.setReplay(true)
    expect(session.applyTick(gen, flat(1), MIN)).toBe('blocked')
    expect(session.applyBackfill(gen, [flat(0), flat(1)], MIN).mode).toBe('none')
    expect(session.bars).toHaveLength(1)
    session.setReplay(false)
    expect(session.applyTick(gen, flat(1), MIN)).toBe('append')
  })

  it('재조회는 구멍이 없으면 update, 여러 봉이 빠졌으면 reload', () => {
    const session = createChartSession()
    const gen = session.begin()
    session.setBars(gen, [flat(0), flat(1)])
    const one = session.applyBackfill(gen, [flat(1, 2), flat(2, 3)], MIN)
    expect(one.mode).toBe('update')
    expect(one.updates.map(b => b.close)).toEqual([2, 3])

    expect(session.applyTick(gen, flat(6, 7), MIN)).toBe('require-backfill')
    expect(session.bars).toHaveLength(3)
    const many = session.applyBackfill(gen, [flat(2, 3), flat(3), flat(4), flat(5)], MIN, flat(6, 7))
    expect(many.mode).toBe('reload')
    expect(session.bars.map(b => b.timestamp)).toEqual([0, 1, 2, 3, 4, 5, 6].map(i => T0 + i * MIN))
  })
})

describe('chartSession 재조회 순서', () => {
  it('재조회보다 다음 봉 틱이 먼저 와도 직전 봉 확정값을 다시 그린다', () => {
    const session = createChartSession()
    const gen = session.begin()
    session.setBars(gen, [flat(0)])
    expect(session.applyTick(gen, flat(1, 3), MIN)).toBe('append')
    expect(session.applyBackfill(gen, [flat(0, 2), flat(1, 3)], MIN).mode).toBe('reload')
    expect(session.bars.map(b => b.close)).toEqual([2, 3])
  })
})

describe('시장 데이터 출처', () => {
  it('환율을 받지 못하면 가짜 값 없이 unavailable', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline') }))
    expect(await fetchUsdKrwRate()).toMatchObject({ rate: null, asOf: null, status: 'unavailable' })
  })

  it('바이낸스 선물 OI 캐시는 다른 시장에 섞이지 않는다', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ok([{ timestamp: T0, sumOpenInterest: '1', sumOpenInterestValue: '2' }])))
    await fetchBinanceOpenInterest('BTCUSDT', period)
    expect(getCachedOpenInterest({ ticker: 'BTCUSDT', exchange: 'BINANCE_PERP' }, period)).toHaveLength(1)
    for (const exchange of ['BINANCE_SPOT', 'BYBIT_PERP', 'OKX_PERP', 'UPBIT_KRW']) {
      expect(getCachedOpenInterest({ ticker: 'BTCUSDT', exchange }, period)).toEqual([])
    }
  })

  it('헤더 요약은 선택한 거래소의 시세를 쓰고 현물·업비트에는 펀딩이 없다', async () => {
    vi.stubGlobal('WebSocket', undefined)
    vi.spyOn(upbitQueue, 'schedule').mockImplementation((_key, task) => task())
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('er-api')) return ok({ rates: { KRW: 1000 } })
      if (url.includes('api.upbit.com')) {
        return ok([
          { market: 'KRW-BTC', trade_price: 101000, signed_change_rate: -0.02 },
          { market: 'KRW-USDT', trade_price: 1010, signed_change_rate: 0 }
        ])
      }
      if (url.includes('api.binance.com')) return ok({ lastPrice: '99', priceChangePercent: '1.5' })
      return ok({ price: '100' })
    })
    vi.stubGlobal('fetch', fetchMock)

    const spot = await fetchLiveMarketSummary({ ticker: 'BTCUSDT', exchange: 'BINANCE_SPOT' })
    expect(spot).toMatchObject({ marketKey: 'BINANCE_SPOT:BTCUSDT', lastPrice: 99, change24hPct: 1.5, usdKrw: 1000 })
    expect(spot.fundingRatePct).toBeUndefined()
    expect(spot.usdtKimpPct).toBeCloseTo(1)
    expect(fetchMock.mock.calls.some(([url]) => url.includes('premiumIndex'))).toBe(false)

    const upbit = await fetchLiveMarketSummary({ ticker: 'KRW-BTC', exchange: 'UPBIT_KRW' })
    expect(upbit).toMatchObject({ lastPrice: 101000, change24hPct: -2 })
    expect(upbit.fundingRatePct).toBeUndefined()
  })

  it('멀티차트의 동일한 과거 조회는 네트워크 요청 1회를 공유한다', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('/klines') && url.includes('interval=1m')) return ok([[T0, '1', '1', '1', '1', '1', 0, '1', 0, '1']])
      return ok([])
    })
    vi.stubGlobal('fetch', fetchMock)
    const symbol = { ticker: 'ETHUSDT', exchange: 'BINANCE_PERP' }
    const [a, b] = await Promise.all([
      new MultiExchangeDatafeed().getHistoryKLineData(symbol, period, T0 - MIN, T0),
      new MultiExchangeDatafeed().getHistoryKLineData(symbol, period, T0 - MIN, T0)
    ])
    const urls = fetchMock.mock.calls.map(([url]) => url)
    expect(new Set(urls).size).toBe(urls.length)
    expect(a).toEqual(b)
    expect(a[0]).not.toBe(b[0])
  })
})
