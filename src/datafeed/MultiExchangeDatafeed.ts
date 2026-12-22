import { Datafeed, DatafeedSubscribeCallback, ExtendedKLineData, Period, SubscribeOptions, SymbolInfo, SymbolSearchOptions } from '../types'
import { periodToMs } from './barMath'
import { exchangeOf, MarketExchange, MarketKey, normalizeTicker, toMarketKey } from './marketKey'
import { upbitQueue } from './net/rateLimitedQueue'
import { upbitLive } from './live/upbitLive'
import { binanceMiniTicker } from './live/binanceMiniTicker'
import { HubTick, tickerHub } from './live/tickerHub'
import { DEFAULT_CRYPTO_SYMBOLS } from './defaultSymbols'
import { getExchangeAdapter } from './exchanges'
import { BINANCE_PERP_REST, BinanceMarketId, fetchBinanceKlines } from './exchanges/binance'
import { fetchBybitKlines } from './exchanges/bybit'
import {
  createLiveRoller, fetchJsonOrNull, finite, rememberLastBar, shareInflight, sortAndDedupeBars, toBinanceInterval
} from './exchanges/shared'
import type { ExchangeQuote } from './exchanges/types'
import { fetchUpbitJson, fetchUpbitKlines, UPBIT_REST } from './exchanges/upbit'
import { getCatalogSymbols } from './symbolCatalog'
import { rankSymbols, SearchCategory } from '../search/symbolSearch'
import { matchesTradfiGroup, TradfiGroup } from '../search/tradfiGroups'

export { sortAndDedupeBars, toBinanceInterval, toBybitInterval, toOkxBar } from './exchanges/shared'

export type SupportedExchange = MarketExchange

const BINANCE_PERP_DATA = 'https://fapi.binance.com/futures/data'

const FX_URL = 'https://open.er-api.com/v6/latest/USD'
const FX_SOURCE = 'open.er-api.com'
const FX_TTL_MS = 30 * 60 * 1000

// 모듈 공유 캐시 (멀티차트에서도 API 호출 중복 방지)
const htfCache = new Map<string, ExtendedKLineData[]>()
const oiCache = new Map<string, { fetchedAt: number, data: Array<{ timestamp: number, oiValue: number, oiQty: number }> }>()
const fundingCache = new Map<string, { fetchedAt: number, data: Array<{ timestamp: number, ratePct: number }> }>()
let usdKrwCache: { fetchedAt: number, rate: number } | null = null
let loadPriority = 10

export interface OpenInterestPoint {
  timestamp: number
  oiValue: number
  oiQty: number
}

export interface FundingPoint {
  timestamp: number
  ratePct: number
}

export interface FxSnapshot {
  rate: number | null
  asOf: number | null
  source: string
  status: 'fresh' | 'cached' | 'unavailable'
}

export interface LiveMarketSummary {
  marketKey: MarketKey
  lastPrice?: number
  change24hPct?: number
  quoteVolume24h?: number
  fundingRatePct?: number
  nextFundingTime?: number
  usdKrw: number | null
  fx: FxSnapshot
  usdtKimpPct?: number
  btcKimpPct?: number
}

export function normalizeBaseTicker (symbol: Pick<SymbolInfo, 'ticker'>): string {
  return normalizeTicker(symbol.ticker)
}

export function getHtfCacheKey (symbol: Pick<SymbolInfo, 'exchange' | 'ticker'>, interval: '1h' | '4h'): string {
  const ex = symbol.exchange ?? 'BINANCE_PERP'
  return `${ex}:${normalizeBaseTicker(symbol)}:${interval}`
}

export function getCachedHtfBars (symbol: Pick<SymbolInfo, 'exchange' | 'ticker'>, interval: '1h' | '4h'): ExtendedKLineData[] {
  return htfCache.get(getHtfCacheKey(symbol, interval)) ?? []
}

export function setCachedHtfBars (symbol: Pick<SymbolInfo, 'exchange' | 'ticker'>, interval: '1h' | '4h', bars: ExtendedKLineData[]): void {
  htfCache.set(getHtfCacheKey(symbol, interval), bars)
}

