import { ColorPreset, IndicatorState, Period, PriceAxisType, SymbolInfo } from '../../types'
import { DEFAULT_CRYPTO_SYMBOLS } from '../../datafeed/defaultSymbols'
import { toMarketKey } from '../../datafeed/marketKey'
import { loadWorkspaceState, WorkspaceState } from '../../storage/drawingStorage'

export type { ColorPreset, IndicatorState }
export type LayoutMode = '1' | '2h' | '2v' | '3' | '4' | '6' | '8'

export interface PaneState {
  symbol: SymbolInfo
  period: Period
  mainIndicators: IndicatorState[]
  subIndicators: IndicatorState[]
  yAxisType: PriceAxisType
  candleType?: string
}

export interface SyncOptions {
  symbol: boolean
  period: boolean
  crosshair: boolean
}

export interface WorkspaceV2 {
  version: 2
  layout: LayoutMode
  activePane: number
  maximizedPane: number | null
  sync: SyncOptions
  panes: PaneState[] // 항상 8칸 보관, layout에 따라 앞에서부터 1/2/3/4/6/8칸 표시
  theme: string
  timezone: string
  colorPreset: ColorPreset
  ui: { watchlistOpen: boolean, drawingBar: boolean, sidebarTab: 'watch' | 'alerts' }
}

export interface LayoutPreset {
  id: string
  name: string
  layout: LayoutMode
  sync: SyncOptions
  panes: PaneState[]
}

export const WORKSPACE_V2_KEY = 'oc:workspace:v2'
export const WORKSPACE_CORRUPT_KEY = 'oc:workspace:v2:corrupt'
export const LAYOUTS_KEY = 'oc:layouts:v1'
export const PANE_COUNT = 8
export const MAX_LAYOUT_PRESETS = 8

export const LAYOUT_PANE_COUNT: Record<LayoutMode, number> = { 1: 1, '2h': 2, '2v': 2, 3: 3, 4: 4, 6: 6, 8: 8 }
export const LAYOUT_MODES: LayoutMode[] = ['1', '2h', '2v', '3', '4', '6', '8']

export const DEFAULT_PERIODS: Period[] = [
  { multiplier: 15, timespan: 'minute', text: '15m' },
  { multiplier: 4, timespan: 'hour', text: '4H' },
  { multiplier: 1, timespan: 'hour', text: '1H' },
  { multiplier: 1, timespan: 'day', text: '1D' }
]

const TIMESPANS = ['minute', 'hour', 'day', 'week', 'month', 'year']
const Y_AXIS: PriceAxisType[] = ['normal', 'percentage', 'log']
const CANDLE_TYPES = ['candle_solid', 'candle_stroke', 'candle_up_stroke', 'candle_down_stroke', 'ohlc', 'area']

type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

const browserStorage = (): Storage | undefined => typeof localStorage === 'undefined' ? undefined : localStorage

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value))

export function createDefaultPane (index: number): PaneState {
  return {
    symbol: { ...DEFAULT_CRYPTO_SYMBOLS[0] },
    period: { ...DEFAULT_PERIODS[index % DEFAULT_PERIODS.length] },
    mainIndicators: [{ name: 'WYCKOFF_STRUCT' }],
    subIndicators: [{ name: 'VOL' }],
    yAxisType: 'normal',
    candleType: 'candle_solid'
  }
}

export function createDefaultWorkspace (): WorkspaceV2 {
  return {
    version: 2,
    layout: '1',
    activePane: 0,
    maximizedPane: null,
    sync: { symbol: true, period: false, crosshair: true },
    panes: Array.from({ length: PANE_COUNT }, (_, i) => createDefaultPane(i)),
    theme: 'dark',
    timezone: 'Asia/Seoul',
    colorPreset: 'global',
    ui: { watchlistOpen: true, drawingBar: true, sidebarTab: 'watch' }
  }
}

const isSymbol = (s: any): s is SymbolInfo => typeof s?.ticker === 'string' && s.ticker.length > 0
const isPeriod = (p: any): p is Period => Number.isFinite(p?.multiplier) && p.multiplier > 0 && TIMESPANS.includes(p.timespan) && typeof p.text === 'string'

