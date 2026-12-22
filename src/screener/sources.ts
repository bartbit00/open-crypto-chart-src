import { exchangeOf, toMarketKey } from '../datafeed/marketKey'
import { getLoadedCatalog } from '../datafeed/symbolCatalog'
import { SymbolInfo } from '../types'
import { ScreenerExchange, ScreenerResult, ScreenerRow, SCREENER_EXCHANGES } from './types'

const BINANCE_REST = 'https://fapi.binance.com/fapi/v1'
const BYBIT_REST = 'https://api.bybit.com/v5/market'
const OKX_REST = 'https://www.okx.com/api/v5'
const REQUEST_TIMEOUT_MS = 15_000
export const SCREENER_TTL_MS = 30_000

const USD_QUOTES = new Set(['USDT', 'USDC', 'USD1', 'USD'])
/** 카탈로그에 이보다 적게 있으면 그 거래소 목록을 못 받은 것으로 보고 티커에서 종목 정보를 만든다 */
const COMPLETE_CATALOG_SIZE = 50

const PERP_PATTERN: Record<ScreenerExchange, RegExp> = {
  BINANCE_PERP: /^[A-Z0-9]+(USDT|USDC|USD1)$/,
  BYBIT_PERP: /^[A-Z0-9]+(USDT|USDC|PERP)$/,
  OKX_PERP: /^[A-Z0-9]+-(USDT|USDC|USD)-SWAP$/
}