export function getCachedOpenInterest (symbol: Pick<SymbolInfo, 'exchange' | 'ticker'>, period: Period): OpenInterestPoint[] {
  return oiCache.get(`${toMarketKey(symbol)}:${toBinanceOiPeriod(period)}`)?.data ?? []
}

export function getCachedFundingHistory (symbol: Pick<SymbolInfo, 'exchange' | 'ticker'>): FundingPoint[] {
  return fundingCache.get(toMarketKey(symbol))?.data ?? []
}

export { DEFAULT_CRYPTO_SYMBOLS, periodToMs }

export function toBinanceOiPeriod (period: Period): string {
  const mins = periodToMs(period) / 60000
  if (mins <= 5) return '5m'
  if (mins <= 15) return '15m'
  if (mins <= 30) return '30m'
  if (mins <= 60) return '1h'
  if (mins <= 120) return '2h'
  if (mins <= 240) return '4h'
  if (mins <= 720) return '12h'
  return '1d'
}

export function buildKimpCandles (
  upbitBars: ExtendedKLineData[],
  binanceBars: ExtendedKLineData[],
  usdKrw: number
): ExtendedKLineData[] {
  if (usdKrw <= 0) return []
  const bMap = new Map<number, ExtendedKLineData>()
  for (const b of binanceBars) bMap.set(b.timestamp, b)
  const out: ExtendedKLineData[] = []
  for (const u of upbitBars) {
    const b = bMap.get(u.timestamp)
    if (!b || b.open <= 0 || b.close <= 0 || b.high <= 0 || b.low <= 0) continue
    const o = ((u.open / (b.open * usdKrw)) - 1) * 100
    const c = ((u.close / (b.close * usdKrw)) - 1) * 100
    const hVal = ((u.high / (b.high * usdKrw)) - 1) * 100
    const lVal = ((u.low / (b.low * usdKrw)) - 1) * 100
    out.push({
      timestamp: u.timestamp,
      open: o,
      high: Math.max(o, c, hVal, lVal),
      low: Math.min(o, c, hVal, lVal),
      close: c,
      volume: u.volume ?? 0
    })
  }
  return sortAndDedupeBars(out)
}

export function buildGapCandles (
  aBars: ExtendedKLineData[],
  bBars: ExtendedKLineData[],
  unit: 'bps' | 'ratio' = 'bps'
): ExtendedKLineData[] {
  const bMap = new Map<number, ExtendedKLineData>()
  for (const b of bBars) bMap.set(b.timestamp, b)
  const out: ExtendedKLineData[] = []
  for (const a of aBars) {
    const b = bMap.get(a.timestamp)
    if (!b || b.open <= 0 || b.close <= 0 || b.high <= 0 || b.low <= 0) continue
    const calc = (x: number, y: number) => unit === 'bps' ? ((x - y) / y) * 10000 : x / y
    const o = calc(a.open, b.open)
    const c = calc(a.close, b.close)
    const hVal = calc(a.high, b.high)
    const lVal = calc(a.low, b.low)
    out.push({
      timestamp: a.timestamp,
      open: o,
      high: Math.max(o, c, hVal, lVal),
      low: Math.min(o, c, hVal, lVal),
      close: c,
      volume: a.volume ?? 0
    })
  }
  return sortAndDedupeBars(out)
}

export function fetchUsdKrwRate (): Promise<FxSnapshot> {
  const cached = usdKrwCache
  if (cached && Date.now() - cached.fetchedAt < FX_TTL_MS) {
    return Promise.resolve({ rate: cached.rate, asOf: cached.fetchedAt, source: FX_SOURCE, status: 'fresh' })
  }
  return shareInflight('fx:USDKRW', async (): Promise<FxSnapshot> => {
    try {
      const res = await fetch(FX_URL)
      const json = await res.json()
      const rate = parseFloat(json?.rates?.KRW)
      if (Number.isFinite(rate) && rate > 500) {
        usdKrwCache = { fetchedAt: Date.now(), rate }
        return { rate, asOf: usdKrwCache.fetchedAt, source: FX_SOURCE, status: 'fresh' }
      }
    } catch {
      // ignore
    }
    return usdKrwCache
      ? { rate: usdKrwCache.rate, asOf: usdKrwCache.fetchedAt, source: FX_SOURCE, status: 'cached' }
      : { rate: null, asOf: null, source: FX_SOURCE, status: 'unavailable' }
  })
}

