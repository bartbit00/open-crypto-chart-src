import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAlertEngine, evaluateCross } from '../src/alerts/alertEngine'
import {
  AlertChannelLike,
  AlertFireLog,
  ALERTS_KEY,
  createAlertStore,
  inferDirection,
  MAX_FIRE_LOGS
} from '../src/alerts/alertStore'
import { createLeaderElector, LEADER_LEASE_KEY, LockManagerLike } from '../src/alerts/leader'
import { createTickerHub } from '../src/datafeed/live/tickerHub'
import { createBackup, parseBackup, restoreBackup } from '../src/storage/backup'
import { MemoryStorage } from './helpers/memoryStorage'

const BTC = { ticker: 'BTCUSDT', exchange: 'BINANCE_PERP' }
const ETH = { ticker: 'ETHUSDT', exchange: 'BINANCE_PERP' }
const PREFIX = 'open-crypto-chart-terminal'

afterEach(() => { vi.useRealTimers() })

function createChannelBus () {
  const open = new Set<AlertChannelLike>()
  return (): AlertChannelLike => {
    const channel: AlertChannelLike = {
      onmessage: null,
      postMessage: data => { open.forEach(other => { if (other !== channel) other.onmessage?.({ data }) }) },
      close: () => { open.delete(channel) }
    }
    open.add(channel)
    return channel
  }
}

function createFakeLocks (): LockManagerLike {
  const queue: Array<() => void> = []
  let held = false
  const grant = (): void => {
    if (held) return
    const next = queue.shift()
    if (next) next()
  }
  return {
    request (_name, options, callback) {
      return new Promise((resolve, reject) => {
        const run = (): void => {
          held = true
          Promise.resolve(callback()).then(() => {
            held = false
            resolve(undefined)
            grant()
          })
        }
        options.signal?.addEventListener('abort', () => {
          const i = queue.indexOf(run)
          if (i >= 0) {
            queue.splice(i, 1)
            reject(new Error('AbortError'))
          }
        })
        queue.push(run)
        grant()
      })
    }
  }
}

