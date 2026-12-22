import { SymbolInfo } from '../types'
import { ALIASES_KO, TRADFI_ALIASES_KO } from '../search/aliases.ko'
import { tradfiBaseOf } from '../search/tradfiGroups'
import { DEFAULT_CRYPTO_SYMBOLS } from './defaultSymbols'
import { getExchangeAdapter, listExchangeAdapters } from './exchanges'
import { baseAssetOf, makeSymbol } from './exchanges/shared'
import type { ExchangeCatalogDeps } from './exchanges/types'
import { exchangeOf, MARKET_EXCHANGES, MarketExchange, toMarketKey } from './marketKey'
import { RateLimitError, upbitQueue } from './net/rateLimitedQueue'

export { normalizeBinanceExchangeInfo } from './exchanges/binance'
export { normalizeBybitInstruments } from './exchanges/bybit'
export { normalizeOkxInstruments } from './exchanges/okx'
export { baseAssetOf, precisionFromStep } from './exchanges/shared'
export { normalizeUpbitMarkets } from './exchanges/upbit'

export const CATALOG_STORAGE_KEY = 'oc:catalog:v1'
export const CATALOG_TTL_MS = 6 * 60 * 60 * 1000
const PARTIAL_RETRY_MS = 5 * 60 * 1000
const FIRST_LOAD_WAIT_MS = 8000
const REQUEST_TIMEOUT_MS = 15_000
const UPBIT_TIMEOUT_MS = 30_000

export type CatalogExchange = Exclude<MarketExchange, 'SYNTHETIC'>

/** 원화 거래소의 한글명을 다른 거래소 코인에 붙이고, 업비트의 원화 가격 정밀도를 보정한다 */
export function enrichSymbols (symbols: SymbolInfo[]): SymbolInfo[] {
  const koNames = new Map<string, string>()
  const usdtPrecision = new Map<string, number>()
  for (const s of symbols) {
    // 업비트 이름이 우선이고, 업비트를 못 받으면 빗썸 이름을 쓴다
    if (s.koName && (s.exchange === 'UPBIT_KRW' || (s.exchange === 'BITHUMB' && !koNames.has(baseAssetOf(s))))) {
      koNames.set(baseAssetOf(s), s.koName)
    }
    if (s.exchange === 'BINANCE_PERP' && s.pricePrecision !== undefined) usdtPrecision.set(baseAssetOf(s), s.pricePrecision)
  }
  return symbols.map(s => {
    const base = baseAssetOf(s)
    if (s.exchange === 'UPBIT_KRW') {
      const reference = usdtPrecision.get(base)
      if (reference === undefined) return s
      const pricePrecision = Math.max(0, reference - 3)
      return { ...s, pricePrecision, mintick: Number(Math.pow(10, -pricePrecision).toFixed(pricePrecision)) }
    }
    if (s.assetClass !== 'crypto' || s.exchange === 'BITHUMB') return s
    const koName = koNames.get(base) ?? koNames.get(base.replace(/^1(000)+/, ''))
    return koName ? { ...s, koName, name: s.name?.replace(`${base}/${s.priceCurrency}`, koName) } : s
  })
}

export interface CatalogDeps extends ExchangeCatalogDeps {
  /** 받을 거래소. 없으면 처음부터 있던 5개 */
  exchanges?: CatalogExchange[]
}

export interface CatalogResult {
  symbols: SymbolInfo[]
  failed: CatalogExchange[]
}

const BASE_EXCHANGES: CatalogExchange[] = ['BINANCE_PERP', 'BINANCE_SPOT', 'BYBIT_PERP', 'OKX_PERP', 'UPBIT_KRW']

const catalogExchanges = (): CatalogExchange[] => listExchangeAdapters().filter(a => a.fetchCatalog).map(a => a.id)

const SYNTHETICS = DEFAULT_CRYPTO_SYMBOLS
  .filter(s => s.exchange === 'SYNTHETIC')
  .map(s => ({ ...s, assetClass: 'synthetic' as const }))