export async function fetchBinanceOpenInterest (ticker: string, period: Period): Promise<OpenInterestPoint[]> {
  const clean = normalizeTicker(ticker)
  const oiPeriod = toBinanceOiPeriod(period)
  const key = `${toMarketKey({ exchange: 'BINANCE_PERP', ticker: clean })}:${oiPeriod}`
  const now = Date.now()
  const cached = oiCache.get(key)
  if (cached && now - cached.fetchedAt < 2 * 60 * 1000) {
    return cached.data
  }
  return shareInflight(`oi:${key}`, async () => {
    try {
      const res = await fetch(`${BINANCE_PERP_DATA}/openInterestHist?symbol=${encodeURIComponent(clean)}&period=${oiPeriod}&limit=500`)
      if (!res.ok) return cached?.data ?? []
      const rows = await res.json()
      if (!Array.isArray(rows)) return cached?.data ?? []
      const data: OpenInterestPoint[] = rows
        .map((r: any) => ({
          timestamp: Number(r.timestamp),
          oiQty: parseFloat(r.sumOpenInterest) || 0,
          oiValue: parseFloat(r.sumOpenInterestValue) || 0
        }))
        .sort((a, b) => a.timestamp - b.timestamp)
      oiCache.set(key, { fetchedAt: now, data })
      return data
    } catch {
      return cached?.data ?? []
    }
  })
}

export async function fetchBinanceFundingHistory (ticker: string): Promise<FundingPoint[]> {
  const clean = normalizeTicker(ticker)
  const key = toMarketKey({ exchange: 'BINANCE_PERP', ticker: clean })
  const now = Date.now()
  const cached = fundingCache.get(key)
  if (cached && now - cached.fetchedAt < 2 * 60 * 1000) {
    return cached.data
  }
  return shareInflight(`funding:${key}`, async () => {
    try {
      const res = await fetch(`${BINANCE_PERP_REST}/fundingRate?symbol=${encodeURIComponent(clean)}&limit=300`)
      if (!res.ok) return cached?.data ?? []
      const rows = await res.json()
      if (!Array.isArray(rows)) return cached?.data ?? []
      const data: FundingPoint[] = rows
        .map((r: any) => ({
          timestamp: Number(r.fundingTime),
          ratePct: (parseFloat(r.fundingRate) || 0) * 100
        }))
        .sort((a, b) => a.timestamp - b.timestamp)
      fundingCache.set(key, { fetchedAt: now, data })
      return data
    } catch {
      return cached?.data ?? []
    }
  })
}

interface UpbitQuote {
  price: number
  changePct: number
  accTradePrice24h: number
}

let upbitRestInflight: Promise<void> | null = null

/** 업비트 시세: WebSocket 캐시를 우선하고, 받지 못한 종목만 REST 큐로 조회 */
async function fetchUpbitQuotes (codes: string[]): Promise<Map<string, UpbitQuote>> {
  await upbitLive.waitForTickers(codes, 3000)
  const out = new Map<string, UpbitQuote>()
  const fillFromLive = (): string[] => codes.filter(code => {
    const ticker = upbitLive.getTicker(code)
    if (ticker) out.set(code, ticker)
    return !out.has(code)
  })
  // 이미 다 받았으면 분당 한도를 기다리는 앞선 REST 요청에 묶이지 않는다
  if (fillFromLive().length === 0) return out
  while (upbitRestInflight) await upbitRestInflight
  const missing = fillFromLive()
  if (missing.length === 0) return out
  // 헤더 김프용 기본 2종(KRW-BTC, KRW-USDT)을 함께 묶어 1회 REST로 중복 호출을 막는다
  const batch = Array.from(new Set([...missing, 'KRW-BTC', 'KRW-USDT'])).sort()
  const url = `${UPBIT_REST}/ticker?markets=${batch.map(encodeURIComponent).join(',')}`
  const task = (async () => {
    try {
      // 대기하는 동안 WebSocket이 채웠으면 REST를 건너뛴다
      const rows = await upbitQueue.schedule(url, () => fetchUpbitJson(url), 2,
        () => missing.every(code => upbitLive.getTicker(code) !== undefined))
      if (Array.isArray(rows)) {
        const now = Date.now()
        const seeded = []
        for (const r of rows) {
          const price = finite(r.trade_price)
          if (price === undefined) continue
          const changePct = (finite(r.signed_change_rate) ?? 0) * 100
          const accTradePrice24h = finite(r.acc_trade_price_24h) ?? 0
          out.set(r.market, { price, changePct, accTradePrice24h })
          seeded.push({
            code: String(r.market),
            price,
            changePct,
            accTradePrice24h,
            tradeVolume: finite(r.trade_volume) ?? 0,
            tradeTs: finite(r.trade_timestamp) ?? now,
            receivedAt: now,
            isSnapshot: true
          })
        }
        if (seeded.length > 0) upbitLive.seedTickers(seeded)
      }
    } catch {
      // 시세 미수신은 요약에서 비워 둔다
    }
  })()
  upbitRestInflight = task
  try {
    await task
  } finally {
    if (upbitRestInflight === task) upbitRestInflight = null
  }
  fillFromLive()
  return out
}

