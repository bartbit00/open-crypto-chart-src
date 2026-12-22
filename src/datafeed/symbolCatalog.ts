import { SymbolInfo } from '../types'
import { ALIASES_KO } from '../search/aliases.ko'
import { DEFAULT_CRYPTO_SYMBOLS } from './defaultSymbols'
import { exchangeOf, MARKET_EXCHANGES, MarketExchange, toMarketKey } from './marketKey'
import { RateLimitError, upbitQueue } from './net/rateLimitedQueue'

export const CATALOG_STORAGE_KEY = 'oc:catalog:v1'
export const CATALOG_TTL_MS = 6 * 60 * 60 * 1000
const PARTIAL_RETRY_MS = 5 * 60 * 1000
const FIRST_LOAD_WAIT_MS = 8000
const REQUEST_TIMEOUT_MS = 15_000
const UPBIT_TIMEOUT_MS = 30_000

const BINANCE_PERP_REST = 'https://fapi.binance.com/fapi/v1'
const BINANCE_SPOT_REST = 'https://api.binance.com/api/v3'
const BYBIT_REST = 'https://api.bybit.com/v5/market'
const OKX_REST = 'https://www.okx.com/api/v5'
const UPBIT_MARKETS_URL = 'https://api.upbit.com/v1/market/all'

export type CatalogExchange = Exclude<MarketExchange, 'SYNTHETIC'>

export function precisionFromStep (stepStr?: string): { precision: number, step: number } {
  if (!stepStr) return { precision: 2, step: 0.01 }
  const clean = stepStr.includes('.') ? stepStr.replace(/0+$/, '') : stepStr
  const dot = clean.indexOf('.')
  const precision = dot === -1 ? 0 : clean.length - dot - 1
  const step = parseFloat(stepStr) || Math.pow(10, -precision)
  return { precision, step }
}

/** 거래소 표기를 걷어낸 기초 자산 (BTCUSDT, BTC-USDT-SWAP, KRW-BTC → BTC) */
export function baseAssetOf (symbol: Pick<SymbolInfo, 'exchange' | 'ticker'>): string {
  const ticker = symbol.ticker.toUpperCase()
  switch (exchangeOf(symbol)) {
    case 'SYNTHETIC': return ticker
    case 'UPBIT_KRW': return ticker.replace(/^KRW-/, '')
    case 'OKX_PERP': return ticker.split('-')[0]
    default: return ticker.replace(/(?!^)(USDT|USDC|USD1|PERP)$/, '')
  }
}

interface SymbolFields {
  exchange: CatalogExchange
  ticker: string
  pricePrecision: number
  volumePrecision: number
  mintick: number
  quote: string
  tradfi?: boolean
  koName?: string
  quoteVolume24h?: number
}

const LABELS: Record<CatalogExchange, string> = {
  BINANCE_PERP: '무기한 선물 (Binance)',
  BINANCE_SPOT: '현물 (Binance)',
  BYBIT_PERP: '무기한 선물 (Bybit)',
  OKX_PERP: '무기한 스왑 (OKX)',
  UPBIT_KRW: '원화 (업비트)'
}

function shortNameOf (exchange: CatalogExchange, ticker: string): string {
  switch (exchange) {
    case 'BINANCE_PERP': return `${ticker}.P`
    case 'BINANCE_SPOT': return `${ticker} (현물)`
    case 'BYBIT_PERP': return `${ticker} (Bybit)`
    case 'OKX_PERP': return `${ticker.replace(/-USDT-SWAP$/, '').replace(/-SWAP$/, '')}-SWAP (OKX)`
    default: return `${ticker} (Upbit)`
  }
}

