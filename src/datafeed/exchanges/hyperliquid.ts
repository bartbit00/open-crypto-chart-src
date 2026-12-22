import { buildRow, numOrNull, symbolResolver, toPct } from '../../screener/rows'
import { ScreenerRow } from '../../screener/types'
import { ExtendedKLineData, Period, SymbolInfo } from '../../types'
import { periodToMs } from '../barMath'
import type { HubTick } from '../live/tickerHub'
import type { MarketCapability } from '../marketCapabilities'
import { normalizeTicker } from '../marketKey'
import {
  aggregatePeriod, bucketStart, connectKlineSocket, createLiveAggregator, emitBar, finite, makeSymbol,
  NativeInterval, num, pctOf, planInterval, requestJson, rowsOf, shareInflight, sortAndDedupeBars, stepOfPrecision
} from './shared'
import type { ExchangeAdapter, FetchJson } from './types'

const INFO_URL = 'https://api.hyperliquid.xyz/info'
const HOUR_MS = 60 * 60 * 1000

const native = (timespan: NativeInterval['timespan'], multiplier: number, code: string): NativeInterval =>
  ({ timespan, multiplier, code })
const INTERVALS: NativeInterval[] = [
  ...[1, 3, 5, 15, 30].map(m => native('minute', m, `${m}m`)),
  ...[1, 2, 4, 8, 12].map(h => native('hour', h, `${h}h`)),
  native('day', 1, '1d'),
  native('day', 3, '3d'),
  native('week', 1, '1w'),
  native('month', 1, '1M')
]

export const hyperliquidPlan = (period: Period) => planInterval(period, INTERVALS)

const capabilities: MarketCapability = {
  streamMinutes: null,
  openInterest: false,
  funding: true,
  ws: {
    kind: 'kline',
    url: 'wss://api.hyperliquid.xyz/ws',
    heartbeat: { intervalMs: 30_000, message: '{"method":"ping"}' },
    staleTimeoutMs: 90_000
  },
  rest: { maxLimit: 5000, queued: false }
}

const post = (fetchJson: FetchJson, body: unknown): Promise<any> => fetchJson(INFO_URL, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body)
})

export interface HyperliquidMarket {
  coin: string
  szDecimals: number
  ctx: any
}

/** 대문자 티커 → 원래 코인명 (KPEPE → kPEPE) */
const coinNames = new Map<string, string>()

export function parseHyperliquidContexts (json: unknown): HyperliquidMarket[] {
  const [meta, contexts] = Array.isArray(json) ? json : []
  const universe = rowsOf(meta?.universe, 'HYPERLIQUID')
  const ctxs = rowsOf(contexts, 'HYPERLIQUID')
  const out: HyperliquidMarket[] = []
  universe.forEach((asset, i) => {
    coinNames.set(String(asset.name).toUpperCase(), asset.name)
    if (!asset.isDelisted && ctxs[i]) out.push({ coin: asset.name, szDecimals: Number(asset.szDecimals), ctx: ctxs[i] })
  })
  return out
}

async function loadMarkets (fetchJson: FetchJson): Promise<HyperliquidMarket[]> {
  return parseHyperliquidContexts(await post(fetchJson, { type: 'metaAndAssetCtxs' }))
}

const knownCoin = (ticker: string): string | undefined =>
  /[a-z]/.test(ticker) ? ticker : coinNames.get(ticker)

/** API는 대소문자를 가리는데 저장된 MarketKey는 대문자라 원래 이름을 찾는다 */
async function resolveCoin (ticker: string): Promise<string> {
  const known = knownCoin(ticker)
  if (known) return known
  await shareInflight('hyperliquid:meta', () => loadMarkets(requestJson)).catch(() => [])
  return coinNames.get(ticker) ?? ticker
}

export function parseHyperliquidCandle (c: any): ExtendedKLineData {
  return {
    timestamp: Number(c?.t),
    open: parseFloat(c?.o),
    high: parseFloat(c?.h),
    low: parseFloat(c?.l),
    close: parseFloat(c?.c),
    volume: parseFloat(c?.v)
  }
}

async function fetchCandles (coin: string, interval: string, startTime: number, endTime: number, fetchJson: FetchJson): Promise<ExtendedKLineData[]> {
  const rows = await post(fetchJson, {
    type: 'candleSnapshot',
    req: { coin, interval, startTime: Math.max(0, Math.floor(startTime)), endTime: Math.floor(endTime) }
  })
  return sortAndDedupeBars(rowsOf(rows, 'Hyperliquid 봉').map(parseHyperliquidCandle))
}

/** 가격은 유효숫자 5자리, 소수점은 (6 - szDecimals)자리까지 */
function pricePrecisionOf (price: number, szDecimals: number): number {
  if (!(price > 0)) return Math.max(0, 6 - szDecimals)
  return Math.max(0, Math.min(6 - szDecimals, 4 - Math.floor(Math.log10(price))))
}

export function normalizeHyperliquidMeta (json: unknown): SymbolInfo[] {
  return parseHyperliquidContexts(json).map(({ coin, szDecimals, ctx }) => {
    const precision = pricePrecisionOf(num(ctx.markPx), szDecimals)
    return makeSymbol({
      exchange: 'HYPERLIQUID',
      ticker: coin,
      pricePrecision: precision,
      volumePrecision: szDecimals,
      mintick: stepOfPrecision(precision),
      quote: 'USDC',
      quoteVolume24h: num(ctx.dayNtlVlm)
    })
  })
}

