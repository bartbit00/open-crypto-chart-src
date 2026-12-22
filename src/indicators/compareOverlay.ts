import { IndicatorSeries, IndicatorTemplate, KLineData } from 'klinecharts'
import { CloseBar, NormalizedSeries, alignCloses, normalizeToAnchor } from './math/compare'
import { line } from './core/draw'

export const COMPARE_INDICATOR = 'OC_COMPARE'
export const MAX_COMPARE = 3
export const COMPARE_COLORS = ['#06B6D4', '#EC4899', '#84CC16']

export interface CompareSeries {
  key: string
  label: string
  color: string
  bars: CloseBar[]
}

export interface CompareExtend {
  series: CompareSeries[]
  /** 0% 기준을 찾기 시작하는 봉 번호(화면 왼쪽 끝) */
  from: number
  stepMs: number
}

type Row = Record<string, number>

export function normalizeCompare (dataList: KLineData[], extend: CompareExtend): NormalizedSeries[] {
  const timestamps = dataList.map(b => b.timestamp)
  const closes = dataList.map(b => b.close)
  return extend.series.map(s => normalizeToAnchor(closes, alignCloses(timestamps, s.bars, extend.stepMs), extend.from))
}

export const formatPct = (value: number): string => `${value >= 0 ? '+' : ''}${value.toFixed(2)}%`

/** 봉마다의 값은 기준 종목 가격축 좌표(s0…)와 변화율(p0…)이다 */
export const compareIndicator: IndicatorTemplate<Row> = {
  name: COMPARE_INDICATOR,
  shortName: '비교',
  series: 'price' as IndicatorSeries,
  calcParams: [],
  figures: COMPARE_COLORS.map((_, i) => ({
    key: `s${i}`,
    type: 'line',
    styles: (_data: unknown, indicator: { extendData: any }) => ({ color: (indicator.extendData as CompareExtend | undefined)?.series[i]?.color })
  })),
  styles: { lines: COMPARE_COLORS.map(color => line(color, 1.6)) },
  calc: (dataList, indicator) => {
    const extend = indicator.extendData as CompareExtend | undefined
    const rows: Row[] = dataList.map(() => ({}))
    if (!extend) return rows
    normalizeCompare(dataList, extend).forEach((series, i) => {
      series.values.forEach((value, at) => {
        if (value === undefined) return
        rows[at][`s${i}`] = value
        rows[at][`p${i}`] = series.pct[at]!
      })
    })
    return rows
  },
  createTooltipDataSource: ({ indicator, crosshair }) => {
    const extend = indicator.extendData as CompareExtend | undefined
    const row = indicator.result[crosshair.dataIndex ?? indicator.result.length - 1] as Row | undefined
    const values = (extend?.series ?? []).map((s, i) => {
      const pct = row?.[`p${i}`]
      return {
        title: { text: `${s.label}: `, color: s.color },
        value: { text: pct === undefined ? '-' : formatPct(pct), color: s.color }
      }
    })
    return { name: '비교', calcParamsText: '', icons: [], values }
  }
}