function makeSymbol (f: SymbolFields): SymbolInfo {
  const base = baseAssetOf(f)
  const perp = f.exchange !== 'BINANCE_SPOT' && f.exchange !== 'UPBIT_KRW'
  const symbol: SymbolInfo = {
    ticker: f.ticker,
    shortName: shortNameOf(f.exchange, f.ticker),
    name: `${f.koName ?? `${base}/${f.quote}`} ${LABELS[f.exchange]}`,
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

function rowsOf (value: unknown, label: string): any[] {
  if (!Array.isArray(value)) throw new Error(`${label}: 목록 형식 오류`)
  return value
}

const num = (value: unknown): number => {
  const n = parseFloat(String(value))
  return Number.isFinite(n) ? n : 0
}

export function normalizeBinanceExchangeInfo (
  json: any,
  market: 'BINANCE_PERP' | 'BINANCE_SPOT',
  volumes: Map<string, number> = new Map()
): SymbolInfo[] {
  const out: SymbolInfo[] = []
  for (const s of rowsOf(json?.symbols, market)) {
    if (s.status !== 'TRADING') continue
    if (market === 'BINANCE_PERP') {
      if (s.contractType !== 'PERPETUAL' && s.contractType !== 'TRADIFI_PERPETUAL') continue
    } else if (s.quoteAsset !== 'USDT') {
      continue
    }
    const price = precisionFromStep(s.filters?.find((f: any) => f.filterType === 'PRICE_FILTER')?.tickSize)
    const volume = precisionFromStep(s.filters?.find((f: any) => f.filterType === 'LOT_SIZE')?.stepSize)
    out.push(makeSymbol({
      exchange: market,
      ticker: s.symbol,
      pricePrecision: price.precision,
      volumePrecision: volume.precision,
      mintick: price.step,
      quote: s.quoteAsset,
      tradfi: s.contractType === 'TRADIFI_PERPETUAL',
      quoteVolume24h: volumes.get(s.symbol)
    }))
  }
  return out
}

const BYBIT_TRADFI_TYPES = new Set(['stock', 'ETF', 'commodity', 'forex'])

export function normalizeBybitInstruments (rows: unknown, volumes: Map<string, number> = new Map()): SymbolInfo[] {
  const out: SymbolInfo[] = []
  for (const s of rowsOf(rows, 'BYBIT_PERP')) {
    if (s.status !== 'Trading' || s.contractType !== 'LinearPerpetual') continue
    const price = precisionFromStep(s.priceFilter?.tickSize)
    const volume = precisionFromStep(s.lotSizeFilter?.qtyStep)
    out.push(makeSymbol({
      exchange: 'BYBIT_PERP',
      ticker: s.symbol,
      pricePrecision: price.precision,
      volumePrecision: volume.precision,
      mintick: price.step,
      quote: s.quoteCoin,
      tradfi: BYBIT_TRADFI_TYPES.has(s.symbolType),
      quoteVolume24h: volumes.get(s.symbol)
    }))
  }
  return out
}

export function normalizeOkxInstruments (json: any, volumes: Map<string, number> = new Map()): SymbolInfo[] {
  const out: SymbolInfo[] = []
  for (const s of rowsOf(json?.data, 'OKX_PERP')) {
    if (s.state !== 'live') continue
    const price = precisionFromStep(s.tickSz)
    const volume = precisionFromStep(s.lotSz)
    out.push(makeSymbol({
      exchange: 'OKX_PERP',
      ticker: s.instId,
      pricePrecision: price.precision,
      volumePrecision: volume.precision,
      mintick: price.step,
      quote: String(s.instId).split('-')[1],
      tradfi: s.instCategory !== undefined && s.instCategory !== '1',
      quoteVolume24h: volumes.get(s.instId)
    }))
  }
  return out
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

/** 업비트 한글명을 다른 거래소 코인에 붙이고, 원화 가격 정밀도를 보정한다 */
export function enrichSymbols (symbols: SymbolInfo[]): SymbolInfo[] {
  const koNames = new Map<string, string>()
  const usdtPrecision = new Map<string, number>()
  for (const s of symbols) {
    if (s.exchange === 'UPBIT_KRW' && s.koName) koNames.set(baseAssetOf(s), s.koName)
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
    if (s.assetClass !== 'crypto') return s
    const koName = koNames.get(base) ?? koNames.get(base.replace(/^1(000)+/, ''))
    return koName ? { ...s, koName, name: s.name?.replace(`${base}/${s.priceCurrency}`, koName) } : s
  })
}

export interface CatalogDeps {
  fetchJson: (url: string) => Promise<unknown>
  /** 업비트는 호출 제한이 있어 별도 경로(upbitQueue)를 쓴다 */
  fetchUpbit: (url: string) => Promise<unknown>
}

export interface CatalogResult {
  symbols: SymbolInfo[]
  failed: CatalogExchange[]
}

const volumeMap = (rows: unknown, key: string, volume: (row: any) => number): Map<string, number> =>
  new Map(Array.isArray(rows) ? rows.map((row: any) => [row[key], volume(row)]) : [])

function loaders (deps: CatalogDeps): Record<CatalogExchange, () => Promise<SymbolInfo[]>> {
  const optional = (url: string): Promise<any> => deps.fetchJson(url).catch(() => null)
  const binance = async (market: 'BINANCE_PERP' | 'BINANCE_SPOT', rest: string): Promise<SymbolInfo[]> => {
    const [info, tickers] = await Promise.all([deps.fetchJson(`${rest}/exchangeInfo`), optional(`${rest}/ticker/24hr`)])
    return normalizeBinanceExchangeInfo(info, market, volumeMap(tickers, 'symbol', r => num(r.quoteVolume)))
  }
  return {
    BINANCE_PERP: () => binance('BINANCE_PERP', BINANCE_PERP_REST),
    BINANCE_SPOT: () => binance('BINANCE_SPOT', BINANCE_SPOT_REST),
    BYBIT_PERP: async () => {
      const tickers = optional(`${BYBIT_REST}/tickers?category=linear`)
      const rows: unknown[] = []
      let cursor = ''
      for (let page = 0; page < 20; page++) {
        const url = `${BYBIT_REST}/instruments-info?category=linear&limit=1000${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`
        const json: any = await deps.fetchJson(url)
        rows.push(...rowsOf(json?.result?.list, 'BYBIT_PERP'))
        cursor = json.result.nextPageCursor ?? ''
        if (!cursor) break
      }
      return normalizeBybitInstruments(rows, volumeMap((await tickers)?.result?.list, 'symbol', r => num(r.turnover24h)))
    },
    OKX_PERP: async () => {
      const [json, tickers] = await Promise.all([
        deps.fetchJson(`${OKX_REST}/public/instruments?instType=SWAP`),
        optional(`${OKX_REST}/market/tickers?instType=SWAP`)
      ])
      return normalizeOkxInstruments(json, volumeMap(tickers?.data, 'instId', r => num(r.volCcy24h) * num(r.last)))
    },
    UPBIT_KRW: async () => normalizeUpbitMarkets(await deps.fetchUpbit(UPBIT_MARKETS_URL))
  }
}

const SYNTHETICS = DEFAULT_CRYPTO_SYMBOLS
  .filter(s => s.exchange === 'SYNTHETIC')
  .map(s => ({ ...s, assetClass: 'synthetic' as const }))

const EXCHANGES = MARKET_EXCHANGES.filter((e): e is CatalogExchange => e !== 'SYNTHETIC')

function assemble (loaded: Map<CatalogExchange, SymbolInfo[]>): SymbolInfo[] {
  const all = EXCHANGES.flatMap(ex => loaded.get(ex) ?? DEFAULT_CRYPTO_SYMBOLS.filter(s => s.exchange === ex))
  return enrichSymbols([...all, ...SYNTHETICS])
}

export async function buildCatalog (deps: CatalogDeps, onProgress?: (symbols: SymbolInfo[]) => void): Promise<CatalogResult> {
  const load = loaders(deps)
  const loaded = new Map<CatalogExchange, SymbolInfo[]>()
  const settled = await Promise.allSettled(EXCHANGES.map(async ex => {
    const symbols = await load[ex]()
    if (symbols.length === 0) throw new Error(`${ex}: 빈 목록`)
    loaded.set(ex, symbols)
    onProgress?.(assemble(loaded))
  }))
  const failed = EXCHANGES.filter((_, i) => settled[i].status === 'rejected')
  return { symbols: failed.length === EXCHANGES.length ? DEFAULT_CRYPTO_SYMBOLS : assemble(loaded), failed }
}

type Packed = [number, string, number, number, number, string, number, number, string]

export function packCatalog (symbols: SymbolInfo[]): Packed[] {
  return symbols
    .filter(s => s.exchange !== 'SYNTHETIC')
    .map(s => [
      EXCHANGES.indexOf(exchangeOf(s) as CatalogExchange), s.ticker, s.pricePrecision ?? 2, s.volumePrecision ?? 0,
      s.mintick ?? 0.01, s.priceCurrency ?? 'USDT', s.assetClass === 'tradfi' ? 1 : 0,
      Math.round(s.quoteVolume24h ?? 0), s.koName ?? ''
    ])
}

export function unpackCatalog (rows: Packed[]): SymbolInfo[] {
  const symbols = rows.map(([ex, ticker, pricePrecision, volumePrecision, mintick, quote, tradfi, quoteVolume24h, koName]) =>
    makeSymbol({
      exchange: EXCHANGES[ex], ticker, pricePrecision, volumePrecision, mintick, quote,
      tradfi: tradfi === 1, quoteVolume24h, koName: koName || undefined
    }))
  return [...symbols, ...SYNTHETICS]
}

async function fetchJson (url: string, timeoutMs = REQUEST_TIMEOUT_MS): Promise<unknown> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(url, { signal: controller.signal })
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
      if ((err as Error).name === 'TypeError') throw new RateLimitError('Upbit fetch failed')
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
    expiresAt = cached.savedAt + CATALOG_TTL_MS
  } catch {
    // 손상된 캐시는 무시하고 다시 받는다
  }
}

