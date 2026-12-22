import { SymbolInfo } from '../types'
import { toMarketKey } from '../datafeed/marketKey'
import { getDrawingStorageKey, loadDrawingsFromStorage, SavedDrawing, saveDrawingsToStorage } from './drawingStorage'

export const DRAWING_CHANNEL = 'oc-drawings'

export interface DrawingChange {
  storageKey: string
  symbolKey: string
  originId: string
}

export interface ChannelLike {
  postMessage: (data: unknown) => void
  onmessage: ((event: { data: any }) => void) | null
  close: () => void
}

export interface DrawingHub {
  publish: (change: DrawingChange) => void
  subscribe: (listener: (change: DrawingChange) => void) => () => void
  close: () => void
}

export interface DrawingHubOptions {
  /** null을 돌려주면 BroadcastChannel 미지원으로 보고 storage 이벤트를 쓴다 */
  channelFactory?: (name: string) => ChannelLike | null
  storageTarget?: Pick<Window, 'addEventListener' | 'removeEventListener'> | null
  /** 다른 탭의 localStorage 반영이 메시지보다 늦을 수 있어 주는 여유 */
  remoteDelayMs?: number
}

const defaultChannel = (name: string): ChannelLike | null =>
  typeof BroadcastChannel === 'function' ? new BroadcastChannel(name) as unknown as ChannelLike : null

export function createDrawingHub (options: DrawingHubOptions = {}): DrawingHub {
  const local = new EventTarget()
  const delay = options.remoteDelayMs ?? 30
  const emit = (change: DrawingChange): void => {
    local.dispatchEvent(Object.assign(new Event('change'), { detail: change }))
  }
  const receive = (change: DrawingChange): void => {
    if (delay > 0) setTimeout(() => emit(change), delay)
    else emit(change)
  }

  let channel: ChannelLike | null = null
  try {
    channel = (options.channelFactory ?? defaultChannel)(DRAWING_CHANNEL)
  } catch {
    channel = null
  }

  const storageTarget = options.storageTarget !== undefined
    ? options.storageTarget
    : (typeof window !== 'undefined' ? window : null)
  const onStorage = (event: Event): void => {
    const key = (event as StorageEvent).key
    if (key && key.includes(':drawings:')) receive({ storageKey: key, symbolKey: key.split(':drawings:')[1], originId: 'storage' })
  }

  if (channel) {
    channel.onmessage = event => {
      const data = event.data
      if (typeof data?.storageKey === 'string' && typeof data.originId === 'string') receive(data as DrawingChange)
    }
  } else {
    storageTarget?.addEventListener('storage', onStorage)
  }

  return {
    publish (change) {
      emit(change)
      try {
        channel?.postMessage(change)
      } catch {
        // 닫힌 채널
      }
    },
    subscribe (listener) {
      const handler = (event: Event): void => listener((event as Event & { detail: DrawingChange }).detail)
      local.addEventListener('change', handler)
      return () => local.removeEventListener('change', handler)
    },
    close () {
      storageTarget?.removeEventListener('storage', onStorage)
      channel?.close()
      channel = null
    }
  }
}

let sharedHub: DrawingHub | null = null

export function getDrawingHub (): DrawingHub {
  sharedHub = sharedHub ?? createDrawingHub()
  return sharedHub
}

export function createOriginId (): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

export function drawingChangeFor (storageKey: string | undefined, symbol: SymbolInfo, originId: string): DrawingChange {
  return { storageKey: getDrawingStorageKey(storageKey, symbol), symbolKey: toMarketKey(symbol), originId }
}

export interface DrawingSubscriberOptions {
  originId: string
  /** 지금 화면에 올라간 작도의 저장 키. 아직 없으면 null */
  storageKey: () => string | null
  isBusy: () => boolean
  reload: () => void
}

/** 자기 발신·다른 종목은 무시하고, 작도·드래그 중이면 flush()가 불릴 때까지 미룬다 */
export function createDrawingSubscriber (hub: DrawingHub, options: DrawingSubscriberOptions) {
  let pending = false
  const flush = (): void => {
    if (!pending || options.isBusy()) return
    pending = false
    options.reload()
  }
  const off = hub.subscribe(change => {
    if (change.originId === options.originId || change.storageKey !== options.storageKey()) return
    pending = true
    flush()
  })
  return {
    flush,
    defer (): void { pending = true },
    hasPending: (): boolean => pending,
    dispose: off
  }
}

function stable (value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return `{${Object.keys(record).filter(k => record[k] !== undefined).sort().map(k => `${k}:${stable(record[k])}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

export function drawingSignature (d: SavedDrawing): string {
  return stable({
    name: d.name,
    groupId: d.groupId ?? 'drawing_tools',
    lock: d.lock ?? false,
    visible: d.visible ?? true,
    mode: d.mode ?? 'normal',
    points: d.points.map(p => [p.rawTimestamp, p.value]),
    styles: d.styles ?? null,
    extendData: d.extendData ?? null
  })
}

export function sameDrawingList (a: SavedDrawing[], b: SavedDrawing[]): boolean {
  return a.length === b.length && a.every((d, i) => d.id === b[i].id && drawingSignature(d) === drawingSignature(b[i]))
}

/**
 * 3-way 병합. base는 이 패널이 마지막으로 본 상태, stored는 저장소, local은 패널의 현재 상태.
 * 패널이 바꾸지 않은 항목은 저장소를 따르므로 다른 패널의 추가·수정·삭제를 덮어쓰지 않는다.
 */
export function mergeDrawingLists (base: SavedDrawing[], stored: SavedDrawing[], local: SavedDrawing[]): SavedDrawing[] {
  const baseMap = new Map(base.map(d => [d.id, d]))
  const localMap = new Map(local.map(d => [d.id, d]))
  const storedIds = new Set(stored.map(d => d.id))
  const changed = (mine: SavedDrawing): boolean => {
    const before = baseMap.get(mine.id)
    return !before || drawingSignature(before) !== drawingSignature(mine)
  }

  const result: SavedDrawing[] = []
  for (const theirs of stored) {
    const mine = localMap.get(theirs.id)
    if (mine) result.push(changed(mine) ? mine : theirs)
    else if (!baseMap.has(theirs.id)) result.push(theirs)
  }
  for (const mine of local) {
    if (!storedIds.has(mine.id) && changed(mine)) result.push(mine)
  }
  return result
}

export function commitDrawingChanges (
  storageKey: string | undefined,
  symbol: SymbolInfo,
  base: SavedDrawing[],
  local: SavedDrawing[],
  storage?: Storage
): { merged: SavedDrawing[], written: boolean } {
  const stored = loadDrawingsFromStorage(storageKey, symbol, storage)
  const merged = mergeDrawingLists(base, stored, local)
  if (sameDrawingList(merged, stored)) return { merged, written: false }
  return { merged, written: saveDrawingsToStorage(storageKey, symbol, merged, storage) }
}
