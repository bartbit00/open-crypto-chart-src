import { ExtendedKLineData } from '../types'
import { BarUpdateKind, classifyBarUpdate, mergeBars } from '../datafeed/barMath'

export type TickResult = BarUpdateKind | 'discard' | 'blocked'

export interface BackfillResult {
  /** reload: applyNewData 필요, update: updates를 순서대로 updateData */
  mode: 'reload' | 'update' | 'none'
  updates: ExtendedKLineData[]
}

const copy = (bar: ExtendedKLineData): ExtendedKLineData => ({ ...bar })

/** 패널 하나의 봉 데이터 소유자. 종목·시간봉이 바뀌면 generation이 올라가 이전 응답은 버려진다 */
export function createChartSession () {
  let generation = 0
  let readyGeneration = -1
  let replay = false
  let bars: ExtendedKLineData[] = []

  const isCurrent = (gen: number): boolean => gen === generation
  const isReady = (gen: number): boolean => gen === generation && gen === readyGeneration

  return {
    get generation (): number { return generation },
    get bars (): ExtendedKLineData[] { return bars },
    isCurrent,
    isReady,
    begin (): number {
      generation += 1
      replay = false
      return generation
    },
    setReplay (active: boolean): void {
      replay = active
    },
    setBars (gen: number, next: ExtendedKLineData[]): boolean {
      if (!isCurrent(gen)) return false
      bars = next.map(copy)
      readyGeneration = gen
      return true
    },
    /** 과거 봉을 앞에 붙이고 실제로 새로 붙은 봉만 돌려준다 */
    prependBars (gen: number, older: ExtendedKLineData[]): ExtendedKLineData[] {
      if (!isReady(gen)) return []
      const firstTs = bars[0]?.timestamp ?? Infinity
      const fresh = older.filter(b => b.timestamp < firstTs).map(copy)
      bars = [...fresh, ...bars]
      return fresh.map(copy)
    },
    applyTick (gen: number, bar: ExtendedKLineData, stepMs: number): TickResult {
      if (!isReady(gen)) return 'discard'
      if (replay) return 'blocked'
      const kind = classifyBarUpdate(bars, bar, stepMs)
      if (kind === 'replace-last') bars[bars.length - 1] = copy(bar)
      else if (kind === 'append') bars.push(copy(bar))
      return kind
    },
    applyBackfill (gen: number, fetched: ExtendedKLineData[], stepMs: number, pending?: ExtendedKLineData): BackfillResult {
      const none: BackfillResult = { mode: 'none', updates: [] }
      if (!isReady(gen) || replay || fetched.length === 0) return none

      const last = bars[bars.length - 1]
      // 조회 범위가 마지막 봉까지 닿지 못하면 이어붙일 수 없어 새로 받은 구간으로 교체
      const unreachable = !last || fetched[0].timestamp - last.timestamp > stepMs * 1.5
      let merged = unreachable ? mergeBars([], fetched) : mergeBars(bars, fetched)
      if (pending && classifyBarUpdate(merged, pending, stepMs) !== 'ignore-stale') {
        merged = mergeBars(merged, [copy(pending)])
      }

      if (unreachable) {
        bars = merged.map(copy)
        return { mode: 'reload', updates: [] }
      }
      const updates = merged.filter(b => b.timestamp >= last.timestamp)
      // updateData는 마지막 봉보다 앞을 못 고치므로, 앞쪽이 채워지거나 바뀌면 다시 그린다
      const older = merged.slice(0, merged.length - updates.length)
      const olderChanged = older.length !== bars.length - 1 ||
        older.some((b, i) => b.high !== bars[i].high || b.low !== bars[i].low || b.close !== bars[i].close)
      bars = merged.map(copy)
      if (olderChanged || updates.length > 2) return { mode: 'reload', updates: [] }
      return updates.length > 0 ? { mode: 'update', updates: updates.map(copy) } : none
    },
    /** KLineChart는 받은 배열을 그대로 보관·변형하므로 항상 복사본을 넘긴다 */
    chartData (end?: number): ExtendedKLineData[] {
      return bars.slice(0, end).map(copy)
    }
  }
}

export type ChartSession = ReturnType<typeof createChartSession>