function assemble (ids: CatalogExchange[], loaded: Map<CatalogExchange, SymbolInfo[]>): SymbolInfo[] {
  const all = ids.flatMap(id => loaded.get(id) ?? DEFAULT_CRYPTO_SYMBOLS.filter(s => s.exchange === id))
  return enrichSymbols([...all, ...SYNTHETICS])
}

export async function buildCatalog (deps: CatalogDeps, onProgress?: (symbols: SymbolInfo[]) => void): Promise<CatalogResult> {
  const ids = deps.exchanges ?? BASE_EXCHANGES
  const loaded = new Map<CatalogExchange, SymbolInfo[]>()
  const settled = await Promise.allSettled(ids.map(async id => {
    const symbols = await getExchangeAdapter(id)!.fetchCatalog!(deps)
    if (symbols.length === 0) throw new Error(`${id}: 빈 목록`)
    loaded.set(id, symbols)
    onProgress?.(assemble(ids, loaded))
  }))
  const failed = ids.filter((_, i) => settled[i].status === 'rejected')
  return { symbols: failed.length === ids.length ? DEFAULT_CRYPTO_SYMBOLS : assemble(ids, loaded), failed }
}

/** 내장 거래소는 번호, 추가 등록한 거래소는 id로 저장한다 */
type Packed = [number | string, string, number, number, number, string, number, number, string]

const PACKED_EXCHANGES: string[] = MARKET_EXCHANGES.filter(e => e !== 'SYNTHETIC')

export function packCatalog (symbols: SymbolInfo[]): Packed[] {
  return symbols
    .filter(s => s.exchange !== 'SYNTHETIC')
    .map(s => {
      const exchange = exchangeOf(s)
      const index = PACKED_EXCHANGES.indexOf(exchange)
      return [
        index < 0 ? exchange : index, s.ticker, s.pricePrecision ?? 2, s.volumePrecision ?? 0,
        s.mintick ?? 0.01, s.priceCurrency ?? 'USDT', s.assetClass === 'tradfi' ? 1 : 0,
        Math.round(s.quoteVolume24h ?? 0), s.koName ?? ''
      ]
    })
}

export function unpackCatalog (rows: Packed[]): SymbolInfo[] {
  const symbols: SymbolInfo[] = []
  for (const [ex, ticker, pricePrecision, volumePrecision, mintick, quote, tradfi, quoteVolume24h, koName] of rows) {
    const exchange = typeof ex === 'number' ? PACKED_EXCHANGES[ex] : ex
    if (!getExchangeAdapter(exchange)) continue
    symbols.push(makeSymbol({
      exchange, ticker, pricePrecision, volumePrecision, mintick, quote,
      tradfi: tradfi === 1, quoteVolume24h, koName: koName || undefined
    }))
  }
  return [...symbols, ...SYNTHETICS]
}

async function fetchJson (url: string, init?: RequestInit): Promise<unknown> {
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

function fetchUpbit (url: string): Promise<unknown> {
  const job = upbitQueue.schedule(url, async () => {
    try {
      return await fetchJson(url)
    } catch (err) {
      // 업비트 429 응답은 CORS 헤더가 없어 네트워크 오류로 보일 수 있다
      if ((err as Error).name === 'TypeError') throw new RateLimitError('Upbit fetch failed', { persist: false })
      throw err
    }
  })
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Upbit timeout')), UPBIT_TIMEOUT_MS)
    job.then(resolve, reject).finally(() => clearTimeout(timer))
  })
}

let current: SymbolInfo[] = []
let expiresAt = 0
let pending: Promise<SymbolInfo[]> | null = null
/** 지금 목록을 만들 때 받아 본 거래소 */
let covered = new Set<string>()
const listeners = new Set<(symbols: SymbolInfo[]) => void>()

function publish (symbols: SymbolInfo[]): void {
  current = symbols
  listeners.forEach(listener => listener(symbols))
}

