import { describe, expect, it } from 'vitest'
import {
  BACKUP_FILE,
  evaluateAlerts,
  fetchMarketPrices,
  formatTelegramAlert,
  main,
  runAlertCycle,
  STATE_FILE,
  trendlinePriceAtRunner
} from '../scripts/alert-runner.mjs'
import { AlertV2 } from '../src/alerts/alertStore'
import { TrendlineSpec, trendlinePriceAt } from '../src/alerts/lineValue'
import { createBackup, parseBackup } from '../src/storage/backup'
import { MemoryStorage } from './helpers/memoryStorage'

const BTC = 'BINANCE_PERP:BTCUSDT'
const NOW = 1_000_000

const alert = (patch: Partial<AlertV2> = {}): AlertV2 => ({
  id: 'a1',
  symbolKey: BTC,
  ticker: 'BTCUSDT',
  exchange: 'BINANCE_PERP',
  kind: 'price',
  direction: 'cross_up',
  targetPrice: 100,
  repeat: 'once',
  cooldownSec: 0,
  status: 'active',
  createdAt: 1,
  ...patch
})

const line = (patch: Partial<TrendlineSpec> = {}): TrendlineSpec => ({
  drawingId: 'd', drawingKey: 'k', drawingName: 'straightLine', extend: 'both', scale: 'linear',
  points: [{ timestamp: 0, value: 100 }, { timestamp: 1000, value: 200 }],
  ...patch
})

const run = (a: AlertV2, prev: number | undefined, price: number) =>
  evaluateAlerts([a], { [BTC]: price }, prev === undefined ? {} : { [BTC]: prev }, NOW)

describe('trendlinePriceAtRunner', () => {
  it('matches the app formula for every line kind, scale and extension', () => {
    const points = [{ timestamp: 100, value: 100 }, { timestamp: 900, value: 250 }, { timestamp: 300, value: 190 }]
    const names = ['segment', 'rayLine', 'straightLine', 'parallelStraightLine', 'priceChannelLine']
    let compared = 0
    for (const drawingName of names) {
      for (const scale of ['linear', 'log'] as const) {
        for (const extend of ['none', 'right', 'both'] as const) {
          for (const channelBound of [undefined, 'upper', 'lower'] as const) {
            for (const list of [points, [points[1], points[0], points[2]], points.slice(0, 2)]) {
              const spec = line({ drawingName, scale, extend, channelBound, points: list })
              for (const ts of [-500, 0, 100, 500, 900, 1500]) {
                expect(trendlinePriceAtRunner(spec, ts)).toBe(trendlinePriceAt(spec, ts))
                compared += 1
              }
            }
          }
        }
      }
    }
    expect(compared).toBe(1620)
  })
})

