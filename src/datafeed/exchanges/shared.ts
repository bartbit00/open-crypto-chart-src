import { DatafeedSubscribeCallback, ExtendedKLineData, Period, SymbolInfo } from '../../types'
import { aggregateBars, LiveTick, periodToMs, rollLiveBar } from '../barMath'
import { exchangeOf, toMarketKey } from '../marketKey'
import type { MarketCapability } from '../marketCapabilities'
import { createReconnectingSocket } from '../net/reconnectingSocket'
import { getExchangeAdapter } from './registry'

const REQUEST_TIMEOUT_MS = 15_000
const DAY_MS = 24 * 60 * 60 * 1000

const inflight = new Map<string, Promise<unknown>>()

export function shareInflight<T> (key: string, task: () => Promise<T>): Promise<T> {
  const existing = inflight.get(key)
  if (existing) return existing as Promise<T>
  const promise = task().finally(() => inflight.delete(key))
  inflight.set(key, promise)
  return promise
}

export const finite = (value: unknown): number | undefined => {
  const n = typeof value === 'string' ? parseFloat(value) : Number(value ?? NaN)
  return Number.isFinite(n) ? n : undefined
}

export const num = (value: unknown): number => finite(String(value)) ?? 0

export const pctOf = (ratio: unknown): number | undefined => {
  const n = finite(ratio)
  return n === undefined ? undefined : n * 100
}

/** 실패하면 null. 빠져도 되는 조회에 쓴다 */
export async function fetchJsonOrNull (url: string): Promise<any> {
  try {
    const res = await fetch(url)
    return res.ok ? await res.json() : null
  } catch {
    return null
  }
}

/** 실패하면 던진다 */
export async function requestJson (url: string, init?: RequestInit): Promise<any> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  try {
    const res = await fetch(url, { ...init, signal: controller.signal })
    if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status })
    return await res.json()
  } finally {
    clearTimeout(timer)
  }
}

export function sortAndDedupeBars (bars: ExtendedKLineData[]): ExtendedKLineData[] {
  const map = new Map<number, ExtendedKLineData>()
  for (const b of bars) {
    if (!Number.isFinite(b.timestamp) || !Number.isFinite(b.close)) continue
    map.set(b.timestamp, b)
  }
  return Array.from(map.values()).sort((a, b) => a.timestamp - b.timestamp)
}

export function toBinanceInterval (period: Period): string {
  const m = period.multiplier
  switch (period.timespan) {
    case 'minute': return `${m}m`
    case 'hour': return `${m}h`
    case 'day': return `${m}d`
    case 'week': return `${m}w`
    case 'month': return `${m}M`
    default: return '15m'
  }
}

export function toBybitInterval (period: Period): string {
  const m = period.multiplier
  switch (period.timespan) {
    case 'minute': return String(m)
    case 'hour': return String(m * 60)
    case 'day': return 'D'
    case 'week': return 'W'
    case 'month': return 'M'
    default: return '15'
  }
}

export function toOkxBar (period: Period): string {
  const m = period.multiplier
  switch (period.timespan) {
    case 'minute': return `${m}m`
    case 'hour': return `${m}H`
    case 'day': return `${m}D`
    case 'week': return `${m}W`
    case 'month': return `${m}M`
    default: return '15m'
  }
}

/** 거래소가 직접 주는 주기 */
export interface NativeInterval {
  timespan: 'minute' | 'hour' | 'day' | 'week' | 'month'
  multiplier: number
  code: string
}

export interface IntervalPlan {
  code: string
  base: Period
  /** 원하는 주기 1봉에 들어가는 원본 봉 수. 1이면 합산하지 않는다 */
  factor: number
}

const isCalendar = (timespan: string): boolean => timespan === 'week' || timespan === 'month'

const planOf = (native: NativeInterval, factor: number): IntervalPlan => ({
  code: native.code,
  base: { multiplier: native.multiplier, timespan: native.timespan, text: native.code },
  factor
})

/** 직접 주는 주기가 없으면 나누어 떨어지는 가장 큰 주기를 골라 합산한다. 만들 수 없으면 null */
export function planInterval (period: Period, natives: NativeInterval[]): IntervalPlan | null {
  const target = periodToMs(period)
  if (isCalendar(period.timespan)) {
    const unit = natives.find(n => n.timespan === period.timespan && n.multiplier === 1)
    if (!unit) return null
    if (period.multiplier === 1) return planOf(unit, 1)
    // 여러 달은 길이가 달라 합산하지 않는다
    return period.timespan === 'week' ? planOf(unit, period.multiplier) : null
  }
  let best: NativeInterval | undefined
  for (const native of natives) {
    if (isCalendar(native.timespan)) continue
    const ms = periodToMs({ ...native, text: '' })
    if (target % ms === 0 && (!best || ms > periodToMs({ ...best, text: '' }))) best = native
  }
  return best ? planOf(best, target / periodToMs({ ...best, text: '' })) : null
}

