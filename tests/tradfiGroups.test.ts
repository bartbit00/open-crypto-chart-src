import { describe, expect, it } from 'vitest'
import { makeSymbol } from '../src/datafeed/exchanges/shared'
import '../src/datafeed/exchanges'
import { koreanNamesOf } from '../src/datafeed/symbolCatalog'
import { applyScreenerQuery, DEFAULT_QUERY } from '../src/screener/filter'
import { applyPreset } from '../src/screener/presets'
import { ScreenerRow } from '../src/screener/types'
import { parseScreenerQuery, serializeScreenerQuery } from '../src/screener/urlCodec'
import { rankSymbols } from '../src/search/symbolSearch'
import { matchesTradfiGroup, TRADFI_GROUPS, tradfiGroupOf } from '../src/search/tradfiGroups'

const symbol = (ticker: string, exchange = 'BINANCE_PERP', tradfi = true) =>
  makeSymbol({ exchange, ticker, pricePrecision: 2, volumePrecision: 2, mintick: 0.01, quote: 'USDT', tradfi })

const groupOf = (base: string) => tradfiGroupOf(symbol(`${base}USDT`))

describe('tradfiGroupOf', () => {
  it.each([
    ['us_stock', ['TSLA', 'NVDA', 'AAPL', 'MSFT', 'AMZN', 'META', 'GOOGL', 'PLTR', 'CRCL', 'MSTR', 'KR', 'OPENAI']],
    ['kr_asia', ['SAMSUNG', 'SKHYNIX', 'HYUNDAI', 'LGELECTRONICS', 'NAVER', 'HANMI', 'KODEX200', 'EWY', 'TENCENT', 'XIAOMI',
      'BYD', 'SONY', 'TSM', 'TSMC', 'HK0700', 'CSOPSAMSUNG2L', 'JP225']],
    ['index_etf', ['QQQ', 'TQQQ', 'SQQQ', 'SPY', 'IWM', 'SOXL', 'SOXS', 'SMH', 'TSLL', 'NVDL', 'US500']],
    ['commodity', ['XAU', 'XAG', 'XPT', 'XPD', 'COPPER', 'CL', 'BZ', 'NATGAS']],
    ['fx', ['EURUSD', 'GBPUSD', 'USDJPY', 'USDBRL']]
  ] as const)('%s', (group, bases) => {
    for (const base of bases) expect([base, groupOf(base)]).toEqual([base, group])
  })

  it('reads each exchange ticker format and the Bybit STOCK suffix', () => {
    expect(tradfiGroupOf(symbol('XAU-USDT-SWAP', 'OKX_PERP'))).toBe('commodity')
    expect(tradfiGroupOf(symbol('AMDSTOCKUSDT', 'BYBIT_PERP'))).toBe('us_stock')
    expect(koreanNamesOf(symbol('AMDSTOCKUSDT', 'BYBIT_PERP'))).toContain('에이엠디')
  })

  it('keeps crypto out of every subgroup', () => {
    const coin = symbol('BTCUSDT', 'BINANCE_PERP', false)
    for (const { id } of TRADFI_GROUPS) expect(matchesTradfiGroup(coin, id)).toBe(id === 'all')
  })

  it('gives stock aliases only to the TradFi symbol of a colliding ticker', () => {
    expect(koreanNamesOf(symbol('STXUSDT'))).toEqual(['씨게이트'])
    expect(koreanNamesOf(symbol('STXUSDT', 'BINANCE_PERP', false))).toEqual(['스택스'])
    expect(rankSymbols('아이온큐', [symbol('IONQUSDT'), symbol('TSLAUSDT')]).map(s => s.ticker)).toEqual(['IONQUSDT'])
  })
})

describe('screener subgroup filter', () => {
  const row = (ticker: string, tradfi = true): ScreenerRow => ({
    marketKey: `BINANCE_PERP:${ticker}`,
    symbol: symbol(ticker, 'BINANCE_PERP', tradfi),
    exchange: 'BINANCE_PERP',
    assetClass: tradfi ? 'tradfi' : 'crypto',
    price: 1,
    change24hPct: 0,
    quoteVolume24h: 1,
    high24h: null,
    low24h: null,
    rangePos24h: null,
    fundingRatePct: null,
    openInterestUsd: null
  })
  const rows = [row('TSLAUSDT'), row('SAMSUNGUSDT'), row('BTCUSDT', false)]
  const tickers = (patch: object) =>
    applyScreenerQuery(rows, { ...DEFAULT_QUERY, ...patch }).map(r => r.symbol.ticker)

  it('applies only while the TradFi asset filter is on', () => {
    expect(tickers({ assetClass: 'tradfi', tradfiGroup: 'kr_asia' })).toEqual(['SAMSUNGUSDT'])
    expect(tickers({ assetClass: 'all', tradfiGroup: 'kr_asia' })).toHaveLength(3)
  })

  it('round-trips through the URL and leaves old links unchanged', () => {
    const query = { ...applyPreset(DEFAULT_QUERY, 'tradfi'), tradfiGroup: 'commodity' as const }
    const hash = serializeScreenerQuery(query)
    expect(hash).toContain('tg=commodity')
    expect(parseScreenerQuery(hash)).toEqual(query)
    expect(serializeScreenerQuery(applyPreset(DEFAULT_QUERY, 'tradfi'))).toBe('#/screener?preset=tradfi')
    expect(parseScreenerQuery('#/screener?asset=tradfi')!.tradfiGroup).toBeUndefined()
    expect(parseScreenerQuery('#/screener?tg=nope')!.tradfiGroup).toBeUndefined()
  })
})