describe('evaluateAlerts', () => {
  it('only takes a baseline on the first observation', () => {
    expect(run(alert(), undefined, 200)).toMatchObject({ hits: [], changed: false })
  })

  it('detects each direction including an exact touch', () => {
    expect(run(alert(), 99, 100).hits).toHaveLength(1)
    expect(run(alert(), 101, 99).hits).toHaveLength(0)
    expect(run(alert({ direction: 'cross_down' }), 101, 100).hits).toHaveLength(1)
    expect(run(alert({ direction: 'cross_down' }), 99, 101).hits).toHaveLength(0)
    for (const [prev, price] of [[99, 101], [101, 99], [99, 100]]) {
      expect(run(alert({ direction: 'cross_any' }), prev, price).hits).toHaveLength(1)
    }
    expect(run(alert({ direction: 'cross_any' }), 100, 100).hits).toHaveLength(0)
  })

  it('closes a once alert and keeps a repeating one until the cooldown passes', () => {
    expect(run(alert(), 99, 101).updatedAlerts[0]).toMatchObject({ status: 'triggered', triggeredAt: NOW, lastFiredAt: NOW })
    const every = alert({ repeat: 'every', cooldownSec: 60 })
    expect(run(every, 99, 101).updatedAlerts[0]).toMatchObject({ status: 'active', lastFiredAt: NOW })
    expect(run({ ...every, lastFiredAt: NOW - 59_000 }, 99, 101).hits).toHaveLength(0)
    expect(run({ ...every, lastFiredAt: NOW - 60_000 }, 99, 101).hits).toHaveLength(1)
  })

  it('skips paused, triggered and detached alerts', () => {
    for (const patch of [{ status: 'paused' }, { status: 'triggered' }, { detached: true }] as Partial<AlertV2>[]) {
      expect(run(alert(patch), 99, 101).hits).toHaveLength(0)
    }
  })

  it('judges a trendline against the line, using the previous time when known', () => {
    const rising = alert({ kind: 'trendline', trendline: line(), direction: 'cross_down' })
    // 선: t=500에서 150, t=900에서 190. 가격은 160 그대로인데 선이 위로 지나간다
    const moved = evaluateAlerts([rising], { [BTC]: 160 }, { [BTC]: 160 }, 900, { [BTC]: 500 })
    expect(moved.hits[0]).toMatchObject({ target: 190, price: 160 })
    const past = alert({ kind: 'trendline', trendline: line({ extend: 'none' }) })
    expect(evaluateAlerts([past], { [BTC]: 999 }, { [BTC]: 1 }, 5000).hits).toHaveLength(0)
  })

  it('accepts non-positive synthetic values', () => {
    const key = 'SYNTHETIC:KIMP:BTC'
    const kimp = alert({ symbolKey: key, targetPrice: 0, direction: 'cross_down' })
    expect(evaluateAlerts([kimp], { [key]: -0.5 }, { [key]: 0.5 }, NOW).hits).toHaveLength(1)
  })
})

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status })

describe('fetchMarketPrices', () => {
  const routes: Record<string, unknown> = {
    'fapi.binance.com': [{ symbol: 'BTCUSDT', price: '100' }, { symbol: 'ETHUSDT', price: '5' }],
    'data-api.binance.vision': [{ symbol: 'BTCUSDT', price: '101' }],
    'api.bybit.com': { result: { list: [{ symbol: 'BTCUSDT', lastPrice: '101' }] } },
    'www.okx.com': { data: [{ instId: 'BTC-USDT-SWAP', last: '102' }] },
    'api.upbit.com': [{ market: 'KRW-BTC', trade_price: 147000 }, { market: 'KRW-USDT', trade_price: 1414 }],
    'api.bithumb.com': [{ market: 'KRW-BTC', trade_price: 148000 }],
    'api.bitget.com': { data: [{ symbol: 'BTCUSDT', lastPr: '103' }] },
    'api.hyperliquid.xyz': [{ universe: [{ name: 'kPEPE' }] }, [{ markPx: '0.01' }]],
    'open.er-api.com': { rates: { KRW: 1400 } }
  }
  const fake = (blocked: string[] = []) => {
    const hosts: string[] = []
    const impl = (async (url: any) => {
      const host = new URL(String(url)).host
      hosts.push(host)
      return blocked.includes(host) ? json({}, 451) : json(routes[host])
    }) as typeof fetch
    return { impl, hosts }
  }

  it('reads every supported exchange and computes synthetic values', async () => {
    const { impl } = fake()
    const { prices, failed } = await fetchMarketPrices([
      BTC, 'BINANCE_SPOT:BTCUSDT', 'BYBIT_PERP:BTCUSDT', 'OKX_PERP:BTC-USDT-SWAP', 'UPBIT_KRW:KRW-BTC', 'BITHUMB:KRW-BTC',
      'BITGET:BTCUSDT', 'BITGET:BTCUSDT.SPOT', 'HYPERLIQUID:KPEPE',
      'SYNTHETIC:KIMP:BTC', 'SYNTHETIC:KIMP:USDT', 'SYNTHETIC:GAP:BTC_BYBIT_BINANCE', 'SYNTHETIC:RATIO:ETHBTC'
    ], impl)
    expect(failed).toEqual([])
    expect(prices).toMatchObject({
      [BTC]: 100, 'BINANCE_SPOT:BTCUSDT': 101, 'OKX_PERP:BTC-USDT-SWAP': 102, 'BITHUMB:KRW-BTC': 148000,
      'BITGET:BTCUSDT': 103, 'BITGET:BTCUSDT.SPOT': 103, 'HYPERLIQUID:KPEPE': 0.01, 'SYNTHETIC:RATIO:ETHBTC': 0.05
    })
    expect(prices['SYNTHETIC:KIMP:BTC']).toBeCloseTo(5, 9)
    expect(prices['SYNTHETIC:KIMP:USDT']).toBeCloseTo(1, 9)
    expect(prices['SYNTHETIC:GAP:BTC_BYBIT_BINANCE']).toBeCloseTo(100, 9)
  })

  it('only calls the needed exchange and survives one of them failing', async () => {
    const only = fake()
    await fetchMarketPrices(['BYBIT_PERP:BTCUSDT'], only.impl)
    expect(only.hosts).toEqual(['api.bybit.com'])
    const partial = await fetchMarketPrices([BTC, 'BYBIT_PERP:BTCUSDT'], fake(['fapi.binance.com']).impl)
    expect(partial).toEqual({ prices: { 'BYBIT_PERP:BTCUSDT': 101 }, failed: ['BINANCE_PERP'] })
  })

  it('asks Upbit one market at a time when the batch is rejected', async () => {
    const impl = (async (url: any) => {
      const markets = new URL(String(url)).searchParams.get('markets')!
      return markets === 'KRW-BTC' ? json([{ market: 'KRW-BTC', trade_price: 1 }]) : json({}, 404)
    }) as typeof fetch
    expect(await fetchMarketPrices(['UPBIT_KRW:KRW-BTC', 'UPBIT_KRW:KRW-GONE'], impl))
      .toEqual({ prices: { 'UPBIT_KRW:KRW-BTC': 1 }, failed: [] })
  })
})

