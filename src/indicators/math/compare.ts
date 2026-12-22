import { Series } from './common'

export interface CloseBar {
  timestamp: number
  close: number
}

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * 기준 봉 시각에 비교 종목 종가를 맞춘다. 해당 봉 구간이 끝나기 전의 마지막 비교 봉을 쓰되,
 * 휴장(주말 등)은 이어 붙이고 그보다 오래 비면 값을 두지 않는다
 */
export function alignCloses (
  baseTimestamps: number[],
  bars: CloseBar[],
  stepMs: number,
  maxStaleMs = Math.max(stepMs * 3, 4 * DAY_MS)
): Series {
  let ptr = -1
  return baseTimestamps.map(ts => {
    while (ptr + 1 < bars.length && bars[ptr + 1].timestamp < ts + stepMs) ptr += 1
    if (ptr < 0 || ts - bars[ptr].timestamp > maxStaleMs) return undefined
    const close = bars[ptr].close
    return Number.isFinite(close) && close > 0 ? close : undefined
  })
}

export interface NormalizedSeries {
  /** 0% 기준이 된 봉 번호. 공통 봉이 없으면 -1 */
  anchor: number
  /** 기준 종목 가격축에 겹쳐 그릴 값 */
  values: Series
  /** 기준 봉 대비 변화율(%) */
  pct: Series
}

/** from 이후의 첫 공통 봉을 0%로 삼는다 */
export function normalizeToAnchor (baseCloses: number[], aligned: Series, from = 0): NormalizedSeries {
  let anchor = -1
  for (let i = Math.max(0, from); i < aligned.length; i += 1) {
    if (aligned[i] !== undefined && baseCloses[i] > 0) {
      anchor = i
      break
    }
  }
  const empty: Series = new Array(aligned.length).fill(undefined)
  if (anchor < 0) return { anchor, values: empty, pct: [...empty] }
  const ratio = aligned.map(v => v === undefined ? undefined : v / aligned[anchor]!)
  return {
    anchor,
    values: ratio.map(r => r === undefined ? undefined : baseCloses[anchor] * r),
    pct: ratio.map(r => r === undefined ? undefined : (r - 1) * 100)
  }
}