function readCache (): void {
  try {
    const raw = localStorage.getItem(CATALOG_STORAGE_KEY)
    if (!raw) return
    const cached = JSON.parse(raw)
    current = unpackCatalog(cached.rows)
    covered = new Set(cached.exchanges ?? [])
    expiresAt = cached.savedAt + CATALOG_TTL_MS
  } catch {
    // 손상된 캐시는 무시하고 다시 받는다
  }
}

function writeCache (symbols: SymbolInfo[], exchanges: CatalogExchange[]): void {
  try {
    localStorage.setItem(CATALOG_STORAGE_KEY, JSON.stringify({ savedAt: Date.now(), exchanges, rows: packCatalog(symbols) }))
  } catch {
    // 저장 용량 초과 시 메모리 캐시만 사용
  }
}

function refresh (): Promise<SymbolInfo[]> {
  if (pending) return pending
  const hadFull = current.length > 0
  const exchanges = catalogExchanges()
  pending = buildCatalog({ fetchJson, fetchUpbit, exchanges }, symbols => { if (!hadFull) publish(symbols) })
    .then(({ symbols, failed }) => {
      // 일부 실패면 이전에 받아 둔 해당 거래소 목록을 유지한다
      const kept = current.filter(s => failed.includes(exchangeOf(s)))
      const keptExchanges = new Set(kept.map(exchangeOf))
      const merged = hadFull && kept.length > 0
        ? [...symbols.filter(s => !keptExchanges.has(exchangeOf(s))), ...kept]
        : symbols
      publish(merged)
      covered = new Set(exchanges)
      // 한 곳이 계속 막혀도 캐시는 남긴다. 빠진 거래소는 다음에 열 때 다시 받는다
      if (failed.length < exchanges.length) writeCache(merged, exchanges.filter(id => !failed.includes(id)))
      expiresAt = Date.now() + (failed.length === 0 ? CATALOG_TTL_MS : PARTIAL_RETRY_MS)
      return merged
    })
    .finally(() => { pending = null })
  return pending
}

/** 캐시가 있으면 즉시 돌려주고 만료분은 뒤에서 갱신한다. 첫 조회는 잠시만 기다린다 */
export async function getCatalogSymbols (): Promise<SymbolInfo[]> {
  if (current.length === 0) readCache()
  // 캐시에 없는 거래소(버전 올림·새로 등록)가 있으면 바로 갱신 대상
  if (expiresAt > 1 && catalogExchanges().some(id => !covered.has(id))) expiresAt = 1
  if (Date.now() < expiresAt) return current
  const job = refresh()
  if (expiresAt > 0) return current
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([job, new Promise(resolve => { timer = setTimeout(resolve, FIRST_LOAD_WAIT_MS) })])
  clearTimeout(timer)
  return current.length > 0 ? current : DEFAULT_CRYPTO_SYMBOLS
}

/** 받아 둔 목록이 한 번도 없으면 첫 조회가 끝날 때까지 기다린다 */
export async function getLoadedCatalog (): Promise<SymbolInfo[]> {
  const symbols = await getCatalogSymbols()
  return expiresAt === 0 && pending ? pending : symbols
}

export function subscribeCatalog (listener: (symbols: SymbolInfo[]) => void): () => void {
  listeners.add(listener)
  if (current.length > 0) listener(current)
  return () => { listeners.delete(listener) }
}

/** 별칭 사전을 포함한 검색 대상 이름 */
export function koreanNamesOf (symbol: SymbolInfo): string[] {
  const tradfi = symbol.assetClass === 'tradfi' || symbol.isPerpTradfi === true
  const base = tradfi ? tradfiBaseOf(symbol) : baseAssetOf(symbol)
  return [
    ...(symbol.koName ? [symbol.koName] : []),
    ...(symbol.aliases ?? []),
    ...((tradfi ? TRADFI_ALIASES_KO[base] : undefined) ?? ALIASES_KO[base] ?? ALIASES_KO[base.replace(/^1(000)+/, '')] ?? [])
  ]
}

export function catalogKeyMap (symbols: SymbolInfo[]): Map<string, SymbolInfo> {
  return new Map(symbols.map(s => [toMarketKey(s), s]))
}