const numOrNull = (value: unknown): number | null => {
  if (value === undefined || value === null || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

// 0.0003 * 100 같은 부동소수 오차가 필터 경계에서 종목을 빠뜨리지 않게 다듬는다
const round = (value: number): number => Math.round(value * 1e8) / 1e8
const toPct = (ratio: number | null): number | null => ratio === null ? null : round(ratio * 100)

function listOf (value: unknown, label: string): any[] {
  if (!Array.isArray(value) || value.length === 0) throw new Error(`${label}: 목록 형식 오류`)
  return value
}

function symbolResolver (exchange: ScreenerExchange, catalog: SymbolInfo[]) {
  const known = new Map(catalog.filter(s => exchangeOf(s) === exchange).map(s => [s.ticker.toUpperCase(), s]))
  const complete = known.size >= COMPLETE_CATALOG_SIZE
  return (ticker: string, priceText: unknown): SymbolInfo | null => {
    const symbol = known.get(ticker)
    if (symbol) return USD_QUOTES.has(symbol.priceCurrency ?? 'USDT') ? symbol : null
    if (complete || !PERP_PATTERN[exchange].test(ticker)) return null
    const precision = String(priceText).split('.')[1]?.length ?? 0
    return {
      ticker,
      shortName: ticker,
      exchange,
      pricePrecision: precision,
      volumePrecision: 3,
      priceCurrency: ticker.includes('USDC') || ticker.endsWith('PERP') ? 'USDC' : 'USDT',
      type: 'futures',
      assetClass: 'crypto'
    }
  }
}

interface RowFields {
  price: number | null
  changePct: number | null
  quoteVolume: number | null
  high: number | null
  low: number | null
  fundingPct: number | null
  openInterestUsd: number | null
}

function buildRow (symbol: SymbolInfo, f: RowFields): ScreenerRow | null {
  const { price, high, low } = f
  if (price === null || price <= 0 || f.changePct === null || f.quoteVolume === null) return null
  const hasRange = high !== null && low !== null && high > low
  return {
    marketKey: toMarketKey(symbol),
    symbol,
    exchange: exchangeOf(symbol),
    assetClass: symbol.assetClass === 'tradfi' ? 'tradfi' : 'crypto',
    price,
    change24hPct: round(f.changePct),
    quoteVolume24h: f.quoteVolume,
    high24h: high !== null && high > 0 ? high : null,
    low24h: low !== null && low > 0 ? low : null,
    rangePos24h: hasRange ? Math.min(100, Math.max(0, round((price - low!) / (high! - low!) * 100))) : null,
    fundingRatePct: f.fundingPct,
    openInterestUsd: f.openInterestUsd
  }
}

export function normalizeBinanceScreener (tickers: unknown, premium: unknown, catalog: SymbolInfo[]): ScreenerRow[] {
  const resolve = symbolResolver('BINANCE_PERP', catalog)
  const funding = new Map<string, number | null>(
    Array.isArray(premium) ? premium.map((p: any) => [p.symbol, toPct(numOrNull(p.lastFundingRate))]) : []
  )
  const out: ScreenerRow[] = []
  for (const t of listOf(tickers, 'Binance')) {
    const symbol = resolve(t.symbol, t.lastPrice)
    const row = symbol && buildRow(symbol, {
      price: numOrNull(t.lastPrice),
      changePct: numOrNull(t.priceChangePercent),
      quoteVolume: numOrNull(t.quoteVolume),
      high: numOrNull(t.highPrice),
      low: numOrNull(t.lowPrice),
      fundingPct: funding.get(t.symbol) ?? null,
      openInterestUsd: null
    })
    if (row) out.push(row)
  }
  return out
}

export function normalizeBybitScreener (json: any, catalog: SymbolInfo[]): ScreenerRow[] {
  const resolve = symbolResolver('BYBIT_PERP', catalog)
  const out: ScreenerRow[] = []
  for (const t of listOf(json?.result?.list, 'Bybit')) {
    const symbol = resolve(t.symbol, t.lastPrice)
    const change = numOrNull(t.price24hPcnt)
    const row = symbol && buildRow(symbol, {
      price: numOrNull(t.lastPrice),
      changePct: change === null ? null : change * 100,
      quoteVolume: numOrNull(t.turnover24h),
      high: numOrNull(t.highPrice24h),
      low: numOrNull(t.lowPrice24h),
      fundingPct: toPct(numOrNull(t.fundingRate)),
      openInterestUsd: numOrNull(t.openInterestValue)
    })
    if (row) out.push(row)
  }
  return out
}

export function normalizeOkxScreener (tickers: any, openInterest: any, catalog: SymbolInfo[]): ScreenerRow[] {
  const resolve = symbolResolver('OKX_PERP', catalog)
  const oi = new Map<string, number | null>(
    Array.isArray(openInterest?.data) ? openInterest.data.map((r: any) => [r.instId, numOrNull(r.oiUsd)]) : []
  )
  const out: ScreenerRow[] = []
  for (const t of listOf(tickers?.data, 'OKX')) {
    const symbol = resolve(t.instId, t.last)
    const price = numOrNull(t.last)
    const open = numOrNull(t.open24h)
    // SWAP의 volCcy24h는 기초 자산 수량이라 현재가를 곱해 USD로 환산한다
    const baseVolume = numOrNull(t.volCcy24h)
    const row = symbol && buildRow(symbol, {
      price,
      changePct: price === null || open === null || open <= 0 ? null : (price - open) / open * 100,
      quoteVolume: price === null || baseVolume === null ? null : baseVolume * price,
      high: numOrNull(t.high24h),
      low: numOrNull(t.low24h),
      fundingPct: null,
      openInterestUsd: oi.get(t.instId) ?? null
    })
    if (row) out.push(row)
  }
  return out
}

export interface ScreenerSourceDeps {
  fetchJson: (url: string) => Promise<any>
  getCatalog: () => Promise<SymbolInfo[]>
  now?: () => number
}

export function createScreenerSource (deps: ScreenerSourceDeps) {
  const now = deps.now ?? Date.now
  let cache: ScreenerResult | null = null
  let pending: Promise<ScreenerResult> | null = null

  async function collect (): Promise<ScreenerResult> {
    const catalog = await deps.getCatalog().catch(() => [] as SymbolInfo[])
    const missing: string[] = []
    const optional = (url: string, label: string): Promise<any> => deps.fetchJson(url).then(json => {
      listOf(Array.isArray(json) ? json : json?.data, label)
      return json
    }).catch(() => {
      missing.push(label)
      return null
    })

    const jobs: Record<ScreenerExchange, () => Promise<ScreenerRow[]>> = {
      BINANCE_PERP: async () => {
        const [tickers, premium] = await Promise.all([
          deps.fetchJson(`${BINANCE_REST}/ticker/24hr`),
          optional(`${BINANCE_REST}/premiumIndex`, 'Binance 펀딩비')
        ])
        return normalizeBinanceScreener(tickers, premium, catalog)
      },
      BYBIT_PERP: async () =>
        normalizeBybitScreener(await deps.fetchJson(`${BYBIT_REST}/tickers?category=linear`), catalog),
      OKX_PERP: async () => {
        const [tickers, openInterest] = await Promise.all([
          deps.fetchJson(`${OKX_REST}/market/tickers?instType=SWAP`),
          optional(`${OKX_REST}/public/open-interest?instType=SWAP`, 'OKX 미결제약정')
        ])
        return normalizeOkxScreener(tickers, openInterest, catalog)
      }
    }

    const settled = await Promise.allSettled(SCREENER_EXCHANGES.map(ex => jobs[ex]()))
    const failed = SCREENER_EXCHANGES.filter((_, i) => settled[i].status === 'rejected')
    if (failed.length === SCREENER_EXCHANGES.length) throw new Error('세 거래소 시세를 모두 받지 못했습니다')
    const rows = settled.flatMap(r => r.status === 'fulfilled' ? r.value : [])
    return { rows, fetchedAt: now(), failed, missing }
  }

  return {
    load (force = false): Promise<ScreenerResult> {
      if (!force && cache && now() - cache.fetchedAt < SCREENER_TTL_MS) return Promise.resolve(cache)
      if (!pending) {
        pending = collect()
          .then(result => (cache = result))
          .finally(() => { pending = null })
      }
      return pending
    }
  }
}

async function fetchJson (url: string): Promise<any> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  try {
    const res = await fetch(url, { signal: controller.signal })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return await res.json()
  } finally {
    clearTimeout(timer)
  }
}

export const screenerSource = createScreenerSource({ fetchJson, getCatalog: getLoadedCatalog })
