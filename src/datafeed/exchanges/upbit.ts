import { ExtendedKLineData, Period, SymbolInfo } from '../../types'
import { aggregateBars, mergeBars, periodToMs } from '../barMath'
import { upbitLive } from '../live/upbitLive'
import { MARKET_CAPABILITIES, UPBIT_CANDLE_UNITS, upbitCandleUnit } from '../marketCapabilities'
import { normalizeTicker } from '../marketKey'
import { RateLimitError, upbitQueue } from '../net/rateLimitedQueue'
import { createLiveRoller, makeSymbol, rowsOf } from './shared'
import type { ExchangeAdapter } from './types'

export const UPBIT_REST = 'https://api.upbit.com/v1'

export async function fetchUpbitJson (url: string): Promise<any> {
  let res: Response
  try {
    res = await fetch(url)
  } catch {
    // 업비트 429 응답은 CORS 헤더가 없어 브라우저에서 네트워크 오류로 보일 수 있다. 단순 단절과 구분되지 않아 저장하지 않는다
    throw new RateLimitError('Upbit fetch failed', { persist: false })
  }
  if (res.status === 429) {
    throw new RateLimitError('HTTP 429', { retryAfterMs: (Number(res.headers?.get('retry-after')) || 0) * 1000 })
  }
  return res.ok ? res.json() : null
}

export function normalizeUpbitMarkets (rows: unknown): SymbolInfo[] {
  return rowsOf(rows, 'UPBIT_KRW')
    .filter(m => String(m.market).startsWith('KRW-'))
    .map(m => makeSymbol({
      exchange: 'UPBIT_KRW',
      ticker: m.market,
      // market/all에는 호가 단위가 없다. enrichSymbols가 같은 기초 자산의 선물 정밀도로 보정한다
      pricePrecision: 4,
      volumePrecision: 4,
      mintick: 0.0001,
      quote: 'KRW',
      koName: m.korean_name
    }))
}

export async function fetchUpbitKlines (ticker: string, period: Period, endTime: number, count = 200, priority = 1): Promise<ExtendedKLineData[]> {
  let path: string
  // 업비트가 직접 주지 않는 주기(2H 등)는 더 작은 봉을 받아 factor개씩 합산
  let factor = 1
  if (period.timespan === 'week') {
    path = 'candles/weeks'
  } else if (period.timespan === 'month') {
    path = 'candles/months'
  } else if (period.timespan === 'minute' || period.timespan === 'hour') {
    const minutes = period.timespan === 'hour' ? period.multiplier * 60 : period.multiplier
    const unit = [...UPBIT_CANDLE_UNITS].reverse().find(u => minutes % u === 0) ?? 1
    path = `candles/minutes/${unit}`
    factor = minutes / unit
  } else {
    path = 'candles/days'
    factor = period.multiplier
  }
  const requested = Math.min(MARKET_CAPABILITIES.UPBIT_KRW.rest.maxLimit, Math.max(1, count * factor))
  // 업비트 to는 해당 시각 미포함이라 1초를 더해 endTime에 열린 봉까지 받는다
  const isoTo = new Date(Math.floor(endTime / 1000) * 1000 + 1000).toISOString().replace(/\.\d+Z$/, 'Z')
  const params = new URLSearchParams({
    market: ticker.toUpperCase(),
    to: isoTo,
    count: String(requested)
  })
  const url = `${UPBIT_REST}/${path}?${params.toString()}`
  const rows = await upbitQueue.schedule(url, () => fetchUpbitJson(url), priority)
  if (!Array.isArray(rows)) return []
  const raw = mergeBars([], rows.map((r: any) => ({
    timestamp: new Date(`${r.candle_date_time_utc}Z`).getTime(),
    open: Number(r.opening_price),
    high: Number(r.high_price),
    low: Number(r.low_price),
    close: Number(r.trade_price),
    volume: Number(r.candle_acc_trade_volume),
    turnover: Number(r.candle_acc_trade_price)
  })))
  if (factor === 1 || raw.length === 0) return raw
  const stepMs = periodToMs(period)
  const bars = aggregateBars(raw, stepMs)
  // 조회 한도에 잘린 맨 앞 묶음은 값이 불완전하므로 버린다
  const truncated = rows.length >= requested && raw[0].timestamp !== bars[0].timestamp
  return truncated ? bars.slice(1) : bars
}

export const upbitAdapter: ExchangeAdapter = {
  id: 'UPBIT_KRW',
  label: '업비트',
  badge: () => 'Upbit',
  searchKeys: ['upbit'],
  marketType: () => 'krw',
  baseAsset: ticker => ticker.toUpperCase().replace(/^KRW-/, ''),
  describe: ticker => ({ shortName: `${ticker} (Upbit)`, label: '원화 (업비트)' }),
  capabilities: MARKET_CAPABILITIES.UPBIT_KRW,

  fetchHistory: ({ symbol, period, to, priority }) => fetchUpbitKlines(normalizeTicker(symbol.ticker), period, to, 200, priority),

  subscribeKline: (symbol, period, callback, onResync) => {
    const code = normalizeTicker(symbol.ticker)
    const unit = upbitCandleUnit(period)
    const roll = createLiveRoller(symbol, period)
    const offs = [
      unit !== null
        ? upbitLive.subscribeCandle(code, unit, callback)
        : upbitLive.subscribeTicker(code, ticker => {
          // 스냅샷의 마지막 체결량은 과거 조회에 이미 포함돼 있다
          const bar = roll({ price: ticker.price, ts: ticker.tradeTs, volume: ticker.isSnapshot ? 0 : ticker.tradeVolume })
          if (bar) callback(bar)
        })
    ]
    if (onResync) offs.push(upbitLive.onReconnected(onResync))
    return () => offs.forEach(off => off())
  },

  fetchCatalog: async deps => normalizeUpbitMarkets(await deps.fetchUpbit(`${UPBIT_REST}/market/all`))
}
