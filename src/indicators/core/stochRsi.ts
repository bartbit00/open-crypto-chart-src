import { IndicatorSeries } from 'klinecharts'
import { IndicatorPlugin } from '../../plugins/indicatorPlugin'
import { toLength } from '../math/common'
import { StochRsiRow, computeStochRsi } from '../math/stochRsi'
import { line } from './draw'

type Row = StochRsiRow & { overbought: number, oversold: number }

const stochRsi: IndicatorPlugin<Row> = {
  pane: 'sub',
  labelKo: '스토캐스틱 RSI',
  labelEn: 'Stochastic RSI',
  settingFields: [
    { labelKo: 'RSI 기간', labelEn: 'RSI Period', default: 14, precision: 0, min: 2 },
    { labelKo: '스토캐스틱 기간', labelEn: 'Stochastic Period', default: 14, precision: 0, min: 1 },
    { labelKo: '%K 평활', labelEn: '%K Smoothing', default: 3, precision: 0, min: 1 },
    { labelKo: '%D 평활', labelEn: '%D Smoothing', default: 3, precision: 0, min: 1 }
  ],
  template: {
    name: 'STOCH_RSI',
    shortName: 'StochRSI',
    series: 'normal' as IndicatorSeries,
    precision: 2,
    minValue: 0,
    maxValue: 100,
    figures: [
      { key: 'k', title: '%K: ', type: 'line' },
      { key: 'd', title: '%D: ', type: 'line' },
      // 제목이 없는 선은 범례에 나오지 않는다
      { key: 'overbought', type: 'line' },
      { key: 'oversold', type: 'line' }
    ],
    styles: {
      lines: [
        line('#3B82F6'), line('#F59E0B'),
        line('rgba(148, 163, 184, 0.55)', 1, 'dashed'), line('rgba(148, 163, 184, 0.55)', 1, 'dashed')
      ]
    },
    calc: (dataList, indicator) => {
      const [rsi, stoch, k, d] = indicator.calcParams
      const rows = computeStochRsi(dataList.map(b => b.close), toLength(rsi, 14), toLength(stoch, 14), toLength(k, 3), toLength(d, 3))
      return rows.map(row => ({ ...row, overbought: 80, oversold: 20 }))
    }
  }
}

export default stochRsi
