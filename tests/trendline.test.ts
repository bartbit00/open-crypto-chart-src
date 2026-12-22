import { describe, expect, it } from 'vitest'
import { createAlertEngine, formatFireMessage } from '../src/alerts/alertEngine'
import { AlertFireLog, ALERTS_KEY, createAlertStore } from '../src/alerts/alertStore'
import { loadTelegramConfig, saveTelegramConfig, sendTelegramAlerts, sendTelegramMessage, TELEGRAM_KEY } from '../src/alerts/channels/telegram'
import { channelValuesAt, lineExtendOf, lineValueAt, TrendlineSpec, trendlinePriceAt } from '../src/alerts/lineValue'
import { createLeaderElector } from '../src/alerts/leader'
import { createTickerHub } from '../src/datafeed/live/tickerHub'
import { encodeSharedChartState, decodeShareJson } from '../src/plugins/shareChartHelpers'
import { createBackup, parseBackup, restoreBackup } from '../src/storage/backup'
import { SavedDrawing } from '../src/storage/drawingStorage'
import { MemoryStorage } from './helpers/memoryStorage'

const BTC = { ticker: 'BTCUSDT', exchange: 'BINANCE_PERP' }
const PREFIX = 'open-crypto-chart-terminal'
const KEY = `${PREFIX}:drawings:BINANCE_PERP:BTCUSDT`

const p = (timestamp: number, value: number) => ({ timestamp, value })
const linear = { extend: 'both', scale: 'linear' } as const

describe('lineValueAt', () => {
  it('interpolates and extrapolates on a linear axis in either point order', () => {
    expect(lineValueAt(p(0, 100), p(100, 200), 50, linear)).toBe(150)
    expect(lineValueAt(p(100, 200), p(0, 100), 200, linear)).toBe(300)
    expect(lineValueAt(p(0, 100), p(100, 200), -50, linear)).toBe(50)
  })

  it('is geometric on a log axis', () => {
    const log = { extend: 'both', scale: 'log' } as const
    expect(lineValueAt(p(0, 100), p(100, 400), 50, log)).toBeCloseTo(200, 9)
    expect(lineValueAt(p(0, 100), p(100, 400), 200, log)).toBeCloseTo(1600, 9)
    expect(lineValueAt(p(0, 100), p(100, 400), -100, log)).toBeCloseTo(25, 9)
  })

  it('honours the extension, including the end points', () => {
    const none = { extend: 'none', scale: 'linear' } as const
    const right = { extend: 'right', scale: 'linear' } as const
    expect([0, 100].map(t => lineValueAt(p(0, 1), p(100, 2), t, none))).toEqual([1, 2])
    expect([-1, 101].map(t => lineValueAt(p(0, 1), p(100, 2), t, none))).toEqual([null, null])
    expect(lineValueAt(p(0, 1), p(100, 2), -1, right)).toBeNull()
    expect(lineValueAt(p(0, 1), p(100, 2), 200, right)).toBe(3)
  })

  it('returns null for vertical lines, non-positive log values and broken input', () => {
    expect(lineValueAt(p(10, 1), p(10, 2), 10, linear)).toBeNull()
    expect(lineValueAt(p(0, 0), p(1, 2), 0, { extend: 'both', scale: 'log' })).toBeNull()
    expect(lineValueAt(p(0, 5), p(1, -2), 0, { extend: 'both', scale: 'log' })).toBeNull()
    expect(lineValueAt(p(0, NaN), p(1, 2), 0, linear)).toBeNull()
    expect(lineValueAt(p(0, 1), p(1, 2), NaN, linear)).toBeNull()
  })

  it('gives no future value to a ray drawn towards the past', () => {
    expect(lineExtendOf('rayLine', [p(0, 1), p(10, 2)])).toBe('right')
    expect(lineExtendOf('rayLine', [p(10, 2), p(0, 1)])).toBe('none')
    expect(lineExtendOf('segment', [p(0, 1), p(10, 2)])).toBe('none')
    expect(lineExtendOf('straightLine', [p(0, 1), p(10, 2)])).toBe('both')
  })
})