/** 메모리 Gist + 가짜 거래소·텔레그램 */
function world (alerts: AlertV2[]) {
  const backup = { ...createBackup('open-crypto-chart-terminal', new MemoryStorage()), alertsV2: alerts }
  const files: Record<string, { content: string }> = { [BACKUP_FILE]: { content: JSON.stringify(backup) } }
  const env = { price: 99, telegramUp: true, exchangeUp: true, sent: [] as string[], patches: [] as string[][] }
  const fetchImpl = (async (input: any, init: any = {}) => {
    const url = new URL(String(input))
    if (url.host === 'api.github.com') {
      if (init.method === 'PATCH') {
        const body = JSON.parse(init.body)
        env.patches.push(Object.keys(body.files))
        Object.assign(files, body.files)
      }
      return json({ files })
    }
    if (url.host === 'api.telegram.org') {
      if (!env.telegramUp) return json({}, 500)
      env.sent.push(new URLSearchParams(String(init.body)).get('text')!)
      return json({ ok: true })
    }
    return env.exchangeUp ? json([{ symbol: 'BTCUSDT', price: String(env.price) }]) : json({}, 451)
  }) as typeof fetch
  const cycle = (now = NOW) => runAlertCycle({ gistId: 'abc123', gistToken: 't', botToken: 'b', chatId: '1', fetchImpl, now })
  const stored = (): AlertV2[] => JSON.parse(files[BACKUP_FILE].content).alertsV2
  const state = () => JSON.parse(files[STATE_FILE].content)
  return { env, files, fetchImpl, cycle, stored, state }
}