async function fetchBinancePerpPrice (ticker: string): Promise<number | undefined> {
  return binanceMiniTicker.getTicker(ticker)?.price ??
    finite((await fetchJsonOrNull(`${BINANCE_PERP_REST}/ticker/price?symbol=${encodeURIComponent(ticker)}`))?.price)
}

/** 한 거래소의 조회 오류가 요약 전체를 깨지 않게 비운다 */
async function fetchExchangeQuote (ex: SupportedExchange, ticker: string, skipPrice: boolean): Promise<ExchangeQuote> {
  try {
    return await getExchangeAdapter(ex)?.fetchQuote?.(ticker, skipPrice) ?? {}
  } catch {
    return {}
  }
}

/** 합성 종목의 현재값. ticker는 KIMP:<coin> | GAP:BTC_BYBIT_BINANCE | RATIO:ETHBTC */
function syntheticValue (ticker: string, a: number | undefined, b: number | undefined, usdKrw: number | null): number | undefined {
  if (a === undefined || b === undefined || !(b > 0)) return undefined
  if (ticker.startsWith('KIMP:')) return usdKrw ? ((a / (b * usdKrw)) - 1) * 100 : undefined
  if (ticker.startsWith('GAP:')) return ((a - b) / b) * 10000
  return a / b
}

export async function fetchLiveMarketSummary (symbol: SymbolInfo, options: { skipPrice?: boolean } = {}): Promise<LiveMarketSummary> {
  const ex = exchangeOf(symbol)
  const clean = normalizeBaseTicker(symbol)
  const kimpCoin = ex === 'SYNTHETIC' && clean.startsWith('KIMP:') ? clean.split(':')[1] : null
  const selectedUpbit = ex === 'UPBIT_KRW' ? clean : (kimpCoin ? `KRW-${kimpCoin}` : null)
  const upbitCodes = Array.from(new Set(['KRW-BTC', 'KRW-USDT', ...(selectedUpbit ? [selectedUpbit] : [])]))

  const [fx, upbit, btcUsd, quote] = await Promise.all([
    fetchUsdKrwRate(),
    fetchUpbitQuotes(upbitCodes),
    fetchBinancePerpPrice('BTCUSDT'),
    fetchExchangeQuote(ex, clean, options.skipPrice === true)
  ])

  const summary: LiveMarketSummary = { marketKey: toMarketKey(symbol), usdKrw: fx.rate, fx, ...quote }

  if (ex === 'UPBIT_KRW') {
    const row = upbit.get(clean)
    summary.lastPrice = row?.price
    summary.change24hPct = row?.changePct
    summary.quoteVolume24h = row?.accTradePrice24h
  } else if (kimpCoin) {
    summary.lastPrice = syntheticValue(clean, upbit.get(`KRW-${kimpCoin}`)?.price, await fetchBinancePerpPrice(`${kimpCoin}USDT`), fx.rate)
  } else if (clean === 'GAP:BTC_BYBIT_BINANCE') {
    summary.lastPrice = syntheticValue(clean, (await fetchExchangeQuote('BYBIT_PERP', 'BTCUSDT', false)).lastPrice, btcUsd, null)
  } else if (clean === 'RATIO:ETHBTC') {
    summary.lastPrice = syntheticValue(clean, await fetchBinancePerpPrice('ETHUSDT'), btcUsd, null)
  }

  if (fx.rate) {
    const usdt = upbit.get('KRW-USDT')?.price
    const btcKrw = upbit.get('KRW-BTC')?.price
    if (usdt) summary.usdtKimpPct = ((usdt / fx.rate) - 1) * 100
    if (btcKrw && btcUsd) summary.btcKimpPct = ((btcKrw / (btcUsd * fx.rate)) - 1) * 100
  }
  return summary
}