describe('parallel channels', () => {
  it('takes the upper and lower line whichever side the third point is on', () => {
    expect(channelValuesAt(p(0, 100), p(100, 200), p(50, 180), 100, linear)).toEqual({ upper: 230, lower: 200 })
    expect(channelValuesAt(p(0, 100), p(100, 200), p(50, 120), 100, linear)).toEqual({ upper: 200, lower: 170 })
  })

  it('keeps the ratio on a log axis and mirrors the price channel', () => {
    const channel = channelValuesAt(p(0, 100), p(100, 400), p(0, 200), 100, { extend: 'both', scale: 'log' })!
    expect(channel.upper).toBeCloseTo(800, 9)
    expect(channel.lower).toBeCloseTo(400, 9)
    expect(channelValuesAt(p(0, 100), p(100, 200), p(0, 130), 0, { ...linear, mirrored: true })).toEqual({ upper: 130, lower: 70 })
    expect(channelValuesAt(p(0, 100), p(100, 200), p(0, -1), 0, { extend: 'both', scale: 'log' })).toBeNull()
  })

  it('reads the chosen bound from a saved spec', () => {
    const spec: TrendlineSpec = {
      drawingId: 'c', drawingKey: KEY, drawingName: 'parallelStraightLine', points: [p(0, 100), p(100, 100), p(0, 90)], channelBound: 'lower', ...linear
    }
    expect(trendlinePriceAt(spec, 500)).toBe(90)
    expect(trendlinePriceAt({ ...spec, channelBound: 'upper' }, 500)).toBe(100)
  })
})

const drawing = (points: Array<[number, number]>, name = 'straightLine', id = 'd1'): SavedDrawing =>
  ({ id, name, points: points.map(([rawTimestamp, value]) => ({ rawTimestamp, value })) })

const spec = (points: Array<[number, number]>, extra: Partial<TrendlineSpec> = {}): TrendlineSpec => ({
  drawingId: 'd1',
  drawingKey: KEY,
  drawingName: 'straightLine',
  points: points.map(([timestamp, value]) => ({ timestamp, value })),
  ...linear,
  ...extra
})

function setup () {
  const storage = new MemoryStorage()
  const clock = { at: 1000 }
  const listeners = new Set<(rows: any[]) => void>()
  const store = createAlertStore({ storage, channelFactory: () => null, storageTarget: null, now: () => clock.at })
  const fired: AlertFireLog[] = []
  const engine = createAlertEngine({
    store,
    now: () => clock.at,
    elector: createLeaderElector({ locks: null, storage: new MemoryStorage(), channelFactory: () => null, windowTarget: null }),
    hub: createTickerHub({
      binance: { subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener) } }, getTicker: () => undefined },
      upbit: { subscribeTicker: () => () => {}, getTicker: () => undefined }
    }),
    notifier: { notify: fires => { fired.push(...fires) } }
  })
  const push = (price: number, at = clock.at): void => {
    clock.at = at
    Array.from(listeners).forEach(listener => listener([{ symbol: 'BTCUSDT', price, changePct: 0, quoteVolume: 0, eventTs: at, receivedAt: at }]))
  }
  const add = (line: TrendlineSpec, direction: 'cross_up' | 'cross_down' | 'cross_any' = 'cross_any') =>
    store.addAlert({ symbol: BTC, direction, targetPrice: trendlinePriceAt(line, clock.at) ?? 1, trendline: line })!
  return { storage, store, engine, fired, push, add, clock }
}

