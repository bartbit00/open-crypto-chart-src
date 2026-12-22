import { describe, expect, it } from 'vitest'
import { createReviewQueue, reviewWindow } from '../src/app/stores/reviewQueue'
import { normalizeBinanceExchangeInfo, normalizeBybitInstruments, normalizeOkxInstruments } from '../src/datafeed/symbolCatalog'
import { extractShareTokenFromHash } from '../src/plugins/shareChartHelpers'
import { applyScreenerQuery, buildScreenerCsv, DEFAULT_QUERY } from '../src/screener/filter'
import { createMiniBarsLoader, ema, MiniBar } from '../src/screener/miniBarsLoader'
import { applyPreset, SCREENER_PRESETS } from '../src/screener/presets'
import {
  createScreenerSource, normalizeBinanceScreener, normalizeBybitScreener, normalizeOkxScreener
} from '../src/screener/sources'
import { ScreenerQuery, ScreenerRow } from '../src/screener/types'
import { isScreenerHash, parseScreenerQuery, serializeScreenerQuery } from '../src/screener/urlCodec'
import { SymbolInfo } from '../src/types'

const filters = [{ filterType: 'PRICE_FILTER', tickSize: '0.10' }, { filterType: 'LOT_SIZE', stepSize: '0.001' }]
const contract = (symbol: string, contractType = 'PERPETUAL', quoteAsset = 'USDT') =>
  ({ symbol, contractType, status: 'TRADING', quoteAsset, filters })
const bybitInstrument = (symbol: string, symbolType = '') => ({
  symbol, symbolType, status: 'Trading', contractType: 'LinearPerpetual', quoteCoin: 'USDT',
  priceFilter: { tickSize: '0.01' }, lotSizeFilter: { qtyStep: '0.01' }
})
const okxInstrument = (instId: string, instCategory = '1') => ({ instId, instCategory, state: 'live', tickSz: '0.1', lotSz: '0.01' })

const catalog: SymbolInfo[] = [
  ...normalizeBinanceExchangeInfo({
    symbols: [contract('BTCUSDT'), contract('TSLAUSDT', 'TRADIFI_PERPETUAL'), contract('NEWUSDT'), contract('ETHBTC', 'PERPETUAL', 'BTC')]
  }, 'BINANCE_PERP').map(s => s.ticker === 'BTCUSDT' ? { ...s, koName: '비트코인' } : s),
  ...normalizeBybitInstruments([bybitInstrument('BTCUSDT'), bybitInstrument('XAUUSDT', 'commodity')]),
  ...normalizeOkxInstruments({ data: [okxInstrument('BTC-USDT-SWAP'), okxInstrument('NVDA-USDT-SWAP', '3')] })
]

const ticker24h = (symbol: string, over: Record<string, string> = {}) => ({
  symbol, lastPrice: '150', priceChangePercent: '6.5', quoteVolume: '80000000', highPrice: '200', lowPrice: '100', ...over
})
const binanceTickers = [ticker24h('BTCUSDT'), ticker24h('TSLAUSDT'), ticker24h('NEWUSDT'), ticker24h('ETHBTC'), ticker24h('BTCUSDT_261225')]
const binancePremium = [
  { symbol: 'BTCUSDT', lastFundingRate: '0.00030000' },
  { symbol: 'TSLAUSDT', lastFundingRate: '0.00000000' },
  { symbol: 'NEWUSDT', lastFundingRate: '' }
]
const bybitTickers = {
  retCode: 0,
  result: {
    list: [
      {
        symbol: 'BTCUSDT', lastPrice: '100', price24hPcnt: '-0.0712', turnover24h: '20000000', highPrice24h: '120',
        lowPrice24h: '100', fundingRate: '-0.0004', openInterestValue: '90000000'
      },
      {
        symbol: 'XAUUSDT', lastPrice: '2700', price24hPcnt: '0.01', turnover24h: '6000000', highPrice24h: '2700',
        lowPrice24h: '2700', fundingRate: '', openInterestValue: ''
      },
      { symbol: 'BTCUSDT-26DEC25', lastPrice: '101', price24hPcnt: '0', turnover24h: '1' }
    ]
  }
}
const okxTickers = {
  code: '0',
  data: [
    { instId: 'BTC-USDT-SWAP', last: '100', open24h: '80', high24h: '110', low24h: '70', volCcy24h: '1000000' },
    { instId: 'NVDA-USDT-SWAP', last: '50', open24h: '50', high24h: '60', low24h: '40', volCcy24h: '10' }
  ]
}
const okxOi = { code: '0', data: [{ instId: 'BTC-USDT-SWAP', oiUsd: '60000000' }] }

