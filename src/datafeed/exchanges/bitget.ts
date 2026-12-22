import { buildRow, listOf, numOrNull, symbolResolver, toPct } from '../../screener/rows'
import { ScreenerRow } from '../../screener/types'
import { ExtendedKLineData, Period, SymbolInfo } from '../../types'
import { periodToMs } from '../barMath'
import type { HubTick } from '../live/tickerHub'
import type { MarketCapability } from '../marketCapabilities'
import { normalizeTicker } from '../marketKey'
import {
  aggregatePeriod, connectKlineSocket, createLiveAggregator, emitBar, fetchJsonOrNull, finite, makeSymbol,
  NativeInterval, num, pctOf, planInterval, requestJson, rowsOf, sortAndDedupeBars, stripQuote, volumeMap
} from './shared'
import type { ExchangeAdapter, FetchJson } from './types'

const REST = 'https://api.bitget.com/api/v2'
const PRODUCT = 'USDT-FUTURES'
const PERP_TICKERS = `${REST}/mix/market/tickers?productType=${PRODUCT}`
const SPOT_TICKERS = `${REST}/spot/market/tickers`
const MAX_BARS = 500
const MAX_HISTORY_PAGES = 5

/** 현물 종목은 선물과 티커가 같아 접미사로 구분한다 (BTCUSDT.SPOT) */
const SPOT_SUFFIX = '.SPOT'
const isSpot = (ticker: string): boolean => ticker.toUpperCase().endsWith(SPOT_SUFFIX)
const nativeSymbol = (ticker: string): string => normalizeTicker(ticker).replace(/\.SPOT$/, '')

// 1D·6H·12H 기본 주기는 UTC+8 경계라 타 거래소와 맞는 *utc 주기를 쓴다
const native = (timespan: NativeInterval['timespan'], multiplier: number, code: string): NativeInterval =>
  ({ timespan, multiplier, code })
const intervals = (minute: (m: number) => string, hour: (h: number) => string): NativeInterval[] => [
  ...[1, 3, 5, 15, 30].map(m => native('minute', m, minute(m))),
  native('hour', 1, hour(1)),
  native('hour', 4, hour(4)),
  native('hour', 6, '6Hutc'),
  native('hour', 12, '12Hutc'),
  native('day', 1, '1Dutc'),
  native('day', 3, '3Dutc'),
  native('week', 1, '1Wutc'),
  native('month', 1, '1Mutc')
]
/** 선물 REST와 선물·현물 WebSocket 표기 */
const PERP_INTERVALS = intervals(m => `${m}m`, h => `${h}H`)
const SPOT_INTERVALS = intervals(m => `${m}min`, h => `${h}h`)

export const bitgetPlan = (period: Period, spot: boolean) =>
  planInterval(period, spot ? SPOT_INTERVALS : PERP_INTERVALS)

const capabilities: MarketCapability = {
  streamMinutes: null,
  openInterest: false,
  funding: true,
  ws: {
    kind: 'kline',
    url: 'wss://ws.bitget.com/v2/ws/public',
    heartbeat: { intervalMs: 30_000, message: 'ping' },
    staleTimeoutMs: 90_000
  },
  rest: { maxLimit: 1000, queued: false }
}
const spotCapabilities: MarketCapability = { ...capabilities, funding: false }

function dataOf (json: any, label: string): any[] {
  if (json?.code !== '00000') throw new Error(`${label}: ${json?.msg ?? '응답 오류'}`)
  return rowsOf(json.data, label)
}

/** [시각, 시, 고, 저, 종, 기초 수량, 호가 금액] */
export function parseBitgetCandles (rows: unknown[]): ExtendedKLineData[] {
  return sortAndDedupeBars(rows.map((r: any) => ({
    timestamp: Number(r[0]),
    open: parseFloat(r[1]),
    high: parseFloat(r[2]),
    low: parseFloat(r[3]),
    close: parseFloat(r[4]),
    volume: parseFloat(r[5]),
    turnover: parseFloat(r[6])
  })))
}

function candleUrl (ticker: string, code: string, endpoint: 'candles' | 'history-candles', limit: number, endTime?: number): string {
  const spot = isSpot(ticker)
  const params = new URLSearchParams({ symbol: nativeSymbol(ticker), granularity: code, limit: String(limit) })
  if (!spot) params.set('productType', PRODUCT)
  if (endTime !== undefined) params.set('endTime', String(Math.floor(endTime)))
  return `${REST}/${spot ? 'spot' : 'mix'}/market/${endpoint}?${params.toString()}`
}