/** 워치리스트·알람용 합성 종목 일괄 조회 (업비트 REST를 한 번으로 묶어 429를 줄인다) */
export async function fetchSyntheticTicks (tickers: string[]): Promise<Array<[string, HubTick]>> {
  const cleaned = tickers.map(t => t.toUpperCase())
  const kimpCoins = cleaned.filter(t => t.startsWith('KIMP:')).map(t => t.split(':')[1]).filter(Boolean)
  const needsGap = cleaned.includes('GAP:BTC_BYBIT_BINANCE')
  const needsRatio = cleaned.includes('RATIO:ETHBTC')
  const binanceCoins = new Set<string>(kimpCoins)
  if (needsGap || needsRatio) binanceCoins.add('BTC')
  if (needsRatio) binanceCoins.add('ETH')

  const [fx, upbit, bybitBtc, binancePairs] = await Promise.all([
    kimpCoins.length > 0 ? fetchUsdKrwRate() : Promise.resolve({ rate: null as number | null }),
    kimpCoins.length > 0 ? fetchUpbitQuotes(Array.from(new Set(kimpCoins.map(c => `KRW-${c}`)))) : Promise.resolve(new Map<string, UpbitQuote>()),
    needsGap ? fetchExchangeQuote('BYBIT_PERP', 'BTCUSDT', false) : Promise.resolve({} as ExchangeQuote),
    Promise.all(Array.from(binanceCoins).map(async coin => [coin, await fetchBinancePerpPrice(`${coin}USDT`)] as const))
  ])
  const binanceMap = new Map(binancePairs)
  const now = Date.now()
  const out: Array<[string, HubTick]> = []

  for (const raw of tickers) {
    const t = raw.toUpperCase()
    let price: number | undefined
    if (t.startsWith('KIMP:')) {
      const coin = t.split(':')[1]
      price = syntheticValue(t, upbit.get(`KRW-${coin}`)?.price, binanceMap.get(coin), fx.rate)
    } else if (t === 'GAP:BTC_BYBIT_BINANCE') {
      price = syntheticValue(t, bybitBtc.lastPrice, binanceMap.get('BTC'), null)
    } else if (t === 'RATIO:ETHBTC') {
      price = syntheticValue(t, binanceMap.get('ETH'), binanceMap.get('BTC'), null)
    }
    if (price !== undefined && Number.isFinite(price)) {
      out.push([raw, { price, pct24h: 0, updatedAt: now }])
    }
  }
  return out
}

tickerHub.setSyntheticPrices(fetchSyntheticTicks)

const periodKey = (period: Period): string => `${period.multiplier}${period.timespan}`

export default class MultiExchangeDatafeed implements Datafeed {
  private _dispose: (() => void) | null = null

  async searchSymbols (search?: string, options: SymbolSearchOptions = {}): Promise<SymbolInfo[]> {
    const all = await getCatalogSymbols()
    // 서브그룹은 60개로 자르기 전에 거른다
    const pool = all.filter(s => matchesTradfiGroup(s, options.tradfiGroup as TradfiGroup | undefined))
    return rankSymbols(search ?? '', pool, { category: options.category as SearchCategory | undefined }).slice(0, 60)
  }

