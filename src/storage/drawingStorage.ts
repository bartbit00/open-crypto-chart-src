import { KLineData, Overlay, OverlayCreate, OverlayMode } from 'klinecharts'
import { Period, SymbolInfo } from '../types'

export interface SavedDrawingPoint {
  rawTimestamp: number
  value: number
}

export interface SavedDrawing {
  id: string
  name: string
  groupId?: string
  lock?: boolean
  visible?: boolean
  mode?: OverlayMode
  points: SavedDrawingPoint[]
  styles?: Record<string, any>
  extendData?: any
}

export interface WorkspaceState {
  symbol?: SymbolInfo
  period?: Period
  mainIndicators?: string[]
  subIndicators?: string[]
  theme?: string
  locale?: string
  timezone?: string
}

const DEFAULT_PREFIX = 'open-crypto-chart'

export function getDrawingStorageKey (storageKey: string | undefined, symbol: Pick<SymbolInfo, 'exchange' | 'ticker'>): string {
  const prefix = storageKey && storageKey.trim().length > 0 ? storageKey.trim() : DEFAULT_PREFIX
  const ex = symbol.exchange ?? 'BINANCE_PERP'
  const ticker = symbol.ticker.replace(/\.P$/i, '').toUpperCase()
  return `${prefix}:drawings:${ex}:${ticker}`
}

export function getWorkspaceStorageKey (storageKey?: string): string {
  const prefix = storageKey && storageKey.trim().length > 0 ? storageKey.trim() : DEFAULT_PREFIX
  return `${prefix}:workspace`
}

