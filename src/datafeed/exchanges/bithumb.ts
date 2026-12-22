import { buildRow, listOf, numOrNull } from '../../screener/rows'
import { ScreenerRow } from '../../screener/types'
import { ExtendedKLineData, Period, SymbolInfo } from '../../types'
import { periodToMs } from '../barMath'
import type { HubTick } from '../live/tickerHub'
import type { MarketCapability } from '../marketCapabilities'
import { exchangeOf, normalizeTicker } from '../marketKey'
import { createReconnectingSocket } from '../net/reconnectingSocket'
import {
  aggregatePeriod, createLiveRoller, fetchJsonOrNull, finite, makeSymbol, NativeInterval, num, pctOf,
  planInterval, requestJson, rowsOf, sortAndDedupeBars, stepOfPrecision
} from './shared'
import type { ExchangeAdapter, FetchJson } from './types'

const REST = 'https://api.bithumb.com/v1'
/** 일·주·월봉과 4시간봉이 한국 시간 기준으로 열린다 */
const KST_MS = 9 * 60 * 60 * 1000
const PAGE_SIZE = 200
const MAX_BASE_BARS = 600
/** 한 번에 모든 종목을 물으면 URL이 길어져 414가 난다 */
const TICKER_CHUNK = 100

const native = (timespan: NativeInterval['timespan'], multiplier: number, code: string): NativeInterval =>
  ({ timespan, multiplier, code })
const INTERVALS: NativeInterval[] = [
  ...[1, 3, 5, 10, 15, 30].map(m => native('minute', m, `minutes/${m}`)),
  native('hour', 1, 'minutes/60'),
  native('hour', 4, 'minutes/240'),
  native('day', 1, 'days'),
  native('week', 1, 'weeks'),
  native('month', 1, 'months')
]

export const bithumbPlan = (period: Period) => planInterval(period, INTERVALS)

const capabilities: MarketCapability = {
  streamMinutes: null,
  openInterest: false,
  funding: false,
  ws: {
    kind: 'kline',
    url: 'wss://ws-api.bithumb.com/websocket/v1',
    heartbeat: { intervalMs: 60_000, message: 'PING' },
    staleTimeoutMs: 150_000
  },
  rest: { maxLimit: PAGE_SIZE, queued: false }
}

/** `to`는 시간대 표기 없이 한국 시간으로 적어야 한다 (Z·+09:00은 400) */
export const toBithumbTime = (timestamp: number): string => new Date(timestamp + KST_MS).toISOString().slice(0, 19)

export function parseBithumbCandles (rows: unknown[]): ExtendedKLineData[] {
  return sortAndDedupeBars(rows.map((r: any) => ({
    timestamp: Date.parse(`${r.candle_date_time_utc}Z`),
    open: Number(r.opening_price),
    high: Number(r.high_price),
    low: Number(r.low_price),
    close: Number(r.trade_price),
    volume: Number(r.candle_acc_trade_volume),
    turnover: Number(r.candle_acc_trade_price)
  })))
}

async function fetchBithumbKlines (ticker: string, period: Period, from: number, to: number): Promise<ExtendedKLineData[]> {
  const plan = bithumbPlan(period)
  if (!plan) return []
  const wanted = (Math.ceil((to - Math.max(0, from)) / periodToMs(period)) + 1) * plan.factor
  const want = Math.min(MAX_BASE_BARS, Math.max(1, wanted))
  // to는 해당 시각 미포함이라 1초를 더해 to에 열린 봉까지 받는다
  let before = Math.floor(to / 1000) * 1000 + 1000
  let bars: ExtendedKLineData[] = []
  while (bars.length < want) {
    const count = Math.min(PAGE_SIZE, want - bars.length)
    const params = new URLSearchParams({ market: ticker, count: String(count), to: toBithumbTime(before) })
    let page: ExtendedKLineData[]
    try {
      page = parseBithumbCandles(rowsOf(await requestJson(`${REST}/candles/${plan.code}?${params.toString()}`), '빗썸 봉'))
    } catch (err) {
      if (bars.length === 0) throw err
      break
    }
    if (page.length === 0) break
    bars = [...page, ...bars]
    before = page[0].timestamp
    if (page.length < count || before <= from) break
  }
  return plan.factor > 1 ? aggregatePeriod(bars, period, KST_MS) : bars
}

