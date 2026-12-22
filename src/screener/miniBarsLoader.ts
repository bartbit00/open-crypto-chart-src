import { sortAndDedupeBars, toBinanceInterval, toBybitInterval, toOkxBar } from '../datafeed/MultiExchangeDatafeed'
import { exchangeOf, normalizeTicker, toMarketKey } from '../datafeed/marketKey'
import { Period, SymbolInfo } from '../types'
import { ScreenerGridTf } from './types'

export const MINI_BAR_COUNT = 90
export const MINI_BARS_TTL_MS = 2 * 60 * 1000
export const MINI_BARS_CONCURRENCY = 4
const REQUEST_TIMEOUT_MS = 15_000

export interface MiniBar {
  timestamp: number
  open: number
  high: number
  low: number
  close: number
  volume: number
}

const PERIODS: Record<ScreenerGridTf, Period> = {
  '1h': { multiplier: 1, timespan: 'hour', text: '1H' },
  '4h': { multiplier: 4, timespan: 'hour', text: '4H' },
  '1d': { multiplier: 1, timespan: 'day', text: '1D' }
}

const toBars = (rows: unknown, volumeIndex: number): MiniBar[] => {
  if (!Array.isArray(rows)) throw new Error('봉 형식 오류')
  return sortAndDedupeBars(rows.map((r: any) => ({
    timestamp: Number(r[0]),
    open: parseFloat(r[1]),
    high: parseFloat(r[2]),
    low: parseFloat(r[3]),
    close: parseFloat(r[4]),
    volume: parseFloat(r[volumeIndex])
  }))) as MiniBar[]
}

export async function fetchMiniBars (symbol: SymbolInfo, tf: ScreenerGridTf, signal: AbortSignal): Promise<MiniBar[]> {
  const controller = new AbortController()
  const abort = (): void => controller.abort()
  signal.addEventListener('abort', abort)
  const timer = setTimeout(abort, REQUEST_TIMEOUT_MS)
  const get = async (url: string): Promise<any> => {
    const res = await fetch(url, { signal: controller.signal })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return res.json()
  }
  const period = PERIODS[tf]
  const ticker = encodeURIComponent(normalizeTicker(symbol.ticker))
  try {
    switch (exchangeOf(symbol)) {
      case 'BYBIT_PERP': {
        const json = await get(`https://api.bybit.com/v5/market/kline?category=linear&symbol=${ticker}&interval=${toBybitInterval(period)}&limit=${MINI_BAR_COUNT}`)
        return toBars(json?.result?.list, 5)
      }
      case 'OKX_PERP': {
        const json = await get(`https://www.okx.com/api/v5/market/candles?instId=${ticker}&bar=${toOkxBar(period)}&limit=${MINI_BAR_COUNT}`)
        // r[5]는 계약 수, r[6]이 기초 자산 수량
        return toBars(json?.code === '0' ? json.data : null, 6)
      }
      case 'BINANCE_PERP':
        return toBars(await get(`https://fapi.binance.com/fapi/v1/klines?symbol=${ticker}&interval=${toBinanceInterval(period)}&limit=${MINI_BAR_COUNT}`), 5)
      default:
        throw new Error('지원하지 않는 거래소')
    }
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
  }
}

export interface MiniBarsDeps {
  fetchBars: (symbol: SymbolInfo, tf: ScreenerGridTf, signal: AbortSignal) => Promise<MiniBar[]>
  now?: () => number
  concurrency?: number
  ttlMs?: number
}

interface Job {
  key: string
  symbol: SymbolInfo
  tf: ScreenerGridTf
  controller: AbortController
  waiters: number
  promise: Promise<MiniBar[]>
  resolve: (bars: MiniBar[]) => void
  reject: (error: unknown) => void
}

const abortError = (): Error => Object.assign(new Error('취소됨'), { name: 'AbortError' })

export function createMiniBarsLoader (deps: MiniBarsDeps) {
  const now = deps.now ?? Date.now
  const limit = deps.concurrency ?? MINI_BARS_CONCURRENCY
  const ttl = deps.ttlMs ?? MINI_BARS_TTL_MS
  const cache = new Map<string, { at: number, bars: MiniBar[] }>()
  const jobs = new Map<string, Job>()
  const queue: Job[] = []
  let running = 0

  const pump = (): void => {
    while (running < limit && queue.length > 0) {
      const job = queue.shift()!
      running++
      deps.fetchBars(job.symbol, job.tf, job.controller.signal)
        .then(bars => {
          cache.set(job.key, { at: now(), bars })
          job.resolve(bars)
        }, job.reject)
        .finally(() => {
          running--
          if (jobs.get(job.key) === job) jobs.delete(job.key)
          pump()
        })
    }
  }

  const createJob = (key: string, symbol: SymbolInfo, tf: ScreenerGridTf): Job => {
    const job = { key, symbol, tf, controller: new AbortController(), waiters: 0 } as Job
    job.promise = new Promise((resolve, reject) => {
      job.resolve = resolve
      job.reject = reject
    })
    job.promise.catch(() => {})
    jobs.set(key, job)
    queue.push(job)
    return job
  }

  /** 기다리는 화면이 없어진 요청은 대기열에서 빼고, 이미 나간 요청은 끊는다 */
  const drop = (job: Job): void => {
    const at = queue.indexOf(job)
    if (at >= 0) queue.splice(at, 1)
    if (jobs.get(job.key) === job) jobs.delete(job.key)
    job.controller.abort()
    job.reject(abortError())
  }

  return {
    load (symbol: SymbolInfo, tf: ScreenerGridTf, signal?: AbortSignal): Promise<MiniBar[]> {
      if (signal?.aborted) return Promise.reject(abortError())
      const key = `${toMarketKey(symbol)}:${tf}`
      const cached = cache.get(key)
      if (cached && now() - cached.at < ttl) return Promise.resolve(cached.bars)

      const job = jobs.get(key) ?? createJob(key, symbol, tf)
      job.waiters++
      const result = new Promise<MiniBar[]>((resolve, reject) => {
        const onAbort = (): void => {
          reject(abortError())
          if (--job.waiters === 0) drop(job)
        }
        signal?.addEventListener('abort', onAbort, { once: true })
        job.promise.then(resolve, reject).finally(() => signal?.removeEventListener('abort', onAbort))
      })
      pump()
      return result
    }
  }
}

export const miniBarsLoader = createMiniBarsLoader({ fetchBars: fetchMiniBars })

/** 첫 값은 앞 length개의 단순평균. 그 전은 null */
export function ema (values: number[], length: number): Array<number | null> {
  const out: Array<number | null> = []
  const k = 2 / (length + 1)
  let previous = 0
  values.forEach((value, i) => {
    if (i < length) {
      previous += value / length
      out.push(i === length - 1 ? previous : null)
    } else {
      previous = value * k + previous * (1 - k)
      out.push(previous)
    }
  })
  return out
}
