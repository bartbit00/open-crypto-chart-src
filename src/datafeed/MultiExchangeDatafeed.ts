import { Datafeed, DatafeedSubscribeCallback, ExtendedKLineData, Period, SubscribeOptions, SymbolInfo } from '../types'
import { aggregateBars, LiveTick, mergeBars, rollLiveBar } from './barMath'
import { exchangeOf, MarketExchange, MarketKey, normalizeTicker, toMarketKey } from './marketKey'
import { getMarketCapability, MARKET_CAPABILITIES, UPBIT_CANDLE_UNITS, upbitCandleUnit } from './marketCapabilities'
import { RateLimitError, upbitQueue } from './net/rateLimitedQueue'
import { createReconnectingSocket } from './net/reconnectingSocket'
import { upbitLive } from './live/upbitLive'
import { binanceMiniTicker } from './live/binanceMiniTicker'

export type SupportedExchange = MarketExchange

const BINANCE_PERP_REST = 'https://fapi.binance.com/fapi/v1'
const BINANCE_PERP_DATA = 'https://fapi.binance.com/futures/data'
const BINANCE_SPOT_REST = 'https://api.binance.com/api/v3'

const BYBIT_REST = 'https://api.bybit.com/v5/market'

const OKX_REST = 'https://www.okx.com/api/v5/market'
const OKX_PUBLIC_REST = 'https://www.okx.com/api/v5/public'

const UPBIT_REST = 'https://api.upbit.com/v1'

const FX_URL = 'https://open.er-api.com/v6/latest/USD'
const FX_SOURCE = 'open.er-api.com'
const FX_TTL_MS = 30 * 60 * 1000

// 모듈 공유 캐시 (멀티차트에서도 API 호출 중복 방지)
const htfCache = new Map<string, ExtendedKLineData[]>()
const oiCache = new Map<string, { fetchedAt: number, data: Array<{ timestamp: number, oiValue: number, oiQty: number }> }>()
const fundingCache = new Map<string, { fetchedAt: number, data: Array<{ timestamp: number, ratePct: number }> }>()
const lastHistoryBars = new Map<string, ExtendedKLineData>()
const inflight = new Map<string, Promise<unknown>>()
let usdKrwCache: { fetchedAt: number, rate: number } | null = null
let sharedSymbolCache: { fetchedAt: number, items: SymbolInfo[] } | null = null
let pendingSymbolSearch: Promise<SymbolInfo[]> | null = null
let loadPriority = 10

function shareInflight<T> (key: string, task: () => Promise<T>): Promise<T> {
  const existing = inflight.get(key)
  if (existing) return existing as Promise<T>
  const promise = task().finally(() => inflight.delete(key))
  inflight.set(key, promise)
  return promise
}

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

