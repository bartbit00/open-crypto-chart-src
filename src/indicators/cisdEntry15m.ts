import { IndicatorSeries, IndicatorTemplate, KLineData } from 'klinecharts'
import { drawBadge, extractIndicatorContext, formatPrice } from './context'

export interface CisdEntryGuideRow {
  taken: boolean
  side: -1 | 0 | 1
  entryPx?: number
  stopPx?: number
  tpPx?: number
  notional?: number
  stopPct?: number
  endIndex?: number
}

export interface CisdEntryOptions {
  acct?: number
  riskPct?: number
  levCap?: number
  tpR?: number
  holdBars?: number
  useTrend?: boolean
  useSession?: boolean
  chartMinutes?: number
  mintick?: number
  htfBars?: KLineData[]
}

function computeEma (values: number[], period: number): number[] {
  const res = new Array<number>(values.length).fill(NaN)
  if (values.length < period) return res
  let sum = 0
  for (let i = 0; i < period; i += 1) sum += values[i]
  let ema = sum / period
  res[period - 1] = ema
  const k = 2 / (period + 1)
  for (let i = period; i < values.length; i += 1) {
    ema = values[i] * k + ema * (1 - k)
    res[i] = ema
  }
  return res
}

export function computeCisdEntrySignals (bars: KLineData[], options: CisdEntryOptions = {}): CisdEntryGuideRow[] {
  const rows: CisdEntryGuideRow[] = bars.map(() => ({ taken: false, side: 0 }))
  if (bars.length < 15) return rows

  const acct = options.acct ?? 10000
  const riskPct = options.riskPct ?? 1.0
  const levCap = options.levCap ?? 5.0
  const tpR = options.tpR ?? 3.0
  const holdBars = Math.max(1, Math.round(options.holdBars ?? 48))
  const useTrend = options.useTrend ?? true
  const useSession = options.useSession ?? true
  const chartMinutes = options.chartMinutes ?? 15
  const mintick = options.mintick ?? 0.1

  const trendMs = chartMinutes === 5 ? 60 * 60 * 1000 : 4 * 60 * 60 * 1000
  const htfSource = (options.htfBars && options.htfBars.length >= 55) ? options.htfBars : bars
  const htfCloses = htfSource.map(b => b.close)
  const htfEma50 = computeEma(htfCloses, 50)

  const MAX_BARS = 13
  const DEDUPE = 12
  const runStart: Array<number | null> = [null, null]
  const runLength = [0, 0]
  const runLevel: Array<number | null> = [null, null]
  const origins: Array<number | null> = [null, null, null, null]
  const levels: Array<number | null> = [null, null, null, null]
  const lastAdopt = [-1000000, -1000000]

  let pendSide: -1 | 0 | 1 = 0
  let pendStop = 0
  let posSide: -1 | 0 | 1 = 0
  let posStop = 0
  let posTp = 0
  let posEnd = -1
  let activeRowIdx = -1
  let htfPtr = 0

  for (let i = 0; i < bars.length; i += 1) {
    const bar = bars[i]

    if (pendSide !== 0) {
      const sd = pendSide
      const stp = pendStop
      pendSide = 0
      const hr = new Date(bar.timestamp).getUTCHours()
      const inSession = !useSession || (hr >= 7 && hr < 21)
      const pe = bar.open * (1 + sd * 0.0001)
      const rd = sd * (pe - stp)
      const okR = rd > 0 && rd >= 0.001 * pe
      if (inSession && okR && posSide === 0) {
        const tp = pe + sd * tpR * rd
        const notional = Math.min(acct * (riskPct / 100) / (rd / pe), acct * levCap)
        posSide = sd
        posStop = stp
        posTp = tp
        posEnd = i + holdBars - 1
        activeRowIdx = i
        rows[i] = {
          taken: true,
          side: sd,
          entryPx: pe,
          stopPx: stp,
          tpPx: tp,
          notional,
          stopPct: (rd / pe) * 100,
          endIndex: posEnd
        }
      }
    }

    if (posSide !== 0 && i >= (activeRowIdx >= 0 ? activeRowIdx : 0)) {
      const stopHit = posSide > 0 ? bar.low <= posStop : bar.high >= posStop
      const tpHit = posSide > 0 ? bar.high >= posTp * 1.0002 : bar.low <= posTp * 0.9998
      if (stopHit || tpHit || i >= posEnd) {
        if (activeRowIdx >= 0) rows[activeRowIdx].endIndex = i
        posSide = 0
        activeRowIdx = -1
      }
    }

    // 직전에 마감된 상위봉 EMA50 방향 판정
    while (htfPtr + 1 < htfSource.length && htfSource[htfPtr + 1].timestamp + trendMs <= bar.timestamp) {
      htfPtr += 1
    }
    let trendSide: -1 | 0 | 1 = 0
    if (htfPtr < htfSource.length && Number.isFinite(htfEma50[htfPtr])) {
      if (htfCloses[htfPtr] > htfEma50[htfPtr]) trendSide = 1
      else if (htfCloses[htfPtr] < htfEma50[htfPtr]) trendSide = -1
    }

    const candleColor = bar.close > bar.open ? 1 : bar.close < bar.open ? -1 : 0
    for (let sideIndex = 0; sideIndex <= 1; sideIndex += 1) {
      const bull = sideIndex === 1
      const against = bull ? -1 : 1
      const runOrigin = runStart[sideIndex]
      const runCount = runLength[sideIndex]

      if (runOrigin !== null && candleColor !== against) {
        const slot = sideIndex * 2 + (runCount >= 2 ? 0 : 1)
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
          if (i - origin > MAX_BARS) {
            origins[slot] = null
          } else if (bull ? bar.close > level : bar.close < level) {
            origins[slot] = null
            if (i - lastAdopt[sideIndex] > DEDUPE) {
              lastAdopt[sideIndex] = i
              const sd: -1 | 1 = bull ? 1 : -1
              if (pendSide === 0 && (!useTrend || trendSide === sd)) {
                let ext = bull ? bar.low : bar.high
                for (let j = origin; j <= i; j += 1) {
                  ext = bull ? Math.min(ext, bars[j].low) : Math.max(ext, bars[j].high)
                }
                pendSide = sd
                pendStop = bull ? ext - mintick : ext + mintick
              }
            }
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

  return rows
}

const cisdEntry15m: IndicatorTemplate<CisdEntryGuideRow> = {
  name: 'CISD_ENTRY',
  shortName: 'CISD Entry',
  series: 'price' as IndicatorSeries,
  calcParams: [10000, 1.0, 5.0, 3.0, 48, 1, 1],
  figures: [],
  calc: (dataList, indicator) => {
    const ctx = extractIndicatorContext(indicator.extendData)
    const [acct = 10000, riskPct = 1.0, levCap = 5.0, tpR = 3.0, holdBars = 48, useTrend = 1, useSession = 1] = indicator.calcParams
    const htfBars = ctx.chartMinutes === 5 ? ctx.htf1hBars : ctx.htf4hBars
    return computeCisdEntrySignals(dataList, {
      acct,
      riskPct,
      levCap,
      tpR,
      holdBars,
      useTrend: useTrend !== 0,
      useSession: useSession !== 0,
      chartMinutes: ctx.chartMinutes,
      mintick: ctx.mintick,
      htfBars
    })
  },
  draw: ({ ctx, indicator, visibleRange, bounding, xAxis, yAxis }) => {
    const runtime = extractIndicatorContext(indicator.extendData)
    const results = indicator.result
    if (!results || results.length === 0) return true

    ctx.save()
    ctx.beginPath()
    ctx.rect(bounding.left, bounding.top, bounding.width, bounding.height)
    ctx.clip()

    for (let i = 0; i < results.length; i += 1) {
      const r = results[i]
      if (!r?.taken || r.entryPx === undefined || r.stopPx === undefined || r.tpPx === undefined) continue
      const endIdx = r.endIndex ?? i
      if (endIdx < visibleRange.from || i > visibleRange.to) continue

      const x1 = xAxis.convertToPixel(i)
      const x2 = xAxis.convertToPixel(endIdx)
      const isLong = r.side > 0
      const mainColor = isLong ? '#3B82F6' : '#FF6D00'

      const drawLine = (px: number, color: string, dash: number[]) => {
        const y = yAxis.convertToPixel(px)
        ctx.save()
        ctx.strokeStyle = color
        ctx.lineWidth = 1.2
        ctx.setLineDash(dash)
        ctx.beginPath()
        ctx.moveTo(x1, y)
        ctx.lineTo(x2, y)
        ctx.stroke()
        ctx.restore()
      }

      drawLine(r.entryPx, mainColor, [])
      drawLine(r.stopPx, '#ef4444', [4, 3])
      drawLine(r.tpPx, '#10b981', [])

      const yEntry = yAxis.convertToPixel(r.entryPx)
      const labelY = isLong ? Math.min(bounding.top + bounding.height - 54, yEntry + 8) : Math.max(bounding.top + 8, yEntry - 54)
      const label = `${isLong ? 'CISD 롱' : 'CISD 숏'} 손절 ${formatPrice(r.stopPx, runtime.mintick)} (${(r.stopPct ?? 0).toFixed(2)}%)\n익절 ${formatPrice(r.tpPx, runtime.mintick)} | 명목 ${Math.round(r.notional ?? 0).toLocaleString()}`
      drawBadge(ctx, x1 + 2, labelY, label, isLong ? 'rgba(59, 130, 246, 0.86)' : 'rgba(235, 98, 0, 0.86)')
    }

    ctx.restore()
    return true
  }
}

export default cisdEntry15m
