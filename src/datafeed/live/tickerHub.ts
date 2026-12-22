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

export interface TickerHubOptions {
  binance?: Pick<typeof binanceMiniTicker, 'subscribe' | 'getTicker'>
  upbit?: Pick<typeof upbitLive, 'subscribeTicker' | 'getTicker'>
  fetchJson?: (url: string) => Promise<any>
  isHidden?: () => boolean
  intervalMs?: number
  /** 주면 합성 종목(김프·갭·비율)도 주기 조회한다 */
  syntheticPrice?: (ticker: string) => Promise<number | undefined>
}

type PolledExchange = 'BYBIT_PERP' | 'OKX_PERP' | 'BINANCE_SPOT' | 'SYNTHETIC'

const num = (value: unknown): number | undefined => {
  const n = parseFloat(String(value))
  return Number.isFinite(n) ? n : undefined
}

export function parseBybitTickers (json: any, now = Date.now()): Array<[string, HubTick]> {
  const out: Array<[string, HubTick]> = []
  for (const r of json?.result?.list ?? []) {
    const price = num(r.lastPrice)
    if (price === undefined) continue
    const funding = num(r.fundingRate)
    out.push([r.symbol, {
      price,
      pct24h: (num(r.price24hPcnt) ?? 0) * 100,
      quoteVolume24h: num(r.turnover24h),
      fundingRatePct: funding === undefined ? undefined : funding * 100,
      openInterest: num(r.openInterestValue),
      updatedAt: now
    }])
  }
  return out
}

export function parseOkxTickers (json: any, now = Date.now()): Array<[string, HubTick]> {
  const out: Array<[string, HubTick]> = []
  for (const r of json?.data ?? []) {
    const price = num(r.last)
    const open = num(r.open24h)
    if (price === undefined) continue
    out.push([r.instId, {
      price,
      pct24h: open ? ((price - open) / open) * 100 : 0,
      quoteVolume24h: (num(r.volCcy24h) ?? 0) * price,
      updatedAt: now
    }])
  }
  return out
}

function parseSpotTickers (json: any, now = Date.now()): Array<[string, HubTick]> {
  if (!Array.isArray(json)) return []
  return json.map((r: any) => [r.symbol, {
    price: num(r.lastPrice) ?? 0,
    pct24h: num(r.priceChangePercent) ?? 0,
    quoteVolume24h: num(r.quoteVolume),
    updatedAt: now
  }])
}

export function createTickerHub (options: TickerHubOptions = {}) {
  const binance = options.binance ?? binanceMiniTicker
  const upbit = options.upbit ?? upbitLive
  const fetchJson = options.fetchJson ?? (async (url: string) => {
    const res = await fetch(url)
    return res.ok ? res.json() : null
  })
  const isHidden = options.isHidden ?? (() => typeof document !== 'undefined' && document.visibilityState === 'hidden')
  const intervalMs = options.intervalMs ?? 15_000
  const cache: HubRows = {}

  const spotUrl = (tickers: string[]): string =>
    `https://api.binance.com/api/v3/ticker/24hr?symbols=${encodeURIComponent(JSON.stringify(tickers))}`

  const synthetic = async (tickers: string[]): Promise<Array<[string, HubTick]>> => {
    const rows = await Promise.all(tickers.map(async (ticker): Promise<Array<[string, HubTick]>> => {
      const price = await options.syntheticPrice!(ticker).catch(() => undefined)
      return price === undefined ? [] : [[ticker, { price, pct24h: 0, updatedAt: Date.now() }]]
    }))
    return rows.flat()
  }

  const polls: Record<PolledExchange, (tickers: string[]) => Promise<Array<[string, HubTick]>>> = {
    BYBIT_PERP: async () => parseBybitTickers(await fetchJson('https://api.bybit.com/v5/market/tickers?category=linear')),
    OKX_PERP: async () => parseOkxTickers(await fetchJson('https://www.okx.com/api/v5/market/tickers?instType=SWAP')),
    BINANCE_SPOT: async tickers => parseSpotTickers(await fetchJson(spotUrl(tickers))),
    SYNTHETIC: synthetic
  }

  const tickersOf = (keys: MarketKey[], exchange: MarketExchange): string[] =>
    keys.map(parseMarketKey).filter(p => p?.exchange === exchange).map(p => p!.ticker)

  return {
    get: (key: MarketKey): HubTick | undefined => cache[key],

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

      if (tickersOf(keys, 'BINANCE_PERP').length > 0) {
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

      for (const exchange of Object.keys(polls) as PolledExchange[]) {
        const tickers = tickersOf(keys, exchange)
        if (tickers.length === 0 || (exchange === 'SYNTHETIC' && !options.syntheticPrice)) continue
        let busy = false
        const poll = async (): Promise<void> => {
          if (busy || closed || isHidden()) return
          busy = true
          try {
            const rows = await polls[exchange](tickers)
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
