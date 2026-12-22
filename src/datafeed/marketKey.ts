import { SymbolInfo } from '../types'

export const MARKET_EXCHANGES = [
  'BINANCE_PERP',
  'BINANCE_SPOT',
  'BYBIT_PERP',
  'OKX_PERP',
  'UPBIT_KRW',
  'BITGET',
  'HYPERLIQUID',
  'BITHUMB',
  'SYNTHETIC'
] as const

export type BuiltinExchange = typeof MARKET_EXCHANGES[number]

/** 내장 거래소 + registerExchangeAdapter로 추가한 거래소 */
export type MarketExchange = BuiltinExchange | (string & {})

const customExchanges = new Set<string>()

export function isKnownExchange (id: unknown): boolean {
  return (MARKET_EXCHANGES as readonly unknown[]).includes(id) || customExchanges.has(id as string)
}

/** 어댑터 레지스트리 전용. 돌려주는 함수는 등록을 되돌린다 */
export function registerMarketExchange (id: string): () => void {
  customExchanges.add(id)
  return () => { customExchanges.delete(id) }
}

export type MarketKey = `${MarketExchange}:${string}`

export function normalizeTicker (ticker: string): string {
  return ticker.replace(/\.P$/i, '').replace(/\.BYBIT$/i, '').toUpperCase()
}

export function exchangeOf (symbol: Pick<SymbolInfo, 'exchange'>): MarketExchange {
  const ex = symbol.exchange as MarketExchange
  return isKnownExchange(ex) ? ex : 'BINANCE_PERP'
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
  if (!isKnownExchange(exchange) || !ticker) return null
  return { exchange, ticker }
}