const allRows = (): ScreenerRow[] => [
  ...normalizeBinanceScreener(binanceTickers, binancePremium, catalog),
  ...normalizeBybitScreener(bybitTickers, catalog),
  ...normalizeOkxScreener(okxTickers, okxOi, catalog)
]
const keys = (rows: ScreenerRow[]) => rows.map(r => r.marketKey)
const query = (patch: Partial<ScreenerQuery>): ScreenerQuery => ({ ...DEFAULT_QUERY, ...patch })

describe('거래소 시세 정규화', () => {
  it('Binance: TradFi 분류, 분기물·BTC 호가 제외, 결측 펀딩·OI는 null', () => {
    const rows = normalizeBinanceScreener(binanceTickers, binancePremium, catalog)
    expect(keys(rows)).toEqual(['BINANCE_PERP:BTCUSDT', 'BINANCE_PERP:TSLAUSDT', 'BINANCE_PERP:NEWUSDT'])
    expect(rows[0]).toMatchObject({
      assetClass: 'crypto', price: 150, change24hPct: 6.5, quoteVolume24h: 80e6, rangePos24h: 50,
      fundingRatePct: 0.03, openInterestUsd: null
    })
    expect(rows[1]).toMatchObject({ assetClass: 'tradfi', fundingRatePct: 0 })
    expect(rows[2].fundingRatePct).toBeNull()
    expect(normalizeBinanceScreener(binanceTickers, null, catalog).every(r => r.fundingRatePct === null)).toBe(true)
  })

  it('Bybit: 비율을 %로, 빈 값은 null, 고저가 같으면 위치 없음', () => {
    const rows = normalizeBybitScreener(bybitTickers, catalog)
    expect(keys(rows)).toEqual(['BYBIT_PERP:BTCUSDT', 'BYBIT_PERP:XAUUSDT'])
    expect(rows[0]).toMatchObject({ change24hPct: -7.12, fundingRatePct: -0.04, openInterestUsd: 90e6, rangePos24h: 0 })
    expect(rows[1]).toMatchObject({ assetClass: 'tradfi', fundingRatePct: null, openInterestUsd: null, rangePos24h: null })
  })

  it('OKX: 거래대금 환산, OI 매칭, 펀딩은 null', () => {
    const rows = normalizeOkxScreener(okxTickers, okxOi, catalog)
    expect(rows[0]).toMatchObject({ change24hPct: 25, quoteVolume24h: 100e6, openInterestUsd: 60e6, fundingRatePct: null })
    expect(rows[1]).toMatchObject({ assetClass: 'tradfi', openInterestUsd: null })
    expect(normalizeOkxScreener(okxTickers, null, catalog).every(r => r.openInterestUsd === null)).toBe(true)
  })

  it('목록 형식이 틀리면 실패로 처리한다', () => {
    expect(() => normalizeBinanceScreener({ code: -1003 }, [], catalog)).toThrow()
    expect(() => normalizeBybitScreener({ retCode: 10006 }, catalog)).toThrow()
    expect(() => normalizeOkxScreener(null, null, catalog)).toThrow()
  })

  it('카탈로그를 못 받은 거래소는 무기한 티커만 만들어 쓴다', () => {
    expect(keys(normalizeBybitScreener(bybitTickers, []))).toEqual(['BYBIT_PERP:BTCUSDT', 'BYBIT_PERP:XAUUSDT'])
  })
})