function createFakeBinance () {
  const listeners = new Set<(rows: any[]) => void>()
  return {
    listeners,
    subscribe (listener: (rows: any[]) => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    getTicker: () => undefined,
    push (symbol: string, price: number) {
      const row = { symbol, price, changePct: 0, quoteVolume: 0, eventTs: Date.now(), receivedAt: Date.now() }
      Array.from(listeners).forEach(listener => listener([row]))
    }
  }
}

const fakeUpbit = { subscribeTicker: () => () => {}, getTicker: () => undefined }

interface TabShared {
  storage: MemoryStorage
  channel: ReturnType<typeof createChannelBus>
  locks: LockManagerLike
  binance: ReturnType<typeof createFakeBinance>
}

const createShared = (): TabShared => ({
  storage: new MemoryStorage(),
  channel: createChannelBus(),
  locks: createFakeLocks(),
  binance: createFakeBinance()
})

function createTab (shared: TabShared) {
  const store = createAlertStore({ storage: shared.storage, channelFactory: shared.channel, storageTarget: null, remoteDelayMs: 0 })
  const fired: AlertFireLog[] = []
  const engine = createAlertEngine({
    store,
    elector: createLeaderElector({ locks: shared.locks }),
    hub: createTickerHub({ binance: shared.binance, upbit: fakeUpbit, fetchJson: async () => null }),
    notifier: { notify: fires => { fired.push(...fires) } }
  })
  return { store, engine, fired }
}

const flush = async (): Promise<void> => { for (let i = 0; i < 10; i += 1) await Promise.resolve() }

describe('evaluateCross', () => {
  it('does not fire on the first tick', () => {
    expect(evaluateCross(undefined, 101, 100, 'cross_up')).toBe(false)
    expect(evaluateCross(undefined, 100, 100, 'cross_any')).toBe(false)
  })

  it('fires only on a real crossing in the requested direction', () => {
    expect(evaluateCross(99, 101, 100, 'cross_up')).toBe(true)
    expect(evaluateCross(101, 99, 100, 'cross_down')).toBe(true)
    expect(evaluateCross(99, 101, 100, 'cross_down')).toBe(false)
    expect(evaluateCross(101, 99, 100, 'cross_up')).toBe(false)
    expect(evaluateCross(101, 102, 100, 'cross_up')).toBe(false)
  })

  it('handles both directions and exact touches', () => {
    expect(evaluateCross(99, 100, 100, 'cross_any')).toBe(true)
    expect(evaluateCross(101, 100, 100, 'cross_any')).toBe(true)
    expect(evaluateCross(99, 100, 100, 'cross_up')).toBe(true)
    expect(evaluateCross(101, 100, 100, 'cross_down')).toBe(true)
  })

  it('does not fire when the price starts exactly on the target', () => {
    expect(evaluateCross(100, 101, 100, 'cross_up')).toBe(false)
    expect(evaluateCross(100, 99, 100, 'cross_down')).toBe(false)
    expect(evaluateCross(100, 100, 100, 'cross_any')).toBe(false)
  })

  it('infers the direction from the current price', () => {
    expect(inferDirection(101, 100)).toBe('cross_up')
    expect(inferDirection(99, 100)).toBe('cross_down')
    expect(inferDirection(100, 100)).toBe('cross_any')
  })
})

describe('alert engine', () => {
  it('does not fire right after registering at the current price', async () => {
    const shared = createShared()
    const tab = createTab(shared)
    tab.engine.start()
    await flush()
    tab.store.addAlert({ symbol: BTC, direction: inferDirection(100, 100), targetPrice: 100 })
    shared.binance.push('BTCUSDT', 100)
    shared.binance.push('BTCUSDT', 100)
    expect(tab.fired).toHaveLength(0)
  })

  it('fires every alert met by a single price move', async () => {
    const shared = createShared()
    const tab = createTab(shared)
    tab.engine.start()
    await flush()
    for (const target of [101, 102, 103]) tab.store.addAlert({ symbol: BTC, direction: 'cross_up', targetPrice: target })
    shared.binance.push('BTCUSDT', 100)
    shared.binance.push('BTCUSDT', 105)
    expect(tab.fired.map(f => f.targetPrice).sort()).toEqual([101, 102, 103])
    expect(tab.store.fires()).toHaveLength(3)
    expect(tab.store.list().every(a => a.status === 'triggered')).toBe(true)
    // 마지막 알람이 끝나면 시세 구독도 놓는다
    expect(shared.binance.listeners.size).toBe(0)
  })

  it('fires once alerts a single time and repeats every alerts after the cooldown', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000)
    const shared = createShared()
    const tab = createTab(shared)
    tab.engine.start()
    await flush()
    const once = tab.store.addAlert({ symbol: BTC, direction: 'cross_up', targetPrice: 100 })!
    const every = tab.store.addAlert({ symbol: BTC, direction: 'cross_up', targetPrice: 100, repeat: 'every', cooldownSec: 60 })!
    const cross = (): void => {
      shared.binance.push('BTCUSDT', 99)
      shared.binance.push('BTCUSDT', 101)
    }
    const count = (id: string): number => tab.fired.filter(f => f.alertId === id).length

    cross()
    vi.advanceTimersByTime(30_000)
    cross()
    expect([count(once.id), count(every.id)]).toEqual([1, 1])
    vi.advanceTimersByTime(31_000)
    cross()
    expect([count(once.id), count(every.id)]).toEqual([1, 2])

    tab.store.rearmAlert(once.id)
    cross()
    expect(count(once.id)).toBe(2)
  })

  it('evaluates ETH alerts through the ticker hub while only BTC is on screen', async () => {
    const shared = createShared()
    const tab = createTab(shared)
    tab.engine.start()
    await flush()
    tab.store.addAlert({ symbol: ETH, direction: 'cross_down', targetPrice: 3000 })
    shared.binance.push('ETHUSDT', 3100)
    shared.binance.push('BTCUSDT', 90_000)
    shared.binance.push('ETHUSDT', 2990)
    expect(tab.fired.map(f => [f.symbolKey, f.triggerPrice])).toEqual([['BINANCE_PERP:ETHUSDT', 2990]])
  })

  it('takes a new baseline after the line is dragged across the price or resumed', async () => {
    const shared = createShared()
    const tab = createTab(shared)
    tab.engine.start()
    await flush()
    const alert = tab.store.addAlert({ symbol: BTC, direction: 'cross_up', targetPrice: 110 })!
    shared.binance.push('BTCUSDT', 100)
    expect(tab.store.updateAlertPrice(alert.id, 95, 100)).toBe(true)
    expect(tab.store.list()[0].direction).toBe('cross_down')
    shared.binance.push('BTCUSDT', 100)
    expect(tab.fired).toHaveLength(0)

    tab.store.toggleAlert(alert.id)
    shared.binance.push('BTCUSDT', 90)
    tab.store.toggleAlert(alert.id)
    shared.binance.push('BTCUSDT', 90)
    expect(tab.fired).toHaveLength(0)
    shared.binance.push('BTCUSDT', 100)
    shared.binance.push('BTCUSDT', 94)
    expect(tab.fired).toHaveLength(1)
  })

  it('notifies from one leader tab only and hands over when it closes', async () => {
    const shared = createShared()
    const first = createTab(shared)
    const second = createTab(shared)
    const stopFirst = first.engine.start()
    second.engine.start()
    await flush()

    // 리더가 아닌 탭에서 만든 알람도 리더가 평가한다
    second.store.addAlert({ symbol: BTC, direction: 'cross_up', targetPrice: 101 })
    expect(shared.binance.listeners.size).toBe(1)
    shared.binance.push('BTCUSDT', 100)
    shared.binance.push('BTCUSDT', 102)
    expect([first.fired.length, second.fired.length]).toEqual([1, 0])
    expect(second.store.list()[0].status).toBe('triggered')

    stopFirst()
    await flush()
    second.store.addAlert({ symbol: BTC, direction: 'cross_up', targetPrice: 110 })
    shared.binance.push('BTCUSDT', 105)
    shared.binance.push('BTCUSDT', 111)
    expect([first.fired.length, second.fired.length]).toEqual([1, 1])
  })

  it('keeps one engine for several panes', async () => {
    const shared = createShared()
    const tab = createTab(shared)
    const stops = [tab.engine.start(), tab.engine.start(), tab.engine.start()]
    await flush()
    tab.store.addAlert({ symbol: BTC, direction: 'cross_up', targetPrice: 101 })
    stops[0]()
    stops[0]()
    stops[1]()
    shared.binance.push('BTCUSDT', 100)
    shared.binance.push('BTCUSDT', 102)
    expect(tab.fired).toHaveLength(1)
    stops[2]()
    expect(shared.binance.listeners.size).toBe(0)
  })
})

