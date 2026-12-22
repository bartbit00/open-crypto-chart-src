import { IndicatorSeries } from 'klinecharts'
import { IndicatorPlugin } from '../../plugins/indicatorPlugin'
import { toLength } from '../math/common'
import { BandRow, computeDonchian } from '../math/donchian'
import { bandRuns, drawRange, fillBand, line } from './draw'

const donchian: IndicatorPlugin<BandRow> = {
  pane: 'main',
  labelKo: '돈치안 채널',
  labelEn: 'Donchian Channel',
  settingFields: [{ labelKo: '기간', labelEn: 'Period', default: 20, precision: 0, min: 1 }],
  template: {
    name: 'DONCHIAN',
    shortName: 'Donchian',
    series: 'price' as IndicatorSeries,
    figures: [
      { key: 'upper', title: '상단: ', type: 'line' },
      { key: 'mid', title: '중심: ', type: 'line' },
      { key: 'lower', title: '하단: ', type: 'line' }
    ],
    styles: { lines: [line('#8B5CF6', 1.2), line('#8B5CF6', 1, 'dashed'), line('#8B5CF6', 1.2)] },
    calc: (dataList, indicator) => computeDonchian(dataList, toLength(indicator.calcParams[0], 20)),
    draw: params => {
      const rows = params.indicator.result
      const [from, to] = drawRange(params, rows.length)
      fillBand(params, bandRuns(i => rows[i]?.upper, i => rows[i]?.lower, from, to), () => 'rgba(139, 92, 246, 0.07)')
      return false
    }
  }
}

export default donchian
