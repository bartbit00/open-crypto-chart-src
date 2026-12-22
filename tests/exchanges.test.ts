import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  bithumbAdapter, bithumbPlan, decodeBithumbFrame, normalizeBithumbMarkets, normalizeBithumbScreener,
  parseBithumbCandles, parseBithumbTickers, toBithumbTime
} from '../src/datafeed/exchanges/bithumb'
import {
  bitgetPlan, normalizeBitgetContracts, normalizeBitgetScreener, normalizeBitgetSpotSymbols, parseBitgetCandles,
  parseBitgetTickers
} from '../src/datafeed/exchanges/bitget'
import {
  hyperliquidPlan, normalizeHyperliquidMeta, normalizeHyperliquidScreener, parseHyperliquidCandle,
  parseHyperliquidContexts, parseHyperliquidTickers
} from '../src/datafeed/exchanges/hyperliquid'
import {
  exchangeLabel, ExchangeAdapter, getExchangeAdapter, listExchangeAdapters, registerExchangeAdapter, screenerExchanges
} from '../src/datafeed/exchanges'
import { aggregatePeriod, createLiveAggregator, rememberLastBar } from '../src/datafeed/exchanges/shared'
import { MARKET_CAPABILITIES, getMarketCapability } from '../src/datafeed/marketCapabilities'
import { exchangeOf, parseMarketKey, toMarketKey } from '../src/datafeed/marketKey'
import MultiExchangeDatafeed from '../src/datafeed/MultiExchangeDatafeed'
import { baseAssetOf, buildCatalog, CatalogDeps, packCatalog, unpackCatalog } from '../src/datafeed/symbolCatalog'
import { validateSharePayload } from '../src/plugins/shareValidation'
import { createScreenerSource } from '../src/screener/sources'
import { parseScreenerQuery, serializeScreenerQuery } from '../src/screener/urlCodec'
import { DEFAULT_QUERY } from '../src/screener/filter'
import { rankSymbols } from '../src/search/symbolSearch'
import { parseBackup } from '../src/storage/backup'
import { Period, SymbolInfo } from '../src/types'
import '../src/indicators'

const MIN = 60_000
const HOUR = 60 * MIN
/** 2026-12-22T08:00:00Z */
const T0 = Date.UTC(2026, 11, 22, 8)

const period = (multiplier: number, timespan: string): Period => ({ multiplier, timespan, text: `${multiplier}${timespan}` })

const bitgetRow = (ts: number, close = 101, volume = 2) =>
  [String(ts), '100', '110', '90', String(close), String(volume), String(volume * 100)]
const bithumbRow = (ts: number, over: Record<string, number> = {}) => ({
  market: 'KRW-BTC', candle_date_time_utc: new Date(ts).toISOString().slice(0, 19), opening_price: 100, high_price: 110,
  low_price: 90, trade_price: 105, candle_acc_trade_volume: 3, candle_acc_trade_price: 300, ...over
})
const hlCandle = (t: number, c = '101', v = '2') => ({ t, T: t + MIN - 1, s: 'BTC', i: '1m', o: '100', h: '110', l: '90', c, v })

