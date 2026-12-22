import { MARKET_EXCHANGES, toMarketKey } from '../datafeed/marketKey'
import { CORE_INDICATORS, CUSTOM_COIN_INDICATORS, DERIVATIVE_SUB_INDICATORS } from '../indicators'
import { getIndicatorPlugin } from './indicatorPlugin'
import { getDrawingStorageKey, loadDrawingsFromStorage, SavedDrawing, saveDrawingsToStorage } from '../storage/drawingStorage'
import { drawingSignature } from '../storage/drawingSync'
import { decodeShareJson, SharedChartPayload, SHARE_MAX_BYTES, ShareSizeError } from './shareChartHelpers'

export const SHARE_MAX_DRAWINGS = 200
export const DRAWING_BACKUP_LIMIT = 10
const MAX_POINTS = 100
const MAX_INDICATORS = 20

const BUILTIN_INDICATORS = [
  'MA', 'EMA', 'SMA', 'BOLL', 'SAR', 'BBI', 'VOL', 'MACD', 'KDJ', 'RSI', 'BIAS', 'BRAR', 'CCI', 'DMI',
  'CR', 'PSY', 'DMA', 'TRIX', 'OBV', 'VR', 'WR', 'MTM', 'EMV', 'ROC', 'PVT', 'AO', 'AVP'
]

export const ALLOWED_INDICATORS: ReadonlySet<string> = new Set([
  ...BUILTIN_INDICATORS, ...CUSTOM_COIN_INDICATORS, ...DERIVATIVE_SUB_INDICATORS, ...CORE_INDICATORS
])

export const ALLOWED_OVERLAYS: ReadonlySet<string> = new Set([
  'horizontalRayLine', 'horizontalSegment', 'horizontalStraightLine', 'verticalRayLine', 'verticalSegment',
  'verticalStraightLine', 'rayLine', 'segment', 'straightLine', 'priceLine', 'priceChannelLine',
  'parallelStraightLine', 'fibonacciLine', 'simpleAnnotation', 'simpleTag',
  'arrow', 'circle', 'rect', 'triangle', 'parallelogram', 'longPosition', 'shortPosition', 'measureRuler',
  'textNote', 'scenarioPath', 'fixedRangeVp', 'fibonacciCircle', 'fibonacciSegment', 'fibonacciSpiral',
  'fibonacciSpeedResistanceFan', 'fibonacciExtension', 'gannBox', 'threeWaves', 'fiveWaves', 'eightWaves',
  'anyWaves', 'abcd', 'xabcd'
])

const TIMESPANS = ['minute', 'hour', 'day', 'week', 'month', 'year']
const MODES = ['normal', 'weak_magnet', 'strong_magnet']
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

export type ShareInspection =
  { ok: true, payload: SharedChartPayload } |
  { ok: false, reason: string }

class Invalid extends Error {}

const fail = (reason: string): never => { throw new Invalid(reason) }

const isRecord = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** 프로토타입 오염 키를 버리고 비유한 숫자·과도한 중첩·긴 문자열은 거부한다 */
export function sanitizeJson (value: unknown, limits = { depth: 8, text: 2000 }, depth = 0): any {
  if (depth > limits.depth) fail('데이터 중첩이 너무 깊습니다')
  if (typeof value === 'number') return Number.isFinite(value) ? value : fail('숫자 값이 올바르지 않습니다')
  if (typeof value === 'string') return value.length <= limits.text ? value : fail('문자열이 너무 깁니다')
  if (value === null || typeof value === 'boolean') return value
  if (Array.isArray(value)) return value.map(v => sanitizeJson(v, limits, depth + 1))
  if (!isRecord(value)) return undefined
  const out: Record<string, any> = {}
  for (const key of Object.keys(value)) {
    if (!FORBIDDEN_KEYS.has(key)) out[key] = sanitizeJson(value[key], limits, depth + 1)
  }
  return out
}

function optionalText (value: unknown, max: number, label: string): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string' || value.length > max) fail(`${label} 값이 올바르지 않습니다`)
  return value as string
}

