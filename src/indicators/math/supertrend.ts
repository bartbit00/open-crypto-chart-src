import { wilderAtr } from './atr'
import { Hlc } from './common'

export interface SuperTrendRow {
  up?: number
  down?: number
  trend?: 1 | -1
  flip?: boolean
}

export function computeSuperTrend (bars: Hlc[], period = 10, multiplier = 3): SuperTrendRow[] {
  const atr = wilderAtr(bars, period)
  const rows: SuperTrendRow[] = bars.map(() => ({}))
  let upper = 0
  let lower = 0
  let trend: 1 | -1 | 0 = 0

  for (let i = 0; i < bars.length; i += 1) {
    const a = atr[i]
    if (a === undefined) continue
    const mid = (bars[i].high + bars[i].low) / 2
    const basicUpper = mid + multiplier * a
    const basicLower = mid - multiplier * a
    const prev: 1 | -1 | 0 = trend

    if (prev === 0) {
      upper = basicUpper
      lower = basicLower
      trend = bars[i].close >= mid ? 1 : -1
    } else {
      const prevClose = bars[i - 1].close
      upper = basicUpper < upper || prevClose > upper ? basicUpper : upper
      lower = basicLower > lower || prevClose < lower ? basicLower : lower
      if (prev === 1) trend = bars[i].close < lower ? -1 : 1
      else trend = bars[i].close > upper ? 1 : -1
    }

    rows[i] = trend === 1 ? { up: lower, trend } : { down: upper, trend }
    if (prev !== 0 && prev !== trend) rows[i].flip = true
  }
  return rows
}
