import { IndicatorDrawParams, IndicatorSeries } from 'klinecharts'
import { IndicatorPlugin } from '../../plugins/indicatorPlugin'
import { toLength } from '../math/common'
import { IchimokuRow, computeIchimoku } from '../math/ichimoku'
import { bandRuns, drawRange, fillBand, line } from './draw'

const BULL_CLOUD = 'rgba(16, 185, 129, 0.14)'
const BEAR_CLOUD = 'rgba(239, 68, 68, 0.14)'

/** 마지막 봉 이후의 선행스팬은 라이브러리가 그리지 않으므로 직접 잇는다 */
function drawFutureSpan (params: IndicatorDrawParams<IchimokuRow>, key: 'spanA' | 'spanB', color: string, size: number, to: number): void {
  const { ctx, xAxis, yAxis, indicator, kLineDataList } = params
  ctx.save()
  ctx.strokeStyle = color
  ctx.lineWidth = size
  ctx.beginPath()
  let started = false
  for (let i = kLineDataList.length - 1; i <= to; i += 1) {
    const value = indicator.result[i]?.[key]
    if (value === undefined) continue
    const x = xAxis.convertToPixel(i)
    const y = yAxis.convertToPixel(value)
    if (started) ctx.lineTo(x, y)
    else ctx.moveTo(x, y)
    started = true
  }
  ctx.stroke()
  ctx.restore()
}

const ichimoku: IndicatorPlugin<IchimokuRow> = {
  pane: 'main',
  labelKo: '일목균형표',
  labelEn: 'Ichimoku Cloud',
  settingFields: [
    { labelKo: '전환선 기간', labelEn: 'Conversion Period', default: 9, precision: 0, min: 1 },
    { labelKo: '기준선 기간', labelEn: 'Base Period', default: 26, precision: 0, min: 1 },
    { labelKo: '선행스팬B 기간', labelEn: 'Leading Span B Period', default: 52, precision: 0, min: 1 },
    { labelKo: '선행·후행 이동 봉 수', labelEn: 'Displacement', default: 26, precision: 0, min: 1 }
  ],
  template: {
    name: 'ICHIMOKU',
    shortName: 'Ichimoku',
    series: 'price' as IndicatorSeries,
    figures: [
      { key: 'tenkan', title: '전환: ', type: 'line' },
      { key: 'kijun', title: '기준: ', type: 'line' },
      { key: 'spanA', title: '선행A: ', type: 'line' },
      { key: 'spanB', title: '선행B: ', type: 'line' },
      { key: 'chikou', title: '후행: ', type: 'line' }
    ],
    styles: {
      lines: [line('#06B6D4'), line('#EC4899'), line('#10B981', 1), line('#EF4444', 1), line('#A3A3A3', 1)]
    },
    calc: (dataList, indicator) => {
      const [t, k, b, s] = indicator.calcParams
      return computeIchimoku(dataList, toLength(t, 9), toLength(k, 26), toLength(b, 52), toLength(s, 26))
    },
    draw: params => {
      const rows = params.indicator.result
      const [from, to] = drawRange(params, rows.length)
      fillBand(params, bandRuns(i => rows[i]?.spanA, i => rows[i]?.spanB, from, to), bull => bull ? BULL_CLOUD : BEAR_CLOUD)
      drawFutureSpan(params, 'spanA', '#10B981', 1, to)
      drawFutureSpan(params, 'spanB', '#EF4444', 1, to)
      return false
    }
  }
}

export default ichimoku