function optionalPrecision (value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined
  if (!Number.isInteger(value) || (value as number) < 0 || (value as number) > 16) fail('가격 정밀도가 올바르지 않습니다')
  return value as number
}

export function sanitizeDrawing (item: unknown, index: number): SavedDrawing {
  if (!isRecord(item) || typeof item.name !== 'string') fail('작도 형식이 올바르지 않습니다')
  const d = item as Record<string, any>
  if (!ALLOWED_OVERLAYS.has(d.name)) fail('지원하지 않는 작도 종류가 있습니다')
  if (!Array.isArray(d.points) || d.points.length === 0 || d.points.length > MAX_POINTS) fail('작도 좌표가 올바르지 않습니다')
  const points = d.points.map((p: any) => {
    if (!Number.isFinite(p?.rawTimestamp) || p.rawTimestamp <= 0 || !Number.isFinite(p?.value)) fail('작도 좌표가 올바르지 않습니다')
    return { rawTimestamp: p.rawTimestamp as number, value: p.value as number }
  })
  const styles = isRecord(d.styles) ? sanitizeJson(d.styles) : undefined
  const extendData = d.extendData === undefined || d.extendData === null ? undefined : sanitizeJson(d.extendData)
  return {
    id: typeof d.id === 'string' && d.id && d.id.length <= 100 ? d.id : `shared_ov_${Date.now()}_${index}`,
    name: d.name,
    groupId: typeof d.groupId === 'string' && d.groupId.length <= 100 ? d.groupId : 'drawing_tools',
    lock: Boolean(d.lock),
    visible: d.visible !== false,
    mode: MODES.includes(d.mode) ? d.mode : 'normal',
    points,
    styles,
    extendData
  }
}

function indicatorList (value: unknown): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > MAX_INDICATORS) fail('지표 목록이 올바르지 않습니다')
  const list = value as unknown[]
  if (!list.every(name => typeof name === 'string' && (ALLOWED_INDICATORS.has(name) || getIndicatorPlugin(name) !== undefined))) fail('등록되지 않은 지표가 있습니다')
  return Array.from(new Set(list as string[]))
}

export function validateSharePayload (raw: unknown): ShareInspection {
  try {
    if (!isRecord(raw)) fail('공유 데이터 형식이 올바르지 않습니다')
    const data = raw as Record<string, any>
    if (data.v !== 1) fail('지원하지 않는 공유 링크 버전입니다')
    const s = data.s
    const p = data.p
    if (!isRecord(s) || typeof s.ticker !== 'string' || !/^[\p{L}\p{N}:._\-/]{1,40}$/u.test(s.ticker)) fail('종목 정보가 올바르지 않습니다')
    if (s.exchange !== undefined && s.exchange !== null && !(MARKET_EXCHANGES as readonly string[]).includes(s.exchange)) fail('지원하지 않는 거래소입니다')
    if (!isRecord(p) || !TIMESPANS.includes(p.timespan) || !Number.isInteger(p.multiplier) || p.multiplier < 1 || p.multiplier > 10000) {
      fail('지원하지 않는 시간봉입니다')
    }
    const mintick = s.mintick ?? undefined
    if (mintick !== undefined && !(Number.isFinite(mintick) && mintick > 0)) fail('호가 단위가 올바르지 않습니다')
    const drawings = data.d ?? []
    if (!Array.isArray(drawings)) fail('작도 목록이 올바르지 않습니다')
    if (drawings.length > SHARE_MAX_DRAWINGS) fail(`작도가 ${SHARE_MAX_DRAWINGS}개를 넘습니다`)

    return {
      ok: true,
      payload: {
        symbol: {
          ticker: s.ticker,
          shortName: optionalText(s.shortName, 80, '종목명'),
          name: optionalText(s.name, 120, '종목명'),
          exchange: s.exchange ?? undefined,
          pricePrecision: optionalPrecision(s.pricePrecision),
          volumePrecision: optionalPrecision(s.volumePrecision),
          mintick,
          priceCurrency: optionalText(s.priceCurrency, 12, '통화')
        },
        period: {
          multiplier: p.multiplier,
          timespan: p.timespan,
          text: optionalText(p.text, 12, '시간봉 이름') ?? `${p.multiplier}${p.timespan}`
        },
        mainIndicators: indicatorList(data.mi),
        subIndicators: indicatorList(data.si),
        yAxisType: data.y === 'log' || data.y === 'percentage' ? data.y : 'normal',
        drawings: drawings.map(sanitizeDrawing)
      }
    }
  } catch (e) {
    return { ok: false, reason: e instanceof Invalid ? e.message : '공유 데이터 형식이 올바르지 않습니다' }
  }
}