describe('수집기', () => {
  const deps = (broken: string[] = []) => {
    const urls: string[] = []
    let time = 1000
    const source = createScreenerSource({
      getCatalog: async () => catalog,
      now: () => time,
      fetchJson: async url => {
        urls.push(url)
        if (broken.some(part => url.includes(part))) throw new Error('down')
        if (url.includes('ticker/24hr')) return binanceTickers
        if (url.includes('premiumIndex')) return binancePremium
        if (url.includes('bybit')) return bybitTickers
        if (url.includes('open-interest')) return okxOi
        return okxTickers
      }
    })
    return { source, urls, advance: (ms: number) => { time += ms } }
  }

  it('거래소별 일괄 조회만 하고 업비트는 부르지 않는다. 30초 캐시와 강제 새로고침', async () => {
    const { source, urls, advance } = deps()
    await source.load()
    expect(urls).toHaveLength(5)
    expect(urls.some(u => u.includes('upbit'))).toBe(false)
    advance(29_000)
    await source.load()
    expect(urls).toHaveLength(5)
    await source.load(true)
    expect(urls).toHaveLength(10)
    advance(31_000)
    await source.load()
    expect(urls).toHaveLength(15)
  })

  it('한 곳이 실패해도 나머지는 보여주고, 부가 항목 누락을 알린다', async () => {
    const result = await deps(['bybit', 'premiumIndex']).source.load()
    expect(result.failed).toEqual(['BYBIT_PERP'])
    expect(result.missing).toEqual(['Binance 펀딩비'])
    expect(result.rows.some(r => r.exchange === 'OKX_PERP')).toBe(true)
  })

  it('모두 실패하면 오류', async () => {
    await expect(deps(['ticker', 'bybit']).source.load()).rejects.toThrow()
  })
})

describe('필터·정렬', () => {
  it('거래대금·등락률·펀딩·OI·TradFi·거래소 조건을 함께 적용한다', () => {
    const rows = allRows()
    expect(keys(applyScreenerQuery(rows, query({ minVolUsd: 50e6, minChangePct: 10 })))).toEqual(['OKX_PERP:BTC-USDT-SWAP'])
    expect(keys(applyScreenerQuery(rows, query({ assetClass: 'tradfi', exchanges: ['BYBIT_PERP'] })))).toEqual(['BYBIT_PERP:XAUUSDT'])
    expect(keys(applyScreenerQuery(rows, query({ maxFundingPct: -0.02, minOiUsd: 50e6 })))).toEqual(['BYBIT_PERP:BTCUSDT'])
    expect(keys(applyScreenerQuery(rows, query({ onlyFavorites: true }), new Set(['BINANCE_PERP:NEWUSDT']))))
      .toEqual(['BINANCE_PERP:NEWUSDT'])
  })

  it('펀딩·OI·위치 조건이 켜지면 null 종목은 빠진다', () => {
    const rows = allRows()
    expect(applyScreenerQuery(rows, query({ minFundingPct: -1 })).every(r => r.fundingRatePct !== null)).toBe(true)
    expect(keys(applyScreenerQuery(rows, query({ maxOiUsd: 1e12 })))).toEqual(['OKX_PERP:BTC-USDT-SWAP', 'BYBIT_PERP:BTCUSDT'])
    expect(keys(applyScreenerQuery(rows, query({ minRangePos: 0 })))).not.toContain('BYBIT_PERP:XAUUSDT')
  })

  it('null은 정렬 방향과 무관하게 맨 아래', () => {
    const rows = allRows()
    for (const sortDir of ['desc', 'asc'] as const) {
      const values = applyScreenerQuery(rows, query({ sortBy: 'fundingRatePct', sortDir })).map(r => r.fundingRatePct)
      const firstNull = values.indexOf(null)
      expect(values.slice(firstNull).every(v => v === null)).toBe(true)
      const known = values.slice(0, firstNull) as number[]
      expect(known).toEqual([...known].sort((a, b) => sortDir === 'asc' ? a - b : b - a))
    }
  })

  it('한글·초성·별칭·거래소 접두어 검색', () => {
    const rows = allRows()
    expect(keys(applyScreenerQuery(rows, query({ search: '비트' })))).toContain('BINANCE_PERP:BTCUSDT')
    expect(keys(applyScreenerQuery(rows, query({ search: 'ㅂㅌㅋㅇ' })))).toContain('BINANCE_PERP:BTCUSDT')
    expect(keys(applyScreenerQuery(rows, query({ search: '테슬라' })))).toEqual(['BINANCE_PERP:TSLAUSDT'])
    expect(keys(applyScreenerQuery(rows, query({ search: 'bybit:btc' })))).toEqual(['BYBIT_PERP:BTCUSDT'])
  })

  it('500행 필터+정렬이 100ms 이내', () => {
    const base = allRows()
    const many = Array.from({ length: 500 }, (_, i) => {
      const source = base[i % base.length]
      const symbol = { ...source.symbol, ticker: `C${i}USDT`, koName: `코인${i}` }
      return { ...source, symbol, marketKey: `BINANCE_PERP:C${i}USDT` as const, quoteVolume24h: i * 1e5 }
    })
    const start = performance.now()
    const found = applyScreenerQuery(many, query({ search: '코인', minVolUsd: 1e6, sortBy: 'change24hPct' }))
    expect(performance.now() - start).toBeLessThan(100)
    expect(found).toHaveLength(490)
  })
})