async function fetchBitgetKlines (ticker: string, period: Period, from: number, to: number): Promise<ExtendedKLineData[]> {
  const plan = bitgetPlan(period, isSpot(ticker))
  if (!plan) return []
  const want = Math.min(MAX_BARS, Math.max(1, Math.ceil((to - Math.max(0, from)) / periodToMs(period)) + 1)) * plan.factor

  // candles는 최근 구간(주기에 따라 약 30~90일)만 주고, 그보다 과거는 history-candles로 200개씩 넘긴다
  let rows = dataOf(await requestJson(candleUrl(ticker, plan.code, 'candles', 1000, to)), 'Bitget 봉')
  for (let page = 0; page < MAX_HISTORY_PAGES && rows.length < want; page++) {
    const oldest = rows.length > 0 ? Number(rows[0][0]) : undefined
    if (oldest !== undefined && oldest <= from) break
    let older: any[]
    try {
      older = dataOf(await requestJson(candleUrl(ticker, plan.code, 'history-candles', 200, oldest ?? to + 1)), 'Bitget 봉')
    } catch (err) {
      if (rows.length === 0) throw err
      break
    }
    if (older.length === 0) break
    rows = [...older, ...rows]
  }

  const bars = parseBitgetCandles(rows)
  return plan.factor > 1 ? aggregatePeriod(bars, period) : bars
}

export function normalizeBitgetContracts (json: unknown, volumes: Map<string, number> = new Map()): SymbolInfo[] {
  return dataOf(json, 'BITGET 선물')
    .filter(s => s.symbolStatus === 'normal')
    .map(s => {
      const precision = Number(s.pricePlace)
      return makeSymbol({
        exchange: 'BITGET',
        ticker: s.symbol,
        pricePrecision: precision,
        volumePrecision: Number(s.volumePlace),
        mintick: Number((num(s.priceEndStep) * Math.pow(10, -precision)).toFixed(precision)),
        quote: s.quoteCoin,
        tradfi: s.isRwa === 'YES',
        quoteVolume24h: volumes.get(s.symbol)
      })
    })
}

export function normalizeBitgetSpotSymbols (json: unknown, volumes: Map<string, number> = new Map()): SymbolInfo[] {
  return dataOf(json, 'BITGET 현물')
    // 토큰화 주식(rAAPL 등)은 수천 종이라 코인 현물만 담는다
    .filter(s => s.status === 'online' && s.quoteCoin === 'USDT' && !/^r[A-Z0-9]/.test(s.baseCoin))
    .map(s => {
      const precision = Number(s.pricePrecision)
      return makeSymbol({
        exchange: 'BITGET',
        ticker: `${s.symbol}${SPOT_SUFFIX}`,
        pricePrecision: precision,
        volumePrecision: Number(s.quantityPrecision),
        mintick: Number(Math.pow(10, -precision).toFixed(precision)),
        quote: s.quoteCoin,
        quoteVolume24h: volumes.get(s.symbol)
      })
    })
}

const openInterestUsd = (row: any): number | undefined => {
  const amount = finite(row.holdingAmount)
  const price = finite(row.markPrice)
  return amount === undefined || price === undefined ? undefined : amount * price
}

export function parseBitgetTickers (json: any, spot: boolean, now = Date.now()): Array<[string, HubTick]> {
  const out: Array<[string, HubTick]> = []
  for (const r of json?.data ?? []) {
    const price = finite(r.lastPr)
    if (price === undefined) continue
    out.push([spot ? `${r.symbol}${SPOT_SUFFIX}` : r.symbol, {
      price,
      pct24h: num(r.change24h) * 100,
      quoteVolume24h: finite(r.usdtVolume),
      fundingRatePct: spot ? undefined : pctOf(r.fundingRate),
      openInterest: spot ? undefined : openInterestUsd(r),
      updatedAt: now
    }])
  }
  return out
}

export function normalizeBitgetScreener (json: any, catalog: SymbolInfo[]): ScreenerRow[] {
  const resolve = symbolResolver('BITGET', catalog, /^[A-Z0-9]+USDT$/)
  const out: ScreenerRow[] = []
  for (const t of listOf(json?.data, 'Bitget')) {
    const symbol = resolve(t.symbol, t.lastPr)
    const change = numOrNull(t.change24h)
    const row = symbol && buildRow(symbol, {
      price: numOrNull(t.lastPr),
      changePct: change === null ? null : change * 100,
      quoteVolume: numOrNull(t.usdtVolume),
      high: numOrNull(t.high24h),
      low: numOrNull(t.low24h),
      fundingPct: toPct(numOrNull(t.fundingRate)),
      openInterestUsd: openInterestUsd(t) ?? null
    })
    if (row) out.push(row)
  }
  return out
}