/** 저장소를 건드리지 않고 링크만 검사한다 */
export async function inspectShareToken (token: string): Promise<ShareInspection> {
  try {
    return validateSharePayload(await decodeShareJson(token, SHARE_MAX_BYTES))
  } catch (e) {
    return {
      ok: false,
      reason: e instanceof ShareSizeError ? '공유 데이터가 1MiB를 넘습니다' : '손상된 공유 링크입니다'
    }
  }
}

/** 기존 작도를 그대로 두고 공유 작도를 덧붙인다. id가 겹치면 새 id, 내용까지 같으면 건너뛴다 */
export function mergeSharedDrawings (existing: SavedDrawing[], incoming: SavedDrawing[]): SavedDrawing[] {
  const result = [...existing]
  const byId = new Map(existing.map(d => [d.id, d]))
  let seq = 0
  for (const d of incoming) {
    const clash = byId.get(d.id)
    if (clash && drawingSignature(clash) === drawingSignature(d)) continue
    let id = d.id
    while (byId.has(id)) id = `${d.id}_shared${Date.now().toString(36)}${seq++}`
    const next = { ...d, id }
    byId.set(id, next)
    result.push(next)
  }
  return result
}

export function getDrawingBackupKey (storageKey: string | undefined): string {
  return `${storageKey?.trim() || 'open-crypto-chart'}:drawing-backups`
}

function backupDrawings (storageKey: string | undefined, key: string, storage: Storage): boolean {
  const raw = storage.getItem(key)
  if (raw === null || raw === '[]') return true
  let list: unknown[] = []
  try {
    const parsed = JSON.parse(storage.getItem(getDrawingBackupKey(storageKey)) ?? '[]')
    if (Array.isArray(parsed)) list = parsed
  } catch {
    // 손상된 백업 목록은 새로 만든다
  }
  try {
    storage.setItem(getDrawingBackupKey(storageKey), JSON.stringify([{ key, raw, savedAt: Date.now() }, ...list].slice(0, DRAWING_BACKUP_LIMIT)))
    return true
  } catch {
    return false
  }
}

export type ShareCommit =
  { ok: true, before: SavedDrawing[], after: SavedDrawing[] } |
  { ok: false, reason: string }

/** 사용자가 병합·교체를 고른 뒤에만 부른다. 교체는 백업에 실패하면 아무것도 바꾸지 않는다 */
export function commitSharedDrawings (
  mode: 'merge' | 'replace',
  storageKey: string | undefined,
  payload: SharedChartPayload,
  storage: Storage | undefined = typeof window === 'undefined' ? undefined : window.localStorage
): ShareCommit {
  if (!storage) return { ok: false, reason: '저장소를 사용할 수 없습니다' }
  const before = loadDrawingsFromStorage(storageKey, payload.symbol, storage)
  const after = mergeSharedDrawings(mode === 'merge' ? before : [], payload.drawings)
  if (mode === 'replace' && !backupDrawings(storageKey, getDrawingStorageKey(storageKey, payload.symbol), storage)) {
    return { ok: false, reason: '저장 공간이 부족해 기존 작도를 백업하지 못했습니다' }
  }
  if (!saveDrawingsToStorage(storageKey, payload.symbol, after, storage)) {
    return { ok: false, reason: '저장 공간이 부족합니다' }
  }
  return { ok: true, before, after }
}

export const shareSymbolKey = (payload: SharedChartPayload): string => toMarketKey(payload.symbol)