describe('프리셋 7종', () => {
  const row = (name: string, patch: Partial<ScreenerRow>): ScreenerRow => ({
    ...allRows()[0],
    marketKey: `BINANCE_PERP:${name}`,
    assetClass: 'crypto',
    quoteVolume24h: 100e6,
    change24hPct: 0,
    fundingRatePct: null,
    openInterestUsd: null,
    ...patch
  })
  const rows = [
    row('BIG', { quoteVolume24h: 900e6 }),
    row('UP', { change24hPct: 5, quoteVolume24h: 10e6 }),
    row('UPPER', { change24hPct: 12, quoteVolume24h: 20e6 }),
    row('DOWN', { change24hPct: -9, quoteVolume24h: 11e6 }),
    row('HOT', { fundingRatePct: 0.03, quoteVolume24h: 5e6 }),
    row('COLD', { fundingRatePct: -0.05, quoteVolume24h: 6e6 }),
    row('OI', { openInterestUsd: 70e6, quoteVolume24h: 1e6 }),
    row('STOCK', { assetClass: 'tradfi', quoteVolume24h: 2e6 })
  ]
  const run = (id: string) => applyScreenerQuery(rows, applyPreset(DEFAULT_QUERY, id)).map(r => r.marketKey.split(':')[1])

  it('각 조건과 정렬', () => {
    expect(SCREENER_PRESETS).toHaveLength(7)
    expect(run('volume')).toEqual(['BIG'])
    expect(run('gainers')).toEqual(['UPPER', 'UP'])
    expect(run('losers')).toEqual(['DOWN'])
    expect(run('funding-hot')).toEqual(['HOT'])
    expect(run('funding-inverse')).toEqual(['COLD'])
    expect(run('oi')).toEqual(['OI'])
    expect(run('tradfi')).toEqual(['STOCK'])
  })

  it('프리셋을 바꿔도 보기 설정은 유지한다', () => {
    const next = applyPreset(query({ viewMode: 'grid', gridSize: '4x3', gridTf: '1d', search: 'x' }), 'oi')
    expect(next).toMatchObject({ preset: 'oi', viewMode: 'grid', gridSize: '4x3', gridTf: '1d', search: '' })
  })
})

describe('URL 직렬화', () => {
  it('모든 조건·정렬·보기 설정이 왕복한다', () => {
    const full: ScreenerQuery = {
      preset: null, search: '비트 & share=x', exchanges: ['BINANCE_PERP', 'OKX_PERP'], assetClass: 'crypto',
      minVolUsd: 1_234_567, maxVolUsd: 9e9, minChangePct: -3.5, maxChangePct: 40, minRangePos: 0, maxRangePos: 90,
      minFundingPct: -0.0125, maxFundingPct: 0.1, minOiUsd: 5e6, maxOiUsd: 7e8, onlyFavorites: true,
      sortBy: 'rangePos24h', sortDir: 'asc', viewMode: 'grid', gridSize: '2x2', gridTf: '4h', showEma: false
    }
    const hash = serializeScreenerQuery(full)
    expect(parseScreenerQuery(hash)).toEqual(full)
    expect(extractShareTokenFromHash(hash)).toBeNull()
  })

  it('프리셋에서 지운 조건도 보존한다', () => {
    const changed = { ...applyPreset(DEFAULT_QUERY, 'gainers'), minVolUsd: null }
    expect(parseScreenerQuery(serializeScreenerQuery(changed))).toEqual(changed)
    expect(serializeScreenerQuery(applyPreset(DEFAULT_QUERY, 'losers'))).toBe('#/screener?preset=losers')
    expect(serializeScreenerQuery(DEFAULT_QUERY)).toBe('#/screener')
  })

  it('#share= 해시와 겹치지 않고 잘못된 값은 무시한다', () => {
    expect(parseScreenerQuery('#share=abc')).toBeNull()
    expect(isScreenerHash('#/screenerx')).toBe(false)
    expect(parseScreenerQuery('#/screener?preset=nope&sort=__proto__&minVol=abc&ex=zzz')).toEqual(DEFAULT_QUERY)
  })
})