/** 원화 호가는 가격대에 따라 달라 현재가 자릿수와 가격 크기 중 더 촘촘한 쪽을 쓴다 */
function krwPrecision (price: number | undefined): number {
  if (price === undefined || !(price > 0)) return 4
  const byMagnitude = price >= 100 ? 0 : price >= 1 ? 2 : price >= 0.01 ? 4 : 8
  const text = String(price)
  const observed = text.includes('.') && !text.includes('e') ? text.split('.')[1].length : 0
  return Math.max(byMagnitude, observed)
}

export function normalizeBithumbMarkets (rows: unknown, tickers: unknown[] = []): SymbolInfo[] {
  const quotes = new Map<string, any>(tickers.map((t: any) => [t.market, t]))
  const volume = (market: string): number => num(quotes.get(market)?.acc_trade_price_24h)
  return rowsOf(rows, 'BITHUMB')
    .filter(m => String(m.market).startsWith('KRW-'))
    // 원화 거래대금은 USD와 단위가 달라 값으로 담지 않고 목록 순서에만 반영한다
    .sort((a, b) => volume(b.market) - volume(a.market))
    .map(m => {
      const precision = krwPrecision(finite(quotes.get(m.market)?.trade_price))
      return makeSymbol({
        exchange: 'BITHUMB',
        ticker: m.market,
        pricePrecision: precision,
        volumePrecision: 4,
        mintick: stepOfPrecision(precision),
        quote: 'KRW',
        koName: m.korean_name
      })
    })
}

async function fetchTickerRows (markets: string[], fetchJson: FetchJson): Promise<any[]> {
  const chunks: string[][] = []
  for (let i = 0; i < markets.length; i += TICKER_CHUNK) chunks.push(markets.slice(i, i + TICKER_CHUNK))
  const rows = await Promise.all(chunks.map(async chunk =>
    rowsOf(await fetchJson(`${REST}/ticker?markets=${chunk.map(encodeURIComponent).join(',')}`), '빗썸 시세')))
  return rows.flat()
}

export function parseBithumbTickers (rows: unknown, now = Date.now()): Array<[string, HubTick]> {
  if (!Array.isArray(rows)) return []
  const out: Array<[string, HubTick]> = []
  for (const r of rows) {
    const price = finite(r.trade_price)
    if (price === undefined) continue
    out.push([r.market, {
      price,
      pct24h: num(r.signed_change_rate) * 100,
      quoteVolume24h: finite(r.acc_trade_price_24h),
      updatedAt: now
    }])
  }
  return out
}

export function normalizeBithumbScreener (rows: unknown, catalog: SymbolInfo[], usdKrw: number): ScreenerRow[] {
  const known = new Map(catalog.filter(s => exchangeOf(s) === 'BITHUMB').map(s => [s.ticker, s]))
  const out: ScreenerRow[] = []
  for (const t of listOf(rows, '빗썸')) {
    const symbol = known.get(t.market)
    const change = numOrNull(t.signed_change_rate)
    const krwVolume = numOrNull(t.acc_trade_price_24h)
    const row = symbol && buildRow(symbol, {
      price: numOrNull(t.trade_price),
      changePct: change === null ? null : change * 100,
      quoteVolume: krwVolume === null ? null : krwVolume / usdKrw,
      high: numOrNull(t.high_price),
      low: numOrNull(t.low_price),
      fundingPct: null,
      openInterestUsd: null
    })
    if (row) out.push(row)
  }
  return out
}

/** 바이너리·문자열 프레임 모두 받는다. 읽을 수 없으면 null */
export function decodeBithumbFrame (data: unknown, decoder = new TextDecoder()): any {
  try {
    if (typeof data === 'string') return JSON.parse(data)
    return JSON.parse(decoder.decode(data as ArrayBuffer))
  } catch {
    return null
  }
}

