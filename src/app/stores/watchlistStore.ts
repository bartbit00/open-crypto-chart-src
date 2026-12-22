import { SymbolInfo } from '../../types'
import { DEFAULT_CRYPTO_SYMBOLS } from '../../datafeed/defaultSymbols'
import { MarketKey, parseMarketKey, toMarketKey } from '../../datafeed/marketKey'

export const WATCHLIST_STORAGE_KEY = 'oc:watchlists:v1'
export const LEGACY_FAV_STORAGE_KEY = 'open-crypto-chart-favs'

export const DEFAULT_FAVS: MarketKey[] = [
  'BINANCE_PERP:BTCUSDT',
  'BINANCE_PERP:ETHUSDT',
  'BINANCE_PERP:SOLUSDT',
  'SYNTHETIC:KIMP:BTC',
  'SYNTHETIC:RATIO:ETHBTC'
]

export interface WatchlistEntry {
  key: MarketKey
  symbol: SymbolInfo
  addedAt: number
}

export interface WatchlistGroup {
  id: string
  name: string
  items: WatchlistEntry[]
}

export interface WatchlistState {
  version: 1
  activeGroupId: string
  groups: WatchlistGroup[]
}

export type SortMode = 'manual' | 'price' | 'pct'

type ReadStorage = Pick<Storage, 'getItem' | 'setItem'>

const defaultStorage = (): ReadStorage | undefined => typeof localStorage === 'undefined' ? undefined : localStorage

function symbolFromKey (key: MarketKey): SymbolInfo | null {
  const known = DEFAULT_CRYPTO_SYMBOLS.find(s => toMarketKey(s) === key)
  if (known) return known
  const parsed = parseMarketKey(key)
  return parsed ? { ticker: parsed.ticker, shortName: parsed.ticker, exchange: parsed.exchange } : null
}

function entryOf (symbol: SymbolInfo, addedAt = Date.now()): WatchlistEntry {
  return { key: toMarketKey(symbol), symbol, addedAt }
}

function migrate (storage: ReadStorage | undefined): WatchlistState {
  let keys: unknown = DEFAULT_FAVS
  try {
    const raw = storage?.getItem(LEGACY_FAV_STORAGE_KEY)
    if (raw !== null && raw !== undefined) keys = JSON.parse(raw)
  } catch {
    // 손상된 값은 기본 목록으로 대체
  }
  const list = Array.isArray(keys) ? keys : DEFAULT_FAVS
  const items: WatchlistEntry[] = []
  for (const key of new Set(list)) {
    const symbol = typeof key === 'string' ? symbolFromKey(key as MarketKey) : null
    if (symbol) items.push(entryOf(symbol))
  }
  return { version: 1, activeGroupId: 'default', groups: [{ id: 'default', name: '관심종목', items }] }
}

export function isValidWatchlistState (value: any): value is WatchlistState {
  return value?.version === 1 && Array.isArray(value.groups) && value.groups.length > 0 &&
    value.groups.every((g: any) => typeof g?.id === 'string' && Array.isArray(g.items) &&
      g.items.every((i: any) => typeof i?.key === 'string' && typeof i.symbol?.ticker === 'string'))
}

export function saveWatchlists (state: WatchlistState, storage = defaultStorage()): void {
  try {
    storage?.setItem(WATCHLIST_STORAGE_KEY, JSON.stringify(state))
  } catch {
    // 저장 용량 초과
  }
}

/** 저장본이 있으면 빈 목록도 그대로 둔다. 없을 때만 이전 즐겨찾기를 옮긴다 (이전 키는 남긴다) */
export function loadWatchlists (storage = defaultStorage()): WatchlistState {
  try {
    const raw = storage?.getItem(WATCHLIST_STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw)
      if (isValidWatchlistState(parsed)) return parsed
    }
  } catch {
    // 손상된 저장본은 다시 만든다
  }
  const state = migrate(storage)
  saveWatchlists(state, storage)
  return state
}