/** 합산 묶음의 기준 이동량. 주봉은 월요일 시작, tzMs는 거래소 일봉 시작 시간대 */
const bucketShift = (period: Period, tzMs: number): number =>
  period.timespan === 'week' ? tzMs - 4 * DAY_MS : tzMs

export function bucketStart (timestamp: number, period: Period, tzMs = 0): number {
  const step = periodToMs(period)
  const shift = bucketShift(period, tzMs)
  return Math.floor((timestamp + shift) / step) * step - shift
}

/** 원본 봉을 period 봉으로 합산한다. 앞이 잘려 값이 불완전한 첫 묶음은 버린다 */
export function aggregatePeriod (raw: ExtendedKLineData[], period: Period, tzMs = 0): ExtendedKLineData[] {
  if (raw.length === 0) return []
  const shift = bucketShift(period, tzMs)
  const sorted = sortAndDedupeBars(raw)
  const bars = aggregateBars(sorted.map(b => ({ ...b, timestamp: b.timestamp + shift })), periodToMs(period))
    .map(b => ({ ...b, timestamp: b.timestamp - shift }))
  return sorted[0].timestamp !== bars[0].timestamp ? bars.slice(1) : bars
}

const periodKey = (period: Period): string => `${period.multiplier}${period.timespan}`

const lastHistoryBars = new Map<string, ExtendedKLineData>()

export function rememberLastBar (symbol: SymbolInfo, period: Period, bars: ExtendedKLineData[]): void {
  const last = bars[bars.length - 1]
  if (!last) return
  const key = `${toMarketKey(symbol)}:${periodKey(period)}`
  const prev = lastHistoryBars.get(key)
  if (!prev || last.timestamp >= prev.timestamp) lastHistoryBars.set(key, { ...last })
}

/** 과거 조회의 마지막 봉을 씨앗으로 실시간 체결가를 이어 붙인다 */
export function createLiveRoller (symbol: SymbolInfo, period: Period): (tick: LiveTick) => ExtendedKLineData | null {
  const key = `${toMarketKey(symbol)}:${periodKey(period)}`
  let seen: ExtendedKLineData | undefined
  let current: ExtendedKLineData | undefined
  return tick => {
    const seed = lastHistoryBars.get(key)
    if (seed && seed !== seen) {
      seen = seed
      if (!current || seed.timestamp >= current.timestamp) current = { ...seed }
    }
    if (!current || tick.ts < current.timestamp) return null
    let stepMs = periodToMs(period)
    if (period.timespan === 'month') {
      const start = new Date(current.timestamp)
      const next = Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + period.multiplier, 1)
      stepMs = tick.ts >= next ? next - current.timestamp : Infinity
    }
    current = rollLiveBar(current, tick, stepMs)
    return { ...current }
  }
}

/** 더 작은 주기의 실시간 봉을 period 봉으로 합친다. 과거 조회 전에는 null */
export function createLiveAggregator (symbol: SymbolInfo, period: Period, tzMs = 0): (bar: ExtendedKLineData) => ExtendedKLineData | null {
  const key = `${toMarketKey(symbol)}:${periodKey(period)}`
  const volumes = new Map<number, number>()
  let seen: ExtendedKLineData | undefined
  let current: ExtendedKLineData | undefined
  return bar => {
    const seed = lastHistoryBars.get(key)
    if (seed && seed !== seen) {
      seen = seed
      if (!current || seed.timestamp >= current.timestamp) {
        current = { ...seed }
        volumes.clear()
      }
    }
    if (!current) return null
    const bucket = bucketStart(bar.timestamp, period, tzMs)
    if (bucket < current.timestamp) return null
    const volume = bar.volume ?? 0
    if (bucket > current.timestamp) {
      current = { ...bar, timestamp: bucket }
      volumes.clear()
    } else {
      // 씨앗 봉 직후 처음 받는 원본 봉의 거래량은 씨앗에 이미 들어 있다
      const added = volumes.has(bar.timestamp) ? volume - volumes.get(bar.timestamp)! : (volumes.size === 0 ? 0 : volume)
      current = {
        ...current,
        high: Math.max(current.high, bar.high),
        low: Math.min(current.low, bar.low),
        close: bar.close,
        volume: (current.volume ?? 0) + Math.max(0, added)
      }
    }
    volumes.set(bar.timestamp, volume)
    return { ...current }
  }
}

