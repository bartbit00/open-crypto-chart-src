export type LineExtend = 'none' | 'right' | 'both'
export type LineScale = 'linear' | 'log'
export type ChannelBound = 'upper' | 'lower'

export interface LinePoint {
  timestamp: number
  value: number
}

export interface LineOptions {
  extend: LineExtend
  scale: LineScale
}

export interface TrendlineSpec extends LineOptions {
  drawingId: string
  /** 작도 저장 키. 같은 id라도 다른 터미널 접두사·종목의 작도와 섞이지 않게 한다 */
  drawingKey: string
  drawingName: string
  points: LinePoint[]
  channelBound?: ChannelBound
}

const LINE_POINT_COUNT: Record<string, number> = {
  segment: 2,
  rayLine: 2,
  straightLine: 2,
  parallelStraightLine: 3,
  priceChannelLine: 3
}

export const linePointCount = (drawingName: string): number | undefined => LINE_POINT_COUNT[drawingName]

export const isChannelDrawing = (drawingName: string): boolean => LINE_POINT_COUNT[drawingName] === 3

/** 작도 종류별 연장 방식. 왼쪽으로 뻗는 반직선은 오른쪽(미래)에 선이 없다 */
export function lineExtendOf (drawingName: string, points: LinePoint[]): LineExtend {
  if (drawingName === 'segment') return 'none'
  if (drawingName === 'rayLine') return points[0].timestamp <= points[1].timestamp ? 'right' : 'none'
  return 'both'
}

export function lineValueAt (p1: LinePoint, p2: LinePoint, ts: number, options: LineOptions): number | null {
  if (![p1.timestamp, p1.value, p2.timestamp, p2.value, ts].every(Number.isFinite)) return null
  if (p1.timestamp === p2.timestamp) return null
  const log = options.scale === 'log'
  if (log && (p1.value <= 0 || p2.value <= 0)) return null

  const [start, end] = p1.timestamp < p2.timestamp ? [p1, p2] : [p2, p1]
  if (options.extend !== 'both' && ts < start.timestamp) return null
  if (options.extend === 'none' && ts > end.timestamp) return null

  const ratio = (ts - start.timestamp) / (end.timestamp - start.timestamp)
  const from = log ? Math.log(start.value) : start.value
  const to = log ? Math.log(end.value) : end.value
  const at = from + (to - from) * ratio
  const value = log ? Math.exp(at) : at
  return Number.isFinite(value) && (!log || value > 0) ? value : null
}

/**
 * p1–p2가 기준선, p3를 지나는 평행선이 반대편이다.
 * mirrored(가격 채널)는 klinecharts처럼 기준선 너머 같은 간격에 선이 하나 더 있다.
 */
export function channelValuesAt (
  p1: LinePoint,
  p2: LinePoint,
  p3: LinePoint,
  ts: number,
  options: LineOptions & { mirrored?: boolean }
): { upper: number, lower: number } | null {
  const base = lineValueAt(p1, p2, ts, options)
  const anchor = lineValueAt(p1, p2, p3.timestamp, { extend: 'both', scale: options.scale })
  if (base === null || anchor === null || !Number.isFinite(p3.value)) return null
  const log = options.scale === 'log'
  if (log && p3.value <= 0) return null

  // 로그 축의 평행선은 간격이 차이가 아니라 비율이다
  const ratio = p3.value / anchor
  const gap = p3.value - anchor
  const values = [base, log ? base * ratio : base + gap]
  if (options.mirrored) values.push(log ? base / ratio : base - gap)
  if (!values.every(Number.isFinite)) return null
  return { upper: Math.max(...values), lower: Math.min(...values) }
}

export function trendlinePriceAt (spec: TrendlineSpec, ts: number): number | null {
  const [p1, p2, p3] = spec.points
  if (!p1 || !p2) return null
  if (!spec.channelBound) return lineValueAt(p1, p2, ts, spec)
  if (!p3) return null
  const channel = channelValuesAt(p1, p2, p3, ts, {
    extend: spec.extend,
    scale: spec.scale,
    mirrored: spec.drawingName === 'priceChannelLine'
  })
  return channel ? channel[spec.channelBound] : null
}