describe('trendline alerts in the engine', () => {
  it('fires when a rising line overtakes a flat price', () => {
    const t = setup()
    const stop = t.engine.start()
    t.add(spec([[0, 100], [1000, 110]]), 'cross_down')
    t.push(115, 1000)
    t.push(115, 1400)
    expect(t.fired).toHaveLength(0)
    t.push(115, 1600)
    expect(t.fired).toHaveLength(1)
    expect(t.fired[0]).toMatchObject({ kind: 'trendline', targetPrice: 116, triggerPrice: 115 })
    expect(formatFireMessage(t.fired[0])).toContain('추세선 116 하향 이탈')
    stop()
  })

  it('respects the direction and stays silent after a segment has ended', () => {
    const t = setup()
    const stop = t.engine.start()
    t.add(spec([[0, 100], [2000, 100]], { extend: 'none', drawingName: 'segment' }), 'cross_up')
    t.push(101, 1000)
    t.push(99, 1100)
    expect(t.fired).toHaveLength(0)
    t.push(99, 3000)
    t.push(101, 3100)
    expect(t.fired).toHaveLength(0)
    stop()
  })

  it('keeps price alerts saved without a kind working', () => {
    const t = setup()
    t.storage.setItem(ALERTS_KEY, JSON.stringify({
      version: 2,
      migrated: [],
      alerts: [{ id: 'old', symbolKey: 'BINANCE_PERP:BTCUSDT', ticker: 'BTCUSDT', exchange: 'BINANCE_PERP', direction: 'cross_up', targetPrice: 100, repeat: 'once', cooldownSec: 0, status: 'active', createdAt: 1 }]
    }))
    expect(t.store.list()).toMatchObject([{ id: 'old', kind: 'price' }])
    const stop = t.engine.start()
    t.push(99)
    t.push(101)
    expect(t.fired).toHaveLength(1)
    stop()
  })
})

describe('drawing sync', () => {
  const options = { scale: 'linear' as const }

  it('follows dragged points, flips the direction and takes a new baseline', () => {
    const t = setup()
    const stop = t.engine.start()
    t.add(spec([[0, 110], [1000, 110]]), 'cross_up')
    t.push(100)
    t.store.syncDrawings(KEY, [drawing([[0, 110], [1000, 110]])], [drawing([[0, 90], [1000, 90]])], { ...options, currentPrice: 100 })
    expect(t.store.list()[0]).toMatchObject({ direction: 'cross_down', targetPrice: 90, trendline: { points: [p(0, 90), p(1000, 90)] } })
    t.push(100)
    expect(t.fired).toHaveLength(0)
    t.push(80)
    expect(t.fired).toHaveLength(1)
    stop()
  })

  it('takes the axis scale only when the points move', () => {
    const t = setup()
    t.add(spec([[0, 100], [1000, 200]]))
    t.store.syncDrawings(KEY, [], [drawing([[0, 100], [1000, 200]])], { scale: 'log' })
    expect(t.store.list()[0].trendline!.scale).toBe('linear')
    t.store.syncDrawings(KEY, [], [drawing([[0, 100], [1000, 300]])], { scale: 'log' })
    expect(t.store.list()[0].trendline!.scale).toBe('log')
  })

  it('keeps the old geometry when a point was not saved', () => {
    const t = setup()
    t.add(spec([[0, 100], [1000, 200]]))
    t.store.syncDrawings(KEY, [], [drawing([[0, 50]])], options)
    expect(t.store.list()[0].trendline!.points).toEqual([p(0, 100), p(1000, 200)])
  })

  it('detaches on delete, relinks on undo and leaves other drawings alone', () => {
    const t = setup()
    const line = drawing([[0, 100], [1000, 200]])
    t.add(spec([[0, 100], [1000, 200]]))
    t.store.syncDrawings(`${PREFIX}:drawings:BINANCE_PERP:ETHUSDT`, [line], [], options)
    t.store.syncDrawings(KEY, [], [], options)
    expect(t.store.list()[0].status).toBe('active')

    t.store.syncDrawings(KEY, [line], [], options)
    expect(t.store.list()[0]).toMatchObject({ status: 'paused', detached: true, resumeOnRelink: true })
    t.store.syncDrawings(KEY, [], [line], options)
    expect(t.store.list()[0]).toMatchObject({ status: 'active' })
    expect(t.store.list()[0].detached).toBeUndefined()
  })

  it('does not restart an alert the user had paused', () => {
    const t = setup()
    const line = drawing([[0, 100], [1000, 200]])
    const alert = t.add(spec([[0, 100], [1000, 200]]))
    t.store.toggleAlert(alert.id)
    t.store.syncDrawings(KEY, [line], [], options)
    t.store.syncDrawings(KEY, [], [line], options)
    expect(t.store.list()[0].status).toBe('paused')
  })

  it('ignores price-line drags for trendline alerts', () => {
    const t = setup()
    const alert = t.add(spec([[0, 100], [1000, 200]]))
    expect(t.store.updateAlertPrice(alert.id, 5)).toBe(false)
  })

  it('carries trendline alerts through backup and restore', () => {
    const t = setup()
    t.add(spec([[0, 100], [1000, 200]]))
    const target = new MemoryStorage()
    restoreBackup(parseBackup(JSON.stringify(createBackup(PREFIX, t.storage))), PREFIX, target)
    expect(JSON.parse(target.getItem(ALERTS_KEY)!).alerts).toEqual(t.store.list())
  })
})

