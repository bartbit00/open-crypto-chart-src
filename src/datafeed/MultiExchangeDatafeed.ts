import { Datafeed, DatafeedSubscribeCallback, ExtendedKLineData, Period, SymbolInfo } from '../types'

export type SupportedExchange =
  | 'BINANCE_PERP'
  | 'BINANCE_SPOT'
  | 'BYBIT_PERP'
  | 'OKX_PERP'
  | 'UPBIT_KRW'
  | 'SYNTHETIC'

const BINANCE_PERP_REST = 'https://fapi.binance.com/fapi/v1'
const BINANCE_PERP_DATA = 'https://fapi.binance.com/futures/data'
const BINANCE_SPOT_REST = 'https://api.binance.com/api/v3'
const BINANCE_PERP_WS = 'wss://fstream.binance.com/ws'
const BINANCE_SPOT_WS = 'wss://stream.binance.com:9443/ws'

const BYBIT_REST = 'https://api.bybit.com/v5/market'
const BYBIT_WS = 'wss://stream.bybit.com/v5/public/linear'

const OKX_REST = 'https://www.okx.com/api/v5/market'
const OKX_WS = 'wss://ws.okx.com:8443/ws/v5/public'

const UPBIT_REST = 'https://api.upbit.com/v1'

// 모듈 공유 캐시 (멀티차트에서도 API 호출 중복 방지)
const htfCache = new Map<string, ExtendedKLineData[]>()
const oiCache = new Map<string, { fetchedAt: number, data: Array<{ timestamp: number, oiValue: number, oiQty: number }> }>()
const fundingCache = new Map<string, { fetchedAt: number, data: Array<{ timestamp: number, ratePct: number }> }>()
let usdKrwCache: { fetchedAt: number, rate: number } | null = null
let sharedSymbolCache: { fetchedAt: number, items: SymbolInfo[] } | null = null
let pendingSymbolSearch: Promise<SymbolInfo[]> | null = null

export interface OpenInterestPoint {
  timestamp: number
  oiValue: number
  oiQty: number
}

export interface FundingPoint {
  timestamp: number
  ratePct: number
}

export interface LiveMarketSummary {
  lastPrice?: number
  change24hPct?: number
  quoteVolume24h?: number
  fundingRatePct?: number
  nextFundingTime?: number
  usdKrw: number
  usdtKimpPct?: number
  btcKimpPct?: number
}

export function normalizeBaseTicker (symbol: Pick<SymbolInfo, 'ticker'>): string {
  return symbol.ticker.replace(/\.P$/i, '').replace(/\.BYBIT$/i, '').toUpperCase()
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
  const oiPeriod = toBinanceOiPeriod(period)
  const ticker = normalizeBaseTicker(symbol)
  return oiCache.get(`BINANCE_PERP:${ticker}:${oiPeriod}`)?.data ?? []
}