const contracts = {
  code: '00000',
  data: [
    { symbol: 'BTCUSDT', quoteCoin: 'USDT', symbolStatus: 'normal', pricePlace: '1', priceEndStep: '1', volumePlace: '4', isRwa: 'NO' },
    { symbol: 'TSLAUSDT', quoteCoin: 'USDT', symbolStatus: 'normal', pricePlace: '2', priceEndStep: '5', volumePlace: '2', isRwa: 'YES' },
    { symbol: 'OLDUSDT', quoteCoin: 'USDT', symbolStatus: 'off', pricePlace: '2', priceEndStep: '1', volumePlace: '2' }
  ]
}
const spotSymbols = {
  code: '00000',
  data: [
    { symbol: 'BTCUSDT', baseCoin: 'BTC', quoteCoin: 'USDT', status: 'online', pricePrecision: '2', quantityPrecision: '6' },
    { symbol: 'RAAPLUSDT', baseCoin: 'rAAPL', quoteCoin: 'USDT', status: 'online', pricePrecision: '2', quantityPrecision: '2' },
    { symbol: 'ETHBTC', baseCoin: 'ETH', quoteCoin: 'BTC', status: 'online', pricePrecision: '6', quantityPrecision: '4' }
  ]
}
const bitgetPerpTickers = {
  code: '00000',
  data: [{ symbol: 'BTCUSDT', lastPr: '45000', change24h: '-0.01', usdtVolume: '2000000', high24h: '46000', low24h: '44000', fundingRate: '0.0001', holdingAmount: '10', markPrice: '45000' }]
}
const hlContexts = [
  { universe: [{ name: 'BTC', szDecimals: 5 }, { name: 'kPEPE', szDecimals: 0 }, { name: 'MATIC', szDecimals: 1, isDelisted: true }] },
  [
    { markPx: '45000.0', prevDayPx: '50000.0', dayNtlVlm: '3000000', funding: '0.0000125', openInterest: '2' },
    { markPx: '0.012345', prevDayPx: '0.012', dayNtlVlm: '1000', funding: '-0.00001', openInterest: '1000' },
    { markPx: '1', prevDayPx: '1', dayNtlVlm: '0', funding: '0', openInterest: '0' }
  ]
]
const bithumbMarkets = [
  { market: 'KRW-ETH', korean_name: '이더리움' },
  { market: 'KRW-BTC', korean_name: '비트코인' },
  { market: 'BTC-ETH', korean_name: '이더리움' }
]
const bithumbTickerRows = [
  { market: 'KRW-BTC', trade_price: 61135000, signed_change_rate: -0.0018, acc_trade_price_24h: 1_450_000_000, high_price: 62000000, low_price: 60000000 },
  { market: 'KRW-ETH', trade_price: 2009000, signed_change_rate: 0.01, acc_trade_price_24h: 145_000_000, high_price: 2100000, low_price: 2000000 }
]

class FakeSocket {
  static instances: FakeSocket[] = []
  onopen: any = null
  onmessage: any = null
  onclose: any = null
  onerror: any = null
  binaryType = 'blob'
  sent: string[] = []
  closed = false
  constructor (public url: string) { FakeSocket.instances.push(this) }
  send (data: string): void { this.sent.push(data) }
  close (): void { this.closed = true }
  open (): void { this.onopen?.() }
  receive (data: unknown): void { this.onmessage?.({ data }) }
}
const socket = (): FakeSocket => FakeSocket.instances[FakeSocket.instances.length - 1]