describe('runAlertCycle', () => {
  it('takes a baseline, fires once, sends and writes back', async () => {
    const w = world([alert({ note: '돌파 확인' })])
    w.env.price = 99
    expect(await w.cycle()).toMatchObject({ active: 1, hits: 0 })
    expect(w.state().lastPrices).toEqual({ [BTC]: 99 })
    expect(w.env.patches).toEqual([[STATE_FILE]])

    w.env.price = 101
    expect(await w.cycle(NOW + 300_000)).toMatchObject({ hits: 1, sent: 1, pending: 0 })
    expect(w.env.sent[0]).toBe('[알람] BTCUSDT 상향 돌파\n거래소: Binance 선물\n목표가: 100\n현재가: 101\n메모: 돌파 확인')
    expect(w.env.patches[1]).toEqual([STATE_FILE, BACKUP_FILE])
    expect(w.stored()[0]).toMatchObject({ status: 'triggered', triggeredAt: NOW + 300_000 })
    expect(() => parseBackup(w.files[BACKUP_FILE].content)).not.toThrow()

    expect(await w.cycle(NOW + 600_000)).toMatchObject({ active: 0, hits: 0 })
    expect(w.env.sent).toHaveLength(1)
  })

  it('takes a new baseline for an edited alert instead of firing on an old price', async () => {
    const w = world([alert({ targetPrice: 200 })])
    await w.cycle()
    w.files[BACKUP_FILE] = { content: JSON.stringify({ app: 'open-crypto-chart', alertsV2: [alert({ targetPrice: 100 })] }) }
    w.env.price = 101
    expect(await w.cycle()).toMatchObject({ hits: 0 })
    expect(w.env.sent).toEqual([])
  })

  it('retries a message that Telegram did not accept', async () => {
    const w = world([alert()])
    await w.cycle()
    w.env.price = 101
    w.env.telegramUp = false
    expect(await w.cycle()).toMatchObject({ hits: 1, sent: 0, pending: 1 })
    w.env.telegramUp = true
    expect(await w.cycle()).toMatchObject({ hits: 0, sent: 1, pending: 0 })
    expect(w.env.sent).toHaveLength(1)
  })

  it('announces a blocked exchange only once and keeps the baseline', async () => {
    const w = world([alert()])
    await w.cycle()
    w.env.exchangeUp = false
    expect(await w.cycle()).toMatchObject({ failed: ['BINANCE_PERP'], sent: 1 })
    expect(await w.cycle()).toMatchObject({ failed: ['BINANCE_PERP'], sent: 0 })
    expect(w.env.sent[0]).toContain('Binance 선물')
    w.env.exchangeUp = true
    w.env.price = 101
    expect(await w.cycle()).toMatchObject({ hits: 1 })
  })

  it('does not record a baseline for a new alert whose price was not fetched', async () => {
    const w = world([alert()])
    w.env.exchangeUp = false
    await w.cycle()
    expect(w.state().watching).toEqual({})
  })
})

describe('main', () => {
  it('skips quietly when a secret is missing', async () => {
    const logs: string[] = []
    const never = (async () => { throw new Error('called') }) as typeof fetch
    expect(await main({ ALERT_GIST_ID: 'abc' }, m => logs.push(m), never)).toBe(0)
    expect(logs[0]).toContain('TELEGRAM_BOT_TOKEN')
  })

  it('logs counts only and no symbols, prices or secrets', async () => {
    const w = world([alert()])
    const env = { ALERT_GIST_ID: 'abc123', ALERT_GIST_TOKEN: 'secret-t', TELEGRAM_BOT_TOKEN: 'secret-b', TELEGRAM_CHAT_ID: '777' }
    const logs: string[] = []
    expect(await main(env, m => logs.push(m), w.fetchImpl)).toBe(0)
    for (const text of ['BTC', 'secret', 'abc123', '99']) expect(logs.join('\n')).not.toContain(text)
    const broken = (async () => json({}, 401)) as typeof fetch
    expect(await main(env, m => logs.push(m), broken)).toBe(1)
  })
})

describe('formatTelegramAlert', () => {
  it('labels trendlines and the way the price went', () => {
    const text = formatTelegramAlert({ alert: alert({ kind: 'trendline', trendline: line() }), target: 150.123456789, price: 149, up: false })
    expect(text).toContain('하향 이탈')
    expect(text).toContain('추세선: 150.12346')
  })
})
