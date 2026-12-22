import { buildRow, listOf, numOrNull, symbolResolver, toPct } from '../../screener/rows'
import { ScreenerRow } from '../../screener/types'
import { ExtendedKLineData, Period, SymbolInfo } from '../../types'
import type { HubTick } from '../live/tickerHub'
import { MARKET_CAPABILITIES } from '../marketCapabilities'
import { normalizeTicker } from '../marketKey'
import {
  connectKlineSocket, emitBar, fetchJsonOrNull, finite, makeSymbol, num, pctOf, precisionFromStep, rowsOf,
  sortAndDedupeBars, toBybitInterval, volumeMap
} from './shared'
import type { ExchangeAdapter } from './types'

const BYBIT_REST = 'https://api.bybit.com/v5/market'
const capabilities = MARKET_CAPABILITIES.BYBIT_PERP
const TRADFI_TYPES = new Set(['stock', 'ETF', 'commodity', 'forex'])

export function normalizeBybitInstruments (rows: unknown, volumes: Map<string, number> = new Map()): SymbolInfo[] {
  const out: SymbolInfo[] = []
  for (const s of rowsOf(rows, 'BYBIT_PERP')) {
    if (s.status !== 'Trading' || s.contractType !== 'LinearPerpetual') continue
    const price = precisionFromStep(s.priceFilter?.tickSize)
    const volume = precisionFromStep(s.lotSizeFilter?.qtyStep)
    out.push(makeSymbol({
      exchange: 'BYBIT_PERP',
      ticker: s.symbol,
      pricePrecision: price.precision,
      volumePrecision: volume.precision,
      mintick: price.step,
      quote: s.quoteCoin,
      tradfi: TRADFI_TYPES.has(s.symbolType),
      quoteVolume24h: volumes.get(s.symbol)
    }))
  }
  return out
}

const toBars = (rows: any[]): ExtendedKLineData[] => sortAndDedupeBars(rows.map((r: any) => ({
  timestamp: Number(r[0]),
  open: parseFloat(r[1]),
  high: parseFloat(r[2]),
  low: parseFloat(r[3]),
  close: parseFloat(r[4]),
  volume: parseFloat(r[5]),
  turnover: parseFloat(r[6])
})))

export async function fetchBybitKlines (ticker: string, period: Period, endTime: number, limit = 500): Promise<ExtendedKLineData[]> {
  const params = new URLSearchParams({
    category: 'linear',
    symbol: ticker.replace(/\.BYBIT$/i, '').toUpperCase(),
    interval: toBybitInterval(period),
    end: String(Math.floor(endTime)),
    limit: String(Math.min(1000, limit))
  })
  const res = await fetch(`${BYBIT_REST}/kline?${params.toString()}`)
  const json = await res.json()
  const rows = json?.result?.list
  return Array.isArray(rows) ? toBars(rows) : []
}

export function parseBybitTickers (json: any, now = Date.now()): Array<[string, HubTick]> {
  const out: Array<[string, HubTick]> = []
  for (const r of json?.result?.list ?? []) {
    const price = finite(String(r.lastPrice))
    if (price === undefined) continue
    out.push([r.symbol, {
      price,
      pct24h: num(r.price24hPcnt) * 100,
      quoteVolume24h: finite(String(r.turnover24h)),
      fundingRatePct: pctOf(String(r.fundingRate)),
      openInterest: finite(String(r.openInterestValue)),
      updatedAt: now
    }])
  }
  return out
}

export function normalizeBybitScreener (json: any, catalog: SymbolInfo[]): ScreenerRow[] {
  const resolve = symbolResolver('BYBIT_PERP', catalog, /^[A-Z0-9]+(USDT|USDC|PERP)$/)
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

export const bybitAdapter: ExchangeAdapter = {
  id: 'BYBIT_PERP',
  label: 'Bybit 선물',
  badge: () => 'Bybit',
  searchKeys: ['bybit'],
  describe: ticker => ({ shortName: `${ticker} (Bybit)`, label: '무기한 선물 (Bybit)' }),
  capabilities,

  fetchHistory: ({ symbol, period, to }) => fetchBybitKlines(normalizeTicker(symbol.ticker), period, to, 500),

  subscribeKline: (symbol, period, callback, onResync) => connectKlineSocket(capabilities.ws, {
    subscribe: JSON.stringify({ op: 'subscribe', args: [`kline.${toBybitInterval(period)}.${normalizeTicker(symbol.ticker)}`] }),
    onResync,
    onMessage: msg => {
      const item = Array.isArray(msg?.data) ? msg.data[0] : null
      if (!item) return
      emitBar(callback, {
        timestamp: Number(item.start),
        open: parseFloat(item.open),
        high: parseFloat(item.high),
        low: parseFloat(item.low),
        close: parseFloat(item.close),
        volume: parseFloat(item.volume),
        turnover: parseFloat(item.turnover)
      })
    }
  }),

  fetchCatalog: async deps => {
    const tickers = deps.fetchJson(`${BYBIT_REST}/tickers?category=linear`).catch(() => null)
    const rows: unknown[] = []
    let cursor = ''
    for (let page = 0; page < 20; page++) {
      const url = `${BYBIT_REST}/instruments-info?category=linear&limit=1000${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`
      const json: any = await deps.fetchJson(url)
      rows.push(...rowsOf(json?.result?.list, 'BYBIT_PERP'))
      cursor = json.result.nextPageCursor ?? ''
      if (!cursor) break
    }
    return normalizeBybitInstruments(rows, volumeMap((await tickers)?.result?.list, 'symbol', r => num(r.turnover24h)))
  },

  fetchTickers: async (_tickers, fetchJson) => parseBybitTickers(await fetchJson(`${BYBIT_REST}/tickers?category=linear`)),

  fetchQuote: async ticker => {
    const json = await fetchJsonOrNull(`${BYBIT_REST}/tickers?category=linear&symbol=${encodeURIComponent(ticker)}`)
    const row = json?.result?.list?.[0]
    if (!row) return {}
    return {
      lastPrice: finite(row.lastPrice),
      change24hPct: pctOf(row.price24hPcnt),
      quoteVolume24h: finite(row.turnover24h),
      fundingRatePct: pctOf(row.fundingRate),
      nextFundingTime: finite(row.nextFundingTime)
    }
  },

  screener: {
    code: 'bybit',
    fetch: async context => normalizeBybitScreener(await context.fetchJson(`${BYBIT_REST}/tickers?category=linear`), context.catalog),
    fetchMiniBars: async (symbol, period, limit, fetchJson) => {
      const ticker = encodeURIComponent(normalizeTicker(symbol.ticker))
      const json = await fetchJson(`${BYBIT_REST}/kline?category=linear&symbol=${ticker}&interval=${toBybitInterval(period)}&limit=${limit}`)
      return toBars(rowsOf(json?.result?.list, 'Bybit 봉'))
    }
  }
}
