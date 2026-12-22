import { exchangeOf, MarketExchange, toMarketKey } from '../datafeed/marketKey'
import { SymbolInfo } from '../types'
import { ScreenerRow } from './types'

const USD_QUOTES: ReadonlySet<string> = new Set(['USDT', 'USDC', 'USD1', 'USD'])
/** 카탈로그에 이보다 적게 있으면 그 거래소 목록을 못 받은 것으로 보고 티커에서 종목 정보를 만든다 */
const COMPLETE_CATALOG_SIZE = 50

export const numOrNull = (value: unknown): number | null => {
  if (value === undefined || value === null || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

// 0.0003 * 100 같은 부동소수 오차가 필터 경계에서 종목을 빠뜨리지 않게 다듬는다
export const round = (value: number): number => Math.round(value * 1e8) / 1e8
export const toPct = (ratio: number | null): number | null => ratio === null ? null : round(ratio * 100)

export function listOf (value: unknown, label: string): any[] {
  if (!Array.isArray(value) || value.length === 0) throw new Error(`${label}: 목록 형식 오류`)
  return value
}

export function symbolResolver (exchange: MarketExchange, catalog: SymbolInfo[], pattern: RegExp) {
  const known = new Map(catalog.filter(s => exchangeOf(s) === exchange).map(s => [s.ticker.toUpperCase(), s]))
  const complete = known.size >= COMPLETE_CATALOG_SIZE
  return (ticker: string, priceText: unknown): SymbolInfo | null => {
    const symbol = known.get(ticker.toUpperCase())
    if (symbol) return USD_QUOTES.has(symbol.priceCurrency ?? 'USDT') ? symbol : null
    if (complete || !pattern.test(ticker)) return null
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

export interface RowFields {
  price: number | null
  changePct: number | null
  quoteVolume: number | null
  high: number | null
  low: number | null
  fundingPct: number | null
  openInterestUsd: number | null
}

export function buildRow (symbol: SymbolInfo, f: RowFields): ScreenerRow | null {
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
