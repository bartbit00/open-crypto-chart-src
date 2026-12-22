export interface Hlc {
  high: number
  low: number
  close: number
}

export type Series = Array<number | undefined>

export const toLength = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 1 ? Math.round(value) : fallback

export const toMultiplier = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback

/** 첫 period개의 단순평균을 씨앗으로 쓰는 EMA */
export function emaSeries (values: number[], period: number): Series {
  const out: Series = new Array(values.length).fill(undefined)
  if (values.length < period) return out
  let ema = 0
  for (let i = 0; i < period; i += 1) ema += values[i]
  ema /= period
  out[period - 1] = ema
  const k = 2 / (period + 1)
  for (let i = period; i < values.length; i += 1) {
    ema = values[i] * k + ema * (1 - k)
    out[i] = ema
  }
  return out
}

/** 앞쪽의 빈 값을 건너뛰고, 연속 period개가 있을 때만 평균을 낸다 */
export function smaSeries (values: Series, period: number): Series {
  const out: Series = new Array(values.length).fill(undefined)
  let sum = 0
  let run = 0
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i]
    if (v === undefined) {
      sum = 0
      run = 0
      continue
    }
    sum += v
    run += 1
    if (run > period) sum -= values[i - period]!
    if (run >= period) out[i] = sum / period
  }
  return out
}

export function rollingMax (values: number[], period: number): Series {
  return rolling(values, period, Math.max)
}

export function rollingMin (values: number[], period: number): Series {
  return rolling(values, period, Math.min)
}

function rolling (values: number[], period: number, pick: (a: number, b: number) => number): Series {
  return values.map((_, i) => {
    if (i < period - 1) return undefined
    let out = values[i]
    for (let j = i - period + 1; j < i; j += 1) out = pick(out, values[j])
    return out
  })
}