function subscribeBitget (ticker: string, period: Period, onBar: (bars: ExtendedKLineData[]) => void, onResync?: () => void): () => void {
  // WebSocket 채널명은 선물·현물 모두 선물 표기를 쓴다
  const plan = bitgetPlan(period, false)
  if (!plan) return () => {}
  const instType = isSpot(ticker) ? 'SPOT' : PRODUCT
  return connectKlineSocket(capabilities.ws, {
    subscribe: JSON.stringify({ op: 'subscribe', args: [{ instType, channel: `candle${plan.code}`, instId: nativeSymbol(ticker) }] }),
    onResync,
    onMessage: msg => {
      if (!Array.isArray(msg?.data)) return
      // 첫 snapshot은 과거 봉 묶음이라 마지막 것만 쓴다
      onBar(parseBitgetCandles(msg.action === 'snapshot' ? msg.data.slice(-1) : msg.data))
    }
  })
}

const fetchCandlesOnce = async (symbol: SymbolInfo, period: Period, limit: number, fetchJson: FetchJson): Promise<ExtendedKLineData[]> => {
  const plan = bitgetPlan(period, isSpot(symbol.ticker))
  if (!plan) return []
  return parseBitgetCandles(dataOf(await fetchJson(candleUrl(symbol.ticker, plan.code, 'candles', limit)), 'Bitget 봉'))
}

export const bitgetAdapter: ExchangeAdapter = {
  id: 'BITGET',
  label: 'Bitget',
  labelOf: ticker => isSpot(ticker) ? 'Bitget 현물' : 'Bitget 선물',
  badge: ticker => isSpot(ticker) ? 'Bitget 현물' : 'Bitget',
  searchKeys: ['bitget'],
  marketType: ticker => isSpot(ticker) ? 'spot' : 'futures',
  baseAsset: ticker => stripQuote(nativeSymbol(ticker)),
  describe: ticker => isSpot(ticker)
    ? { shortName: `${nativeSymbol(ticker)} (Bitget 현물)`, label: '현물 (Bitget)' }
    : { shortName: `${ticker} (Bitget)`, label: '무기한 선물 (Bitget)' },
  capabilities,
  capabilitiesOf: ticker => isSpot(ticker) ? spotCapabilities : capabilities,

  fetchHistory: ({ symbol, period, from, to }) => fetchBitgetKlines(normalizeTicker(symbol.ticker), period, from, to),

  subscribeKline: (symbol, period, callback, onResync) => {
    const ticker = normalizeTicker(symbol.ticker)
    const plan = bitgetPlan(period, false)
    const merge = plan && plan.factor > 1 ? createLiveAggregator(symbol, period) : null
    return subscribeBitget(ticker, period, bars => {
      for (const bar of bars) emitBar(callback, merge ? merge(bar) : bar)
    }, onResync)
  },

  fetchCatalog: async deps => {
    const volumes = (url: string): Promise<Map<string, number>> => deps.fetchJson(url)
      .then((json: any) => volumeMap(json?.data, 'symbol', r => num(r.usdtVolume)))
      .catch(() => new Map())
    const [contracts, spot, perpVolumes, spotVolumes] = await Promise.all([
      deps.fetchJson(`${REST}/mix/market/contracts?productType=${PRODUCT}`),
      deps.fetchJson(`${REST}/spot/public/symbols`),
      volumes(PERP_TICKERS),
      volumes(SPOT_TICKERS)
    ])
    return [...normalizeBitgetContracts(contracts, perpVolumes), ...normalizeBitgetSpotSymbols(spot, spotVolumes)]
  },

  fetchTickers: async (tickers, fetchJson) => {
    const [perp, spot] = await Promise.all([
      tickers.some(t => !isSpot(t)) ? fetchJson(PERP_TICKERS) : null,
      tickers.some(isSpot) ? fetchJson(SPOT_TICKERS) : null
    ])
    return [...parseBitgetTickers(perp, false), ...parseBitgetTickers(spot, true)]
  },

  fetchQuote: async ticker => {
    const spot = isSpot(ticker)
    const symbol = encodeURIComponent(nativeSymbol(ticker))
    const json = await fetchJsonOrNull(spot
      ? `${SPOT_TICKERS}?symbol=${symbol}`
      : `${REST}/mix/market/ticker?symbol=${symbol}&productType=${PRODUCT}`)
    const row = json?.data?.[0]
    if (!row) return {}
    return {
      lastPrice: finite(row.lastPr),
      change24hPct: pctOf(row.change24h),
      quoteVolume24h: finite(row.usdtVolume),
      fundingRatePct: spot ? undefined : pctOf(row.fundingRate)
    }
  },

  screener: {
    code: 'bitget',
    fetch: async context => normalizeBitgetScreener(await context.fetchJson(PERP_TICKERS), context.catalog),
    fetchMiniBars: fetchCandlesOnce
  }
}
