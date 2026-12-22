import {
  LayoutPreset,
  LAYOUTS_KEY,
  normalizePresets,
  normalizeWorkspace,
  WORKSPACE_V2_KEY,
  WorkspaceV2
} from '../app/stores/workspaceStore'
import { AlertV2, ALERTS_KEY, convertV1Alert, isAlertV2, readAlertData } from '../alerts/alertStore'
import { TELEGRAM_KEY } from '../alerts/channels/telegram'
import { isValidWatchlistState, WATCHLIST_STORAGE_KEY, WatchlistState } from '../app/stores/watchlistStore'
import { isKnownExchange } from '../datafeed/marketKey'
import { sanitizeJson } from '../plugins/shareValidation'
import { PriceAlertItem } from '../types'
import { SavedDrawing } from './drawingStorage'
import { mergeDrawingLists } from './drawingSync'
import {
  INDICATOR_TEMPLATES_KEY,
  IndicatorTemplatePreset,
  loadIndicatorTemplates,
  MAX_INDICATOR_TEMPLATES,
  normalizeIndicatorTemplates
} from './indicatorTemplates'

export const BACKUP_MAX_BYTES = 10 * 1024 * 1024
export const PRE_RESTORE_KEY = 'oc:backup:pre-restore'
/** GitHub 토큰이 든 키. githubGistSync와의 순환 import를 피해 여기 둔다 */
export const GITHUB_SYNC_KEY = 'oc:github-sync:v1'
/** 비밀값이 든 키. 백업에 담지도, 복원으로 덮어쓰지도 않는다 */
export const NEVER_BACKUP_KEYS: readonly string[] = [TELEGRAM_KEY, GITHUB_SYNC_KEY]

export interface BackupFile {
  app: 'open-crypto-chart'
  type: 'backup'
  version: 1
  exportedAt: string
  workspace: WorkspaceV2 | null
  layouts: LayoutPreset[]
  watchlists: WatchlistState | null
  alerts: PriceAlertItem[]
  /** 이전 백업에는 없다. 있으면 `alerts`(v1 원본) 대신 이것을 알람으로 쓴다 */
  alertsV2?: AlertV2[]
  /** 키는 `거래소:티커` */
  drawings: Record<string, SavedDrawing[]>
  /** 이전 백업에는 없다 */
  indicatorTemplates?: IndicatorTemplatePreset[]
}

const drawingPrefix = (prefix: string): string => `${prefix}:drawings:`
const alertKey = (prefix: string): string => `${prefix}:alerts`

function readJson (storage: Storage, key: string): any {
  try {
    const raw = storage.getItem(key)
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

export function createBackup (prefix: string, storage: Storage = localStorage): BackupFile {
  const drawings: Record<string, SavedDrawing[]> = {}
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i)
    if (!key?.startsWith(drawingPrefix(prefix)) || NEVER_BACKUP_KEYS.includes(key)) continue
    const list = readJson(storage, key)
    if (Array.isArray(list) && list.length > 0) drawings[key.slice(drawingPrefix(prefix).length)] = list
  }
  const watchlists = readJson(storage, WATCHLIST_STORAGE_KEY)
  const alerts = readJson(storage, alertKey(prefix))
  return {
    app: 'open-crypto-chart',
    type: 'backup',
    version: 1,
    exportedAt: new Date().toISOString(),
    workspace: normalizeWorkspace(readJson(storage, WORKSPACE_V2_KEY)),
    layouts: normalizePresets(readJson(storage, LAYOUTS_KEY)),
    watchlists: isValidWatchlistState(watchlists) ? watchlists : null,
    alerts: Array.isArray(alerts) ? alerts : [],
    alertsV2: readAlertData(storage, prefix).alerts,
    drawings,
    indicatorTemplates: loadIndicatorTemplates(storage)
  }
}

function isAlert (a: any): a is PriceAlertItem {
  return typeof a?.id === 'string' && typeof a.ticker === 'string' && typeof a.exchange === 'string' &&
    (a.condition === 'above' || a.condition === 'below') && Number.isFinite(a.targetPrice)
}

function isDrawing (d: any): d is SavedDrawing {
  return typeof d?.id === 'string' && typeof d.name === 'string' && Array.isArray(d.points) && d.points.length > 0 &&
    d.points.every((p: any) => Number.isFinite(p?.rawTimestamp) && Number.isFinite(p?.value))
}

const isIndicatorList = (list: any): boolean => Array.isArray(list) && list.every((i: any) =>
  typeof i?.name === 'string' && i.name !== '' &&
  (i.calcParams === undefined || (Array.isArray(i.calcParams) && i.calcParams.every((n: unknown) => Number.isFinite(n)))))

const isTemplate = (t: any): boolean => typeof t?.id === 'string' && typeof t.name === 'string' && t.name !== '' &&
  isIndicatorList(t.state?.main) && isIndicatorList(t.state?.sub)

