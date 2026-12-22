import { Series, smaSeries } from './common'

/** Wilder RSI. 상승·하락이 모두 0이면 50 */
export function wilderRsi (closes: number[], period: number): Series {
  const out: Series = new Array(closes.length).fill(undefined)
  if (closes.length <= period) return out
  let gain = 0
  let loss = 0
  for (let i = 1; i < closes.length; i += 1) {
    const change = closes[i] - closes[i - 1]
    const up = Math.max(change, 0)
    const down = Math.max(-change, 0)
    if (i <= period) {
      gain += up / period
      loss += down / period
    } else {
      gain = (gain * (period - 1) + up) / period
      loss = (loss * (period - 1) + down) / period
    }
    if (i >= period) out[i] = gain + loss === 0 ? 50 : 100 * gain / (gain + loss)
  }
  return out
}

export interface StochRsiRow {
  k?: number
  d?: number
}

export function computeStochRsi (closes: number[], rsiLen = 14, stochLen = 14, kSmooth = 3, dSmooth = 3): StochRsiRow[] {
  const rsi = wilderRsi(closes, rsiLen)
  const raw: Series = rsi.map((value, i) => {
    if (value === undefined || i - stochLen + 1 < rsiLen) return undefined
    let min = value
    let max = value
    for (let j = i - stochLen + 1; j < i; j += 1) {
      min = Math.min(min, rsi[j]!)
      max = Math.max(max, rsi[j]!)
    }
    // 창 안의 RSI가 모두 같으면 중립
    return max - min < 1e-9 ? 50 : 100 * (value - min) / (max - min)
  })
  const k = smaSeries(raw, kSmooth)
  const d = smaSeries(k, dSmooth)
  return closes.map((_, i) => {
    const row: StochRsiRow = {}
    if (k[i] !== undefined) row.k = k[i]
    if (d[i] !== undefined) row.d = d[i]
    return row
  })
}