export const DEFAULT_CRYPTO_SYMBOLS: SymbolInfo[] = [
  { ticker: 'BTCUSDT', shortName: 'BTCUSDT.P', name: '비트코인 무기한 선물 (Binance)', exchange: 'BINANCE_PERP', market: 'crypto', pricePrecision: 1, volumePrecision: 3, mintick: 0.1, priceCurrency: 'USDT', type: 'futures' },
  { ticker: 'ETHUSDT', shortName: 'ETHUSDT.P', name: '이더리움 무기한 선물 (Binance)', exchange: 'BINANCE_PERP', market: 'crypto', pricePrecision: 2, volumePrecision: 3, mintick: 0.01, priceCurrency: 'USDT', type: 'futures' },
  { ticker: 'SOLUSDT', shortName: 'SOLUSDT.P', name: '솔라나 무기한 선물 (Binance)', exchange: 'BINANCE_PERP', market: 'crypto', pricePrecision: 3, volumePrecision: 0, mintick: 0.001, priceCurrency: 'USDT', type: 'futures' },
  { ticker: 'XRPUSDT', shortName: 'XRPUSDT.P', name: '리플 무기한 선물 (Binance)', exchange: 'BINANCE_PERP', market: 'crypto', pricePrecision: 4, volumePrecision: 1, mintick: 0.0001, priceCurrency: 'USDT', type: 'futures' },
  { ticker: 'BNBUSDT', shortName: 'BNBUSDT.P', name: 'BNB 무기한 선물 (Binance)', exchange: 'BINANCE_PERP', market: 'crypto', pricePrecision: 2, volumePrecision: 2, mintick: 0.01, priceCurrency: 'USDT', type: 'futures' },
  { ticker: 'DOGEUSDT', shortName: 'DOGEUSDT.P', name: '도지코인 무기한 선물 (Binance)', exchange: 'BINANCE_PERP', market: 'crypto', pricePrecision: 5, volumePrecision: 0, mintick: 0.00001, priceCurrency: 'USDT', type: 'futures' },
  { ticker: 'SUIUSDT', shortName: 'SUIUSDT.P', name: '수이 무기한 선물 (Binance)', exchange: 'BINANCE_PERP', market: 'crypto', pricePrecision: 4, volumePrecision: 1, mintick: 0.0001, priceCurrency: 'USDT', type: 'futures' },
  // 합성 지표 차트 (더따리식 김프·갭·비율)
  { ticker: 'KIMP:BTC', shortName: '김프 BTC (%)', name: '업비트 vs 바이낸스 BTC 김치프리미엄', exchange: 'SYNTHETIC', market: 'synthetic', pricePrecision: 2, volumePrecision: 0, mintick: 0.01, priceCurrency: '%', type: 'synthetic' },
  { ticker: 'KIMP:ETH', shortName: '김프 ETH (%)', name: '업비트 vs 바이낸스 ETH 김치프리미엄', exchange: 'SYNTHETIC', market: 'synthetic', pricePrecision: 2, volumePrecision: 0, mintick: 0.01, priceCurrency: '%', type: 'synthetic' },
  { ticker: 'KIMP:XRP', shortName: '김프 XRP (%)', name: '업비트 vs 바이낸스 XRP 김치프리미엄', exchange: 'SYNTHETIC', market: 'synthetic', pricePrecision: 2, volumePrecision: 0, mintick: 0.01, priceCurrency: '%', type: 'synthetic' },
  { ticker: 'KIMP:SOL', shortName: '김프 SOL (%)', name: '업비트 vs 바이낸스 SOL 김치프리미엄', exchange: 'SYNTHETIC', market: 'synthetic', pricePrecision: 2, volumePrecision: 0, mintick: 0.01, priceCurrency: '%', type: 'synthetic' },
  { ticker: 'GAP:BTC_BYBIT_BINANCE', shortName: 'GAP BTC (bps)', name: '바이비트 vs 바이낸스 BTC 선물 갭 (bps)', exchange: 'SYNTHETIC', market: 'synthetic', pricePrecision: 2, volumePrecision: 0, mintick: 0.01, priceCurrency: 'bps', type: 'synthetic' },
  { ticker: 'RATIO:ETHBTC', shortName: 'ETH/BTC 비율', name: '이더리움/비트코인 선물 상대강도 비율', exchange: 'SYNTHETIC', market: 'synthetic', pricePrecision: 5, volumePrecision: 0, mintick: 0.00001, priceCurrency: 'RATIO', type: 'synthetic' },
  // 멀티 거래소
  { ticker: 'BTCUSDT', shortName: 'BTCUSDT (Bybit)', name: '비트코인 무기한 선물 (Bybit)', exchange: 'BYBIT_PERP', market: 'crypto', pricePrecision: 1, volumePrecision: 3, mintick: 0.1, priceCurrency: 'USDT', type: 'futures' },
  { ticker: 'ETHUSDT', shortName: 'ETHUSDT (Bybit)', name: '이더리움 무기한 선물 (Bybit)', exchange: 'BYBIT_PERP', market: 'crypto', pricePrecision: 2, volumePrecision: 2, mintick: 0.01, priceCurrency: 'USDT', type: 'futures' },
  { ticker: 'SOLUSDT', shortName: 'SOLUSDT (Bybit)', name: '솔라나 무기한 선물 (Bybit)', exchange: 'BYBIT_PERP', market: 'crypto', pricePrecision: 3, volumePrecision: 1, mintick: 0.001, priceCurrency: 'USDT', type: 'futures' },
  { ticker: 'BTC-USDT-SWAP', shortName: 'BTC-SWAP (OKX)', name: '비트코인 무기한 스왑 (OKX)', exchange: 'OKX_PERP', market: 'crypto', pricePrecision: 1, volumePrecision: 2, mintick: 0.1, priceCurrency: 'USDT', type: 'futures' },
  { ticker: 'ETH-USDT-SWAP', shortName: 'ETH-SWAP (OKX)', name: '이더리움 무기한 스왑 (OKX)', exchange: 'OKX_PERP', market: 'crypto', pricePrecision: 2, volumePrecision: 2, mintick: 0.01, priceCurrency: 'USDT', type: 'futures' },
  { ticker: 'KRW-BTC', shortName: 'KRW-BTC (Upbit)', name: '비트코인 원화 (업비트)', exchange: 'UPBIT_KRW', market: 'crypto', pricePrecision: 0, volumePrecision: 4, mintick: 1000, priceCurrency: 'KRW', type: 'spot' },
  { ticker: 'KRW-ETH', shortName: 'KRW-ETH (Upbit)', name: '이더리움 원화 (업비트)', exchange: 'UPBIT_KRW', market: 'crypto', pricePrecision: 0, volumePrecision: 4, mintick: 1000, priceCurrency: 'KRW', type: 'spot' },
  { ticker: 'KRW-XRP', shortName: 'KRW-XRP (Upbit)', name: '리플 원화 (업비트)', exchange: 'UPBIT_KRW', market: 'crypto', pricePrecision: 1, volumePrecision: 2, mintick: 1, priceCurrency: 'KRW', type: 'spot' },
  { ticker: 'KRW-SOL', shortName: 'KRW-SOL (Upbit)', name: '솔라나 원화 (업비트)', exchange: 'UPBIT_KRW', market: 'crypto', pricePrecision: 0, volumePrecision: 4, mintick: 50, priceCurrency: 'KRW', type: 'spot' },
  // 현물
  { ticker: 'BTCUSDT', shortName: 'BTCUSDT (현물)', name: '비트코인 현물 (Binance)', exchange: 'BINANCE_SPOT', market: 'crypto', pricePrecision: 2, volumePrecision: 5, mintick: 0.01, priceCurrency: 'USDT', type: 'spot' },
  { ticker: 'ETHUSDT', shortName: 'ETHUSDT (현물)', name: '이더리움 현물 (Binance)', exchange: 'BINANCE_SPOT', market: 'crypto', pricePrecision: 2, volumePrecision: 4, mintick: 0.01, priceCurrency: 'USDT', type: 'spot' }
]