  private async _fetchSyntheticKlines (symbol: SymbolInfo, period: Period, from: number, to: number, priority = 1): Promise<ExtendedKLineData[]> {
    const t = symbol.ticker.toUpperCase()
    const stepMs = periodToMs(period)
    const safeStart = Math.max(from, to - 200 * stepMs)
    const interval = toBinanceInterval(period)

    if (t.startsWith('KIMP:')) {
      const coin = t.split(':')[1] || 'BTC'
      const upbitCount = Math.min(200, Math.max(2, Math.ceil((to - safeStart) / stepMs) + 1))
      const [fx, upbitBars, binanceBars] = await Promise.all([
        fetchUsdKrwRate(),
        fetchUpbitKlines(`KRW-${coin}`, period, to, upbitCount, priority),
        fetchBinanceKlines('BINANCE_PERP', `${coin}USDT`, interval, safeStart, to, 250)
      ])
      return fx.rate === null ? [] : buildKimpCandles(upbitBars, binanceBars, fx.rate)
    }
    if (t === 'GAP:BTC_BYBIT_BINANCE') {
      const [bybitBars, binanceBars] = await Promise.all([
        fetchBybitKlines('BTCUSDT', period, to, 300),
        fetchBinanceKlines('BINANCE_PERP', 'BTCUSDT', interval, Math.max(from, to - 300 * stepMs), to, 300)
      ])
      return buildGapCandles(bybitBars, binanceBars, 'bps')
    }
    if (t === 'RATIO:ETHBTC') {
      const [ethBars, btcBars] = await Promise.all([
        fetchBinanceKlines('BINANCE_PERP', 'ETHUSDT', interval, Math.max(from, to - 500 * stepMs), to, 500),
        fetchBinanceKlines('BINANCE_PERP', 'BTCUSDT', interval, Math.max(from, to - 500 * stepMs), to, 500)
      ])
      return buildGapCandles(ethBars, btcBars, 'ratio')
    }
    return []
  }

  async prefetchAuxData (symbol: SymbolInfo, period: Period): Promise<void> {
    const ex = (symbol.exchange ?? 'BINANCE_PERP') as SupportedExchange
    const clean = normalizeBaseTicker(symbol)
    const tasks: Array<Promise<unknown>> = []

    if (ex === 'BINANCE_PERP' || ex === 'BINANCE_SPOT') {
      tasks.push(
        fetchBinanceKlines(ex as BinanceMarketId, clean, '4h', undefined, undefined, 300).then(bars => {
          if (bars.length > 0) setCachedHtfBars(symbol, '4h', bars)
        }),
        fetchBinanceKlines(ex as BinanceMarketId, clean, '1h', undefined, undefined, 300).then(bars => {
          if (bars.length > 0) setCachedHtfBars(symbol, '1h', bars)
        })
      )
    }
    if (ex === 'BINANCE_PERP') {
      tasks.push(
        fetchBinanceOpenInterest(clean, period),
        fetchBinanceFundingHistory(clean)
      )
    }
    await Promise.allSettled(tasks)
  }

  async getHistoryKLineData (symbol: SymbolInfo, period: Period, from: number, to: number): Promise<ExtendedKLineData[]> {
    const key = `history:${toMarketKey(symbol)}:${periodKey(period)}:${from}:${to}`
    const bars = await shareInflight(key, () => this._loadHistory(symbol, period, from, to))
    rememberLastBar(symbol, period, bars)
    return bars.map(b => ({ ...b }))
  }

  /** 비교 겹쳐 그리기용. 지표 보조 데이터와 실시간 씨앗 봉을 건드리지 않는다 */
  async getCompareKLineData (symbol: SymbolInfo, period: Period, from: number, to: number): Promise<ExtendedKLineData[]> {
    const key = `compare:${toMarketKey(symbol)}:${periodKey(period)}:${from}:${to}`
    const bars = await shareInflight(key, () => this._loadHistory(symbol, period, from, to, false))
    return bars.map(b => ({ ...b }))
  }

  private async _loadHistory (symbol: SymbolInfo, period: Period, from: number, to: number, withAux = true): Promise<ExtendedKLineData[]> {
    const ex = exchangeOf(symbol)
    const stepMs = periodToMs(period)
    // 최신 구간 조회는 나중 요청일수록 먼저 (종목을 빠르게 바꿀 때 지금 보는 차트 우선)
    const priority = to >= Date.now() - 2 * stepMs ? ++loadPriority : 1

    try {
      const auxPromise = withAux ? this.prefetchAuxData(symbol, period) : Promise.resolve()
      const barsPromise = ex === 'SYNTHETIC'
        ? this._fetchSyntheticKlines(symbol, period, from, to, priority)
        : getExchangeAdapter(ex)!.fetchHistory({ symbol, period, from, to, priority })

      const [bars] = await Promise.all([barsPromise, auxPromise])
      return bars
    } catch {
      return []
    }
  }