function normalizeIndicators (value: unknown, fallback: IndicatorState[]): IndicatorState[] {
  if (!Array.isArray(value)) return clone(fallback)
  const seen = new Set<string>()
  const out: IndicatorState[] = []
  for (const item of value as any[]) {
    if (typeof item?.name !== 'string' || !item.name || seen.has(item.name)) continue
    seen.add(item.name)
    const state: IndicatorState = { name: item.name }
    if (Array.isArray(item.calcParams) && item.calcParams.every((n: unknown) => Number.isFinite(n))) state.calcParams = [...item.calcParams]
    if (item.visible === false) state.visible = false
    out.push(state)
  }
  return out
}

function normalizePane (value: any, index: number): PaneState {
  const base = createDefaultPane(index)
  return {
    symbol: isSymbol(value?.symbol) ? value.symbol : base.symbol,
    period: isPeriod(value?.period) ? value.period : base.period,
    mainIndicators: normalizeIndicators(value?.mainIndicators, base.mainIndicators),
    subIndicators: normalizeIndicators(value?.subIndicators, base.subIndicators),
    yAxisType: Y_AXIS.includes(value?.yAxisType) ? value.yAxisType : 'normal',
    candleType: CANDLE_TYPES.includes(value?.candleType) ? value.candleType : 'candle_solid'
  }
}

const normalizePanes = (value: unknown): PaneState[] =>
  Array.from({ length: PANE_COUNT }, (_, i) => normalizePane(Array.isArray(value) ? value[i] : undefined, i))

const normalizeSync = (value: any): SyncOptions => ({
  symbol: value?.symbol !== false,
  period: value?.period === true,
  crosshair: value?.crosshair !== false
})

/** 분할 수에 맞춰 활성·최대화 패널 번호를 보정한다 */
export function clampFocus (ws: WorkspaceV2): WorkspaceV2 {
  const count = LAYOUT_PANE_COUNT[ws.layout]
  const activePane = Number.isInteger(ws.activePane) ? Math.min(count - 1, Math.max(0, ws.activePane)) : 0
  const max = ws.maximizedPane
  const maximizedPane = count > 1 && typeof max === 'number' && Number.isInteger(max) && max >= 0 && max < count ? max : null
  return { ...ws, activePane: maximizedPane ?? activePane, maximizedPane }
}

export function normalizeWorkspace (raw: any): WorkspaceV2 | null {
  if (raw?.version !== 2 || !Array.isArray(raw.panes)) return null
  const base = createDefaultWorkspace()
  return clampFocus({
    version: 2,
    layout: LAYOUT_MODES.includes(raw.layout) ? raw.layout : '1',
    activePane: raw.activePane,
    maximizedPane: raw.maximizedPane ?? null,
    sync: normalizeSync(raw.sync),
    panes: normalizePanes(raw.panes),
    theme: raw.theme === 'light' ? 'light' : 'dark',
    timezone: typeof raw.timezone === 'string' && raw.timezone ? raw.timezone : base.timezone,
    colorPreset: raw.colorPreset === 'korean' ? 'korean' : 'global',
    ui: {
      watchlistOpen: raw.ui?.watchlistOpen !== false,
      drawingBar: raw.ui?.drawingBar !== false,
      sidebarTab: raw.ui?.sidebarTab === 'alerts' ? 'alerts' : 'watch'
    }
  })
}

export function migrateV1 (v1: WorkspaceState): WorkspaceV2 {
  const ws = createDefaultWorkspace()
  const main = Array.isArray(v1.mainIndicators) ? v1.mainIndicators.map(name => ({ name })) : undefined
  const sub = Array.isArray(v1.subIndicators) ? v1.subIndicators.map(name => ({ name })) : undefined
  // v1은 지표를 모든 패널이 공유하고, 종목은 같고 시간봉만 달랐다
  ws.panes = ws.panes.map((pane, i) => normalizePane({
    ...pane,
    symbol: v1.symbol ?? pane.symbol,
    period: i === 0 ? v1.period ?? pane.period : pane.period,
    mainIndicators: main ?? pane.mainIndicators,
    subIndicators: sub ?? pane.subIndicators
  }, i))
  if (v1.theme === 'light') ws.theme = 'light'
  if (v1.timezone) ws.timezone = v1.timezone
  return ws
}