export function toBinanceInterval (period: Period): string {
  const m = period.multiplier
  switch (period.timespan) {
    case 'minute': return `${m}m`
    case 'hour': return `${m}h`
    case 'day': return `${m}d`
    case 'week': return `${m}w`
    case 'month': return `${m}M`
    default: return '15m'
  }
}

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

export function toBybitInterval (period: Period): string {
  const m = period.multiplier
  switch (period.timespan) {
    case 'minute': return String(m)
    case 'hour': return String(m * 60)
    case 'day': return 'D'
    case 'week': return 'W'
    case 'month': return 'M'
    default: return '15'
  }
}

export function toOkxBar (period: Period): string {
  const m = period.multiplier
  switch (period.timespan) {
    case 'minute': return `${m}m`
    case 'hour': return `${m}H`
    case 'day': return `${m}D`
    case 'week': return `${m}W`
    case 'month': return `${m}M`
    default: return '15m'
  }
}

export function periodToMs (period: Period): number {
  const m = period.multiplier
  switch (period.timespan) {
    case 'minute': return m * 60 * 1000
    case 'hour': return m * 60 * 60 * 1000
    case 'day': return m * 24 * 60 * 60 * 1000
    case 'week': return m * 7 * 24 * 60 * 60 * 1000
    case 'month': return m * 30 * 24 * 60 * 60 * 1000
    case 'year': return m * 365 * 24 * 60 * 60 * 1000
    default: return 15 * 60 * 1000
  }
}

