import { SymbolInfo } from '../types'
import { getExchangeAdapter, listExchangeAdapters } from '../datafeed/exchanges'
import type { MarketType } from '../datafeed/exchanges/types'
import { exchangeOf } from '../datafeed/marketKey'
import { baseAssetOf, koreanNamesOf } from '../datafeed/symbolCatalog'
import { hangulToQwerty, isChosungQuery, qwertyToHangul, toChosung } from './hangul'

export type SearchCategory = 'all' | 'futures' | 'spot' | 'krw' | 'tradfi' | 'synthetic'

export const SEARCH_CATEGORIES: Array<{ id: SearchCategory, label: string }> = [
  { id: 'all', label: '전체' },
  { id: 'futures', label: '선물' },
  { id: 'spot', label: '현물' },
  { id: 'krw', label: '원화' },
  { id: 'tradfi', label: 'TradFi' },
  { id: 'synthetic', label: '합성' }
]

export const isTradfi = (s: SymbolInfo): boolean => s.assetClass === 'tradfi' || s.isPerpTradfi === true

/** 합성 종목은 거래 유형이 없다 */
function marketTypeOf (s: SymbolInfo): MarketType | null {
  const exchange = exchangeOf(s)
  if (exchange === 'SYNTHETIC') return null
  return getExchangeAdapter(exchange)?.marketType?.(s.ticker) ?? 'futures'
}

export function matchesCategory (s: SymbolInfo, category: SearchCategory = 'all'): boolean {
  switch (category) {
    case 'futures':
    case 'spot':
    case 'krw': return marketTypeOf(s) === category
    case 'tradfi': return isTradfi(s)
    case 'synthetic': return exchangeOf(s) === 'SYNTHETIC'
    default: return true
  }
}

const CATEGORY_PREFIXES: Record<string, SearchCategory> = {
  krw: 'krw', spot: 'spot', perp: 'futures', synth: 'synthetic', tradfi: 'tradfi'
}

/** `binance:`, `bitget:` 같은 거래소 접두어와 분류 접두어. 모르는 접두어는 null */
function prefixFilter (prefix: string): ((s: SymbolInfo) => boolean) | null {
  if (Object.prototype.hasOwnProperty.call(CATEGORY_PREFIXES, prefix)) {
    return s => matchesCategory(s, CATEGORY_PREFIXES[prefix])
  }
  const ids = new Set(listExchangeAdapters().filter(a => a.searchKeys?.includes(prefix)).map(a => a.id))
  return ids.size > 0 ? s => ids.has(exchangeOf(s)) : null
}

interface Target {
  codes: string[]
  korean: string[]
  text: string[]
}

const targets = new WeakMap<SymbolInfo, Target>()

function targetOf (s: SymbolInfo): Target {
  let target = targets.get(s)
  if (!target) {
    target = {
      codes: [baseAssetOf(s), s.ticker].map(v => v.toLowerCase()),
      korean: koreanNamesOf(s).map(v => v.toLowerCase()),
      text: [s.ticker, s.shortName ?? '', s.name ?? ''].map(v => v.toLowerCase())
    }
    targets.set(s, target)
  }
  return target
}

/** 작을수록 잘 맞는다. 0 완전, 1 접두, 2 한글·별칭, 3 포함. 소수부는 같은 단계 안의 세부 순위 */
function directScore (t: Target, q: string): number | null {
  if (t.codes.includes(q)) return 0
  if (t.codes.some(c => c.startsWith(q))) return 1
  if (t.korean.includes(q)) return 2
  if (t.korean.some(k => k.startsWith(q))) return 2.1
  if (t.korean.some(k => k.includes(q))) return 2.2
  if (t.text.some(v => v.includes(q))) return 3
  return null
}

function scoreOf (t: Target, q: string, converted: string[]): number | null {
  const direct = directScore(t, q)
  if (direct !== null) return direct
  if (isChosungQuery(q)) {
    const chosung = t.korean.map(toChosung)
    if (chosung.some(c => c.startsWith(q))) return 4
    if (q.length > 1 && chosung.some(c => c.includes(q))) return 4.1
  }
  for (const alt of converted) {
    const score = directScore(t, alt)
    if (score !== null) return 5 + score / 10
  }
  return null
}

const byVolume = (a: SymbolInfo, b: SymbolInfo): number => (b.quoteVolume24h ?? 0) - (a.quoteVolume24h ?? 0)

export function rankSymbols (query: string, symbols: SymbolInfo[], opts: { category?: SearchCategory } = {}): SymbolInfo[] {
  let q = query.trim().toLowerCase()
  let pool = symbols.filter(s => matchesCategory(s, opts.category))

  const prefixed = /^([a-z]+):(.*)$/.exec(q)
  const filter = prefixed ? prefixFilter(prefixed[1]) : null
  if (prefixed && filter) {
    pool = pool.filter(filter)
    q = prefixed[2].trim()
  }

  if (!q) {
    const sorted = [...pool].sort(byVolume)
    if (prefixed || (opts.category ?? 'all') !== 'all') return sorted
    const top = sorted.filter(s => exchangeOf(s) === 'BINANCE_PERP').slice(0, 25)
    const synthetic = sorted.filter(s => exchangeOf(s) === 'SYNTHETIC')
    const shown = new Set([...top, ...synthetic])
    return [...top, ...synthetic, ...sorted.filter(s => !shown.has(s))]
  }

  const converted: string[] = []
  if (/[ㄱ-ㅣ가-힣]/.test(q)) converted.push(hangulToQwerty(q))
  else if (q.length > 1 && /^[a-z]+$/.test(q)) converted.push(qwertyToHangul(q))

  const hits: Array<{ symbol: SymbolInfo, score: number }> = []
  for (const symbol of pool) {
    const score = scoreOf(targetOf(symbol), q, converted.filter(c => c !== q))
    if (score !== null) hits.push({ symbol, score })
  }
  return hits
    .sort((a, b) => (a.score - b.score) || byVolume(a.symbol, b.symbol))
    .map(h => h.symbol)
}
