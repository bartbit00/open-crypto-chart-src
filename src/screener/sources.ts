import { getExchangeAdapter, screenerExchanges } from '../datafeed/exchanges'
import { fetchUsdKrwRate } from '../datafeed/MultiExchangeDatafeed'
import { getLoadedCatalog } from '../datafeed/symbolCatalog'
import { SymbolInfo } from '../types'
import { listOf } from './rows'
import { ScreenerExchange, ScreenerResult, ScreenerRow } from './types'

export { normalizeBinanceScreener } from '../datafeed/exchanges/binance'
export { normalizeBybitScreener } from '../datafeed/exchanges/bybit'
export { normalizeOkxScreener } from '../datafeed/exchanges/okx'

const REQUEST_TIMEOUT_MS = 15_000
export const SCREENER_TTL_MS = 30_000

const BASE_EXCHANGES: ScreenerExchange[] = ['BINANCE_PERP', 'BYBIT_PERP', 'OKX_PERP']

export interface ScreenerSourceDeps {
  fetchJson: (url: string, init?: RequestInit) => Promise<any>
  getCatalog: () => Promise<SymbolInfo[]>
  now?: () => number
  /** 조회할 거래소. 없으면 처음부터 있던 3개 */
  exchanges?: () => ScreenerExchange[]
  fetchUsdKrw?: () => Promise<number | null>
}

export function createScreenerSource (deps: ScreenerSourceDeps) {
  const now = deps.now ?? Date.now
  const fetchUsdKrw = deps.fetchUsdKrw ?? (async () => (await fetchUsdKrwRate()).rate)
  let cache: ScreenerResult | null = null
  let pending: Promise<ScreenerResult> | null = null

  async function collect (): Promise<ScreenerResult> {
    const catalog = await deps.getCatalog().catch(() => [] as SymbolInfo[])
    const missing: string[] = []
    const optional = (url: string, label: string): Promise<any> => deps.fetchJson(url).then(json => {
      listOf(Array.isArray(json) ? json : json?.data, label)
      return json
    }).catch(() => {
      missing.push(label)
      return null
    })
    const context = { catalog, fetchJson: deps.fetchJson, optional, fetchUsdKrw }

    const exchanges = deps.exchanges?.() ?? BASE_EXCHANGES
    const settled = await Promise.allSettled(exchanges.map(async (ex): Promise<ScreenerRow[]> =>
      getExchangeAdapter(ex)!.screener!.fetch(context)))
    const failed = exchanges.filter((_, i) => settled[i].status === 'rejected')
    if (failed.length === exchanges.length) throw new Error('거래소 시세를 모두 받지 못했습니다')
    const rows = settled.flatMap(r => r.status === 'fulfilled' ? r.value : [])
    return { rows, fetchedAt: now(), failed, missing }
  }

  return {
    load (force = false): Promise<ScreenerResult> {
      if (!force && cache && now() - cache.fetchedAt < SCREENER_TTL_MS) return Promise.resolve(cache)
      if (!pending) {
        pending = collect()
          .then(result => (cache = result))
          .finally(() => { pending = null })
      }
      return pending
    }
  }
}

async function fetchJson (url: string, init?: RequestInit): Promise<any> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  try {
    const res = await fetch(url, { ...init, signal: controller.signal })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return await res.json()
  } finally {
    clearTimeout(timer)
  }
}

export const screenerSource = createScreenerSource({ fetchJson, getCatalog: getLoadedCatalog, exchanges: screenerExchanges })