export function snapTimestampToBars (rawTimestamp: number, bars: KLineData[]): number {
  if (!bars || bars.length === 0) return rawTimestamp
  if (rawTimestamp <= bars[0].timestamp) return bars[0].timestamp
  const lastTs = bars[bars.length - 1].timestamp
  if (rawTimestamp >= lastTs) return lastTs

  let lo = 0
  let hi = bars.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const ts = bars[mid].timestamp
    if (ts === rawTimestamp) return ts
    if (ts < rawTimestamp) {
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return bars[Math.max(0, hi)].timestamp
}

export function serializeOverlay (
  overlay: Pick<Overlay, 'id' | 'name' | 'groupId' | 'lock' | 'visible' | 'mode' | 'points' | 'styles' | 'extendData'>,
  previousSaved?: SavedDrawing,
  currentBars: KLineData[] = []
): SavedDrawing | null {
  if (!overlay.points || overlay.points.length === 0) return null
  const points: SavedDrawingPoint[] = []

  for (let i = 0; i < overlay.points.length; i += 1) {
    const pt = overlay.points[i]
    if (typeof pt.value !== 'number' || !Number.isFinite(pt.value)) continue
    const ts = typeof pt.timestamp === 'number' && Number.isFinite(pt.timestamp) ? pt.timestamp : 0
    if (ts <= 0) continue

    const prevPt = previousSaved?.points?.[i]
    let rawTimestamp = ts
    if (prevPt && currentBars.length > 0) {
      const snappedPrev = snapTimestampToBars(prevPt.rawTimestamp, currentBars)
      if (snappedPrev === ts && Math.abs(prevPt.value - pt.value) < 1e-12) {
        rawTimestamp = prevPt.rawTimestamp
      }
    } else if (prevPt && prevPt.rawTimestamp === ts) {
      rawTimestamp = prevPt.rawTimestamp
    }

    points.push({
      rawTimestamp,
      value: pt.value
    })
  }

  if (points.length === 0) return null

  return {
    id: overlay.id,
    name: overlay.name,
    groupId: overlay.groupId,
    lock: overlay.lock,
    visible: overlay.visible,
    mode: overlay.mode,
    points,
    styles: overlay.styles ? JSON.parse(JSON.stringify(overlay.styles)) : undefined,
    extendData: overlay.extendData !== undefined ? JSON.parse(JSON.stringify(overlay.extendData)) : undefined
  }
}

export function toOverlayCreate (saved: SavedDrawing, currentBars: KLineData[] = []): OverlayCreate {
  return {
    id: saved.id,
    name: saved.name,
    groupId: saved.groupId ?? 'drawing_tools',
    lock: saved.lock ?? false,
    visible: saved.visible ?? true,
    mode: saved.mode ?? ('normal' as OverlayMode),
    points: saved.points.map(pt => ({
      timestamp: snapTimestampToBars(pt.rawTimestamp, currentBars),
      value: pt.value
    })),
    styles: saved.styles,
    extendData: saved.extendData
  }
}

function getSafeStorage (storage?: Storage): Storage | null {
  if (storage) return storage
  try {
    return typeof window !== 'undefined' ? window.localStorage : null
  } catch {
    return null
  }
}

export function saveDrawingsToStorage (
  storageKey: string | undefined,
  symbol: Pick<SymbolInfo, 'exchange' | 'ticker'>,
  drawings: SavedDrawing[],
  storage?: Storage
): boolean {
  const store = getSafeStorage(storage)
  if (!store) return false
  try {
    const key = getDrawingStorageKey(storageKey, symbol)
    store.setItem(key, JSON.stringify(drawings))
    return true
  } catch {
    // 저장 용량 초과
    return false
  }
}

export function loadDrawingsFromStorage (
  storageKey: string | undefined,
  symbol: Pick<SymbolInfo, 'exchange' | 'ticker'>,
  storage?: Storage
): SavedDrawing[] {
  const store = getSafeStorage(storage)
  if (!store) return []
  try {
    const raw = store.getItem(getDrawingStorageKey(storageKey, symbol))
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

export function exportDrawingsJson (drawings: SavedDrawing[], symbol?: Pick<SymbolInfo, 'exchange' | 'ticker'>): string {
  return JSON.stringify({
    version: 1,
    exportedAt: new Date().toISOString(),
    symbol: symbol ? { exchange: symbol.exchange, ticker: symbol.ticker } : undefined,
    drawings
  }, null, 2)
}

export function parseImportedDrawingsJson (jsonStr: string): SavedDrawing[] {
  const parsed = JSON.parse(jsonStr)
  const list = Array.isArray(parsed) ? parsed : parsed?.drawings
  if (!Array.isArray(list)) {
    throw new Error('올바른 작도 JSON 형식이 아닙니다.')
  }
  return list
    .filter((d: any) => d && typeof d.name === 'string' && Array.isArray(d.points) && d.points.length > 0)
    .map((d: any, idx: number) => ({
      id: typeof d.id === 'string' && d.id ? d.id : `imported_${Date.now()}_${idx}`,
      name: d.name,
      groupId: d.groupId ?? 'drawing_tools',
      lock: Boolean(d.lock),
      visible: d.visible !== false,
      mode: d.mode ?? ('normal' as OverlayMode),
      points: d.points
        .filter((p: any) => typeof p?.rawTimestamp === 'number' && typeof p?.value === 'number')
        .map((p: any) => ({ rawTimestamp: p.rawTimestamp, value: p.value })),
      styles: d.styles,
      extendData: d.extendData
    }))
    .filter((d: SavedDrawing) => d.points.length > 0)
}

export function saveWorkspaceState (storageKey: string | undefined, state: WorkspaceState, storage?: Storage): void {
  const store = getSafeStorage(storage)
  if (!store) return
  try {
    store.setItem(getWorkspaceStorageKey(storageKey), JSON.stringify(state))
  } catch {
    // ignore
  }
}

export function loadWorkspaceState (storageKey?: string, storage?: Storage): WorkspaceState | null {
  const store = getSafeStorage(storage)
  if (!store) return null
  try {
    const raw = store.getItem(getWorkspaceStorageKey(storageKey))
    if (!raw) return null
    return JSON.parse(raw) as WorkspaceState
  } catch {
    return null
  }
}
