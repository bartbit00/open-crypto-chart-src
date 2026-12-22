import { SymbolInfo } from '../types'

export const MARKET_EXCHANGES = [
  'BINANCE_PERP',
  'BINANCE_SPOT',
  'BYBIT_PERP',
  'OKX_PERP',
  'UPBIT_KRW',
  'SYNTHETIC'
] as const

export type MarketExchange = typeof MARKET_EXCHANGES[number]

export type MarketKey = `${MarketExchange}:${string}`

export function normalizeTicker (ticker: string): string {
  return ticker.replace(/\.P$/i, '').replace(/\.BYBIT$/i, '').toUpperCase()
}

export function exchangeOf (symbol: Pick<SymbolInfo, 'exchange'>): MarketExchange {
  const ex = symbol.exchange as MarketExchange
  return MARKET_EXCHANGES.includes(ex) ? ex : 'BINANCE_PERP'
}

export function toMarketKey (symbol: Pick<SymbolInfo, 'exchange' | 'ticker'>): MarketKey {
  return `${exchangeOf(symbol)}:${normalizeTicker(symbol.ticker)}`
}

export function parseMarketKey (key: string): { exchange: MarketExchange, ticker: string } | null {
  // 합성 티커는 콜론을 포함하므로(KIMP:BTC) 첫 콜론에서만 나눈다
  const sep = key.indexOf(':')
  if (sep <= 0) return null
  const exchange = key.slice(0, sep) as MarketExchange
  const ticker = key.slice(sep + 1)
  if (!MARKET_EXCHANGES.includes(exchange) || !ticker) return null
  return { exchange, ticker }
}
