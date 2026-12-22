import { COMPARE_COLORS, COMPARE_INDICATOR, CompareExtend, MAX_COMPARE, normalizeCompare } from '../indicators/compareOverlay'
import { mergeBars, periodToMs } from '../datafeed/barMath'
import { toMarketKey } from '../datafeed/marketKey'
import { Datafeed, ExtendedKLineData, Period, SymbolInfo } from '../types'

const MAX_PAGES = 8

export type CompareDatafeed = Pick<Datafeed, 'getHistoryKLineData'> & {
  /** 있으면 비교 시세는 이쪽으로 받는다. 지표 보조 데이터와 실시간 씨앗 봉을 건드리지 않는다 */
  getCompareKLineData?: Datafeed['getHistoryKLineData']
}

export interface CompareChart {
  getDataList: () => ExtendedKLineData[]
  getVisibleRange: () => { from: number, to: number }
  getIndicatorByPaneId: (paneId: string, name: string) => unknown
  createIndicator: (value: any, isStack?: boolean, paneOptions?: any) => unknown
  overrideIndicator: (override: any, paneId?: string) => void
  removeIndicator: (paneId: string, name?: string) => void
}

export interface CompareBadge {
  key: string
  label: string
  color: string
  status: 'loading' | 'ready' | 'empty'
  /** 화면 오른쪽 끝 봉의 기준 대비 변화율(%) */
  pct?: number
}

export type CompareAddResult = 'added' | 'full' | 'duplicate'

interface Item {
  key: string
  symbol: SymbolInfo
  color: string
  status: CompareBadge['status']
  bars: ExtendedKLineData[]
}

export interface CompareDeps {
  datafeed: CompareDatafeed
  chart: () => CompareChart | null
  period: () => Period
  mainSymbol: () => SymbolInfo
  onChange: (badges: CompareBadge[]) => void
}