describe('telegram BYOK', () => {
  const config = { enabled: true, botToken: '123456789:AAHsecretsecretsecretsecretsecret00', chatId: '-100987654321' }

  it('never puts the token or chat id into a backup, a restore or a share link', async () => {
    const storage = new MemoryStorage()
    saveTelegramConfig(config, storage)
    createAlertStore({ storage, channelFactory: () => null, storageTarget: null })
      .addAlert({ symbol: BTC, direction: 'cross_up', targetPrice: 1 })
    const backup = JSON.stringify(createBackup(PREFIX, storage))
    // 접두사가 비밀 키를 가리키는 경우까지 확인한다
    const hostile = JSON.stringify(createBackup('oc:telegram-byok', storage))
    for (const text of [backup, hostile]) {
      expect(text).not.toContain(config.botToken)
      expect(text).not.toContain(config.chatId)
    }

    const target = new MemoryStorage()
    saveTelegramConfig({ ...config, chatId: '555' }, target)
    restoreBackup(parseBackup(backup), PREFIX, target)
    expect(loadTelegramConfig(target).chatId).toBe('555')

    const token = await encodeSharedChartState({
      symbol: BTC,
      period: { multiplier: 1, timespan: 'hour', text: '1H' },
      mainIndicators: [],
      subIndicators: [],
      yAxisType: 'normal',
      drawings: [drawing([[1, 1], [2, 2]])]
    })
    const shared = JSON.stringify(await decodeShareJson(token))
    expect(shared).not.toContain(config.botToken)
    expect(shared).not.toContain(config.chatId)
    expect(storage.getItem(TELEGRAM_KEY)).toContain(config.botToken)
  })

  it('posts sendMessage only when enabled and never echoes the token in errors', async () => {
    const calls: Array<[string, string]> = []
    const ok = (async (url: string, init: any) => {
      calls.push([url, String(init.body)])
      return { ok: true }
    }) as unknown as typeof fetch
    const storage = new MemoryStorage()
    saveTelegramConfig({ ...config, enabled: false }, storage)
    expect(await sendTelegramAlerts(['a'], storage, ok)).toBeNull()
    saveTelegramConfig(config, storage)
    expect(await sendTelegramAlerts(['a', 'b'], storage, ok)).toEqual({ ok: true })
    expect(calls).toEqual([[`https://api.telegram.org/bot${config.botToken}/sendMessage`, 'chat_id=-100987654321&text=a%0Ab']])

    const down = (async (url: string) => { throw new Error(`failed ${url}`) }) as unknown as typeof fetch
    const failed = await sendTelegramMessage(config, 'x', down)
    expect(failed.ok).toBe(false)
    expect(failed.error).not.toContain(config.botToken)
  })

  it('rejects values that would change the request path', async () => {
    const never = (async () => { throw new Error('called') }) as unknown as typeof fetch
    expect((await sendTelegramMessage({ botToken: '123:../../x?y=1', chatId: '1' }, 't', never)).error).toContain('토큰')
    expect((await sendTelegramMessage({ botToken: config.botToken, chatId: 'bad id' }, 't', never)).error).toContain('Chat ID')
  })
})
