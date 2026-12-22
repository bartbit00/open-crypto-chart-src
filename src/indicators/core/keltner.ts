import { IndicatorSeries } from 'klinecharts'
import { IndicatorPlugin } from '../../plugins/indicatorPlugin'
import { toLength, toMultiplier } from '../math/common'
import { BandRow } from '../math/donchian'
import { computeKeltner } from '../math/keltner'
import { line } from './draw'

const keltner: IndicatorPlugin<BandRow> = {
  pane: 'main',
  labelKo: '켈트너 채널',
  labelEn: 'Keltner Channel',
  settingFields: [
    { labelKo: 'EMA 기간', labelEn: 'EMA Period', default: 20, precision: 0, min: 1 },
    { labelKo: 'ATR 기간', labelEn: 'ATR Period', default: 10, precision: 0, min: 1 },
    { labelKo: 'ATR 배수', labelEn: 'ATR Multiplier', default: 2, precision: 2, min: 0.1 }
  ],
  template: {
    name: 'KELTNER',
    shortName: 'Keltner',
    series: 'price' as IndicatorSeries,
    figures: [
      { key: 'upper', title: '상단: ', type: 'line' },
      { key: 'mid', title: '중심: ', type: 'line' },
      { key: 'lower', title: '하단: ', type: 'line' }
    ],
    styles: { lines: [line('#F59E0B', 1.2), line('#F59E0B', 1, 'dashed'), line('#F59E0B', 1.2)] },
    calc: (dataList, indicator) => {
      const [emaLen, atrLen, mult] = indicator.calcParams
      return computeKeltner(dataList, toLength(emaLen, 20), toLength(atrLen, 10), toMultiplier(mult, 2))
    }
  }
}

export default keltner
