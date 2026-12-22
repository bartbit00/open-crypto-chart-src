import { Hlc, Series, rollingMax, rollingMin } from './common'

export interface IchimokuRow {
  tenkan?: number
  kijun?: number
  spanA?: number
  spanB?: number
  chikou?: number
}

/**
 * 반환 길이는 bars.length + shift이다. 선행스팬은 shift봉 앞으로, 후행스팬은 shift봉 뒤로 밀려 있다
 */
export function computeIchimoku (bars: Hlc[], tenkanLen = 9, kijunLen = 26, spanBLen = 52, shift = 26): IchimokuRow[] {
  const n = bars.length
  if (n === 0) return []
  const highs = bars.map(b => b.high)
  const lows = bars.map(b => b.low)
  const midline = (period: number): Series => {
    const top = rollingMax(highs, period)
    const bottom = rollingMin(lows, period)
    return top.map((h, i) => h === undefined ? undefined : (h + bottom[i]!) / 2)
  }
  const tenkan = midline(tenkanLen)
  const kijun = midline(kijunLen)
  const spanB = midline(spanBLen)

  const rows: IchimokuRow[] = Array.from({ length: n + shift }, () => ({}))
  for (let i = 0; i < n; i += 1) {
    if (tenkan[i] !== undefined) rows[i].tenkan = tenkan[i]
    if (kijun[i] !== undefined) rows[i].kijun = kijun[i]
    if (tenkan[i] !== undefined && kijun[i] !== undefined) rows[i + shift].spanA = (tenkan[i]! + kijun[i]!) / 2
    if (spanB[i] !== undefined) rows[i + shift].spanB = spanB[i]
    if (i + shift < n) rows[i].chikou = bars[i + shift].close
  }
  return rows
}