describe('lease fallback without Web Locks', () => {
  it('gives the lease to one tab and passes it on release', () => {
    vi.useFakeTimers()
    const storage = new MemoryStorage()
    const channel = createChannelBus()
    const options = { locks: null, storage, channelFactory: channel, windowTarget: null }
    const a = createLeaderElector({ ...options, id: 'a' })
    const b = createLeaderElector({ ...options, id: 'b' })
    const elected: string[] = []
    const releaseA = a.acquire(() => elected.push('a'), () => {})
    const releaseB = b.acquire(() => elected.push('b'), () => {})
    vi.advanceTimersByTime(20_000)
    expect(elected).toEqual(['a'])
    expect([a.isLeader(), b.isLeader()]).toEqual([true, false])

    releaseA()
    expect(elected).toEqual(['a', 'b'])
    expect([a.isLeader(), b.isLeader()]).toEqual([false, true])
    releaseB()
    expect(storage.getItem(LEADER_LEASE_KEY)).toBeNull()
  })
})

describe('alert store', () => {
  const v1 = [
    { id: 'a', ticker: 'BTCUSDT', exchange: 'BINANCE_PERP', condition: 'above', targetPrice: 100, createdAt: 1, note: 'n' },
    { id: 'b', ticker: 'ETHUSDT', exchange: 'BYBIT_PERP', condition: 'below', targetPrice: 50, createdAt: 2, triggered: true }
  ]

  it('migrates v1 alerts without loss and keeps the original key', () => {
    const storage = new MemoryStorage()
    const raw = JSON.stringify(v1)
    storage.setItem(`${PREFIX}:alerts`, raw)
    const store = createAlertStore({ storage, channelFactory: () => null, storageTarget: null })
    store.migrateV1(PREFIX)

    expect(store.list()).toMatchObject([
      { id: 'a', symbolKey: 'BINANCE_PERP:BTCUSDT', direction: 'cross_up', status: 'active', targetPrice: 100, note: 'n' },
      { id: 'b', symbolKey: 'BYBIT_PERP:ETHUSDT', direction: 'cross_down', status: 'triggered', repeat: 'once' }
    ])
    expect(storage.getItem(`${PREFIX}:alerts`)).toBe(raw)

    store.removeAlert('a')
    store.migrateV1(PREFIX)
    expect(store.list().map(a => a.id)).toEqual(['b'])
  })

  it('syncs tabs over the channel without overwriting each other', () => {
    const storage = new MemoryStorage()
    const channel = createChannelBus()
    const options = { storage, channelFactory: channel, storageTarget: null, remoteDelayMs: 0 }
    const a = createAlertStore(options)
    const b = createAlertStore(options)
    let seen = 0
    a.subscribe(() => { seen = a.list().length })
    b.subscribe(() => {})
    a.addAlert({ symbol: BTC, direction: 'cross_up', targetPrice: 1 })
    b.addAlert({ symbol: ETH, direction: 'cross_up', targetPrice: 2 })
    expect(seen).toBe(2)
    expect(a.list().map(x => x.ticker)).toEqual(['ETHUSDT', 'BTCUSDT'])
  })

  it('keeps at most 100 fire logs and rejects invalid prices', () => {
    const store = createAlertStore({ storage: new MemoryStorage(), channelFactory: () => null, storageTarget: null })
    const alert = store.addAlert({ symbol: BTC, direction: 'cross_any', targetPrice: 1, repeat: 'every', cooldownSec: 0 })!
    for (let i = 0; i < MAX_FIRE_LOGS + 5; i += 1) store.recordFires([{ id: alert.id, price: 1 }], i)
    expect(store.fires()).toHaveLength(MAX_FIRE_LOGS)
    expect(store.addAlert({ symbol: BTC, direction: 'cross_up', targetPrice: 0 })).toBeNull()
    expect(store.addAlert({ symbol: { ticker: 'KIMP:BTC', exchange: 'SYNTHETIC' }, direction: 'cross_down', targetPrice: -1 })).not.toBeNull()
  })

  it('carries v2 alerts through backup and restore, including v1-only backups', () => {
    const source = new MemoryStorage()
    const store = createAlertStore({ storage: source, channelFactory: () => null, storageTarget: null })
    store.addAlert({ symbol: ETH, direction: 'cross_any', targetPrice: 2500, repeat: 'every' })
    const backup = parseBackup(JSON.stringify(createBackup(PREFIX, source)))

    const target = new MemoryStorage()
    restoreBackup(backup, PREFIX, target)
    expect(JSON.parse(target.getItem(ALERTS_KEY)!).alerts).toEqual(JSON.parse(source.getItem(ALERTS_KEY)!).alerts)

    const old = new MemoryStorage()
    old.setItem(`${PREFIX}:alerts`, JSON.stringify(v1))
    const legacy: any = createBackup(PREFIX, old)
    delete legacy.alertsV2
    restoreBackup(parseBackup(JSON.stringify(legacy)), PREFIX, target)
    expect(JSON.parse(target.getItem(ALERTS_KEY)!).alerts.map((a: any) => a.id).slice(0, 2)).toEqual(['a', 'b'])
    expect(() => parseBackup(JSON.stringify({ ...backup, alertsV2: [{}] }))).toThrow()
  })
})

describe('ticker hub synthetic polling', () => {
  it('polls synthetic keys only when a price source is given', async () => {
    const hub = createTickerHub({ upbit: fakeUpbit, syntheticPrice: async () => -0.5 })
    const prices: number[] = []
    const off = hub.watch(['SYNTHETIC:KIMP:BTC'], rows => { prices.push(rows['SYNTHETIC:KIMP:BTC']!.price) })
    await flush()
    off()
    expect(prices).toEqual([-0.5])
  })
})