export const bithumbAdapter: ExchangeAdapter = {
  id: 'BITHUMB',
  label: '빗썸',
  searchKeys: ['bithumb'],
  marketType: () => 'krw',
  baseAsset: ticker => ticker.toUpperCase().replace(/^KRW-/, ''),
  describe: ticker => ({ shortName: `${ticker} (빗썸)`, label: '원화 (빗썸)' }),
  capabilities,

  fetchHistory: ({ symbol, period, from, to }) => fetchBithumbKlines(normalizeTicker(symbol.ticker), period, from, to),

  // 캔들 채널이 없어 ticker로 마지막 봉을 갱신한다
  subscribeKline: (symbol, period, callback, onResync) => {
    const code = normalizeTicker(symbol.ticker)
    const roll = createLiveRoller(symbol, period)
    const decoder = new TextDecoder()
    let accumulated: number | undefined
    const socket = createReconnectingSocket({
      url: capabilities.ws.url!,
      binaryType: 'arraybuffer',
      heartbeat: capabilities.ws.heartbeat,
      staleTimeoutMs: capabilities.ws.staleTimeoutMs,
      onOpen: send => {
        accumulated = undefined
        send(JSON.stringify([{ ticket: 'open-crypto-chart' }, { type: 'ticker', codes: [code] }, { format: 'DEFAULT' }]))
      },
      onReconnected: onResync,
      onMessage: data => {
        const msg = decodeBithumbFrame(data, decoder)
        if (msg?.type !== 'ticker' || msg.code !== code) return
        // ticker는 체결을 건너뛸 수 있어 당일 누적량의 증가분을 쓴다. 누적량은 KST 0시에 0으로 돌아간다
        const total = num(msg.acc_trade_volume)
        const volume = accumulated === undefined ? 0 : total >= accumulated ? total - accumulated : total
        accumulated = total
        const bar = roll({ price: Number(msg.trade_price), ts: Number(msg.trade_timestamp), volume })
        if (bar) callback(bar)
      }
    })
    return () => socket.close()
  },

  fetchCatalog: async deps => {
    const markets: any = await deps.fetchJson(`${REST}/market/all`)
    const codes = rowsOf(markets, 'BITHUMB').map(m => String(m.market)).filter(m => m.startsWith('KRW-'))
    const tickers = await fetchTickerRows(codes, deps.fetchJson).catch(() => [])
    return normalizeBithumbMarkets(markets, tickers)
  },

  fetchTickers: async (tickers, fetchJson) => parseBithumbTickers(await fetchTickerRows(tickers, fetchJson)),

  fetchQuote: async ticker => {
    const rows = await fetchJsonOrNull(`${REST}/ticker?markets=${encodeURIComponent(ticker)}`)
    const row = Array.isArray(rows) ? rows[0] : null
    if (!row) return {}
    return {
      lastPrice: finite(row.trade_price),
      change24hPct: pctOf(row.signed_change_rate),
      quoteVolume24h: finite(row.acc_trade_price_24h)
    }
  },

  screener: {
    code: 'bithumb',
    fetch: async context => {
      let symbols = context.catalog.filter(s => exchangeOf(s) === 'BITHUMB')
      if (symbols.length === 0) symbols = normalizeBithumbMarkets(await context.fetchJson(`${REST}/market/all`))
      const usdKrw = await context.fetchUsdKrw()
      if (!usdKrw) throw new Error('환율을 받지 못했습니다')
      const rows = await fetchTickerRows(symbols.map(s => s.ticker), context.fetchJson)
      return normalizeBithumbScreener(rows, symbols, usdKrw)
    },
    fetchMiniBars: async (symbol, period, limit, fetchJson) => {
      const plan = bithumbPlan(period)
      if (!plan) return []
      const url = `${REST}/candles/${plan.code}?market=${encodeURIComponent(normalizeTicker(symbol.ticker))}&count=${Math.min(PAGE_SIZE, limit)}`
      return parseBithumbCandles(rowsOf(await fetchJson(url), '빗썸 봉'))
    },
    note: '빗썸은 원화 가격입니다. 거래대금은 환율로 환산했고 등락률·고저는 KST 0시 기준입니다'
  }
}