export interface KlineSocketOptions {
  url?: string
  subscribe?: string
  onMessage: (message: any) => void
  onResync?: () => void
}

export function connectKlineSocket (ws: MarketCapability['ws'], options: KlineSocketOptions): () => void {
  const url = options.url ?? ws.url
  if (!url) return () => {}
  const socket = createReconnectingSocket({
    url,
    heartbeat: ws.heartbeat,
    staleTimeoutMs: ws.staleTimeoutMs,
    onOpen: send => {
      if (options.subscribe) send(options.subscribe)
    },
    onReconnected: options.onResync,
    onMessage: data => {
      try {
        options.onMessage(JSON.parse(String(data)))
      } catch {
        // pong 같은 JSON이 아닌 응답과 깨진 메시지는 버린다
      }
    }
  })
  return () => socket.close()
}

/** 내장 kline 거래소 공통: 메시지에서 봉을 뽑아 그대로 넘긴다 */
export function emitBar (callback: DatafeedSubscribeCallback, bar: ExtendedKLineData | null): void {
  if (bar && Number.isFinite(bar.timestamp) && Number.isFinite(bar.close)) callback(bar)
}

export function precisionFromStep (stepStr?: string): { precision: number, step: number } {
  if (!stepStr) return { precision: 2, step: 0.01 }
  const clean = stepStr.includes('.') ? stepStr.replace(/0+$/, '') : stepStr
  const dot = clean.indexOf('.')
  const precision = dot === -1 ? 0 : clean.length - dot - 1
  const step = parseFloat(stepStr) || Math.pow(10, -precision)
  return { precision, step }
}

export const stepOfPrecision = (precision: number): number => Number(Math.pow(10, -precision).toFixed(precision))

export function rowsOf (value: unknown, label: string): any[] {
  if (!Array.isArray(value)) throw new Error(`${label}: 목록 형식 오류`)
  return value
}

export const volumeMap = (rows: unknown, key: string, volume: (row: any) => number): Map<string, number> =>
  new Map(Array.isArray(rows) ? rows.map((row: any) => [row[key], volume(row)]) : [])

export const stripQuote = (ticker: string): string => ticker.replace(/(?!^)(USDT|USDC|USD1|PERP)$/, '')

/** 거래소 표기를 걷어낸 기초 자산 (BTCUSDT, BTC-USDT-SWAP, KRW-BTC → BTC) */
export function baseAssetOf (symbol: Pick<SymbolInfo, 'exchange' | 'ticker'>): string {
  const exchange = exchangeOf(symbol)
  const adapter = exchange === 'SYNTHETIC' ? undefined : getExchangeAdapter(exchange)
  if (adapter?.baseAsset) return adapter.baseAsset(symbol.ticker).toUpperCase()
  const ticker = symbol.ticker.toUpperCase()
  return exchange === 'SYNTHETIC' ? ticker : stripQuote(ticker)
}

export interface SymbolFields {
  exchange: string
  ticker: string
  pricePrecision: number
  volumePrecision: number
  mintick: number
  quote: string
  tradfi?: boolean
  koName?: string
  quoteVolume24h?: number
}

export function makeSymbol (f: SymbolFields): SymbolInfo {
  const adapter = getExchangeAdapter(f.exchange)
  const base = baseAssetOf(f)
  const marketType = adapter?.marketType?.(f.ticker) ?? 'futures'
  const perp = marketType === 'futures'
  const text = adapter?.describe?.(f.ticker) ??
    { shortName: `${f.ticker} (${adapter?.label ?? f.exchange})`, label: `(${adapter?.label ?? f.exchange})` }
  const symbol: SymbolInfo = {
    ticker: f.ticker,
    shortName: text.shortName,
    name: `${f.koName ?? `${base}/${f.quote}`} ${text.label}`,
    exchange: f.exchange,
    market: 'crypto',
    pricePrecision: f.pricePrecision,
    volumePrecision: f.volumePrecision,
    mintick: f.mintick,
    priceCurrency: f.quote,
    type: perp ? 'futures' : 'spot',
    assetClass: f.tradfi ? 'tradfi' : 'crypto'
  }
  if (f.tradfi && perp) symbol.isPerpTradfi = true
  if (f.koName) symbol.koName = f.koName
  if (f.quoteVolume24h) symbol.quoteVolume24h = f.quoteVolume24h
  return symbol
}
