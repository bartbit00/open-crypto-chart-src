import { wilderAtr } from './atr'
import { Hlc, emaSeries } from './common'
import { BandRow } from './donchian'

export function computeKeltner (bars: Hlc[], emaLen = 20, atrLen = 10, multiplier = 2): BandRow[] {
  const basis = emaSeries(bars.map(b => b.close), emaLen)
  const atr = wilderAtr(bars, atrLen)
  return bars.map((_, i) => {
    const mid = basis[i]
    if (mid === undefined) return {}
    const a = atr[i]
    return a === undefined ? { mid } : { upper: mid + multiplier * a, mid, lower: mid - multiplier * a }
  })
}