export function getCachedFundingHistory (symbol: Pick<SymbolInfo, 'exchange' | 'ticker'>): FundingPoint[] {
  const ticker = normalizeBaseTicker(symbol)
  return fundingCache.get(`BINANCE_PERP:${ticker}`)?.data ?? []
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

export async function fetchUsdKrwRate (): Promise<number> {
  const now = Date.now()
  if (usdKrwCache && now - usdKrwCache.fetchedAt < 30 * 60 * 1000) {
    return usdKrwCache.rate
  }
  try {
    const res = await fetch('https://open.er-api.com/v6/latest/USD')
    const json = await res.json()
    const rate = parseFloat(json?.rates?.KRW)
    if (Number.isFinite(rate) && rate > 500) {
      usdKrwCache = { fetchedAt: now, rate }
      return rate
    }
  } catch {
    // ignore
  }
  return usdKrwCache?.rate ?? 1350
}

export async function fetchBinanceOpenInterest (ticker: string, period: Period): Promise<OpenInterestPoint[]> {
  const clean = ticker.replace(/\.P$/i, '').toUpperCase()
  const oiPeriod = toBinanceOiPeriod(period)
  const key = `BINANCE_PERP:${clean}:${oiPeriod}`
  const now = Date.now()
  const cached = oiCache.get(key)
  if (cached && now - cached.fetchedAt < 2 * 60 * 1000) {
    return cached.data
  }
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
}

export async function fetchBinanceFundingHistory (ticker: string): Promise<FundingPoint[]> {
  const clean = ticker.replace(/\.P$/i, '').toUpperCase()
  const key = `BINANCE_PERP:${clean}`
  const now = Date.now()
  const cached = fundingCache.get(key)
  if (cached && now - cached.fetchedAt < 2 * 60 * 1000) {
    return cached.data
  }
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
}

export async function fetchLiveMarketSummary (symbol: SymbolInfo): Promise<LiveMarketSummary> {
  const usdKrw = await fetchUsdKrwRate()
  const ex = (symbol.exchange ?? 'BINANCE_PERP') as SupportedExchange
  const clean = normalizeBaseTicker(symbol)

  const summary: LiveMarketSummary = { usdKrw }

  const binanceTicker = ex === 'SYNTHETIC'
    ? (clean.includes('ETH') ? 'ETHUSDT' : clean.includes('XRP') ? 'XRPUSDT' : clean.includes('SOL') ? 'SOLUSDT' : 'BTCUSDT')
    : (ex === 'UPBIT_KRW' ? `${clean.replace(/^KRW-/, '')}USDT` : clean.replace(/-USDT-SWAP$/, 'USDT'))

  const [b24Res, premRes, upbitTickRes, btcSpotRes] = await Promise.allSettled([
    fetch(`${BINANCE_PERP_REST}/ticker/24hr?symbol=${encodeURIComponent(binanceTicker)}`).then(r => r.json()),
    fetch(`${BINANCE_PERP_REST}/premiumIndex?symbol=${encodeURIComponent(binanceTicker)}`).then(r => r.json()),
    fetch(`${UPBIT_REST}/ticker?markets=KRW-BTC,KRW-USDT`).then(r => r.json()),
    fetch(`${BINANCE_PERP_REST}/ticker/price?symbol=BTCUSDT`).then(r => r.json())
  ])

  if (b24Res.status === 'fulfilled' && b24Res.value?.lastPrice) {
    summary.lastPrice = parseFloat(b24Res.value.lastPrice)
    summary.change24hPct = parseFloat(b24Res.value.priceChangePercent)
    summary.quoteVolume24h = parseFloat(b24Res.value.quoteVolume)
  }
  if (premRes.status === 'fulfilled' && premRes.value?.lastFundingRate !== undefined) {
    summary.fundingRatePct = parseFloat(premRes.value.lastFundingRate) * 100
    summary.nextFundingTime = Number(premRes.value.nextFundingTime)
  }
  if (upbitTickRes.status === 'fulfilled' && Array.isArray(upbitTickRes.value)) {
    const usdtRow = upbitTickRes.value.find((r: any) => r.market === 'KRW-USDT')
    const btcRow = upbitTickRes.value.find((r: any) => r.market === 'KRW-BTC')
    if (usdtRow?.trade_price && usdKrw > 0) {
      summary.usdtKimpPct = ((parseFloat(usdtRow.trade_price) / usdKrw) - 1) * 100
    }
    const btcUsd = btcSpotRes.status === 'fulfilled' ? parseFloat(btcSpotRes.value?.price) : NaN
    if (btcRow?.trade_price && Number.isFinite(btcUsd) && btcUsd > 0 && usdKrw > 0) {
      summary.btcKimpPct = ((parseFloat(btcRow.trade_price) / (btcUsd * usdKrw)) - 1) * 100
    }
  }
  return summary
}

export default class MultiExchangeDatafeed implements Datafeed {
  private _ws: WebSocket | null = null
  private _pollTimer: ReturnType<typeof setInterval> | null = null
  private _reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private _manualClose = false
  private _reconnectAttempts = 0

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
    const res = await fetch(`${base}/klines?${params.toString()}`)
    if (!res.ok) throw new Error(`Binance HTTP ${res.status}`)
    return sortAndDedupeBars(parseBinanceKlineRows(await res.json()))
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

  private async _fetchUpbitKlines (ticker: string, period: Period, endTime: number, count = 200): Promise<ExtendedKLineData[]> {
    const isoTo = new Date(endTime).toISOString().replace(/\.\d+Z$/, 'Z')
    let path = ''
    if (period.timespan === 'minute') {
      const allowed = new Set([1, 3, 5, 10, 15, 30, 60, 240])
      const unit = allowed.has(period.multiplier) ? period.multiplier : 15
      path = `candles/minutes/${unit}`
    } else if (period.timespan === 'hour') {
      const unit = period.multiplier >= 4 ? 240 : 60
      path = `candles/minutes/${unit}`
    } else if (period.timespan === 'week') {
      path = 'candles/weeks'
    } else if (period.timespan === 'month') {
      path = 'candles/months'
    } else {
      path = 'candles/days'
    }
    const params = new URLSearchParams({
      market: ticker.toUpperCase(),
      to: isoTo,
      count: String(Math.min(200, count))
    })
    const res = await fetch(`${UPBIT_REST}/${path}?${params.toString()}`)
    if (!res.ok) return []
    const rows = await res.json()
    if (!Array.isArray(rows)) return []
    const stepMs = periodToMs(period)
    const bars: ExtendedKLineData[] = rows.map((r: any) => {
      const rawTs = new Date(`${r.candle_date_time_utc}Z`).getTime()
      const aligned = Math.floor(rawTs / stepMs) * stepMs
      return {
        timestamp: aligned,
        open: Number(r.opening_price),
        high: Number(r.high_price),
        low: Number(r.low_price),
        close: Number(r.trade_price),
        volume: Number(r.candle_acc_trade_volume),
        turnover: Number(r.candle_acc_trade_price)
      }
    })
    return sortAndDedupeBars(bars)
  }

  private async _fetchSyntheticKlines (symbol: SymbolInfo, period: Period, from: number, to: number): Promise<ExtendedKLineData[]> {
    const t = symbol.ticker.toUpperCase()
    const stepMs = periodToMs(period)
    const safeStart = Math.max(from, to - 200 * stepMs)
    const interval = toBinanceInterval(period)

    if (t.startsWith('KIMP:')) {
      const coin = t.split(':')[1] || 'BTC'
      const [usdKrw, upbitBars, binanceBars] = await Promise.all([
        fetchUsdKrwRate(),
        this._fetchUpbitKlines(`KRW-${coin}`, period, to, 200),
        this._fetchBinanceKlines('BINANCE_PERP', `${coin}USDT`, interval, safeStart, to, 250)
      ])
      return buildKimpCandles(upbitBars, binanceBars, usdKrw)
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
    const ex = (symbol.exchange ?? 'BINANCE_PERP') as SupportedExchange
    const clean = normalizeBaseTicker(symbol)
    const stepMs = periodToMs(period)
    const safeStart = Math.max(from, to - 999 * stepMs)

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
        barsPromise = this._fetchUpbitKlines(clean, period, to, 200)
      } else if (ex === 'SYNTHETIC') {
        barsPromise = this._fetchSyntheticKlines(symbol, period, from, to)
      } else {
        barsPromise = this._fetchBinanceKlines('BINANCE_PERP', clean, toBinanceInterval(period), safeStart, to, 1000)
      }

      const [bars] = await Promise.all([barsPromise, auxPromise])
      return bars
    } catch {
      return []
    }
  }

  subscribe (symbol: SymbolInfo, period: Period, callback: DatafeedSubscribeCallback): void {
    this.unsubscribe(symbol, period)
    this._manualClose = false
    this._reconnectAttempts = 0

    const ex = (symbol.exchange ?? 'BINANCE_PERP') as SupportedExchange
    if (ex === 'UPBIT_KRW' || ex === 'SYNTHETIC') {
      this._startPolling(symbol, period, callback)
      return
    }
    this._connectWs(symbol, period, callback)
  }

  private _startPolling (symbol: SymbolInfo, period: Period, callback: DatafeedSubscribeCallback): void {
    const poll = async () => {
      if (this._manualClose) return
      try {
        const now = Date.now()
        const bars = symbol.exchange === 'UPBIT_KRW'
          ? await this._fetchUpbitKlines(normalizeBaseTicker(symbol), period, now, 3)
          : await this._fetchSyntheticKlines(symbol, period, now - 5 * periodToMs(period), now)
        const last = bars[bars.length - 1]
        if (last && !this._manualClose) {
          callback(last)
        }
      } catch {
        // ignore transient poll errors
      }
    }
    this._pollTimer = setInterval(poll, 3500)
  }

  private _connectWs (symbol: SymbolInfo, period: Period, callback: DatafeedSubscribeCallback): void {
    if (typeof WebSocket === 'undefined') return
    const ex = (symbol.exchange ?? 'BINANCE_PERP') as SupportedExchange
    const clean = normalizeBaseTicker(symbol)

    let wsUrl = ''
    let onOpenPayload: string | null = null

    if (ex === 'BINANCE_SPOT' || ex === 'BINANCE_PERP') {
      const base = ex === 'BINANCE_SPOT' ? BINANCE_SPOT_WS : BINANCE_PERP_WS
      wsUrl = `${base}/${clean.toLowerCase()}@kline_${toBinanceInterval(period)}`
    } else if (ex === 'BYBIT_PERP') {
      wsUrl = BYBIT_WS
      onOpenPayload = JSON.stringify({
        op: 'subscribe',
        args: [`kline.${toBybitInterval(period)}.${clean}`]
      })
    } else if (ex === 'OKX_PERP') {
      wsUrl = OKX_WS
      onOpenPayload = JSON.stringify({
        op: 'subscribe',
        args: [{ channel: `candle${toOkxBar(period)}`, instId: clean }]
      })
    }

    if (!wsUrl) return
    const ws = new WebSocket(wsUrl)
    this._ws = ws

    ws.onopen = () => {
      this._reconnectAttempts = 0
      if (onOpenPayload) {
        try {
          ws.send(onOpenPayload)
        } catch {
          // ignore
        }
      }
    }

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(String(event.data))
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
        } else if (ex === 'OKX_PERP') {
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

    ws.onclose = () => {
      if (this._manualClose || this._ws !== ws) return
      if (this._reconnectAttempts >= 5) return
      const delays = [1000, 2000, 5000, 5000, 5000]
      const delay = delays[this._reconnectAttempts] ?? 5000
      this._reconnectAttempts += 1
      this._reconnectTimer = setTimeout(() => {
        if (!this._manualClose) this._connectWs(symbol, period, callback)
      }, delay)
    }

    ws.onerror = () => {
      // onclose handles reconnect
    }
  }

  unsubscribe (_symbol: SymbolInfo, _period: Period): void {
    this._manualClose = true
    if (this._pollTimer) {
      clearInterval(this._pollTimer)
      this._pollTimer = null
    }
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer)
      this._reconnectTimer = null
    }
    if (this._ws) {
      try {
        this._ws.close()
      } catch {
        // ignore
      }
      this._ws = null
    }
  }
}
