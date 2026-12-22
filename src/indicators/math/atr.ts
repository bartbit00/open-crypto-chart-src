import { Hlc, Series } from './common'

export function trueRanges (bars: Hlc[]): number[] {
  return bars.map((b, i) => {
    if (i === 0) return b.high - b.low
    const prev = bars[i - 1].close
    return Math.max(b.high - b.low, Math.abs(b.high - prev), Math.abs(b.low - prev))
  })
}

/** Wilder ATR: 첫 값은 TR 단순평균, 이후 (직전×(n−1)+TR)/n */
export function wilderAtr (bars: Hlc[], period: number): Series {
  const out: Series = new Array(bars.length).fill(undefined)
  if (bars.length < period) return out
  const tr = trueRanges(bars)
  let atr = 0
  for (let i = 0; i < period; i += 1) atr += tr[i]
  atr /= period
  out[period - 1] = atr
  for (let i = period; i < bars.length; i += 1) {
    atr = (atr * (period - 1) + tr[i]) / period
    out[i] = atr
  }
  return out
}
