import { Hlc, rollingMax, rollingMin } from './common'

export interface BandRow {
  upper?: number
  mid?: number
  lower?: number
}

export function computeDonchian (bars: Hlc[], period = 20): BandRow[] {
  const top = rollingMax(bars.map(b => b.high), period)
  const bottom = rollingMin(bars.map(b => b.low), period)
  return bars.map((_, i) => {
    const upper = top[i]
    const lower = bottom[i]
    return upper === undefined || lower === undefined ? {} : { upper, mid: (upper + lower) / 2, lower }
  })
}
