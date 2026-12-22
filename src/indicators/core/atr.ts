import { IndicatorSeries } from 'klinecharts'
import { IndicatorPlugin } from '../../plugins/indicatorPlugin'
import { wilderAtr } from '../math/atr'
import { toLength } from '../math/common'
import { line } from './draw'

const atr: IndicatorPlugin<{ atr?: number }> = {
  pane: 'sub',
  labelKo: 'ATR (평균 실제 범위)',
  labelEn: 'ATR (Average True Range)',
  settingFields: [{ labelKo: '기간', labelEn: 'Period', default: 14, precision: 0, min: 1 }],
  template: {
    // KLineChart 9.8.12에는 ATR 내장 지표가 없다
    name: 'ATR_STD',
    shortName: 'ATR',
    // 값이 가격 단위라 가격 소수 자릿수를 따른다
    series: 'price' as IndicatorSeries,
    figures: [{ key: 'atr', title: 'ATR: ', type: 'line' }],
    styles: { lines: [line('#06B6D4', 1.6)] },
    calc: (dataList, indicator) => wilderAtr(dataList, toLength(indicator.calcParams[0], 14)).map(v => v === undefined ? {} : { atr: v })
  }
}

export default atr