/** v2 → (손상 시 원문을 따로 남기고) v1 → 기본값 순으로 복구한다. v1 키는 지우지 않는다 */
export function loadWorkspace (legacyPrefix: string, storage: KeyValueStorage | undefined = browserStorage()): WorkspaceV2 {
  if (!storage) return createDefaultWorkspace()
  let raw: string | null = null
  try {
    raw = storage.getItem(WORKSPACE_V2_KEY)
    if (raw) {
      const ws = normalizeWorkspace(JSON.parse(raw))
      if (ws) return ws
    }
  } catch {
    // 아래에서 복구
  }
  if (raw) {
    try {
      storage.setItem(WORKSPACE_CORRUPT_KEY, raw)
    } catch {
      // 용량 초과면 보관을 포기한다
    }
  }
  const v1 = loadWorkspaceState(legacyPrefix, storage as Storage)
  return v1 && typeof v1 === 'object' ? migrateV1(v1) : createDefaultWorkspace()
}

export function saveWorkspace (ws: WorkspaceV2, storage: KeyValueStorage | undefined = browserStorage()): boolean {
  if (!storage) return false
  const text = JSON.stringify(ws)
  try {
    storage.setItem(WORKSPACE_V2_KEY, text)
    return true
  } catch {
    try {
      storage.removeItem(WORKSPACE_CORRUPT_KEY)
      storage.setItem(WORKSPACE_V2_KEY, text)
      return true
    } catch {
      return false
    }
  }
}

export function createDebouncedSaver<T> (save: (value: T) => void, delay = 300) {
  let timer: ReturnType<typeof setTimeout> | null = null
  let pending: { value: T } | null = null
  const stop = (): void => {
    if (timer) clearTimeout(timer)
    timer = null
  }
  const flush = (): void => {
    stop()
    const next = pending
    pending = null
    if (next) save(next.value)
  }
  return {
    schedule (value: T): void {
      pending = { value }
      stop()
      timer = setTimeout(flush, delay)
    },
    flush,
    cancel (): void {
      stop()
      pending = null
    }
  }
}

export function setLayout (ws: WorkspaceV2, layout: LayoutMode): WorkspaceV2 {
  return clampFocus({ ...ws, layout })
}

export function focusPane (ws: WorkspaceV2, index: number): WorkspaceV2 {
  if (index === ws.activePane) return ws
  return clampFocus({ ...ws, activePane: index, maximizedPane: ws.maximizedPane === null ? null : index })
}

export function toggleMaximize (ws: WorkspaceV2, index: number): WorkspaceV2 {
  if (LAYOUT_PANE_COUNT[ws.layout] === 1) return ws
  return clampFocus({ ...ws, activePane: index, maximizedPane: ws.maximizedPane === index ? null : index })
}

export const samePeriod = (a: Period, b: Period): boolean => a.multiplier === b.multiplier && a.timespan === b.timespan

/** 패널 하나의 변경을 반영하고, 종목·주기가 바뀐 경우 동기화 설정에 따라 나머지에도 적용한다 */
export function applyPaneChange (
  ws: WorkspaceV2,
  index: number,
  next: PaneState,
  changed: { symbol?: boolean, period?: boolean }
): WorkspaceV2 {
  const panes = ws.panes.map((pane, i) => {
    if (i === index) return next
    let out = pane
    if (changed.symbol && ws.sync.symbol && toMarketKey(out.symbol) !== toMarketKey(next.symbol)) out = { ...out, symbol: next.symbol }
    if (changed.period && ws.sync.period && !samePeriod(out.period, next.period)) out = { ...out, period: next.period }
    return out
  })
  return { ...ws, panes }
}

/** 동기화를 켜는 순간 활성 패널 값을 모든 패널에 맞춘다 */
export function setSync (ws: WorkspaceV2, key: keyof SyncOptions, value: boolean): WorkspaceV2 {
  const next = { ...ws, sync: { ...ws.sync, [key]: value } }
  if (!value || key === 'crosshair') return next
  return applyPaneChange(next, ws.activePane, ws.panes[ws.activePane], { [key]: true })
}