const changePct = (ctx: any): number | null => {
  const price = numOrNull(ctx.markPx)
  const prev = numOrNull(ctx.prevDayPx)
  return price === null || prev === null || prev <= 0 ? null : (price - prev) / prev * 100
}

const openInterestUsd = (ctx: any): number | null => {
  const amount = numOrNull(ctx.openInterest)
  const price = numOrNull(ctx.markPx)
  return amount === null || price === null ? null : amount * price
}

export function parseHyperliquidTickers (markets: HyperliquidMarket[], now = Date.now()): Array<[string, HubTick]> {
  const out: Array<[string, HubTick]> = []
  for (const { coin, ctx } of markets) {
    const price = finite(ctx.markPx)
    if (price === undefined) continue
    out.push([normalizeTicker(coin), {
      price,
      pct24h: changePct(ctx) ?? 0,
      quoteVolume24h: finite(ctx.dayNtlVlm),
      fundingRatePct: pctOf(ctx.funding),
      openInterest: openInterestUsd(ctx) ?? undefined,
      updatedAt: now
    }])
  }
  return out
}

export function normalizeHyperliquidScreener (markets: HyperliquidMarket[], catalog: SymbolInfo[]): ScreenerRow[] {
  const resolve = symbolResolver('HYPERLIQUID', catalog, /^k?[A-Z0-9]+$/)
  const out: ScreenerRow[] = []
  for (const { coin, ctx } of markets) {
    const symbol = resolve(coin, ctx.markPx)
    const row = symbol && buildRow(symbol, {
      price: numOrNull(ctx.markPx),
      changePct: changePct(ctx),
      quoteVolume: numOrNull(ctx.dayNtlVlm),
      high: null,
      low: null,
      fundingPct: toPct(numOrNull(ctx.funding)),
      openInterestUsd: openInterestUsd(ctx)
    })
    if (row) out.push(row)
  }
  return out
}

export const hyperliquidAdapter: ExchangeAdapter = {
  id: 'HYPERLIQUID',
  label: 'Hyperliquid',
  searchKeys: ['hyperliquid', 'hl'],
  baseAsset: ticker => ticker.replace(/^k(?=[A-Z])/, ''),
  describe: ticker => ({ shortName: `${ticker} (Hyperliquid)`, label: '무기한 선물 (Hyperliquid)' }),
  capabilities,

  fetchHistory: async ({ symbol, period, from, to }) => {
    const plan = hyperliquidPlan(period)
    if (!plan) return []
    const safeStart = Math.max(from, to - 999 * periodToMs(period))
    const start = plan.factor > 1 ? bucketStart(safeStart, period) : safeStart
    const bars = await fetchCandles(await resolveCoin(symbol.ticker), plan.code, start, to, requestJson)
    return plan.factor > 1 ? aggregatePeriod(bars, period) : bars
  },

  subscribeKline: (symbol, period, callback, onResync) => {
    const plan = hyperliquidPlan(period)
    if (!plan) return () => {}
    const merge = plan.factor > 1 ? createLiveAggregator(symbol, period) : null
    let cancelled = false
    let off = (): void => {}
    const open = (coin: string): void => {
      off = connectKlineSocket(capabilities.ws, {
        subscribe: JSON.stringify({ method: 'subscribe', subscription: { type: 'candle', coin, interval: plan.code } }),
        onResync,
        onMessage: msg => {
          const c = msg?.data
          if (msg?.channel !== 'candle' || c?.s !== coin || c?.i !== plan.code) return
          const bar = parseHyperliquidCandle(c)
          emitBar(callback, merge ? merge(bar) : bar)
        }
      })
    }
    const coin = knownCoin(symbol.ticker)
    if (coin) open(coin)
    else resolveCoin(symbol.ticker).then(found => { if (!cancelled) open(found) })
    return () => {
      cancelled = true
      off()
    }
  },

  fetchCatalog: async deps => normalizeHyperliquidMeta(await post(deps.fetchJson, { type: 'metaAndAssetCtxs' })),

  fetchTickers: async (_tickers, fetchJson) => parseHyperliquidTickers(await loadMarkets(fetchJson)),

  fetchQuote: async ticker => {
    const markets = await shareInflight('hyperliquid:meta', () => loadMarkets(requestJson))
    const market = markets.find(m => normalizeTicker(m.coin) === ticker)
    if (!market) return {}
    return {
      lastPrice: finite(market.ctx.markPx),
      change24hPct: changePct(market.ctx) ?? undefined,
      quoteVolume24h: finite(market.ctx.dayNtlVlm),
      fundingRatePct: pctOf(market.ctx.funding),
      // 펀딩은 매시 정각
      nextFundingTime: Math.ceil((Date.now() + 1) / HOUR_MS) * HOUR_MS
    }
  },

  screener: {
    code: 'hyperliquid',
    fetch: async context => normalizeHyperliquidScreener(await loadMarkets(context.fetchJson), context.catalog),
    fetchMiniBars: async (symbol, period, limit, fetchJson) => {
      const plan = hyperliquidPlan(period)
      if (!plan) return []
      const now = Date.now()
      return fetchCandles(await resolveCoin(symbol.ticker), plan.code, now - limit * periodToMs(period), now, fetchJson)
    },
    fundingNote: 'Hyperliquid 펀딩비는 1시간 단위 값입니다'
  }
}
