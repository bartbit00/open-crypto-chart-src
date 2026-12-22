import { exchangeOf, toMarketKey } from '../datafeed/marketKey'
import type { SavedDrawing } from '../storage/drawingStorage'
import { PriceAlertItem, SymbolInfo } from '../types'
import { lineExtendOf, linePointCount, LinePoint, LineScale, TrendlineSpec, trendlinePriceAt } from './lineValue'

export type AlertDirection = 'cross_up' | 'cross_down' | 'cross_any'
export type AlertRepeat = 'once' | 'every'
export type AlertStatus = 'active' | 'triggered' | 'paused'
export type AlertKind = 'price' | 'trendline'

export interface AlertV2 {
  id: string
  symbolKey: string // MarketKey: 'BINANCE_PERP:BTCUSDT' 등
  ticker: string
  exchange: string
  /** 저장 데이터에 없으면 'price'. 읽을 때 채운다 */
  kind: AlertKind
  direction: AlertDirection
  /** 추세선 알람은 등록·수정 시점의 선 값이다. 판정에는 trendline으로 매번 다시 계산한 값을 쓴다 */
  targetPrice: number
  trendline?: TrendlineSpec
  /** 연결된 작도가 지워진 상태 */
  detached?: boolean
  /** 작도가 되살아나면(실행 취소) 다시 켤지 */
  resumeOnRelink?: boolean
  repeat: AlertRepeat
  cooldownSec: number
  status: AlertStatus
  note?: string
  createdAt: number
  triggeredAt?: number
  lastFiredAt?: number
}

export interface AlertFireLog {
  id: string
  alertId: string
  symbolKey: string
  ticker: string
  targetPrice: number
  triggerPrice: number
  direction: AlertDirection
  kind?: AlertKind
  note?: string
  firedAt: number
}

export interface AlertData {
  version: 2
  /** v1을 이미 옮긴 storageKey. 지운 알람이 원본 키에서 되살아나지 않게 한다 */
  migrated: string[]
  alerts: AlertV2[]
}

export interface NewAlert {
  symbol: Pick<SymbolInfo, 'exchange' | 'ticker'>
  direction: AlertDirection
  targetPrice: number
  repeat?: AlertRepeat
  cooldownSec?: number
  note?: string
  /** 있으면 추세선 알람이다 */
  trendline?: TrendlineSpec
}

export interface DrawingSyncOptions {
  /** 점을 옮겼을 때 다시 읽는 화면의 가격 축 */
  scale: LineScale
  currentPrice?: number
}

export const ALERTS_KEY = 'oc:alerts:v2'
export const ALERT_FIRES_KEY = 'oc:alerts:fires:v1'
export const ALERT_SOUND_KEY = 'oc:alerts:sound'
export const ALERT_CHANNEL = 'oc-alerts'
export const MAX_FIRE_LOGS = 100
export const DEFAULT_EVERY_COOLDOWN_SEC = 60
export const TERMINAL_ALERT_PREFIX = 'open-crypto-chart-terminal'

const DIRECTIONS: AlertDirection[] = ['cross_up', 'cross_down', 'cross_any']
const STATUSES: AlertStatus[] = ['active', 'triggered', 'paused']

/** 합성 종목(김프·갭)은 0 이하 값이 정상이다 */
export function isValidAlertPrice (symbolKey: string, price: number): boolean {
  return Number.isFinite(price) && (price > 0 || symbolKey.startsWith('SYNTHETIC:'))
}

function isTrendlineSpec (t: any): t is TrendlineSpec {
  return typeof t?.drawingId === 'string' && typeof t.drawingKey === 'string' && typeof t.drawingName === 'string' &&
    Array.isArray(t.points) && t.points.length >= 2 &&
    t.points.every((p: any) => Number.isFinite(p?.timestamp) && Number.isFinite(p?.value)) &&
    (t.extend === 'none' || t.extend === 'right' || t.extend === 'both') &&
    (t.scale === 'linear' || t.scale === 'log') &&
    (t.channelBound === undefined || t.channelBound === 'upper' || t.channelBound === 'lower')
}