export function createCompareController (deps: CompareDeps) {
  let items: Item[] = []
  let epoch = 0
  let lastFrom = -1
  let refreshing = false

  const fetchPage = (symbol: SymbolInfo, period: Period, from: number, to: number): Promise<ExtendedKLineData[]> =>
    deps.datafeed.getCompareKLineData
      ? deps.datafeed.getCompareKLineData(symbol, period, from, to)
      : deps.datafeed.getHistoryKLineData(symbol, period, from, to)

  /** 거래소마다 한 번에 주는 봉 수가 달라 from에 닿을 때까지 뒤로 넘긴다 */
  const fetchRange = async (symbol: SymbolInfo, period: Period, from: number, to: number): Promise<ExtendedKLineData[]> => {
    let out: ExtendedKLineData[] = []
    let end = to
    for (let page = 0; page < MAX_PAGES && end > from; page += 1) {
      const bars = await fetchPage(symbol, period, from, end)
      const before = out[0]?.timestamp ?? Infinity
      out = mergeBars(out, bars)
      const earliest = out[0]?.timestamp
      if (earliest === undefined || earliest >= before || earliest <= from) break
      end = earliest - 1
    }
    return out
  }

  const extendData = (): CompareExtend => {
    const mainKey = toMarketKey(deps.mainSymbol())
    return {
      series: items.filter(i => i.key !== mainKey).map(i => ({
        key: i.key,
        label: i.symbol.shortName ?? i.symbol.ticker,
        color: i.color,
        bars: i.bars
      })),
      from: Math.max(0, deps.chart()?.getVisibleRange().from ?? 0),
      stepMs: periodToMs(deps.period())
    }
  }

  const publish = (): void => {
    const chart = deps.chart()
    const extend = chart ? extendData() : null
    const data = chart?.getDataList() ?? []
    const to = Math.min(data.length, chart?.getVisibleRange().to ?? 0)
    const series = extend ? normalizeCompare(data, extend) : []
    deps.onChange(items.map(item => {
      const at = extend?.series.findIndex(s => s.key === item.key) ?? -1
      let pct: number | undefined
      if (at >= 0) {
        for (let i = to - 1; i >= 0 && pct === undefined; i -= 1) pct = series[at].pct[i]
      }
      return { key: item.key, label: item.symbol.shortName ?? item.symbol.ticker, color: item.color, status: item.status, pct }
    }))
  }

  const apply = (): void => {
    const chart = deps.chart()
    if (!chart) return
    const extend = extendData()
    const exists = Boolean(chart.getIndicatorByPaneId('candle_pane', COMPARE_INDICATOR))
    lastFrom = extend.from
    if (extend.series.length === 0) {
      if (exists) chart.removeIndicator('candle_pane', COMPARE_INDICATOR)
    } else if (exists) {
      chart.overrideIndicator({ name: COMPARE_INDICATOR, extendData: extend }, 'candle_pane')
    } else {
      chart.createIndicator({ name: COMPARE_INDICATOR, extendData: extend }, true, { id: 'candle_pane' })
    }
    publish()
  }

  /** 기준 차트의 첫 봉까지 모자란 구간을 받는다 */
  const load = async (item: Item): Promise<void> => {
    const main = deps.chart()?.getDataList() ?? []
    if (main.length === 0) return
    const from = main[0].timestamp
    const first = item.bars[0]?.timestamp
    if (first !== undefined && first <= from) return
    const token = epoch
    let bars: ExtendedKLineData[] = []
    try {
      bars = await fetchRange(item.symbol, deps.period(), from, first === undefined ? Date.now() : first - 1)
    } catch {
      // 다음 갱신에서 다시 시도
    }
    if (token !== epoch || !items.includes(item)) return
    item.bars = mergeBars(bars, item.bars)
    item.status = item.bars.length > 0 ? 'ready' : 'empty'
    apply()
  }

  return {
    get size (): number { return items.length },
    async add (symbol: SymbolInfo): Promise<CompareAddResult> {
      const key = toMarketKey(symbol)
      if (key === toMarketKey(deps.mainSymbol()) || items.some(i => i.key === key)) return 'duplicate'
      if (items.length >= MAX_COMPARE) return 'full'
      const color = COMPARE_COLORS.find(c => !items.some(i => i.color === c))!
      const item: Item = { key, symbol, color, status: 'loading', bars: [] }
      items = [...items, item]
      apply()
      await load(item)
      return 'added'
    },
    remove (key: string): void {
      if (!items.some(i => i.key === key)) return
      items = items.filter(i => i.key !== key)
      apply()
    },
    /** 종목·주기가 바뀌면 받은 봉을 버린다 */
    reset (): void {
      if (items.length === 0) return
      epoch += 1
      for (const item of items) {
        item.bars = []
        item.status = 'loading'
      }
      apply()
    },
    /** 기준 차트의 봉이 새로 왔거나 과거가 더 붙었을 때 */
    async reload (): Promise<void> {
      if (items.length === 0) return
      apply()
      await Promise.all(items.map(load))
    },
    /** 최신 봉을 다시 받는다 */
    async refresh (): Promise<void> {
      if (items.length === 0 || refreshing) return
      refreshing = true
      const token = epoch
      try {
        const period = deps.period()
        await Promise.all(items.map(async item => {
          const last = item.bars[item.bars.length - 1]
          if (!last) return load(item)
          const fresh = await fetchRange(item.symbol, period, last.timestamp - periodToMs(period), Date.now()).catch(() => [])
          if (token === epoch) item.bars = mergeBars(item.bars, fresh)
        }))
        if (token === epoch && items.length > 0) apply()
      } finally {
        refreshing = false
      }
    },
    /** 화면 왼쪽 끝이 바뀌면 0% 기준을 옮긴다 */
    rangeChanged (): void {
      const chart = deps.chart()
      if (!chart || items.length === 0) return
      if (Math.max(0, chart.getVisibleRange().from) !== lastFrom) apply()
      else publish()
    },
    dispose (): void {
      epoch += 1
      items = []
    }
  }
}