describe('CSV', () => {
  it('BOM·헤더·결측 빈 값·수식 차단', () => {
    const [first] = normalizeOkxScreener(okxTickers, null, catalog)
    const csv = buildScreenerCsv([{ ...first, symbol: { ...first.symbol, koName: '=HYPERLINK("x")' } }])
    expect(csv.charCodeAt(0)).toBe(0xfeff)
    const [header, line] = csv.slice(1).split('\r\n')
    expect(header.split(',')).toHaveLength(12)
    expect(line).toContain(`"'=HYPERLINK(""x"")"`)
    expect(line.endsWith(',,')).toBe(true)
  })
})

describe('복기 큐', () => {
  it('고른 위치에서 시작하고 200종씩 묶는다', () => {
    expect(reviewWindow(500, 3)).toEqual({ start: 0, end: 200 })
    expect(reviewWindow(500, 250)).toEqual({ start: 200, end: 400 })
    expect(reviewWindow(50, 49)).toEqual({ start: 0, end: 50 })
    const symbols = allRows().map(r => r.symbol)
    const queue = createReviewQueue('screener', '스크리너', symbols, symbols[0], 2)!
    expect(queue.index).toBe(2)
    expect(queue.returnTo).toBe(symbols[0])
  })
})

describe('미니 봉 로더', () => {
  const symbol = (i: number): SymbolInfo => ({ ticker: `C${i}USDT`, exchange: 'BINANCE_PERP' })
  const bar: MiniBar = { timestamp: 1, open: 1, high: 1, low: 1, close: 1, volume: 1 }
  const harness = () => {
    const calls: Array<{ ticker: string, signal: AbortSignal, done: () => void }> = []
    let time = 0
    const loader = createMiniBarsLoader({
      now: () => time,
      fetchBars: (s, _tf, signal) => new Promise((resolve, reject) => {
        calls.push({ ticker: s.ticker, signal, done: () => resolve([bar]) })
        signal.addEventListener('abort', () => reject(new Error('abort')))
      })
    })
    return { loader, calls, advance: (ms: number) => { time += ms } }
  }
  const tick = () => new Promise(resolve => setTimeout(resolve, 0))

  it('동시 4건 제한, 같은 종목은 한 번만, 2분 캐시', async () => {
    const { loader, calls, advance } = harness()
    const all = Array.from({ length: 6 }, (_, i) => loader.load(symbol(i), '1h'))
    const again = loader.load(symbol(0), '1h')
    expect(calls).toHaveLength(4)
    calls.forEach(c => c.done())
    await tick()
    expect(calls).toHaveLength(6)
    calls.slice(4).forEach(c => c.done())
    await Promise.all([...all, again])

    advance(119_000)
    await loader.load(symbol(0), '1h')
    expect(calls).toHaveLength(6)
    advance(2_000)
    loader.load(symbol(0), '1h')
    expect(calls).toHaveLength(7)
  })

  it('취소하면 대기 요청은 보내지 않고 진행 중 요청은 끊는다', async () => {
    const { loader, calls } = harness()
    const controller = new AbortController()
    const all = Array.from({ length: 8 }, (_, i) => loader.load(symbol(i), '1h', controller.signal).catch(e => e.name))
    controller.abort()
    expect(await Promise.all(all)).toEqual(Array(8).fill('AbortError'))
    await tick()
    expect(calls).toHaveLength(4)
    expect(calls.every(c => c.signal.aborted)).toBe(true)
    loader.load(symbol(9), '1h')
    expect(calls).toHaveLength(5)
  })

  it('다른 화면이 아직 기다리면 요청을 유지한다', async () => {
    const { loader, calls } = harness()
    const controller = new AbortController()
    const gone = loader.load(symbol(0), '1h', controller.signal).catch(e => e.name)
    const kept = loader.load(symbol(0), '1h')
    controller.abort()
    expect(calls[0].signal.aborted).toBe(false)
    calls[0].done()
    expect(await gone).toBe('AbortError')
    expect(await kept).toEqual([bar])
  })

  it('EMA 첫 값은 단순평균', () => {
    expect(ema([1, 2, 3, 4], 3)).toEqual([null, null, 2, 3])
  })
})
