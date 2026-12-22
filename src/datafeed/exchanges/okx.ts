import { buildRow, listOf, numOrNull, symbolResolver } from '../../screener/rows'
import { ScreenerRow } from '../../screener/types'
import { ExtendedKLineData, Period, SymbolInfo } from '../../types'
import type { HubTick } from '../live/tickerHub'
import { MARKET_CAPABILITIES } from '../marketCapabilities'
import { normalizeTicker } from '../marketKey'
import {
  connectKlineSocket, emitBar, fetchJsonOrNull, finite, makeSymbol, num, pctOf, precisionFromStep, rowsOf,
  sortAndDedupeBars, toOkxBar, volumeMap
} from './shared'
import type { ExchangeAdapter } from './types'

const OKX_REST = 'https://www.okx.com/api/v5'
const capabilities = MARKET_CAPABILITIES.OKX_PERP

export function normalizeOkxInstruments (json: any, volumes: Map<string, number> = new Map()): SymbolInfo[] {
  const out: SymbolInfo[] = []
  for (const s of rowsOf(json?.data, 'OKX_PERP')) {
    if (s.state !== 'live') continue
    const price = precisionFromStep(s.tickSz)
    const volume = precisionFromStep(s.lotSz)
    out.push(makeSymbol({
      exchange: 'OKX_PERP',
      ticker: s.instId,
      pricePrecision: price.precision,
      volumePrecision: volume.precision,
      mintick: price.step,
      quote: String(s.instId).split('-')[1],
      tradfi: s.instCategory !== undefined && s.instCategory !== '1',
      quoteVolume24h: volumes.get(s.instId)
    }))
  }
  return out
}

/** volumeIndex: 선물의 r[5]는 계약 수, r[6]이 기초 자산 수량 */
const toBars = (rows: any[], volumeIndex: number): ExtendedKLineData[] => sortAndDedupeBars(rows.map((r: any) => ({
  timestamp: Number(r[0]),
  open: parseFloat(r[1]),
  high: parseFloat(r[2]),
  low: parseFloat(r[3]),
  close: parseFloat(r[4]),
  volume: parseFloat(r[volumeIndex]),
  turnover: parseFloat(r[7])
})))

async function fetchOkxKlines (ticker: string, period: Period, endTime: number, limit = 300): Promise<ExtendedKLineData[]> {
  const params = new URLSearchParams({
    instId: ticker.toUpperCase(),
    bar: toOkxBar(period),
    after: String(Math.floor(endTime + 1)),
    limit: String(Math.min(300, limit))
  })
  const res = await fetch(`${OKX_REST}/market/candles?${params.toString()}`)
  const json = await res.json()
  const rows = json?.data
  return Array.isArray(rows) ? toBars(rows, 5) : []
}

export function parseOkxTickers (json: any, now = Date.now()): Array<[string, HubTick]> {
  const out: Array<[string, HubTick]> = []
  for (const r of json?.data ?? []) {
    const price = finite(String(r.last))
    const open = finite(String(r.open24h))
    if (price === undefined) continue
    out.push([r.instId, {
      price,
      pct24h: open ? ((price - open) / open) * 100 : 0,
      quoteVolume24h: num(r.volCcy24h) * price,
      updatedAt: now
    }])
  }
  return out
}

export function normalizeOkxScreener (tickers: any, openInterest: any, catalog: SymbolInfo[]): ScreenerRow[] {
  const resolve = symbolResolver('OKX_PERP', catalog, /^[A-Z0-9]+-(USDT|USDC|USD)-SWAP$/)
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

export const okxAdapter: ExchangeAdapter = {
  id: 'OKX_PERP',
  label: 'OKX 선물',
  badge: () => 'OKX',
  searchKeys: ['okx'],
  baseAsset: ticker => ticker.split('-')[0],
  describe: ticker => ({
    shortName: `${ticker.replace(/-USDT-SWAP$/, '').replace(/-SWAP$/, '')}-SWAP (OKX)`,
    label: '무기한 스왑 (OKX)'
  }),
  capabilities,

  fetchHistory: ({ symbol, period, to }) => fetchOkxKlines(normalizeTicker(symbol.ticker), period, to, 300),

  subscribeKline: (symbol, period, callback, onResync) => connectKlineSocket(capabilities.ws, {
    subscribe: JSON.stringify({ op: 'subscribe', args: [{ channel: `candle${toOkxBar(period)}`, instId: normalizeTicker(symbol.ticker) }] }),
    onResync,
    onMessage: msg => {
      const item = Array.isArray(msg?.data) ? msg.data[0] : null
      if (!Array.isArray(item)) return
      emitBar(callback, {
        timestamp: Number(item[0]),
        open: parseFloat(item[1]),
        high: parseFloat(item[2]),
        low: parseFloat(item[3]),
        close: parseFloat(item[4]),
        volume: parseFloat(item[5]),
        turnover: parseFloat(item[7])
      })
    }
  }),

  fetchCatalog: async deps => {
    const [json, tickers] = await Promise.all([
      deps.fetchJson(`${OKX_REST}/public/instruments?instType=SWAP`),
      deps.fetchJson(`${OKX_REST}/market/tickers?instType=SWAP`).catch(() => null)
    ])
    return normalizeOkxInstruments(json, volumeMap(tickers?.data, 'instId', r => num(r.volCcy24h) * num(r.last)))
  },

  fetchTickers: async (_tickers, fetchJson) => parseOkxTickers(await fetchJson(`${OKX_REST}/market/tickers?instType=SWAP`)),

  fetchQuote: async ticker => {
    const symbol = encodeURIComponent(ticker)
    const [tick, funding] = await Promise.all([
      fetchJsonOrNull(`${OKX_REST}/market/ticker?instId=${symbol}`),
      fetchJsonOrNull(`${OKX_REST}/public/funding-rate?instId=${symbol}`)
    ])
    const last = finite(tick?.data?.[0]?.last)
    const open = finite(tick?.data?.[0]?.open24h)
    return {
      lastPrice: last,
      change24hPct: last !== undefined && open ? ((last - open) / open) * 100 : undefined,
      fundingRatePct: pctOf(funding?.data?.[0]?.fundingRate),
      nextFundingTime: finite(funding?.data?.[0]?.fundingTime)
    }
  },

  screener: {
    code: 'okx',
    fetch: async context => {
      const [tickers, openInterest] = await Promise.all([
        context.fetchJson(`${OKX_REST}/market/tickers?instType=SWAP`),
        context.optional(`${OKX_REST}/public/open-interest?instType=SWAP`, 'OKX 미결제약정')
      ])
      return normalizeOkxScreener(tickers, openInterest, context.catalog)
    },
    fetchMiniBars: async (symbol, period, limit, fetchJson) => {
      const ticker = encodeURIComponent(normalizeTicker(symbol.ticker))
      const json = await fetchJson(`${OKX_REST}/market/candles?instId=${ticker}&bar=${toOkxBar(period)}&limit=${limit}`)
      return toBars(rowsOf(json?.code === '0' ? json.data : null, 'OKX 봉'), 6)
    }
  }
}