export function sortAndDedupeBars (bars: ExtendedKLineData[]): ExtendedKLineData[] {
  const map = new Map<number, ExtendedKLineData>()
  for (const b of bars) {
    if (!Number.isFinite(b.timestamp) || !Number.isFinite(b.close)) continue
    map.set(b.timestamp, b)
  }
  return Array.from(map.values()).sort((a, b) => a.timestamp - b.timestamp)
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

function precisionFromStep (stepStr?: string): { precision: number, step: number } {
  if (!stepStr) return { precision: 2, step: 0.01 }
  const clean = stepStr.replace(/0+$/, '')
  const dot = clean.indexOf('.')
  const precision = dot === -1 ? 0 : clean.length - dot - 1
  const step = parseFloat(stepStr) || Math.pow(10, -precision)
  return { precision, step }
}

function parseBinanceKlineRows (rows: unknown[]): ExtendedKLineData[] {
  if (!Array.isArray(rows)) return []
  return rows.map((row: any) => ({
    timestamp: Number(row[0]),
    open: parseFloat(row[1]),
    high: parseFloat(row[2]),
    low: parseFloat(row[3]),
    close: parseFloat(row[4]),
    volume: parseFloat(row[5]),
    turnover: parseFloat(row[7]),
    takerBuyVolume: row[9] !== undefined ? parseFloat(row[9]) : undefined
  }))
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

async function fetchJson (url: string): Promise<any> {
  try {
    const res = await fetch(url)
    return res.ok ? await res.json() : null
  } catch {
    return null
  }
}

async function fetchUpbitJson (url: string): Promise<any> {
  let res: Response
  try {
    res = await fetch(url)
  } catch {
    // 업비트 429 응답은 CORS 헤더가 없어 브라우저에서 네트워크 오류로 보일 수 있다
    throw new RateLimitError('Upbit fetch failed')
  }
  if (res.status === 429) throw new RateLimitError()
  return res.ok ? res.json() : null
}

type Quote = Pick<LiveMarketSummary, 'lastPrice' | 'change24hPct' | 'quoteVolume24h' | 'fundingRatePct' | 'nextFundingTime'>

interface UpbitQuote {
  price: number
  changePct: number
  accTradePrice24h: number
}

const finite = (value: unknown): number | undefined => {
  const n = typeof value === 'string' ? parseFloat(value) : Number(value ?? NaN)
  return Number.isFinite(n) ? n : undefined
}

/** 업비트 시세: WebSocket 캐시를 우선하고, 받지 못한 종목만 REST 큐로 조회 */
async function fetchUpbitQuotes (codes: string[]): Promise<Map<string, UpbitQuote>> {
  await upbitLive.waitForTickers(codes, 3000)
  const out = new Map<string, UpbitQuote>()
  const missing: string[] = []
  for (const code of codes) {
    const ticker = upbitLive.getTicker(code)
    if (ticker) out.set(code, ticker)
    else missing.push(code)
  }
  if (missing.length === 0) return out
  const url = `${UPBIT_REST}/ticker?markets=${missing.map(encodeURIComponent).join(',')}`
  try {
    const rows = await upbitQueue.schedule(url, () => fetchUpbitJson(url))
    if (Array.isArray(rows)) {
      for (const r of rows) {
        const price = finite(r.trade_price)
        if (price === undefined) continue
        out.set(r.market, {
          price,
          changePct: (finite(r.signed_change_rate) ?? 0) * 100,
          accTradePrice24h: finite(r.acc_trade_price_24h) ?? 0
        })
      }
    }
  } catch {
    // 시세 미수신은 요약에서 비워 둔다
  }
  return out
}

async function fetchBinancePerpPrice (ticker: string): Promise<number | undefined> {
  return binanceMiniTicker.getTicker(ticker)?.price ??
    finite((await fetchJson(`${BINANCE_PERP_REST}/ticker/price?symbol=${encodeURIComponent(ticker)}`))?.price)
}

async function fetchBybitQuote (ticker: string): Promise<Quote> {
  const json = await fetchJson(`${BYBIT_REST}/tickers?category=linear&symbol=${encodeURIComponent(ticker)}`)
  const row = json?.result?.list?.[0]
  if (!row) return {}
  const change = finite(row.price24hPcnt)
  const funding = finite(row.fundingRate)
  return {
    lastPrice: finite(row.lastPrice),
    change24hPct: change === undefined ? undefined : change * 100,
    quoteVolume24h: finite(row.turnover24h),
    fundingRatePct: funding === undefined ? undefined : funding * 100,
    nextFundingTime: finite(row.nextFundingTime)
  }
}

async function fetchExchangeQuote (ex: SupportedExchange, ticker: string, skipPrice: boolean): Promise<Quote> {
  const symbolParam = encodeURIComponent(ticker)
  if (ex === 'BINANCE_PERP') {
    const [day, premium] = await Promise.all([
      skipPrice ? null : fetchJson(`${BINANCE_PERP_REST}/ticker/24hr?symbol=${symbolParam}`),
      fetchJson(`${BINANCE_PERP_REST}/premiumIndex?symbol=${symbolParam}`)
    ])
    const funding = finite(premium?.lastFundingRate)
    return {
      lastPrice: finite(day?.lastPrice),
      change24hPct: finite(day?.priceChangePercent),
      quoteVolume24h: finite(day?.quoteVolume),
      fundingRatePct: funding === undefined ? undefined : funding * 100,
      nextFundingTime: finite(premium?.nextFundingTime)
    }
  }
  if (ex === 'BINANCE_SPOT') {
    const day = await fetchJson(`${BINANCE_SPOT_REST}/ticker/24hr?symbol=${symbolParam}`)
    return {
      lastPrice: finite(day?.lastPrice),
      change24hPct: finite(day?.priceChangePercent),
      quoteVolume24h: finite(day?.quoteVolume)
    }
  }
  if (ex === 'BYBIT_PERP') return fetchBybitQuote(ticker)
  if (ex === 'OKX_PERP') {
    const [tick, fundingJson] = await Promise.all([
      fetchJson(`${OKX_REST}/ticker?instId=${symbolParam}`),
      fetchJson(`${OKX_PUBLIC_REST}/funding-rate?instId=${symbolParam}`)
    ])
    const last = finite(tick?.data?.[0]?.last)
    const open = finite(tick?.data?.[0]?.open24h)
    const funding = finite(fundingJson?.data?.[0]?.fundingRate)
    return {
      lastPrice: last,
      change24hPct: last !== undefined && open ? ((last - open) / open) * 100 : undefined,
      fundingRatePct: funding === undefined ? undefined : funding * 100,
      nextFundingTime: finite(fundingJson?.data?.[0]?.fundingTime)
    }
  }
  return {}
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
    summary.lastPrice = syntheticValue(clean, (await fetchBybitQuote('BTCUSDT')).lastPrice, btcUsd, null)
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

const periodKey = (period: Period): string => `${period.multiplier}${period.timespan}`

function rememberLastBar (symbol: SymbolInfo, period: Period, bars: ExtendedKLineData[]): void {
  const last = bars[bars.length - 1]
  if (!last) return
  const key = `${toMarketKey(symbol)}:${periodKey(period)}`
  const prev = lastHistoryBars.get(key)
  if (!prev || last.timestamp >= prev.timestamp) lastHistoryBars.set(key, { ...last })
}

/** 과거 조회의 마지막 봉을 씨앗으로 실시간 체결가를 이어 붙인다 */
function createLiveRoller (symbol: SymbolInfo, period: Period): (tick: LiveTick) => ExtendedKLineData | null {
  const key = `${toMarketKey(symbol)}:${periodKey(period)}`
  let seen: ExtendedKLineData | undefined
  let current: ExtendedKLineData | undefined
  return tick => {
    const seed = lastHistoryBars.get(key)
    if (seed && seed !== seen) {
      seen = seed
      if (!current || seed.timestamp >= current.timestamp) current = { ...seed }
    }
    if (!current || tick.ts < current.timestamp) return null
    let stepMs = periodToMs(period)
    if (period.timespan === 'month') {
      const start = new Date(current.timestamp)
      const next = Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + period.multiplier, 1)
      stepMs = tick.ts >= next ? next - current.timestamp : Infinity
    }
    current = rollLiveBar(current, tick, stepMs)
    return { ...current }
  }
}

/** Binance·Bybit·OKX kline 스트림 */
function connectKlineStream (
  symbol: SymbolInfo,
  period: Period,
  callback: DatafeedSubscribeCallback,
  onResync?: () => void
): () => void {
  const ex = exchangeOf(symbol)
  const clean = normalizeBaseTicker(symbol)
  const { ws } = getMarketCapability(symbol)
  if (ws.kind !== 'kline' || !ws.url) return () => {}

  let url = ws.url
  let subscribePayload: string | null = null
  if (ex === 'BINANCE_SPOT' || ex === 'BINANCE_PERP') {
    url = `${ws.url}/${clean.toLowerCase()}@kline_${toBinanceInterval(period)}`
  } else if (ex === 'BYBIT_PERP') {
    subscribePayload = JSON.stringify({ op: 'subscribe', args: [`kline.${toBybitInterval(period)}.${clean}`] })
  } else {
    subscribePayload = JSON.stringify({ op: 'subscribe', args: [{ channel: `candle${toOkxBar(period)}`, instId: clean }] })
  }

  const socket = createReconnectingSocket({
    url,
    heartbeat: ws.heartbeat,
    staleTimeoutMs: ws.staleTimeoutMs,
    onOpen: send => {
      if (subscribePayload) send(subscribePayload)
    },
    onReconnected: onResync,
    onMessage: data => {
      try {
        const msg = JSON.parse(String(data))
        if (ex === 'BINANCE_SPOT' || ex === 'BINANCE_PERP') {
          const k = msg?.k
          if (!k) return
          callback({
            timestamp: Number(k.t),
            open: parseFloat(k.o),
            high: parseFloat(k.h),
            low: parseFloat(k.l),
            close: parseFloat(k.c),
            volume: parseFloat(k.v),
            turnover: parseFloat(k.q),
            takerBuyVolume: k.V !== undefined ? parseFloat(k.V) : undefined
          })
        } else if (ex === 'BYBIT_PERP') {
          const item = Array.isArray(msg?.data) ? msg.data[0] : null
          if (!item) return
          callback({
            timestamp: Number(item.start),
            open: parseFloat(item.open),
            high: parseFloat(item.high),
            low: parseFloat(item.low),
            close: parseFloat(item.close),
            volume: parseFloat(item.volume),
            turnover: parseFloat(item.turnover)
          })
        } else {
          const item = Array.isArray(msg?.data) ? msg.data[0] : null
          if (!Array.isArray(item)) return
          callback({
            timestamp: Number(item[0]),
            open: parseFloat(item[1]),
            high: parseFloat(item[2]),
            low: parseFloat(item[3]),
            close: parseFloat(item[4]),
            volume: parseFloat(item[5]),
            turnover: parseFloat(item[7])
          })
        }
      } catch {
        // ignore malformed tick
      }
    }
  })
  return () => socket.close()
}

export default class MultiExchangeDatafeed implements Datafeed {
  private _dispose: (() => void) | null = null

  private async _fetchExchangeSymbols (): Promise<SymbolInfo[]> {
    const now = Date.now()
    if (sharedSymbolCache && now - sharedSymbolCache.fetchedAt < 10 * 60 * 1000) {
      return sharedSymbolCache.items
    }
    if (pendingSymbolSearch) return pendingSymbolSearch

    pendingSymbolSearch = (async () => {
      try {
        const [perpInfoRes, perpTickRes, spotInfoRes, spotTickRes] = await Promise.allSettled([
          fetch(`${BINANCE_PERP_REST}/exchangeInfo`).then(r => r.json()),
          fetch(`${BINANCE_PERP_REST}/ticker/24hr`).then(r => r.json()),
          fetch(`${BINANCE_SPOT_REST}/exchangeInfo`).then(r => r.json()),
          fetch(`${BINANCE_SPOT_REST}/ticker/24hr`).then(r => r.json())
        ])

        const perpVolumes = new Map<string, number>()
        if (perpTickRes.status === 'fulfilled' && Array.isArray(perpTickRes.value)) {
          for (const t of perpTickRes.value) perpVolumes.set(t.symbol, parseFloat(t.quoteVolume) || 0)
        }
        const spotVolumes = new Map<string, number>()
        if (spotTickRes.status === 'fulfilled' && Array.isArray(spotTickRes.value)) {
          for (const t of spotTickRes.value) spotVolumes.set(t.symbol, parseFloat(t.quoteVolume) || 0)
        }

        const binanceList: Array<{ symbol: SymbolInfo, quoteVol: number }> = []

        if (perpInfoRes.status === 'fulfilled' && Array.isArray(perpInfoRes.value?.symbols)) {
          for (const s of perpInfoRes.value.symbols) {
            if (s.status !== 'TRADING' || s.quoteAsset !== 'USDT' || s.contractType !== 'PERPETUAL') continue
            const pf = s.filters?.find((f: any) => f.filterType === 'PRICE_FILTER')
            const lf = s.filters?.find((f: any) => f.filterType === 'LOT_SIZE')
            const pMeta = precisionFromStep(pf?.tickSize)
            const vMeta = precisionFromStep(lf?.stepSize)
            binanceList.push({
              quoteVol: perpVolumes.get(s.symbol) ?? 0,
              symbol: {
                ticker: s.symbol,
                shortName: `${s.symbol}.P`,
                name: `${s.baseAsset}/USDT 무기한 선물 (Binance)`,
                exchange: 'BINANCE_PERP',
                market: 'crypto',
                pricePrecision: pMeta.precision,
                volumePrecision: vMeta.precision,
                mintick: pMeta.step,
                priceCurrency: 'USDT',
                type: 'futures'
              }
            })
          }
        }

        if (spotInfoRes.status === 'fulfilled' && Array.isArray(spotInfoRes.value?.symbols)) {
          for (const s of spotInfoRes.value.symbols) {
            if (s.status !== 'TRADING' || s.quoteAsset !== 'USDT') continue
            const pf = s.filters?.find((f: any) => f.filterType === 'PRICE_FILTER')
            const lf = s.filters?.find((f: any) => f.filterType === 'LOT_SIZE')
            const pMeta = precisionFromStep(pf?.tickSize)
            const vMeta = precisionFromStep(lf?.stepSize)
            binanceList.push({
              quoteVol: spotVolumes.get(s.symbol) ?? 0,
              symbol: {
                ticker: s.symbol,
                shortName: s.symbol,
                name: `${s.baseAsset}/USDT 현물 (Binance)`,
                exchange: 'BINANCE_SPOT',
                market: 'crypto',
                pricePrecision: pMeta.precision,
                volumePrecision: vMeta.precision,
                mintick: pMeta.step,
                priceCurrency: 'USDT',
                type: 'spot'
              }
            })
          }
        }

        binanceList.sort((a, b) => b.quoteVol - a.quoteVol)
        const curatedNonBinance = DEFAULT_CRYPTO_SYMBOLS.filter(
          s => s.exchange !== 'BINANCE_PERP' && s.exchange !== 'BINANCE_SPOT'
        )
        const items = [...binanceList.map(x => x.symbol), ...curatedNonBinance]
        if (items.length === 0) return DEFAULT_CRYPTO_SYMBOLS
        sharedSymbolCache = { fetchedAt: Date.now(), items }
        return items
      } catch {
        return DEFAULT_CRYPTO_SYMBOLS
      } finally {
        pendingSymbolSearch = null
      }
    })()

    return pendingSymbolSearch
  }

  async searchSymbols (search?: string): Promise<SymbolInfo[]> {
    const all = await this._fetchExchangeSymbols()
    const q = (search ?? '').trim().toUpperCase()
    if (!q) {
      const topBinance = all.filter(s => s.exchange === 'BINANCE_PERP').slice(0, 25)
      const others = all.filter(s => s.exchange !== 'BINANCE_PERP' && s.exchange !== 'BINANCE_SPOT')
      return [...topBinance, ...others].slice(0, 60)
    }
    return all
      .filter(s =>
        s.ticker.toUpperCase().includes(q) ||
        (s.shortName ?? '').toUpperCase().includes(q) ||
        (s.name ?? '').toUpperCase().includes(q) ||
        (s.exchange ?? '').toUpperCase().includes(q)
      )
      .slice(0, 60)
  }

  private async _fetchBinanceKlines (
    market: 'BINANCE_PERP' | 'BINANCE_SPOT',
    ticker: string,
    interval: string,
    startTime?: number,
    endTime?: number,
    limit = 1000
  ): Promise<ExtendedKLineData[]> {
    const base = market === 'BINANCE_SPOT' ? BINANCE_SPOT_REST : BINANCE_PERP_REST
    const params = new URLSearchParams({
      symbol: ticker,
      interval,
      limit: String(Math.min(1000, Math.max(1, limit)))
    })
    if (typeof startTime === 'number' && startTime > 0) params.set('startTime', String(Math.floor(startTime)))
    if (typeof endTime === 'number' && endTime > 0) params.set('endTime', String(Math.floor(endTime)))
    const url = `${base}/klines?${params.toString()}`
    return shareInflight(url, async () => {
      const res = await fetch(url)
      if (!res.ok) throw new Error(`Binance HTTP ${res.status}`)
      return sortAndDedupeBars(parseBinanceKlineRows(await res.json()))
    })
  }

  private async _fetchBybitKlines (ticker: string, period: Period, endTime: number, limit = 500): Promise<ExtendedKLineData[]> {
    const iv = toBybitInterval(period)
    const params = new URLSearchParams({
      category: 'linear',
      symbol: ticker.replace(/\.BYBIT$/i, '').toUpperCase(),
      interval: iv,
      end: String(Math.floor(endTime)),
      limit: String(Math.min(1000, limit))
    })
    const res = await fetch(`${BYBIT_REST}/kline?${params.toString()}`)
    const json = await res.json()
    const rows = json?.result?.list
    if (!Array.isArray(rows)) return []
    const bars: ExtendedKLineData[] = rows.map((r: any) => ({
      timestamp: Number(r[0]),
      open: parseFloat(r[1]),
      high: parseFloat(r[2]),
      low: parseFloat(r[3]),
      close: parseFloat(r[4]),
      volume: parseFloat(r[5]),
      turnover: parseFloat(r[6])
    }))
    return sortAndDedupeBars(bars)
  }

  private async _fetchOkxKlines (ticker: string, period: Period, endTime: number, limit = 300): Promise<ExtendedKLineData[]> {
    const bar = toOkxBar(period)
    const params = new URLSearchParams({
      instId: ticker.toUpperCase(),
      bar,
      after: String(Math.floor(endTime + 1)),
      limit: String(Math.min(300, limit))
    })
    const res = await fetch(`${OKX_REST}/candles?${params.toString()}`)
    const json = await res.json()
    const rows = json?.data
    if (!Array.isArray(rows)) return []
    const bars: ExtendedKLineData[] = rows.map((r: any) => ({
      timestamp: Number(r[0]),
      open: parseFloat(r[1]),
      high: parseFloat(r[2]),
      low: parseFloat(r[3]),
      close: parseFloat(r[4]),
      volume: parseFloat(r[5]),
      turnover: parseFloat(r[7])
    }))
    return sortAndDedupeBars(bars)
  }

  private async _fetchUpbitKlines (ticker: string, period: Period, endTime: number, count = 200, priority = 1): Promise<ExtendedKLineData[]> {
    let path: string
    // 업비트가 직접 주지 않는 주기(2H 등)는 더 작은 봉을 받아 factor개씩 합산
    let factor = 1
    if (period.timespan === 'week') {
      path = 'candles/weeks'
    } else if (period.timespan === 'month') {
      path = 'candles/months'
    } else if (period.timespan === 'minute' || period.timespan === 'hour') {
      const minutes = period.timespan === 'hour' ? period.multiplier * 60 : period.multiplier
      const unit = [...UPBIT_CANDLE_UNITS].reverse().find(u => minutes % u === 0) ?? 1
      path = `candles/minutes/${unit}`
      factor = minutes / unit
    } else {
      path = 'candles/days'
      factor = period.multiplier
    }
    const requested = Math.min(MARKET_CAPABILITIES.UPBIT_KRW.rest.maxLimit, Math.max(1, count * factor))
    // 업비트 to는 해당 시각 미포함이라 1초를 더해 endTime에 열린 봉까지 받는다
    const isoTo = new Date(Math.floor(endTime / 1000) * 1000 + 1000).toISOString().replace(/\.\d+Z$/, 'Z')
    const params = new URLSearchParams({
      market: ticker.toUpperCase(),
      to: isoTo,
      count: String(requested)
    })
    const url = `${UPBIT_REST}/${path}?${params.toString()}`
    const rows = await upbitQueue.schedule(url, () => fetchUpbitJson(url), priority)
    if (!Array.isArray(rows)) return []
    const raw = mergeBars([], rows.map((r: any) => ({
      timestamp: new Date(`${r.candle_date_time_utc}Z`).getTime(),
      open: Number(r.opening_price),
      high: Number(r.high_price),
      low: Number(r.low_price),
      close: Number(r.trade_price),
      volume: Number(r.candle_acc_trade_volume),
      turnover: Number(r.candle_acc_trade_price)
    })))
    if (factor === 1 || raw.length === 0) return raw
    const stepMs = periodToMs(period)
    const bars = aggregateBars(raw, stepMs)
    // 조회 한도에 잘린 맨 앞 묶음은 값이 불완전하므로 버린다
    const truncated = rows.length >= requested && raw[0].timestamp !== bars[0].timestamp
    return truncated ? bars.slice(1) : bars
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
        this._fetchUpbitKlines(`KRW-${coin}`, period, to, upbitCount, priority),
        this._fetchBinanceKlines('BINANCE_PERP', `${coin}USDT`, interval, safeStart, to, 250)
      ])
      return fx.rate === null ? [] : buildKimpCandles(upbitBars, binanceBars, fx.rate)
    }
    if (t === 'GAP:BTC_BYBIT_BINANCE') {
      const [bybitBars, binanceBars] = await Promise.all([
        this._fetchBybitKlines('BTCUSDT', period, to, 300),
        this._fetchBinanceKlines('BINANCE_PERP', 'BTCUSDT', interval, Math.max(from, to - 300 * stepMs), to, 300)
      ])
      return buildGapCandles(bybitBars, binanceBars, 'bps')
    }
    if (t === 'RATIO:ETHBTC') {
      const [ethBars, btcBars] = await Promise.all([
        this._fetchBinanceKlines('BINANCE_PERP', 'ETHUSDT', interval, Math.max(from, to - 500 * stepMs), to, 500),
        this._fetchBinanceKlines('BINANCE_PERP', 'BTCUSDT', interval, Math.max(from, to - 500 * stepMs), to, 500)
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
        this._fetchBinanceKlines(ex, clean, '4h', undefined, undefined, 300).then(bars => {
          if (bars.length > 0) setCachedHtfBars(symbol, '4h', bars)
        }),
        this._fetchBinanceKlines(ex, clean, '1h', undefined, undefined, 300).then(bars => {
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

  private async _loadHistory (symbol: SymbolInfo, period: Period, from: number, to: number): Promise<ExtendedKLineData[]> {
    const ex = exchangeOf(symbol)
    const clean = normalizeBaseTicker(symbol)
    const stepMs = periodToMs(period)
    const safeStart = Math.max(from, to - 999 * stepMs)
    // 최신 구간 조회는 나중 요청일수록 먼저 (종목을 빠르게 바꿀 때 지금 보는 차트 우선)
    const priority = to >= Date.now() - 2 * stepMs ? ++loadPriority : 1

    try {
      const auxPromise = this.prefetchAuxData(symbol, period)
      let barsPromise: Promise<ExtendedKLineData[]>

      if (ex === 'BINANCE_SPOT') {
        barsPromise = this._fetchBinanceKlines('BINANCE_SPOT', clean, toBinanceInterval(period), safeStart, to, 1000)
      } else if (ex === 'BYBIT_PERP') {
        barsPromise = this._fetchBybitKlines(clean, period, to, 500)
      } else if (ex === 'OKX_PERP') {
        barsPromise = this._fetchOkxKlines(clean, period, to, 300)
      } else if (ex === 'UPBIT_KRW') {
        barsPromise = this._fetchUpbitKlines(clean, period, to, 200, priority)
      } else if (ex === 'SYNTHETIC') {
        barsPromise = this._fetchSyntheticKlines(symbol, period, from, to, priority)
      } else {
        barsPromise = this._fetchBinanceKlines('BINANCE_PERP', clean, toBinanceInterval(period), safeStart, to, 1000)
      }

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
    let off: () => void
    if (ex === 'UPBIT_KRW') off = this._subscribeUpbit(symbol, period, emit, resync)
    else if (ex === 'SYNTHETIC') off = this._subscribeSynthetic(symbol, period, emit, resync)
    else off = connectKlineStream(symbol, period, emit, resync)

    this._dispose = () => {
      active = false
      off()
    }
  }

  private _subscribeUpbit (symbol: SymbolInfo, period: Period, callback: DatafeedSubscribeCallback, onResync?: () => void): () => void {
    const code = normalizeBaseTicker(symbol)
    const unit = upbitCandleUnit(period)
    const roll = createLiveRoller(symbol, period)
    const offs = [
      unit !== null
        ? upbitLive.subscribeCandle(code, unit, callback)
        : upbitLive.subscribeTicker(code, ticker => {
          // 스냅샷의 마지막 체결량은 과거 조회에 이미 포함돼 있다
          const bar = roll({ price: ticker.price, ts: ticker.tradeTs, volume: ticker.isSnapshot ? 0 : ticker.tradeVolume })
          if (bar) callback(bar)
        })
    ]
    if (onResync) offs.push(upbitLive.onReconnected(onResync))
    return () => offs.forEach(off => off())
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
      offs.push(connectKlineStream({ exchange: 'BYBIT_PERP', ticker: 'BTCUSDT' }, period, bar => { a = bar.close }, onResync))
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
