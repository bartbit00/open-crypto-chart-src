import { getExchangeAdapter } from '../exchanges'
import type { FetchJson } from '../exchanges/types'
import { MarketExchange, MarketKey, parseMarketKey } from '../marketKey'
import { binanceMiniTicker } from './binanceMiniTicker'
import { upbitLive } from './upbitLive'

export interface HubTick {
  price: number
  pct24h: number
  quoteVolume24h?: number
  fundingRatePct?: number
  openInterest?: number
  updatedAt: number
}

export type HubRows = Partial<Record<MarketKey, HubTick>>

export { parseBybitTickers } from '../exchanges/bybit'
export { parseOkxTickers } from '../exchanges/okx'

export interface TickerHubOptions {
  binance?: Pick<typeof binanceMiniTicker, 'subscribe' | 'getTicker'>
  upbit?: Pick<typeof upbitLive, 'subscribeTicker' | 'getTicker'>
  fetchJson?: FetchJson
  isHidden?: () => boolean
  intervalMs?: number
  /** 주면 합성 종목(김프·갭·비율)도 주기 조회한다 */
  syntheticPrice?: (ticker: string) => Promise<number | undefined>
  /** 여러 합성 종목을 한 번에 조회한다 (지정 시 syntheticPrice보다 우선) */
  syntheticPrices?: (tickers: string[]) => Promise<Array<[string, HubTick]>>
}

export function createTickerHub (options: TickerHubOptions = {}) {
  const binance = options.binance ?? binanceMiniTicker
  const upbit = options.upbit ?? upbitLive
  const fetchJson: FetchJson = options.fetchJson ?? (async (url, init) => {
    const res = await fetch(url, init)
    return res.ok ? res.json() : null
  })
  const isHidden = options.isHidden ?? (() => typeof document !== 'undefined' && document.visibilityState === 'hidden')
  const intervalMs = options.intervalMs ?? 15_000
  const cache: HubRows = {}
  let syntheticBatch = options.syntheticPrices

  const synthetic = async (tickers: string[]): Promise<Array<[string, HubTick]>> => {
    if (syntheticBatch) return syntheticBatch(tickers)
    const rows = await Promise.all(tickers.map(async (ticker): Promise<Array<[string, HubTick]>> => {
      const price = await options.syntheticPrice!(ticker).catch(() => undefined)
      return price === undefined ? [] : [[ticker, { price, pct24h: 0, updatedAt: Date.now() }]]
    }))
    return rows.flat()
  }

  /** 스트림으로 받는 거래소(Binance 선물·업비트)는 null */
  const pollOf = (exchange: MarketExchange): ((tickers: string[]) => Promise<Array<[string, HubTick]>>) | null => {
    if (exchange === 'SYNTHETIC') return (syntheticBatch || options.syntheticPrice) ? synthetic : null
    const adapter = getExchangeAdapter(exchange)
    return adapter?.fetchTickers ? tickers => adapter.fetchTickers!(tickers, fetchJson) : null
  }

  const tickersOf = (keys: MarketKey[], exchange: MarketExchange): string[] =>
    keys.map(parseMarketKey).filter(p => p?.exchange === exchange).map(p => p!.ticker)

  return {
    get: (key: MarketKey): HubTick | undefined => cache[key],

    setSyntheticPrices (resolver: ((tickers: string[]) => Promise<Array<[string, HubTick]>>) | undefined): void {
      syntheticBatch = resolver
    },

    watch (keys: MarketKey[], listener: (rows: HubRows) => void): () => void {
      const wanted = new Set(keys)
      const cleanups: Array<() => void> = []
      let closed = false

      const emit = (entries: Array<[MarketKey, HubTick]>): void => {
        if (closed || entries.length === 0) return
        const rows: HubRows = {}
        for (const [key, tick] of entries) rows[key] = cache[key] = tick
        listener(rows)
      }

      const cached: Array<[MarketKey, HubTick]> = []
      for (const key of wanted) if (cache[key]) cached.push([key, cache[key]!])
      emit(cached)

      const binancePerpTickers = tickersOf(keys, 'BINANCE_PERP')
      if (binancePerpTickers.length > 0) {
        const seeded: Array<[MarketKey, HubTick]> = []
        for (const symbol of binancePerpTickers) {
          const last = binance.getTicker(symbol, 60_000)
          if (last) {
            seeded.push([`BINANCE_PERP:${symbol}`, {
              price: last.price, pct24h: last.changePct, quoteVolume24h: last.quoteVolume, updatedAt: last.receivedAt
            }])
          }
        }
        emit(seeded)
        cleanups.push(binance.subscribe(rows => {
          emit(rows
            .filter(r => wanted.has(`BINANCE_PERP:${r.symbol}`))
            .map(r => [`BINANCE_PERP:${r.symbol}`, {
              price: r.price, pct24h: r.changePct, quoteVolume24h: r.quoteVolume, updatedAt: r.receivedAt
            }]))
        }))
      }

      for (const code of tickersOf(keys, 'UPBIT_KRW')) {
        const push = (t: { price: number, changePct: number, accTradePrice24h: number, receivedAt: number }): void => {
          emit([[`UPBIT_KRW:${code}`, {
            price: t.price, pct24h: t.changePct, quoteVolume24h: t.accTradePrice24h, updatedAt: t.receivedAt
          }]])
        }
        const last = upbit.getTicker(code)
        if (last) push(last)
        cleanups.push(upbit.subscribeTicker(code, push))
      }

      const exchanges = new Set(keys.map(k => parseMarketKey(k)?.exchange).filter((e): e is string => e !== undefined))
      for (const exchange of exchanges) {
        const tickers = tickersOf(keys, exchange)
        const fetchRows = pollOf(exchange)
        if (!fetchRows) continue
        let busy = false
        const poll = async (): Promise<void> => {
          if (busy || closed || isHidden()) return
          busy = true
          try {
            const rows = await fetchRows(tickers)
            emit(rows
              .map(([ticker, tick]) => [`${exchange}:${ticker}`, tick] as [MarketKey, HubTick])
              .filter(([key]) => wanted.has(key)))
          } catch {
            // 다음 주기에 재시도
          } finally {
            busy = false
          }
        }
        poll()
        const timer = setInterval(poll, intervalMs)
        cleanups.push(() => clearInterval(timer))
      }

      return () => {
        closed = true
        cleanups.splice(0).forEach(off => off())
      }
    }
  }
}

export type TickerHub = ReturnType<typeof createTickerHub>

export const tickerHub: TickerHub = createTickerHub()