const response = (body: unknown) => ({ ok: true, status: 200, json: async () => body })
const stubFetch = (handler: (url: URL, init?: RequestInit) => unknown) => {
  const fetchMock = vi.fn(async (input: string, init?: RequestInit) => response(handler(new URL(input), init)))
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

beforeEach(() => { FakeSocket.instances = [] })
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('주기 매핑', () => {
  it('Bitget은 UTC 경계 주기를 쓰고 현물 표기가 다르다', () => {
    expect(bitgetPlan(period(1, 'day'), false)).toMatchObject({ code: '1Dutc', factor: 1 })
    expect(bitgetPlan(period(1, 'hour'), false)!.code).toBe('1H')
    expect(bitgetPlan(period(1, 'hour'), true)!.code).toBe('1h')
    expect(bitgetPlan(period(15, 'minute'), true)!.code).toBe('15min')
    expect(bitgetPlan(period(2, 'hour'), false)).toMatchObject({ code: '1H', factor: 2 })
    expect(bitgetPlan(period(1, 'week'), true)!.code).toBe('1Wutc')
    expect(bitgetPlan(period(1, 'month'), false)!.code).toBe('1Mutc')
    expect(bitgetPlan(period(3, 'month'), false)).toBeNull()
  })

  it('Hyperliquid는 2H를 직접 주고 6H·10m은 합산한다', () => {
    expect(hyperliquidPlan(period(2, 'hour'))).toMatchObject({ code: '2h', factor: 1 })
    expect(hyperliquidPlan(period(6, 'hour'))).toMatchObject({ code: '2h', factor: 3 })
    expect(hyperliquidPlan(period(10, 'minute'))).toMatchObject({ code: '5m', factor: 2 })
    expect(hyperliquidPlan(period(1, 'month'))!.code).toBe('1M')
  })

  it('빗썸 2H는 60분봉 2개', () => {
    expect(bithumbPlan(period(2, 'hour'))).toMatchObject({ code: 'minutes/60', factor: 2 })
    expect(bithumbPlan(period(4, 'hour'))).toMatchObject({ code: 'minutes/240', factor: 1 })
    expect(bithumbPlan(period(10, 'minute'))!.code).toBe('minutes/10')
    expect(bithumbPlan(period(1, 'day'))!.code).toBe('days')
  })

  it('합산은 빗썸 시간대(KST)에 맞추고 잘린 첫 묶음을 버린다', () => {
    const bars = parseBithumbCandles([0, 1, 2, 3].map(i => bithumbRow(T0 + i * HOUR)))
    // KST 2시간 경계는 UTC 홀수 시
    expect(aggregatePeriod(bars, period(2, 'hour'), 9 * HOUR).map(b => [b.timestamp, b.volume]))
      .toEqual([[T0 + HOUR, 6], [T0 + 3 * HOUR, 3]])
  })
})

describe('REST 응답 파싱', () => {
  it('Bitget 봉·종목·시세', () => {
    expect(parseBitgetCandles([bitgetRow(T0 + HOUR), bitgetRow(T0)])[0]).toEqual({
      timestamp: T0, open: 100, high: 110, low: 90, close: 101, volume: 2, turnover: 200
    })
    const perps = normalizeBitgetContracts(contracts)
    expect(perps.map(s => s.ticker)).toEqual(['BTCUSDT', 'TSLAUSDT'])
    expect(perps[0]).toMatchObject({ exchange: 'BITGET', pricePrecision: 1, mintick: 0.1, type: 'futures', assetClass: 'crypto' })
    expect(perps[1]).toMatchObject({ mintick: 0.05, assetClass: 'tradfi', isPerpTradfi: true })
    const spot = normalizeBitgetSpotSymbols(spotSymbols)
    expect(spot).toHaveLength(1)
    expect(spot[0]).toMatchObject({ ticker: 'BTCUSDT.SPOT', type: 'spot', shortName: 'BTCUSDT (Bitget 현물)' })
    expect(parseBitgetTickers(bitgetPerpTickers, false)[0]).toEqual(['BTCUSDT', expect.objectContaining({
      price: 45000, pct24h: -1, quoteVolume24h: 2e6, fundingRatePct: 0.01, openInterest: 450000
    })])
    expect(parseBitgetTickers(bitgetPerpTickers, true)[0][0]).toBe('BTCUSDT.SPOT')
    expect(() => normalizeBitgetContracts({ code: '400171', msg: 'x' })).toThrow()
  })

  it('Hyperliquid 봉·종목·시세, 상장 폐지는 뺀다', () => {
    expect(parseHyperliquidCandle(hlCandle(T0))).toEqual({ timestamp: T0, open: 100, high: 110, low: 90, close: 101, volume: 2 })
    const list = normalizeHyperliquidMeta(hlContexts)
    expect(list.map(s => s.ticker)).toEqual(['BTC', 'kPEPE'])
    expect(list[0]).toMatchObject({ pricePrecision: 0, volumePrecision: 5, priceCurrency: 'USDC', quoteVolume24h: 3e6 })
    expect(list[1].pricePrecision).toBe(6)
    expect(baseAssetOf(list[1])).toBe('PEPE')
    const ticks = parseHyperliquidTickers(parseHyperliquidContexts(hlContexts))
    expect(ticks[1][0]).toBe('KPEPE')
    expect(ticks[0][1]).toMatchObject({ price: 45000, pct24h: -10, openInterest: 90000 })
    expect(() => parseHyperliquidContexts({ error: 'x' })).toThrow()
  })

  it('빗썸 봉·종목·시세', () => {
    expect(parseBithumbCandles([bithumbRow(T0)])[0]).toMatchObject({ timestamp: T0, close: 105, volume: 3, turnover: 300 })
    const list = normalizeBithumbMarkets(bithumbMarkets, bithumbTickerRows)
    // 거래대금 순, 원화 마켓만
    expect(list.map(s => s.ticker)).toEqual(['KRW-BTC', 'KRW-ETH'])
    expect(list[0]).toMatchObject({ koName: '비트코인', priceCurrency: 'KRW', type: 'spot', pricePrecision: 0 })
    expect(list[0].quoteVolume24h).toBeUndefined()
    expect(parseBithumbTickers(bithumbTickerRows)[1]).toEqual(['KRW-ETH', expect.objectContaining({ price: 2009000, pct24h: 1 })])
  })

  it('빗썸 WebSocket 프레임은 바이너리·문자열 모두 읽고 깨진 값은 null', () => {
    const text = JSON.stringify({ type: 'ticker', code: 'KRW-BTC' })
    const binary = new TextEncoder().encode(text).buffer
    expect(decodeBithumbFrame(binary)).toEqual(decodeBithumbFrame(text))
    expect(decodeBithumbFrame('PONG')).toBeNull()
    expect(decodeBithumbFrame(undefined)).toBeNull()
  })
})

describe('과거 조회', () => {
  const datafeed = new MultiExchangeDatafeed()

  it('빗썸 to는 KST 표기이고 200개씩 넘기며 2H로 합산한다', async () => {
    expect(toBithumbTime(T0)).toBe('2026-12-22T17:00:00')
    const fetchMock = stubFetch(url => {
      const count = Number(url.searchParams.get('count'))
      const before = Date.parse(`${url.searchParams.get('to')}Z`) - 9 * HOUR
      const last = Math.floor((before - 1) / HOUR) * HOUR
      return Array.from({ length: count }, (_, i) => bithumbRow(last - i * HOUR))
    })
    const bars = await datafeed.getHistoryKLineData({ ticker: 'KRW-BTC', exchange: 'BITHUMB' }, period(2, 'hour'), T0 - 300 * HOUR, T0)
    const first = new URL(fetchMock.mock.calls[0][0])
    expect(first.pathname).toBe('/v1/candles/minutes/60')
    expect(first.searchParams.get('to')).toBe('2026-12-22T17:00:01')
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(bars.length).toBeGreaterThan(140)
    expect(bars.every(b => (b.timestamp + 9 * HOUR) % (2 * HOUR) === 0)).toBe(true)
  })

  it('Bitget은 candles로 모자라면 history-candles로 과거를 잇는다', async () => {
    const fetchMock = stubFetch(url => {
      if (url.pathname.endsWith('/history-candles')) {
        const end = Number(url.searchParams.get('endTime'))
        return { code: '00000', data: end > T0 - 5 * HOUR ? [bitgetRow(end - 2 * HOUR), bitgetRow(end - HOUR)] : [] }
      }
      return { code: '00000', data: [bitgetRow(T0 - HOUR), bitgetRow(T0)] }
    })
    const bars = await datafeed.getHistoryKLineData({ ticker: 'BTCUSDT.SPOT', exchange: 'BITGET' }, period(1, 'hour'), T0 - 100 * HOUR, T0)
    const urls = fetchMock.mock.calls.map(([url]) => new URL(url))
    expect(urls[0].pathname).toBe('/api/v2/spot/market/candles')
    expect(urls[0].searchParams.get('symbol')).toBe('BTCUSDT')
    expect(urls[0].searchParams.get('granularity')).toBe('1h')
    expect(urls[1].searchParams.get('endTime')).toBe(String(T0 - HOUR))
    expect(bars.map(b => b.timestamp)).toEqual([-5, -4, -3, -2, -1, 0].map(h => T0 + h * HOUR))
  })

  it('Hyperliquid는 POST candleSnapshot에 원래 코인 대소문자를 보낸다', async () => {
    const bodies: any[] = []
    stubFetch((_url, init) => {
      const body = JSON.parse(String(init?.body))
      bodies.push(body)
      return body.type === 'metaAndAssetCtxs' ? hlContexts : [hlCandle(T0)]
    })
    const bars = await datafeed.getHistoryKLineData({ ticker: 'KPEPE', exchange: 'HYPERLIQUID' }, period(1, 'minute'), T0 - HOUR, T0)
    expect(bars).toHaveLength(1)
    expect(bodies[bodies.length - 1]).toMatchObject({ type: 'candleSnapshot', req: { coin: 'kPEPE', interval: '1m', endTime: T0 } })
  })

  it('한 거래소의 오류는 빈 봉으로 격리한다', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('CORS') }))
    for (const [exchange, ticker] of [['BITGET', 'BTCUSDT'], ['HYPERLIQUID', 'BTC'], ['BITHUMB', 'KRW-BTC']]) {
      await expect(datafeed.getHistoryKLineData({ ticker, exchange }, period(1, 'hour'), T0 - HOUR, T0 + 1)).resolves.toEqual([])
    }
  })
})