const isKind = (a: any): boolean =>
  a.kind === undefined || a.kind === 'price' || (a.kind === 'trendline' && isTrendlineSpec(a.trendline))

/** kind가 없는 기존 데이터도 받는다 */
export function isAlertV2 (a: any): a is AlertV2 {
  return typeof a?.id === 'string' && typeof a.symbolKey === 'string' && typeof a.ticker === 'string' &&
    typeof a.exchange === 'string' && isKind(a) && DIRECTIONS.includes(a.direction) &&
    Number.isFinite(a.targetPrice) && (a.repeat === 'once' || a.repeat === 'every') &&
    Number.isFinite(a.cooldownSec) && STATUSES.includes(a.status) && Number.isFinite(a.createdAt)
}

export function inferDirection (targetPrice: number, currentPrice?: number): AlertDirection {
  if (currentPrice === undefined || !Number.isFinite(currentPrice) || targetPrice === currentPrice) return 'cross_any'
  return targetPrice > currentPrice ? 'cross_up' : 'cross_down'
}

export function convertV1Alert (item: PriceAlertItem): AlertV2 {
  const exchange = exchangeOf(item)
  return {
    id: item.id,
    symbolKey: toMarketKey({ exchange, ticker: item.ticker }),
    ticker: item.ticker,
    exchange,
    kind: 'price',
    direction: item.condition === 'below' ? 'cross_down' : 'cross_up',
    targetPrice: item.targetPrice,
    repeat: 'once',
    cooldownSec: 0,
    status: item.triggered ? 'triggered' : 'active',
    note: item.note,
    createdAt: Number.isFinite(item.createdAt) ? item.createdAt : 0
  }
}

type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem'>