/** 하나라도 어긋나면 아무것도 복원하지 않도록 전체를 먼저 검사한다 */
export function parseBackup (text: string): BackupFile {
  if (text.length > BACKUP_MAX_BYTES) throw new Error('백업 파일이 너무 큽니다')
  let data: any
  try {
    // 사용자 본인 데이터라 긴 메모와 깊은 배치 구조를 허용한다
    data = sanitizeJson(JSON.parse(text), { depth: 16, text: 100_000 })
  } catch {
    throw new Error('백업 파일이 손상되었습니다')
  }
  if (data?.app !== 'open-crypto-chart' || data.type !== 'backup' || data.version !== 1) {
    throw new Error('OPEN CRYPTO 백업 파일이 아닙니다')
  }
  const workspace = data.workspace === null ? null : normalizeWorkspace(data.workspace)
  if (data.workspace !== null && !workspace) throw new Error('워크스페이스 형식이 올바르지 않습니다')
  if (data.watchlists !== null && !isValidWatchlistState(data.watchlists)) throw new Error('관심종목 형식이 올바르지 않습니다')
  if (!Array.isArray(data.layouts)) throw new Error('배치 형식이 올바르지 않습니다')
  if (!Array.isArray(data.alerts) || !data.alerts.every(isAlert)) throw new Error('알람 형식이 올바르지 않습니다')
  if (data.alertsV2 !== undefined && (!Array.isArray(data.alertsV2) || !data.alertsV2.every(isAlertV2))) {
    throw new Error('알람 형식이 올바르지 않습니다')
  }
  if (typeof data.drawings !== 'object' || data.drawings === null || Array.isArray(data.drawings)) throw new Error('작도 형식이 올바르지 않습니다')
  for (const [key, list] of Object.entries(data.drawings)) {
    const exchange = key.split(':')[0]
    if (!isKnownExchange(exchange) || !Array.isArray(list) || !list.every(isDrawing)) {
      throw new Error('작도 형식이 올바르지 않습니다')
    }
  }
  if (data.indicatorTemplates !== undefined &&
    (!Array.isArray(data.indicatorTemplates) || !data.indicatorTemplates.every(isTemplate))) {
    throw new Error('지표 템플릿 형식이 올바르지 않습니다')
  }
  return { ...data, workspace, layouts: normalizePresets(data.layouts) }
}

/**
 * 설정·배치·관심종목은 백업 값으로 바꾸고, 작도·알람·지표 템플릿은 현재 것을 남긴 채 합친다(같은 id는 백업 우선).
 * 도중에 저장이 실패하면 바꾼 키를 모두 되돌린다.
 */
export function restoreBackup (backup: BackupFile, prefix: string, storage: Storage = localStorage): void {
  const writes = new Map<string, string>()
  if (backup.workspace) writes.set(WORKSPACE_V2_KEY, JSON.stringify(backup.workspace))
  writes.set(LAYOUTS_KEY, JSON.stringify(backup.layouts))
  if (backup.watchlists) writes.set(WATCHLIST_STORAGE_KEY, JSON.stringify(backup.watchlists))

  const currentAlerts: PriceAlertItem[] = readJson(storage, alertKey(prefix)) ?? []
  const restoredIds = new Set(backup.alerts.map(a => a.id))
  writes.set(alertKey(prefix), JSON.stringify([...backup.alerts, ...currentAlerts.filter(a => !restoredIds.has(a.id))]))

  const current = readAlertData(storage, prefix)
  const incoming = backup.alertsV2 ?? backup.alerts.map(convertV1Alert)
  const incomingIds = new Set(incoming.map(a => a.id))
  writes.set(ALERTS_KEY, JSON.stringify({
    version: 2,
    migrated: Array.from(new Set([...current.migrated, prefix])),
    alerts: [...incoming, ...current.alerts.filter(a => !incomingIds.has(a.id))]
  }))

  for (const [suffix, list] of Object.entries(backup.drawings)) {
    const key = drawingPrefix(prefix) + suffix
    const current = readJson(storage, key)
    // base가 비어 있으면 병합은 "현재 항목 유지 + 백업 항목 우선"이 된다
    writes.set(key, JSON.stringify(mergeDrawingLists([], Array.isArray(current) ? current : [], list)))
  }

  if (backup.indicatorTemplates) {
    const incomingTemplates = normalizeIndicatorTemplates(backup.indicatorTemplates)
    const kept = loadIndicatorTemplates(storage)
      .filter(t => !incomingTemplates.some(i => i.id === t.id || i.name === t.name))
    writes.set(INDICATOR_TEMPLATES_KEY, JSON.stringify([...incomingTemplates, ...kept].slice(0, MAX_INDICATOR_TEMPLATES)))
  }

  NEVER_BACKUP_KEYS.forEach(key => writes.delete(key))

  const previous = new Map<string, string | null>()
  for (const key of writes.keys()) previous.set(key, storage.getItem(key))
  try {
    storage.setItem(PRE_RESTORE_KEY, JSON.stringify({ savedAt: Date.now(), values: Object.fromEntries(previous) }))
  } catch {
    // 스냅샷 공간이 없어도 아래 메모리 롤백은 동작한다
    storage.removeItem(PRE_RESTORE_KEY)
  }

  try {
    for (const [key, value] of writes) storage.setItem(key, value)
  } catch {
    for (const key of previous.keys()) storage.removeItem(key)
    for (const [key, value] of previous) {
      if (value !== null) storage.setItem(key, value)
    }
    throw new Error('저장 공간이 부족해 복원하지 못했습니다. 기존 데이터는 그대로입니다')
  }
}
