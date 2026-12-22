import { snapTimestampToBars } from '../../storage/drawingStorage'
import { CrosshairInput } from '../../types'

export interface CrosshairPoint {
  timestamp: number
  price?: number
  symbolKey: string
}

export interface CrosshairTarget {
  dataIndex: number
  timestamp: number
  price?: number
}

/** 다른 시간봉의 UTC 시각을 이 패널의 봉에 맞춘다. 데이터 범위 밖이면 null */
export function resolveCrosshairTarget (point: CrosshairInput, bars: Array<{ timestamp: number }>): CrosshairTarget | null {
  if (bars.length === 0 || !Number.isFinite(point.timestamp)) return null
  const last = bars[bars.length - 1].timestamp
  const step = bars.length > 1 ? last - bars[bars.length - 2].timestamp : 0
  // 월봉처럼 간격이 일정하지 않은 주기를 위한 여유
  if (point.timestamp < bars[0].timestamp || (step > 0 && point.timestamp >= last + step * 1.5)) return null

  const timestamp = snapTimestampToBars(point.timestamp, bars as any)
  let lo = 0
  let hi = bars.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (bars[mid].timestamp < timestamp) lo = mid + 1
    else hi = mid
  }
  const price = point.sameSymbol && Number.isFinite(point.price) ? point.price : undefined
  return { dataIndex: lo, timestamp, price }
}

export type CrosshairSink = (point: CrosshairPoint | null) => void

export function createCrosshairBus (
  schedule: (run: () => void) => void = run => { requestAnimationFrame(run) }
) {
  const sinks = new Map<number, CrosshairSink>()
  let pending: { source: number, point: CrosshairPoint | null } | null = null
  let scheduled = false
  let dispatching = false
  let enabled = true

  const dispatch = (source: number | null, point: CrosshairPoint | null): void => {
    dispatching = true
    try {
      for (const [id, sink] of sinks) {
        if (id !== source) sink(point)
      }
    } finally {
      dispatching = false
    }
  }

  const run = (): void => {
    scheduled = false
    const next = pending
    pending = null
    if (next && enabled) dispatch(next.source, next.point)
  }

  return {
    register (id: number, sink: CrosshairSink): () => void {
      sinks.set(id, sink)
      return () => {
        if (sinks.get(id) === sink) sinks.delete(id)
      }
    },
    /** 전달 중에 되돌아온 발행은 버려 재귀 루프를 막는다. 한 프레임에는 마지막 값만 보낸다 */
    publish (source: number, point: CrosshairPoint | null): void {
      if (!enabled || dispatching) return
      pending = { source, point }
      if (scheduled) return
      scheduled = true
      schedule(run)
    },
    setEnabled (next: boolean): void {
      if (next === enabled) return
      enabled = next
      pending = null
      if (!next) dispatch(null, null)
    }
  }
}

export type CrosshairBus = ReturnType<typeof createCrosshairBus>