export function activeGroup (state: WatchlistState): WatchlistGroup {
  return state.groups.find(g => g.id === state.activeGroupId) ?? state.groups[0]
}

function updateActive (state: WatchlistState, update: (items: WatchlistEntry[]) => WatchlistEntry[]): WatchlistState {
  const id = activeGroup(state).id
  return { ...state, groups: state.groups.map(g => g.id === id ? { ...g, items: update(g.items) } : g) }
}

export function hasSymbol (state: WatchlistState, symbol: SymbolInfo): boolean {
  const key = toMarketKey(symbol)
  return activeGroup(state).items.some(i => i.key === key)
}

export function addSymbol (state: WatchlistState, symbol: SymbolInfo, now = Date.now()): WatchlistState {
  if (hasSymbol(state, symbol)) return state
  return updateActive(state, items => [...items, entryOf(symbol, now)])
}

export function removeSymbol (state: WatchlistState, key: MarketKey): WatchlistState {
  return updateActive(state, items => items.filter(i => i.key !== key))
}

export function toggleSymbol (state: WatchlistState, symbol: SymbolInfo): WatchlistState {
  return hasSymbol(state, symbol) ? removeSymbol(state, toMarketKey(symbol)) : addSymbol(state, symbol)
}

export function moveSymbol (state: WatchlistState, key: MarketKey, delta: -1 | 1): WatchlistState {
  return updateActive(state, items => {
    const from = items.findIndex(i => i.key === key)
    const to = from + delta
    if (from < 0 || to < 0 || to >= items.length) return items
    const next = [...items]
    ;[next[from], next[to]] = [next[to], next[from]]
    return next
  })
}

export function createGroup (state: WatchlistState, name: string, id = `g${Date.now().toString(36)}`): WatchlistState {
  const trimmed = name.trim()
  if (!trimmed) return state
  return { ...state, activeGroupId: id, groups: [...state.groups, { id, name: trimmed, items: [] }] }
}

export function renameGroup (state: WatchlistState, id: string, name: string): WatchlistState {
  const trimmed = name.trim()
  if (!trimmed) return state
  return { ...state, groups: state.groups.map(g => g.id === id ? { ...g, name: trimmed } : g) }
}

export function deleteGroup (state: WatchlistState, id: string): WatchlistState {
  if (state.groups.length <= 1) return state
  const groups = state.groups.filter(g => g.id !== id)
  return { ...state, groups, activeGroupId: state.activeGroupId === id ? groups[0].id : state.activeGroupId }
}

export function setActiveGroup (state: WatchlistState, id: string): WatchlistState {
  return state.groups.some(g => g.id === id) ? { ...state, activeGroupId: id } : state
}

/** 이전 즐겨찾기에서 옮겨 온 항목의 정밀도·이름을 카탈로그 값으로 채운다 */
export function hydrateSymbols (state: WatchlistState, catalog: Map<string, SymbolInfo>): WatchlistState {
  let changed = false
  const groups = state.groups.map(g => ({
    ...g,
    items: g.items.map(item => {
      const symbol = catalog.get(item.key)
      if (!symbol || item.symbol.pricePrecision !== undefined) return item
      changed = true
      return { ...item, symbol }
    })
  }))
  return changed ? { ...state, groups } : state
}

export function sortSymbols (
  symbols: SymbolInfo[],
  mode: SortMode,
  ticks: Partial<Record<string, { price: number, pct24h: number }>>
): SymbolInfo[] {
  if (mode === 'manual') return symbols
  const value = (s: SymbolInfo): number => {
    const tick = ticks[toMarketKey(s)]
    return tick ? (mode === 'price' ? tick.price : tick.pct24h) : -Infinity
  }
  return [...symbols].sort((a, b) => {
    const [x, y] = [value(a), value(b)]
    return x === y ? 0 : y - x
  })
}
