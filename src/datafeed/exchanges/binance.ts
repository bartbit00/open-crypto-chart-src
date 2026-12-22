import { buildRow, listOf, numOrNull, symbolResolver, toPct } from '../../screener/rows'
import { ScreenerRow } from '../../screener/types'
import { ExtendedKLineData, SymbolInfo } from '../../types'
import { periodToMs } from '../barMath'
import { MARKET_CAPABILITIES } from '../marketCapabilities'
import { normalizeTicker } from '../marketKey'
import {
  connectKlineSocket, emitBar, fetchJsonOrNull, finite, makeSymbol, num, pctOf, precisionFromStep, rowsOf,
  shareInflight, sortAndDedupeBars, stripQuote, toBinanceInterval, volumeMap
} from './shared'
import type { ExchangeAdapter } from './types'

export const BINANCE_PERP_REST = 'https://fapi.binance.com/fapi/v1'
const BINANCE_SPOT_REST = 'https://api.binance.com/api/v3'

export type BinanceMarketId = 'BINANCE_PERP' | 'BINANCE_SPOT'

const restOf = (market: BinanceMarketId): string => market === 'BINANCE_SPOT' ? BINANCE_SPOT_REST : BINANCE_PERP_REST

export function parseBinanceKlineRows (rows: unknown[]): ExtendedKLineData[] {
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

export function fetchBinanceKlines (
  market: BinanceMarketId,
  ticker: string,
  interval: string,
  startTime?: number,
  endTime?: number,
  limit = 1000
): Promise<ExtendedKLineData[]> {
  const params = new URLSearchParams({
    symbol: ticker,
    interval,
    limit: String(Math.min(1000, Math.max(1, limit)))
  })
  if (typeof startTime === 'number' && startTime > 0) params.set('startTime', String(Math.floor(startTime)))
  if (typeof endTime === 'number' && endTime > 0) params.set('endTime', String(Math.floor(endTime)))
  const url = `${restOf(market)}/klines?${params.toString()}`
  return shareInflight(url, async () => {
    const res = await fetch(url)
    if (!res.ok) throw new Error(`Binance HTTP ${res.status}`)
    return sortAndDedupeBars(parseBinanceKlineRows(await res.json()))
  })
}

export function normalizeBinanceExchangeInfo (
  json: any,
  market: BinanceMarketId,
  volumes: Map<string, number> = new Map()
): SymbolInfo[] {
  const out: SymbolInfo[] = []
  for (const s of rowsOf(json?.symbols, market)) {
    if (s.status !== 'TRADING') continue
    if (market === 'BINANCE_PERP') {
      if (s.contractType !== 'PERPETUAL' && s.contractType !== 'TRADIFI_PERPETUAL') continue
    } else if (s.quoteAsset !== 'USDT') {
      continue
    }
    const price = precisionFromStep(s.filters?.find((f: any) => f.filterType === 'PRICE_FILTER')?.tickSize)
    const volume = precisionFromStep(s.filters?.find((f: any) => f.filterType === 'LOT_SIZE')?.stepSize)
    out.push(makeSymbol({
      exchange: market,
      ticker: s.symbol,
      pricePrecision: price.precision,
      volumePrecision: volume.precision,
      mintick: price.step,
      quote: s.quoteAsset,
      tradfi: s.contractType === 'TRADIFI_PERPETUAL',
      quoteVolume24h: volumes.get(s.symbol)
    }))
  }
  return out
}

export function normalizeBinanceScreener (tickers: unknown, premium: unknown, catalog: SymbolInfo[]): ScreenerRow[] {
  const resolve = symbolResolver('BINANCE_PERP', catalog, /^[A-Z0-9]+(USDT|USDC|USD1)$/)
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

function createBinanceAdapter (market: BinanceMarketId): ExchangeAdapter {
  const spot = market === 'BINANCE_SPOT'
  const capabilities = MARKET_CAPABILITIES[market]
  const rest = restOf(market)

  const adapter: ExchangeAdapter = {
    id: market,
    label: spot ? 'Binance 현물' : 'Binance 선물',
    badge: () => spot ? 'Binance 현물' : 'Binance',
    searchKeys: ['binance'],
    marketType: () => spot ? 'spot' : 'futures',
    describe: ticker => spot
      ? { shortName: `${ticker} (현물)`, label: '현물 (Binance)' }
      : { shortName: `${ticker}.P`, label: '무기한 선물 (Binance)' },
    capabilities,

    fetchHistory: ({ symbol, period, from, to }) => {
      const safeStart = Math.max(from, to - 999 * periodToMs(period))
      return fetchBinanceKlines(market, normalizeTicker(symbol.ticker), toBinanceInterval(period), safeStart, to, 1000)
    },

    subscribeKline: (symbol, period, callback, onResync) => connectKlineSocket(capabilities.ws, {
      url: `${capabilities.ws.url}/${normalizeTicker(symbol.ticker).toLowerCase()}@kline_${toBinanceInterval(period)}`,
      onResync,
      onMessage: msg => {
        const k = msg?.k
        if (!k) return
        emitBar(callback, {
          timestamp: Number(k.t),
          open: parseFloat(k.o),
          high: parseFloat(k.h),
          low: parseFloat(k.l),
          close: parseFloat(k.c),
          volume: parseFloat(k.v),
          turnover: parseFloat(k.q),
          takerBuyVolume: k.V !== undefined ? parseFloat(k.V) : undefined
        })
      }
    }),

    fetchCatalog: async deps => {
      const [info, tickers] = await Promise.all([
        deps.fetchJson(`${rest}/exchangeInfo`),
        deps.fetchJson(`${rest}/ticker/24hr`).catch(() => null)
      ])
      return normalizeBinanceExchangeInfo(info, market, volumeMap(tickers, 'symbol', r => num(r.quoteVolume)))
    },

    fetchQuote: async (ticker, skipPrice) => {
      const symbol = encodeURIComponent(ticker)
      const [day, premium] = await Promise.all([
        skipPrice && !spot ? null : fetchJsonOrNull(`${rest}/ticker/24hr?symbol=${symbol}`),
        spot ? null : fetchJsonOrNull(`${rest}/premiumIndex?symbol=${symbol}`)
      ])
      return {
        lastPrice: finite(day?.lastPrice),
        change24hPct: finite(day?.priceChangePercent),
        quoteVolume24h: finite(day?.quoteVolume),
        ...(spot ? {} : { fundingRatePct: pctOf(premium?.lastFundingRate), nextFundingTime: finite(premium?.nextFundingTime) })
      }
    }
  }

  if (spot) {
    // 선물 시세는 tickerHub가 miniTicker 스트림으로 직접 받는다
    adapter.fetchTickers = async (tickers, fetchJson) => {
      const json = await fetchJson(`${rest}/ticker/24hr?symbols=${encodeURIComponent(JSON.stringify(tickers))}`)
      if (!Array.isArray(json)) return []
      const now = Date.now()
      return json.map((r: any) => [r.symbol, {
        price: num(r.lastPrice),
        pct24h: num(r.priceChangePercent),
        quoteVolume24h: finite(r.quoteVolume),
        updatedAt: now
      }])
    }
    return adapter
  }

  adapter.baseAsset = stripQuote
  adapter.screener = {
    code: 'binance',
    fetch: async context => {
      const [tickers, premium] = await Promise.all([
        context.fetchJson(`${rest}/ticker/24hr`),
        context.optional(`${rest}/premiumIndex`, 'Binance 펀딩비')
      ])
      return normalizeBinanceScreener(tickers, premium, context.catalog)
    },
    fetchMiniBars: async (symbol, period, limit, fetchJson) => {
      const ticker = encodeURIComponent(normalizeTicker(symbol.ticker))
      const rows = await fetchJson(`${rest}/klines?symbol=${ticker}&interval=${toBinanceInterval(period)}&limit=${limit}`)
      return sortAndDedupeBars(parseBinanceKlineRows(rowsOf(rows, 'Binance 봉')))
    }
  }
  return adapter
}

export const binancePerpAdapter = createBinanceAdapter('BINANCE_PERP')
export const binanceSpotAdapter = createBinanceAdapter('BINANCE_SPOT')
