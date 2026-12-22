import { IndicatorSeries, IndicatorTemplate, KLineData } from 'klinecharts'
import { extractIndicatorContext } from './context'

export interface CisdSweepLine {
  originIndex: number
  confirmIndex: number
  endIndex: number
  originMs: number
  confirmMs: number
  level: number
  side: 'bull' | 'bear'
  kind: 'CISD' | 'OB'
  sweep: boolean
}

export interface CisdSweepCalcRow {
  line?: CisdSweepLine
}

export interface CisdSweepOptions {
  sweepN?: number
  maxBars?: number
  reveal?: number
  sweepOnly?: number
  maxLines?: number
}

export function computeCisdSweep (bars: KLineData[], options: CisdSweepOptions = {}): {
  lines: CisdSweepLine[]
  allEvents: CisdSweepLine[]
  keptEvents: CisdSweepLine[]
} {
  const sweepN = Math.max(2, Math.round(options.sweepN ?? 20))
  const maxBars = Math.max(1, Math.round(options.maxBars ?? 13))
  const reveal = Math.max(0, Math.round(options.reveal ?? 3))
  const sweepOnly = (options.sweepOnly ?? 1) !== 0
  const maxLines = Math.max(1, Math.round(options.maxLines ?? 200))

  let lastSweepLowBar: number | null = null
  let lastSweepHighBar: number | null = null
  const runStart: Array<number | null> = [null, null]
  const runLength = [0, 0]
  const runLevel: Array<number | null> = [null, null]
  // slots: 0=bear CISD, 1=bear OB, 2=bull CISD, 3=bull OB
  const origins: Array<number | null> = [null, null, null, null]
  const levels: Array<number | null> = [null, null, null, null]

  const allEvents: CisdSweepLine[] = []
  const keptEvents: CisdSweepLine[] = []
  const visibleLines: CisdSweepLine[] = []

  for (let i = 0; i < bars.length; i += 1) {
    const bar = bars[i]
    if (i >= sweepN) {
      let prevLow = Infinity
      let prevHigh = -Infinity
      for (let j = i - sweepN; j < i; j += 1) {
        prevLow = Math.min(prevLow, bars[j].low)
        prevHigh = Math.max(prevHigh, bars[j].high)
      }
      if (bar.low < prevLow) lastSweepLowBar = i
      if (bar.high > prevHigh) lastSweepHighBar = i
    }

    const candleColor = bar.close > bar.open ? 1 : bar.close < bar.open ? -1 : 0

    for (let sideIndex = 0; sideIndex <= 1; sideIndex += 1) {
      const bull = sideIndex === 1
      const against = bull ? -1 : 1
      const runOrigin = runStart[sideIndex]
      const runCount = runLength[sideIndex]

      if (runOrigin !== null && candleColor !== against) {
        const kindIndex = runCount >= 2 ? 0 : 1
        const slot = sideIndex * 2 + kindIndex
        origins[slot] = runOrigin
        levels[slot] = runLevel[sideIndex]
        runStart[sideIndex] = null
        runLength[sideIndex] = 0
        runLevel[sideIndex] = null
      }

      for (let kindIndex = 0; kindIndex <= 1; kindIndex += 1) {
        const slot = sideIndex * 2 + kindIndex
        const origin = origins[slot]
        const level = levels[slot]
        if (origin !== null && level !== null) {
          if (i - origin > maxBars) {
            origins[slot] = null
          } else if (bull ? bar.close > level : bar.close < level) {
            const cisd = kindIndex === 0
            const sweepBar = bull ? lastSweepLowBar : lastSweepHighBar
            const kept = sweepBar !== null && sweepBar >= origin
            const evt: CisdSweepLine = {
              originIndex: origin,
              confirmIndex: i,
              endIndex: i + reveal,
              originMs: bars[origin].timestamp,
              confirmMs: bar.timestamp,
              level,
              side: bull ? 'bull' : 'bear',
              kind: cisd ? 'CISD' : 'OB',
              sweep: kept
            }
            allEvents.push(evt)
            if (kept) keptEvents.push(evt)
            if (!sweepOnly || kept) {
              if (visibleLines.length >= maxLines) {
                visibleLines.shift()
              }
              visibleLines.push(evt)
            }
            origins[slot] = null
          }
        }
      }

      if (candleColor === against) {
        if (runStart[sideIndex] === null) {
          runStart[sideIndex] = i
          runLevel[sideIndex] = bar.open
          runLength[sideIndex] = 0
        }
        runLength[sideIndex] += 1
      }
    }
  }

  return { lines: visibleLines, allEvents, keptEvents }
}

export function computeCisdAuditChecksum (events: CisdSweepLine[]): number {
  let chk = 0
  for (const evt of events) {
    const bull = evt.side === 'bull'
    const cisd = evt.kind === 'CISD'
    const token = (Math.floor(evt.confirmMs / 60000) % 1000003) + (bull ? 7 : 3) + (cisd ? 13 : 5)
    chk = (chk * 31 + token) % 2147483647
  }
  return chk
}

const cisdSweep: IndicatorTemplate<CisdSweepCalcRow> = {
  name: 'CISD_SWEEP',
  shortName: 'CISD Sweep',
  series: 'price' as IndicatorSeries,
  calcParams: [20, 13, 3, 1, 200],
  figures: [],
  calc: (dataList, indicator) => {
    const [sweepN = 20, maxBars = 13, reveal = 3, sweepOnly = 1, maxLines = 200] = indicator.calcParams
    const { lines } = computeCisdSweep(dataList, { sweepN, maxBars, reveal, sweepOnly, maxLines })
    const rows: CisdSweepCalcRow[] = dataList.map(() => ({}))
    for (const ln of lines) {
      rows[ln.confirmIndex] = { line: ln }
    }
    // extract context touch
    void extractIndicatorContext(indicator.extendData)
    return rows
  },
  draw: ({ ctx, indicator, visibleRange, bounding, xAxis, yAxis }) => {
    const results = indicator.result
    if (!results || results.length === 0) return true

    ctx.save()
    ctx.beginPath()
    ctx.rect(bounding.left, bounding.top, bounding.width, bounding.height)
    ctx.clip()

    for (let i = 0; i < results.length; i += 1) {
      const ln = results[i]?.line
      if (!ln) continue
      if (ln.endIndex < visibleRange.from || ln.originIndex > visibleRange.to) continue

      const x1 = xAxis.convertToPixel(ln.originIndex)
      const x2 = xAxis.convertToPixel(ln.endIndex)
      const y = yAxis.convertToPixel(ln.level)
      const color = ln.side === 'bull' ? '#3B82F6' : '#FF6D00'

      ctx.save()
      ctx.strokeStyle = color
      ctx.lineWidth = ln.kind === 'CISD' ? 2 : 1
      ctx.setLineDash(ln.kind === 'CISD' ? [] : [3, 3])
      ctx.beginPath()
      ctx.moveTo(x1, y)
      ctx.lineTo(x2, y)
      ctx.stroke()
      ctx.restore()
    }

    ctx.restore()
    return true
  }
}

export default cisdSweep
