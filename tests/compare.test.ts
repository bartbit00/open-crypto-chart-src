import { describe, expect, it, vi } from 'vitest'
import { CompareBadge, CompareChart, createCompareController } from '../src/chart/compareController'
import { COMPARE_INDICATOR, compareIndicator } from '../src/indicators/compareOverlay'
import { alignCloses, normalizeToAnchor } from '../src/indicators/math/compare'
import { ExtendedKLineData, SymbolInfo } from '../src/types'

const HOUR = 60 * 60 * 1000
const bar = (timestamp: number, close: number): ExtendedKLineData => ({ timestamp, open: close, high: close, low: close, close, volume: 1 })

describe('% 정규화', () => {
  const main = [100, 110, 120, 130]
  const aligned = [undefined, 50, 55, 45]

  it('첫 공통 봉을 0%로 삼는다', () => {
    const out = normalizeToAnchor(main, aligned, 0)
    expect(out.anchor).toBe(1)
    expect(out.values).toEqual([undefined, 110, 121.00000000000001, 99])
    expect(out.pct[1]).toBe(0)
    expect(out.pct[2]).toBeCloseTo(10, 9)
    expect(out.pct[3]).toBeCloseTo(-10, 9)
  })

  it('화면 왼쪽 끝이 바뀌면 기준도 옮긴다', () => {
    const out = normalizeToAnchor(main, aligned, 2)
    expect(out.anchor).toBe(2)
    expect(out.pct[3]).toBeCloseTo((45 / 55 - 1) * 100, 9)
    expect(out.values[3]).toBeCloseTo(120 * 45 / 55, 9)
  })

  it('공통 봉이 없으면 비운다', () => {
    expect(normalizeToAnchor(main, [undefined, undefined, undefined, undefined]).anchor).toBe(-1)
  })

  it('시각 맞춤: 같은 봉 구간을 쓰고, 휴장은 잇고, 오래 비면 버린다', () => {
    const bars = [{ timestamp: 10, close: 5 }, { timestamp: 25, close: 6 }]
    expect(alignCloses([0, 10, 20, 30, 100], bars, 10, 30)).toEqual([undefined, 5, 6, 6, undefined])
  })
})

describe('비교 컨트롤러', () => {
  const mainSymbol: SymbolInfo = { ticker: 'BTCUSDT', exchange: 'BINANCE_PERP' }
  const coin = (ticker: string): SymbolInfo => ({ ticker, exchange: 'BINANCE_PERP' })
  const mainBars = [0, 1, 2, 3].map(i => bar(i * HOUR, 100 + i * 10))

  const setup = () => {
    let indicator: any = null
    const chart: CompareChart = {
      getDataList: () => mainBars,
      getVisibleRange: () => ({ from: 0, to: 4 }),
      getIndicatorByPaneId: () => indicator,
      createIndicator: vi.fn((value: any) => { indicator = value }),
      overrideIndicator: vi.fn((value: any) => { indicator = value }),
      removeIndicator: vi.fn(() => { indicator = null })
    }
    let badges: CompareBadge[] = []
    // 한 번에 2봉만 주는 거래소
    const getHistoryKLineData = vi.fn(async (_s: SymbolInfo, _p: unknown, _from: number, to: number) =>
      mainBars.filter(b => b.timestamp <= to).slice(-2).map(b => bar(b.timestamp, b.close / 10)))
    const controller = createCompareController({
      datafeed: { getHistoryKLineData },
      chart: () => chart,
      period: () => ({ multiplier: 1, timespan: 'hour', text: '1H' }),
      mainSymbol: () => mainSymbol,
      onChange: next => { badges = next }
    })
    return { controller, chart, getHistoryKLineData, badges: () => badges, indicator: () => indicator }
  }

  it('비교 종목이 없으면 차트와 시세를 건드리지 않는다', async () => {
    const { controller, chart, getHistoryKLineData } = setup()
    controller.reset()
    controller.rangeChanged()
    await controller.reload()
    await controller.refresh()
    expect(getHistoryKLineData).not.toHaveBeenCalled()
    expect(chart.createIndicator).not.toHaveBeenCalled()
  })

  it('첫 봉까지 뒤로 넘겨 받고, 제거하면 지표도 없앤다', async () => {
    const { controller, getHistoryKLineData, badges, indicator } = setup()
    expect(await controller.add(coin('ETHUSDT'))).toBe('added')
    expect(getHistoryKLineData).toHaveBeenCalledTimes(2)
    expect(indicator().name).toBe(COMPARE_INDICATOR)
    expect(indicator().extendData.series[0].bars).toHaveLength(4)
    expect(badges()[0]).toMatchObject({ label: 'ETHUSDT', status: 'ready' })
    expect(badges()[0].pct).toBeCloseTo(30, 9)
    controller.remove('BINANCE_PERP:ETHUSDT')
    expect(indicator()).toBeNull()
    expect(badges()).toEqual([])
  })

  it('최대 3개, 중복·현재 종목은 거절', async () => {
    const { controller } = setup()
    expect(await controller.add(mainSymbol)).toBe('duplicate')
    await controller.add(coin('ETHUSDT'))
    expect(await controller.add(coin('ETHUSDT'))).toBe('duplicate')
    await controller.add(coin('SOLUSDT'))
    await controller.add(coin('XRPUSDT'))
    expect(await controller.add(coin('BNBUSDT'))).toBe('full')
  })

  it('지표 계산은 기준 가격축 값과 변화율을 함께 낸다', () => {
    const rows = compareIndicator.calc(mainBars, {
      extendData: { series: [{ key: 'k', label: 'x', color: '#000', bars: mainBars.map(b => bar(b.timestamp, b.close / 10)) }], from: 0, stepMs: HOUR }
    } as any) as Array<Record<string, number>>
    expect(rows[3].s0).toBeCloseTo(130, 9)
    expect(rows[3].p0).toBeCloseTo(30, 9)
  })
})