export function normalizePreset (raw: any): LayoutPreset | null {
  if (typeof raw?.id !== 'string' || typeof raw.name !== 'string' || !raw.name.trim()) return null
  if (!LAYOUT_MODES.includes(raw.layout) || !Array.isArray(raw.panes)) return null
  return { id: raw.id, name: raw.name, layout: raw.layout, sync: normalizeSync(raw.sync), panes: normalizePanes(raw.panes) }
}

export function normalizePresets (raw: unknown): LayoutPreset[] {
  if (!Array.isArray(raw)) return []
  return raw.map(normalizePreset).filter((p): p is LayoutPreset => p !== null).slice(0, MAX_LAYOUT_PRESETS)
}

export function loadLayoutPresets (storage: KeyValueStorage | undefined = browserStorage()): LayoutPreset[] {
  try {
    return normalizePresets(JSON.parse(storage?.getItem(LAYOUTS_KEY) ?? '[]'))
  } catch {
    return []
  }
}

export function saveLayoutPresets (list: LayoutPreset[], storage: KeyValueStorage | undefined = browserStorage()): boolean {
  if (!storage) return false
  try {
    storage.setItem(LAYOUTS_KEY, JSON.stringify(list))
    return true
  } catch {
    return false
  }
}

const presetId = (): string => `l${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`

/** 8개가 차 있거나 이름이 비면 null */
export function addLayoutPreset (
  list: LayoutPreset[],
  name: string,
  source: Pick<WorkspaceV2, 'layout' | 'sync' | 'panes'>,
  id = presetId()
): LayoutPreset[] | null {
  const trimmed = name.trim().slice(0, 40)
  if (!trimmed || list.length >= MAX_LAYOUT_PRESETS) return null
  return [...list, { id, name: trimmed, layout: source.layout, sync: { ...source.sync }, panes: clone(source.panes) }]
}

export function renameLayoutPreset (list: LayoutPreset[], id: string, name: string): LayoutPreset[] {
  const trimmed = name.trim().slice(0, 40)
  return trimmed ? list.map(p => p.id === id ? { ...p, name: trimmed } : p) : list
}

export function deleteLayoutPreset (list: LayoutPreset[], id: string): LayoutPreset[] {
  return list.filter(p => p.id !== id)
}

/** 기본 배치 3종. 종목을 고정하지 않는 배치는 현재 활성 패널을 따른다 */
export function builtinPresets (ws: WorkspaceV2): LayoutPreset[] {
  const current = ws.panes[ws.activePane]
  const bySymbol = (key: string): SymbolInfo => ({ ...DEFAULT_CRYPTO_SYMBOLS.find(s => toMarketKey(s) === key)! })
  const fill = (make: (i: number) => Partial<PaneState>): PaneState[] =>
    Array.from({ length: PANE_COUNT }, (_, i) => ({ ...clone(current), ...make(i) }))
  const periods = [DEFAULT_PERIODS[0], DEFAULT_PERIODS[2], DEFAULT_PERIODS[1], DEFAULT_PERIODS[3]]
  const market = ['BINANCE_PERP:BTCUSDT', 'BINANCE_PERP:ETHUSDT', 'SYNTHETIC:KIMP:BTC', 'SYNTHETIC:RATIO:ETHBTC']

  return [
    {
      id: 'builtin:mtf',
      name: '멀티타임프레임 분석',
      layout: '4',
      sync: { symbol: true, period: false, crosshair: true },
      panes: fill(i => ({ period: { ...periods[i % 4] } }))
    },
    {
      id: 'builtin:market',
      name: '시장 한눈에',
      layout: '4',
      sync: { symbol: false, period: false, crosshair: true },
      panes: fill(i => ({ symbol: bySymbol(market[i % 4]), period: { ...DEFAULT_PERIODS[2] }, yAxisType: 'normal' }))
    },
    {
      id: 'builtin:focus',
      name: '집중 1칸',
      layout: '1',
      sync: { ...ws.sync },
      panes: fill(() => ({}))
    }
  ]
}

export function applyLayoutPreset (ws: WorkspaceV2, preset: LayoutPreset): WorkspaceV2 {
  return clampFocus({
    ...ws,
    layout: preset.layout,
    sync: { ...preset.sync },
    panes: normalizePanes(clone(preset.panes)),
    activePane: 0,
    maximizedPane: null
  })
}