function writeCache (symbols: SymbolInfo[]): void {
  try {
    localStorage.setItem(CATALOG_STORAGE_KEY, JSON.stringify({ savedAt: Date.now(), rows: packCatalog(symbols) }))
  } catch {
    // 저장 용량 초과 시 메모리 캐시만 사용
  }
}

function refresh (): Promise<SymbolInfo[]> {
  if (pending) return pending
  const hadFull = current.length > 0
  pending = buildCatalog({ fetchJson, fetchUpbit }, symbols => { if (!hadFull) publish(symbols) })
    .then(({ symbols, failed }) => {
      // 일부 실패면 이전에 받아 둔 해당 거래소 목록을 유지한다
      const kept = current.filter(s => failed.includes(exchangeOf(s) as CatalogExchange))
      const merged = hadFull && kept.length > 0
        ? [...symbols.filter(s => !failed.includes(exchangeOf(s) as CatalogExchange)), ...kept]
        : symbols
      publish(merged)
      if (failed.length === 0) writeCache(merged)
      expiresAt = Date.now() + (failed.length === 0 ? CATALOG_TTL_MS : PARTIAL_RETRY_MS)
      return merged
    })
    .finally(() => { pending = null })
  return pending
}

/** 캐시가 있으면 즉시 돌려주고 만료분은 뒤에서 갱신한다. 첫 조회는 잠시만 기다린다 */
export async function getCatalogSymbols (): Promise<SymbolInfo[]> {
  if (current.length === 0) readCache()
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
  const base = baseAssetOf(symbol)
  return [
    ...(symbol.koName ? [symbol.koName] : []),
    ...(symbol.aliases ?? []),
    ...(ALIASES_KO[base] ?? ALIASES_KO[base.replace(/^1(000)+/, '')] ?? [])
  ]
}

export function catalogKeyMap (symbols: SymbolInfo[]): Map<string, SymbolInfo> {
  return new Map(symbols.map(s => [toMarketKey(s), s]))
}