describe('실시간 연결', () => {
  const datafeed = new MultiExchangeDatafeed()
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('WebSocket', FakeSocket)
  })

  it('Bitget: candle 채널 구독, 30초 ping, snapshot은 마지막 봉만', () => {
    const bars: number[] = []
    datafeed.subscribe({ ticker: 'BTCUSDT.SPOT', exchange: 'BITGET' }, period(1, 'hour'), b => bars.push(b.timestamp))
    expect(socket().url).toBe('wss://ws.bitget.com/v2/ws/public')
    socket().open()
    expect(JSON.parse(socket().sent[0])).toEqual({ op: 'subscribe', args: [{ instType: 'SPOT', channel: 'candle1H', instId: 'BTCUSDT' }] })
    vi.advanceTimersByTime(30_000)
    expect(socket().sent).toContain('ping')
    socket().receive('pong')
    socket().receive(JSON.stringify({ event: 'subscribe' }))
    socket().receive(JSON.stringify({ action: 'snapshot', data: [bitgetRow(T0 - HOUR), bitgetRow(T0)] }))
    socket().receive(JSON.stringify({ action: 'update', data: [bitgetRow(T0 + HOUR)] }))
    expect(bars).toEqual([T0, T0 + HOUR])
    datafeed.unsubscribe({ ticker: 'BTCUSDT.SPOT', exchange: 'BITGET' }, period(1, 'hour'))
    expect(socket().closed).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('Hyperliquid: candle 구독과 ping, 다른 코인·주기는 무시', () => {
    const closes: number[] = []
    datafeed.subscribe({ ticker: 'BTC', exchange: 'HYPERLIQUID' }, period(1, 'minute'), b => closes.push(b.close))
    socket().open()
    expect(JSON.parse(socket().sent[0])).toEqual({ method: 'subscribe', subscription: { type: 'candle', coin: 'BTC', interval: '1m' } })
    vi.advanceTimersByTime(30_000)
    expect(socket().sent).toContain('{"method":"ping"}')
    socket().receive(JSON.stringify({ channel: 'pong' }))
    socket().receive(JSON.stringify({ channel: 'candle', data: hlCandle(T0, '105') }))
    socket().receive(JSON.stringify({ channel: 'candle', data: { ...hlCandle(T0, '1'), s: 'ETH' } }))
    expect(closes).toEqual([105])
    datafeed.unsubscribe({ ticker: 'BTC', exchange: 'HYPERLIQUID' }, period(1, 'minute'))
  })

  it('빗썸: 바이너리 ticker로 과거 마지막 봉을 잇고 누적량 증가분만 더한다', () => {
    const symbol = { ticker: 'KRW-XRP', exchange: 'BITHUMB' }
    const out: any[] = []
    rememberLastBar(symbol, period(1, 'minute'), [{ timestamp: T0, open: 100, high: 100, low: 100, close: 100, volume: 5 }])
    const off = bithumbAdapter.subscribeKline(symbol, period(1, 'minute'), b => out.push(b))
    expect(socket().url).toBe('wss://ws-api.bithumb.com/websocket/v1')
    expect(socket().binaryType).toBe('arraybuffer')
    socket().open()
    expect(JSON.parse(socket().sent[0])[1]).toEqual({ type: 'ticker', codes: ['KRW-XRP'] })
    const tick = (price: number, total: number, ts: number): ArrayBuffer => new TextEncoder().encode(JSON.stringify({
      type: 'ticker', code: 'KRW-XRP', trade_price: price, acc_trade_volume: total, trade_timestamp: ts
    })).buffer as ArrayBuffer
    socket().receive(tick(101, 1000, T0 + 1000))
    socket().receive(tick(103, 1002, T0 + 2000))
    socket().receive(JSON.stringify({ status: 'UP' }))
    socket().receive(tick(99, 1003, T0 + MIN + 1))
    expect(out.map(b => [b.timestamp, b.close, b.volume])).toEqual([
      [T0, 101, 5], [T0, 103, 7], [T0 + MIN, 99, 1]
    ])
    off()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('합산 주기의 실시간 봉은 씨앗 거래량을 중복해 더하지 않는다', () => {
    const symbol = { ticker: 'SOLUSDT', exchange: 'BITGET' }
    const merge = createLiveAggregator(symbol, period(2, 'hour'))
    const bar = (ts: number, close: number, volume: number) => ({ timestamp: ts, open: close, high: close, low: close, close, volume })
    expect(merge(bar(T0, 1, 1))).toBeNull()
    rememberLastBar(symbol, period(2, 'hour'), [bar(T0, 100, 10)])
    expect(merge(bar(T0 + HOUR, 101, 4))).toMatchObject({ timestamp: T0, close: 101, volume: 10 })
    expect(merge(bar(T0 + HOUR, 102, 6))).toMatchObject({ high: 102, volume: 12 })
    expect(merge(bar(T0 + 2 * HOUR, 90, 3))).toMatchObject({ timestamp: T0 + 2 * HOUR, open: 90, volume: 3 })
    expect(merge(bar(T0 + HOUR, 1, 99))).toBeNull()
  })
})

const custom = (over: Partial<ExchangeAdapter> = {}): ExchangeAdapter => ({
  id: 'MYEX',
  label: 'MyEx',
  searchKeys: ['myex'],
  capabilities: MARKET_CAPABILITIES.BINANCE_SPOT,
  fetchHistory: async () => [{ timestamp: T0, open: 1, high: 1, low: 1, close: 1 }],
  subscribeKline: () => () => {},
  fetchCatalog: async () => [{ ticker: 'ABCUSDT', exchange: 'MYEX', priceCurrency: 'USDT' }],
  ...over
})

describe('어댑터 레지스트리', () => {
  it('내장 8개가 같은 구조로 등록돼 있다', () => {
    expect(listExchangeAdapters().map(a => a.id)).toEqual([
      'BINANCE_PERP', 'BINANCE_SPOT', 'BYBIT_PERP', 'OKX_PERP', 'UPBIT_KRW', 'BITGET', 'HYPERLIQUID', 'BITHUMB'
    ])
    expect(screenerExchanges()).toEqual(['BINANCE_PERP', 'BYBIT_PERP', 'OKX_PERP', 'BITGET', 'HYPERLIQUID', 'BITHUMB'])
  })

  it('커스텀 어댑터를 주입하면 키·검색·조회·공유·백업이 인식하고 해제하면 원래대로', async () => {
    const symbol = { ticker: 'ABCUSDT', exchange: 'MYEX' }
    const share = { v: 1, s: symbol, p: { multiplier: 1, timespan: 'hour' } }
    expect(exchangeOf(symbol)).toBe('BINANCE_PERP')
    expect(validateSharePayload(share).ok).toBe(false)

    const unregister = registerExchangeAdapter(custom())
    try {
      expect(toMarketKey(symbol)).toBe('MYEX:ABCUSDT')
      expect(parseMarketKey('MYEX:ABCUSDT')).toEqual({ exchange: 'MYEX', ticker: 'ABCUSDT' })
      expect(exchangeLabel('MYEX')).toBe('MyEx')
      expect(rankSymbols('myex:abc', [symbol, { ticker: 'ABCUSDT', exchange: 'BINANCE_PERP' }])).toEqual([symbol])
      await expect(new MultiExchangeDatafeed().getHistoryKLineData(symbol, period(1, 'hour'), 0, T0)).resolves.toHaveLength(1)
      expect(validateSharePayload(share).ok).toBe(true)
      expect(() => parseBackup(JSON.stringify({
        app: 'open-crypto-chart', type: 'backup', version: 1, workspace: null, layouts: [], watchlists: null, alerts: [],
        drawings: { 'MYEX:ABCUSDT': [], 'BITGET:BTCUSDT.SPOT': [], 'HYPERLIQUID:BTC': [], 'BITHUMB:KRW-BTC': [] }
      }))).not.toThrow()
      const result = await buildCatalog({ fetchJson: async () => null, fetchUpbit: async () => null, exchanges: ['MYEX'] })
      expect(result.failed).toEqual([])
      expect(result.symbols.some(s => s.exchange === 'MYEX')).toBe(true)
    } finally {
      unregister()
    }
    expect(getExchangeAdapter('MYEX')).toBeUndefined()
    expect(exchangeOf(symbol)).toBe('BINANCE_PERP')
  })

  it('같은 id는 덮어쓰고 해제하면 내장이 돌아온다. 잘못된 id는 거부', () => {
    const builtin = getExchangeAdapter('BITGET')
    const unregister = registerExchangeAdapter(custom({ id: 'BITGET' }))
    expect(getExchangeAdapter('BITGET')!.label).toBe('MyEx')
    unregister()
    expect(getExchangeAdapter('BITGET')).toBe(builtin)
    expect(() => registerExchangeAdapter(custom({ id: 'my:ex' }))).toThrow()
    expect(() => registerExchangeAdapter(custom({ id: 'SYNTHETIC' }))).toThrow()
  })

  it('구독·시세 조회가 던져도 datafeed는 멈추지 않는다', () => {
    const unregister = registerExchangeAdapter(custom({ subscribeKline: () => { throw new Error('boom') } }))
    try {
      expect(() => new MultiExchangeDatafeed().subscribe({ ticker: 'ABCUSDT', exchange: 'MYEX' }, period(1, 'hour'), () => {})).not.toThrow()
    } finally {
      unregister()
    }
  })
})

const catalogDeps = (broken: string[] = []): CatalogDeps => ({
  exchanges: ['BITGET', 'HYPERLIQUID', 'BITHUMB'],
  fetchUpbit: async () => null,
  fetchJson: async url => {
    if (broken.some(part => url.includes(part))) throw new Error('down')
    if (url.includes('mix/market/contracts')) return contracts
    if (url.includes('spot/public/symbols')) return spotSymbols
    if (url.includes('hyperliquid')) return hlContexts
    if (url.includes('market/all')) return bithumbMarkets
    if (url.includes('bithumb.com/v1/ticker')) return bithumbTickerRows
    return { code: '00000', data: [] }
  }
})

describe('카탈로그·검색·MarketKey 연동', () => {
  it('신규 3거래소를 받고 검색 분류·접두어로 고른다', async () => {
    const { symbols, failed } = await buildCatalog(catalogDeps())
    expect(failed).toEqual([])
    const keys = (query: string, category?: 'spot' | 'krw' | 'futures') => rankSymbols(query, symbols, { category }).map(toMarketKey)
    expect(keys('bitget:btc')).toEqual(['BITGET:BTCUSDT', 'BITGET:BTCUSDT.SPOT'])
    expect(keys('btc', 'spot')).toEqual(['BITGET:BTCUSDT.SPOT'])
    expect(keys('btc', 'krw')).toEqual(['BITHUMB:KRW-BTC'])
    expect(keys('hl:btc')).toEqual(['HYPERLIQUID:BTC'])
    expect(keys('bithumb:비트')).toEqual(['BITHUMB:KRW-BTC'])
    // 업비트 없이도 빗썸 한글명이 다른 거래소에 붙는다
    expect(symbols.find(s => toMarketKey(s) === 'HYPERLIQUID:BTC')!.koName).toBe('비트코인')
    const restored = unpackCatalog(packCatalog(symbols))
    expect(restored.slice(0, packCatalog(symbols).length).map(toMarketKey)).toEqual(symbols.filter(s => s.exchange !== 'SYNTHETIC').map(toMarketKey))
    expect(restored.find(s => toMarketKey(s) === 'BITGET:BTCUSDT.SPOT')!.type).toBe('spot')
  })

  it('한 거래소가 실패해도 나머지는 남는다', async () => {
    const { symbols, failed } = await buildCatalog(catalogDeps(['hyperliquid']))
    expect(failed).toEqual(['HYPERLIQUID'])
    expect(symbols.some(s => s.ticker === 'TSLAUSDT' && s.exchange === 'BITGET')).toBe(true)
    expect(symbols.some(s => s.ticker === 'KRW-ETH' && s.exchange === 'BITHUMB')).toBe(true)
  })

  it('MarketKey와 capability', () => {
    expect(toMarketKey({ exchange: 'BITGET', ticker: 'btcusdt.spot' })).toBe('BITGET:BTCUSDT.SPOT')
    expect(parseMarketKey('BITHUMB:KRW-BTC')).toEqual({ exchange: 'BITHUMB', ticker: 'KRW-BTC' })
    expect(getMarketCapability({ exchange: 'BITGET', ticker: 'BTCUSDT' } as SymbolInfo).funding).toBe(true)
    expect(getMarketCapability({ exchange: 'BITGET', ticker: 'BTCUSDT.SPOT' } as SymbolInfo).funding).toBe(false)
    expect(getMarketCapability({ exchange: 'BITHUMB' }).funding).toBe(false)
  })
})

describe('스크리너 연동', () => {
  const source = (broken: string[] = [], usdKrw: number | null = 1450) => createScreenerSource({
    exchanges: () => ['BITGET', 'HYPERLIQUID', 'BITHUMB'],
    fetchUsdKrw: async () => usdKrw,
    getCatalog: async () => (await buildCatalog(catalogDeps())).symbols,
    fetchJson: async url => {
      if (broken.some(part => url.includes(part))) throw new Error('down')
      if (url.includes('bitget')) return bitgetPerpTickers
      if (url.includes('hyperliquid')) return hlContexts
      return bithumbTickerRows
    }
  })

  it('세 거래소 행, 빗썸 거래대금은 USD 환산', async () => {
    const result = await source().load()
    expect(result.failed).toEqual([])
    expect(result.rows.map(r => r.marketKey)).toEqual([
      'BITGET:BTCUSDT', 'HYPERLIQUID:BTC', 'HYPERLIQUID:KPEPE', 'BITHUMB:KRW-BTC', 'BITHUMB:KRW-ETH'
    ])
    expect(result.rows[0]).toMatchObject({ change24hPct: -1, fundingRatePct: 0.01, openInterestUsd: 450000, rangePos24h: 50 })
    expect(result.rows[1]).toMatchObject({ change24hPct: -10, fundingRatePct: 0.00125, rangePos24h: null })
    expect(result.rows[3]).toMatchObject({ price: 61135000, quoteVolume24h: 1e6 })
  })

  it('한 곳의 오류와 환율 실패는 그 거래소만 뺀다', async () => {
    expect((await source(['bitget']).load()).failed).toEqual(['BITGET'])
    const noFx = await source([], null).load()
    expect(noFx.failed).toEqual(['BITHUMB'])
    expect(noFx.rows.length).toBeGreaterThan(0)
  })

  it('정규화는 카탈로그에 없는 원화 종목을 만들지 않는다', () => {
    expect(normalizeBithumbScreener(bithumbTickerRows, [], 1450)).toEqual([])
    expect(normalizeBitgetScreener(bitgetPerpTickers, [])).toHaveLength(1)
    expect(normalizeHyperliquidScreener(parseHyperliquidContexts(hlContexts), [])[1].symbol.ticker).toBe('kPEPE')
  })

  it('URL 조건에 새 거래소를 담는다', () => {
    const query = { ...DEFAULT_QUERY, exchanges: ['BITGET', 'HYPERLIQUID', 'BITHUMB'] }
    const hash = serializeScreenerQuery(query)
    expect(hash).toContain('ex=bitget%2Chyperliquid%2Cbithumb')
    expect(parseScreenerQuery(hash)!.exchanges).toEqual(query.exchanges)
  })
})