function readJson (storage: KeyValueStorage, key: string): any {
  try {
    const raw = storage.getItem(key)
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

function parseData (raw: string | null): AlertData {
  let parsed: any = null
  try {
    parsed = raw ? JSON.parse(raw) : null
  } catch {
    parsed = null
  }
  return {
    version: 2,
    migrated: Array.isArray(parsed?.migrated) ? parsed.migrated : [],
    alerts: Array.isArray(parsed?.alerts)
      ? parsed.alerts.filter(isAlertV2).map((a: AlertV2) => a.kind ? a : { ...a, kind: 'price' as const })
      : []
  }
}

const samePoints = (a: LinePoint[], b: SavedDrawing['points']): boolean =>
  a.length === b.length && a.every((p, i) => p.timestamp === b[i].rawTimestamp && p.value === b[i].value)

/** 저장된 작도의 좌표를 알람에 옮긴다. 점이 모자란 작도(미래 영역의 점은 저장되지 않는다)는 이전 좌표를 지킨다 */
function followDrawing (alert: AlertV2, drawing: SavedDrawing, options: DrawingSyncOptions, at: number): AlertV2 {
  const line = alert.trendline!
  if (samePoints(line.points, drawing.points) || drawing.points.length !== linePointCount(drawing.name)) return alert
  const points = drawing.points.map(p => ({ timestamp: p.rawTimestamp, value: p.value }))
  const trendline: TrendlineSpec = { ...line, points, extend: lineExtendOf(drawing.name, points), scale: options.scale }
  const before = trendlinePriceAt(line, at)
  const after = trendlinePriceAt(trendline, at)
  let direction = alert.direction
  const current = options.currentPrice
  if (direction !== 'cross_any' && before !== null && after !== null && current !== undefined &&
    (before - current) * (after - current) < 0) {
    direction = inferDirection(after, current)
  }
  return { ...alert, trendline, direction, targetPrice: after ?? alert.targetPrice }
}

const normalizePrefix = (prefix?: string): string => prefix?.trim() || 'open-crypto-chart'

/** v1 원본 키는 읽기만 하고 남겨 둔다. 옮길 것이 없으면 받은 객체를 그대로 돌려준다 */
function withV1 (data: AlertData, storage: KeyValueStorage, prefix: string): AlertData {
  if (data.migrated.includes(prefix)) return data
  const v1 = readJson(storage, `${prefix}:alerts`)
  if (!Array.isArray(v1)) return data
  const ids = new Set(data.alerts.map(a => a.id))
  const moved = v1
    .filter((a: any) => typeof a?.id === 'string' && typeof a.ticker === 'string' && Number.isFinite(a.targetPrice) && !ids.has(a.id))
    .map(convertV1Alert)
  return { version: 2, migrated: [...data.migrated, prefix], alerts: [...data.alerts, ...moved] }
}

/** 저장하지 않고 "지금 있어야 할" v2 데이터를 만든다 (백업용) */
export function readAlertData (storage: KeyValueStorage, prefix: string): AlertData {
  let raw: string | null = null
  try {
    raw = storage.getItem(ALERTS_KEY)
  } catch {
    raw = null
  }
  return withV1(parseData(raw), storage, normalizePrefix(prefix))
}

export interface AlertChannelLike {
  postMessage: (data: unknown) => void
  onmessage: ((event: { data: any }) => void) | null
  close: () => void
}

export interface AlertStoreOptions {
  storage?: Storage | null
  channelFactory?: (name: string) => AlertChannelLike | null
  storageTarget?: Pick<Window, 'addEventListener' | 'removeEventListener'> | null
  /** 다른 탭의 localStorage 반영이 메시지보다 늦을 수 있어 주는 여유 */
  remoteDelayMs?: number
  now?: () => number
}

const defaultStorage = (): Storage | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

const defaultChannel = (name: string): AlertChannelLike | null =>
  typeof window !== 'undefined' && typeof BroadcastChannel === 'function'
    ? new BroadcastChannel(name) as unknown as AlertChannelLike
    : null

/**
 * 모든 패널·탭이 공유하는 알람 저장소.
 * 메모리 사본을 믿지 않고 매번 저장소를 읽어 고치므로 서로 덮어쓰지 않는다.
 */
export function createAlertStore (options: AlertStoreOptions = {}) {
  const now = options.now ?? Date.now
  const delay = options.remoteDelayMs ?? 30
  const listeners = new Set<() => void>()
  const storage = (): Storage | null => options.storage !== undefined ? options.storage : defaultStorage()

  let cacheRaw: string | null | undefined
  let cache: AlertData = parseData(null)
  let firesRaw: string | null | undefined
  let firesCache: AlertFireLog[] = []
  /** 저장에 실패했거나 저장소가 없을 때의 메모리 상태 */
  let unsaved: AlertData | null = null
  let unsavedFires: AlertFireLog[] | null = null
  let soundMemory = true
  let channel: AlertChannelLike | null = null
  let opened = false

  const emit = (): void => { Array.from(listeners).forEach(listener => listener()) }
  const receive = (): void => {
    if (delay > 0) setTimeout(emit, delay)
    else emit()
  }
  const onStorage = (event: Event): void => {
    const key = (event as StorageEvent).key
    if (key === null || key === ALERTS_KEY || key === ALERT_FIRES_KEY || key === ALERT_SOUND_KEY) emit()
  }
  const storageTarget = (): AlertStoreOptions['storageTarget'] => options.storageTarget !== undefined
    ? options.storageTarget
    : (typeof window !== 'undefined' ? window : null)

  const open = (): void => {
    if (opened) return
    opened = true
    try {
      channel = (options.channelFactory ?? defaultChannel)(ALERT_CHANNEL)
    } catch {
      channel = null
    }
    if (channel) channel.onmessage = () => receive()
    storageTarget()?.addEventListener('storage', onStorage)
  }

  const read = (): AlertData => {
    if (unsaved) return unsaved
    const raw = storage()?.getItem(ALERTS_KEY) ?? null
    if (raw !== cacheRaw) {
      cacheRaw = raw
      cache = parseData(raw)
    }
    return cache
  }

  const readFires = (): AlertFireLog[] => {
    if (unsavedFires) return unsavedFires
    const raw = storage()?.getItem(ALERT_FIRES_KEY) ?? null
    if (raw !== firesRaw) {
      firesRaw = raw
      let parsed: unknown = null
      try {
        parsed = raw ? JSON.parse(raw) : null
      } catch {
        parsed = null
      }
      firesCache = Array.isArray(parsed) ? parsed : []
    }
    return firesCache
  }

  const save = (key: string, value: unknown): boolean => {
    const store = storage()
    if (!store) return false
    try {
      store.setItem(key, JSON.stringify(value))
      return true
    } catch {
      return false
    }
  }

  const write = (data: AlertData): void => {
    unsaved = save(ALERTS_KEY, data) ? null : data
  }

  const announce = (): void => {
    open()
    emit()
    try {
      channel?.postMessage({ type: 'change' })
    } catch {
      // 닫힌 채널
    }
  }

  const commit = (alerts: AlertV2[]): void => {
    write({ ...read(), alerts })
    announce()
  }

  /** change가 null을 돌려주면 아무것도 저장하지 않는다 */
  const update = (id: string, change: (alert: AlertV2) => AlertV2 | null): boolean => {
    const alerts = read().alerts
    const target = alerts.find(a => a.id === id)
    const next = target ? change(target) : null
    if (!next) return false
    commit(alerts.map(a => a.id === id ? next : a))
    return true
  }

  return {
    list: (): AlertV2[] => read().alerts,
    fires: (): AlertFireLog[] => readFires(),

    migrateV1 (prefix?: string): void {
      const store = storage()
      if (!store) return
      const current = read()
      const next = withV1(current, store, normalizePrefix(prefix))
      if (next === current) return
      write(next)
      announce()
    },

    addAlert (input: NewAlert): AlertV2 | null {
      const symbolKey = toMarketKey(input.symbol)
      if (!isValidAlertPrice(symbolKey, input.targetPrice)) return null
      if (input.trendline && !isTrendlineSpec(input.trendline)) return null
      const repeat = input.repeat ?? 'once'
      const createdAt = now()
      const alert: AlertV2 = {
        id: `alert_${createdAt}_${Math.random().toString(36).slice(2, 8)}`,
        symbolKey,
        ticker: input.symbol.ticker,
        exchange: exchangeOf(input.symbol),
        kind: input.trendline ? 'trendline' : 'price',
        direction: input.direction,
        targetPrice: input.targetPrice,
        trendline: input.trendline,
        repeat,
        cooldownSec: input.cooldownSec ?? (repeat === 'every' ? DEFAULT_EVERY_COOLDOWN_SEC : 0),
        status: 'active',
        note: input.note?.trim() || undefined,
        createdAt
      }
      commit([alert, ...read().alerts])
      return alert
    },

    removeAlert (id: string): void {
      const alerts = read().alerts
      if (alerts.some(a => a.id === id)) commit(alerts.filter(a => a.id !== id))
    },

    toggleAlert (id: string): void {
      update(id, a => a.status === 'triggered'
        ? null
        : { ...a, status: a.status === 'active' ? 'paused' : 'active', resumeOnRelink: undefined })
    },

    rearmAlert (id: string): void {
      update(id, a => ({ ...a, status: 'active', triggeredAt: undefined, lastFiredAt: undefined, resumeOnRelink: undefined }))
    },

    /** currentPrice를 주면, 현재가 너머로 옮긴 단방향 알람은 방향도 함께 뒤집는다 */
    updateAlertPrice (id: string, price: number, currentPrice?: number): boolean {
      return update(id, a => {
        if (a.kind !== 'price' || !isValidAlertPrice(a.symbolKey, price) || price === a.targetPrice) return null
        let direction = a.direction
        if (direction !== 'cross_any' && currentPrice !== undefined && Number.isFinite(currentPrice) &&
          (a.targetPrice - currentPrice) * (price - currentPrice) < 0) {
          direction = inferDirection(price, currentPrice)
        }
        return { ...a, targetPrice: price, direction }
      })
    },

    /**
     * 작도 저장 전후를 비교해 연결된 추세선 알람을 맞춘다.
     * before에 있던 작도가 사라지면 연결을 끊고 정지하며, 되살아나면 다시 잇는다.
     */
    syncDrawings (drawingKey: string, before: SavedDrawing[], after: SavedDrawing[], options: DrawingSyncOptions): void {
      const had = new Set(before.map(d => d.id))
      const current = new Map(after.map(d => [d.id, d]))
      let changed = false
      const alerts = read().alerts.map(alert => {
        if (alert.trendline?.drawingKey !== drawingKey) return alert
        const drawing = current.get(alert.trendline.drawingId)
        let next = alert
        if (!drawing) {
          if (!alert.detached && had.has(alert.trendline.drawingId)) {
            const active = alert.status === 'active'
            next = { ...alert, detached: true, resumeOnRelink: active, status: active ? 'paused' : alert.status }
          }
        } else {
          if (alert.detached) {
            const resume = alert.resumeOnRelink && alert.status === 'paused'
            next = { ...alert, detached: undefined, resumeOnRelink: undefined, status: resume ? 'active' : alert.status }
          }
          next = followDrawing(next, drawing, options, now())
        }
        if (next !== alert) changed = true
        return next
      })
      if (changed) commit(alerts)
    },

    /** 저장소의 최신 상태에서 아직 울릴 수 있는 것만 기록한다 */
    recordFires (hits: Array<{ id: string, price: number, target?: number }>, at: number = now()): AlertFireLog[] {
      const prices = new Map(hits.map(h => [h.id, h.price]))
      const targets = new Map(hits.map(h => [h.id, h.target]))
      const logs: AlertFireLog[] = []
      const alerts = read().alerts.map(a => {
        const price = prices.get(a.id)
        if (price === undefined || a.status !== 'active') return a
        if (a.repeat === 'every' && a.lastFiredAt !== undefined && at - a.lastFiredAt < a.cooldownSec * 1000) return a
        logs.push({
          id: `fire_${at}_${a.id}`,
          alertId: a.id,
          symbolKey: a.symbolKey,
          ticker: a.ticker,
          targetPrice: targets.get(a.id) ?? a.targetPrice,
          triggerPrice: price,
          direction: a.direction,
          kind: a.kind,
          note: a.note,
          firedAt: at
        })
        return a.repeat === 'once'
          ? { ...a, status: 'triggered' as const, triggeredAt: at, lastFiredAt: at }
          : { ...a, lastFiredAt: at }
      })
      if (logs.length === 0) return logs
      const history = [...logs, ...readFires()].slice(0, MAX_FIRE_LOGS)
      unsavedFires = save(ALERT_FIRES_KEY, history) ? null : history
      commit(alerts)
      return logs
    },

    isSoundOn (): boolean {
      const raw = storage()?.getItem(ALERT_SOUND_KEY)
      return raw ? raw !== 'off' : soundMemory
    },

    setSoundOn (on: boolean): void {
      soundMemory = on
      try {
        storage()?.setItem(ALERT_SOUND_KEY, on ? 'on' : 'off')
      } catch {
        // 저장 공간 부족: 이번 세션만 유지
      }
      announce()
    },

    subscribe (listener: () => void): () => void {
      open()
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },

    close (): void {
      storageTarget()?.removeEventListener('storage', onStorage)
      channel?.close()
      channel = null
      opened = false
      listeners.clear()
    }
  }
}

export type AlertStore = ReturnType<typeof createAlertStore>

export const alertStore: AlertStore = createAlertStore()
