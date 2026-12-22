import { IndicatorSeries } from 'klinecharts'
import { IndicatorPlugin } from '../../plugins/indicatorPlugin'
import { toLength, toMultiplier } from '../math/common'
import { SuperTrendRow, computeSuperTrend } from '../math/supertrend'
import { line } from './draw'

const superTrend: IndicatorPlugin<SuperTrendRow> = {
  pane: 'main',
  labelKo: '슈퍼트렌드',
  labelEn: 'SuperTrend',
  settingFields: [
    { labelKo: 'ATR 기간', labelEn: 'ATR Period', default: 10, precision: 0, min: 1 },
    { labelKo: 'ATR 배수', labelEn: 'ATR Multiplier', default: 3, precision: 2, min: 0.1 }
  ],
  template: {
    name: 'SUPERTREND',
    shortName: 'SuperTrend',
    series: 'price' as IndicatorSeries,
    figures: [
      // 색은 화면의 상승·하락 색 설정을 따른다
      { key: 'up', title: '상승: ', type: 'line', styles: (_data, _indicator, defaults) => ({ color: defaults.ohlc.upColor }) },
      { key: 'down', title: '하락: ', type: 'line', styles: (_data, _indicator, defaults) => ({ color: defaults.ohlc.downColor }) }
    ],
    styles: { lines: [line('#10B981', 2), line('#EF4444', 2)] },
    calc: (dataList, indicator) => {
      const [period, mult] = indicator.calcParams
      return computeSuperTrend(dataList, toLength(period, 10), toMultiplier(mult, 3))
    },
    draw: ({ ctx, indicator, visibleRange, xAxis, yAxis, defaultStyles }) => {
      ctx.save()
      for (let i = Math.max(0, visibleRange.from); i < visibleRange.to; i += 1) {
        const row = indicator.result[i]
        if (!row?.flip) continue
        ctx.fillStyle = row.trend === 1 ? defaultStyles.ohlc.upColor : defaultStyles.ohlc.downColor
        ctx.beginPath()
        ctx.arc(xAxis.convertToPixel(i), yAxis.convertToPixel((row.up ?? row.down)!), 3, 0, Math.PI * 2)
        ctx.fill()
      }
      ctx.restore()
      return false
    }
  }
}

export default superTrend