  subscribe (symbol: SymbolInfo, period: Period, callback: DatafeedSubscribeCallback, opts?: SubscribeOptions): void {
    this.unsubscribe(symbol, period)

    let active = true
    const emit: DatafeedSubscribeCallback = bar => {
      if (active) callback(bar)
    }
    const resync = opts?.onResync
      ? () => { if (active) opts.onResync!() }
      : undefined

    const ex = exchangeOf(symbol)
    let off: () => void = () => {}
    try {
      off = ex === 'SYNTHETIC'
        ? this._subscribeSynthetic(symbol, period, emit, resync)
        : getExchangeAdapter(ex)!.subscribeKline(symbol, period, emit, resync)
    } catch {
      // 한 거래소 구독 실패가 화면 전체를 멈추지 않게 한다
    }

    this._dispose = () => {
      active = false
      off()
    }
  }

  /** 두 다리의 실시간 시세로 마지막 봉을 갱신하고 60초마다 REST 값으로 보정 */
  private _subscribeSynthetic (symbol: SymbolInfo, period: Period, callback: DatafeedSubscribeCallback, onResync?: () => void): () => void {
    const t = symbol.ticker.toUpperCase()
    const roll = createLiveRoller(symbol, period)
    const offs: Array<() => void> = []
    let a: number | undefined
    let b: number | undefined
    let usdKrw: number | null = null
    let lastEventTs = 0
    let active = true
    let correcting = false

    const push = (ts: number): void => {
      const value = syntheticValue(t, a, b, usdKrw)
      if (value === undefined) return
      const bar = roll({ price: value, ts })
      if (bar) callback(bar)
    }
    const watchBinance = (legA: string | null, legB: string): void => {
      offs.push(binanceMiniTicker.subscribe(rows => {
        let changed = false
        for (const row of rows) {
          if (row.symbol === legA) a = row.price
          else if (row.symbol === legB) b = row.price
          else continue
          changed = true
          lastEventTs = row.eventTs
        }
        if (changed) push(lastEventTs)
      }, onResync))
    }

    if (t.startsWith('KIMP:')) {
      const coin = t.split(':')[1] || 'BTC'
      offs.push(upbitLive.subscribeTicker(`KRW-${coin}`, ticker => {
        a = ticker.price
        push(ticker.tradeTs)
      }))
      if (onResync) offs.push(upbitLive.onReconnected(onResync))
      watchBinance(null, `${coin}USDT`)
      fetchUsdKrwRate().then(fx => { usdKrw = fx.rate })
    } else if (t === 'GAP:BTC_BYBIT_BINANCE') {
      offs.push(getExchangeAdapter('BYBIT_PERP')!.subscribeKline({ exchange: 'BYBIT_PERP', ticker: 'BTCUSDT' }, period, bar => { a = bar.close }, onResync))
      watchBinance(null, 'BTCUSDT')
    } else if (t === 'RATIO:ETHBTC') {
      watchBinance('ETHUSDT', 'BTCUSDT')
    }

    const timer = setInterval(async () => {
      if (correcting) return
      correcting = true
      try {
        if (t.startsWith('KIMP:')) usdKrw = (await fetchUsdKrwRate()).rate
        const now = Date.now()
        const bars = await this._fetchSyntheticKlines(symbol, period, now - 3 * periodToMs(period), now, 0)
        const last = bars[bars.length - 1]
        if (active && last) {
          rememberLastBar(symbol, period, bars)
          callback({ ...last })
        }
      } catch {
        // 다음 주기에 다시 보정
      } finally {
        correcting = false
      }
    }, 60_000)

    return () => {
      active = false
      clearInterval(timer)
      offs.forEach(off => off())
    }
  }

  unsubscribe (_symbol: SymbolInfo, _period: Period): void {
    this._dispose?.()
    this._dispose = null
  }
}
