import { ExtendedKLineData, Period } from '../types'

export type BarUpdateKind = 'replace-last' | 'append' | 'ignore-stale' | 'require-backfill'

export interface BarGap {
  fromTs: number
  toTs: number
  missing: number
}

export interface LiveTick {
  price: number
  ts: number
  volume?: number
}

// 월봉처럼 간격이 일정하지 않은 주기를 구멍으로 오인하지 않는 허용 배수
const GAP_TOLERANCE = 1.5

export function mergeBars (base: ExtendedKLineData[], incoming: ExtendedKLineData[]): ExtendedKLineData[] {
  const map = new Map<number, ExtendedKLineData>()
  for (const list of [base, incoming]) {
    for (const bar of list) {
      if (!Number.isFinite(bar.timestamp) || !Number.isFinite(bar.close)) continue
      map.set(bar.timestamp, bar)
    }
  }
  return Array.from(map.values()).sort((a, b) => a.timestamp - b.timestamp)
}

export function classifyBarUpdate (
  bars: ExtendedKLineData[],
  incoming: ExtendedKLineData,
  stepMs: number
): BarUpdateKind {
  const last = bars[bars.length - 1]
  if (!last) return 'append'
  if (incoming.timestamp === last.timestamp) return 'replace-last'
  if (incoming.timestamp < last.timestamp) return 'ignore-stale'
  if (stepMs > 0 && incoming.timestamp - last.timestamp > stepMs * GAP_TOLERANCE) return 'require-backfill'
  return 'append'
}

export function findGap (bars: ExtendedKLineData[], stepMs: number): BarGap | null {
  if (!(stepMs > 0)) return null
  for (let i = 1; i < bars.length; i += 1) {
    const diff = bars[i].timestamp - bars[i - 1].timestamp
    if (diff > stepMs * GAP_TOLERANCE) {
      return {
        fromTs: bars[i - 1].timestamp,
        toTs: bars[i].timestamp,
        missing: Math.round(diff / stepMs) - 1
      }
    }
  }
  return null
}

export function aggregateBars (bars: ExtendedKLineData[], targetStepMs: number): ExtendedKLineData[] {
  const out: ExtendedKLineData[] = []
  for (const bar of mergeBars([], bars)) {
    const bucket = Math.floor(bar.timestamp / targetStepMs) * targetStepMs
    const cur = out[out.length - 1]
    if (!cur || cur.timestamp !== bucket) {
      out.push({ ...bar, timestamp: bucket })
      continue
    }
    cur.high = Math.max(cur.high, bar.high)
    cur.low = Math.min(cur.low, bar.low)
    cur.close = bar.close
    cur.volume = (cur.volume ?? 0) + (bar.volume ?? 0)
    if (cur.turnover !== undefined || bar.turnover !== undefined) {
      cur.turnover = (cur.turnover ?? 0) + (bar.turnover ?? 0)
    }
    if (cur.takerBuyVolume !== undefined || bar.takerBuyVolume !== undefined) {
      cur.takerBuyVolume = (cur.takerBuyVolume ?? 0) + (bar.takerBuyVolume ?? 0)
    }
  }
  return out
}

/** 체결가 한 건으로 마지막 봉을 갱신하거나 다음 봉을 연다. 과거 시각의 틱은 lastBar를 그대로 돌려준다 */
export function rollLiveBar (lastBar: ExtendedKLineData, tick: LiveTick, stepMs: number): ExtendedKLineData {
  const { price, ts, volume = 0 } = tick
  if (!Number.isFinite(price) || !Number.isFinite(ts) || ts < lastBar.timestamp) return lastBar
  const steps = Math.floor((ts - lastBar.timestamp) / stepMs)
  if (steps <= 0) {
    return {
      ...lastBar,
      high: Math.max(lastBar.high, price),
      low: Math.min(lastBar.low, price),
      close: price,
      volume: (lastBar.volume ?? 0) + volume
    }
  }
  return {
    timestamp: lastBar.timestamp + steps * stepMs,
    open: price,
    high: price,
    low: price,
    close: price,
    volume
  }
}

export function periodToMs (period: Period): number {
  const m = period.multiplier
  switch (period.timespan) {
    case 'minute': return m * 60 * 1000
    case 'hour': return m * 60 * 60 * 1000
    case 'day': return m * 24 * 60 * 60 * 1000
    case 'week': return m * 7 * 24 * 60 * 60 * 1000
    case 'month': return m * 30 * 24 * 60 * 60 * 1000
    case 'year': return m * 365 * 24 * 60 * 60 * 1000
    default: return 15 * 60 * 1000
  }
}
