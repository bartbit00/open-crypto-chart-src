import { IndicatorSeries, IndicatorTemplate, KLineData } from 'klinecharts'
import { drawBadge, extractIndicatorContext, formatPrice } from './context'

export interface Sqz4hResultRow {
  side: -1 | 0 | 1
  flip: boolean
  valid: boolean
  skipped: boolean
  entryPx?: number
  stopPx?: number
  tp1?: number
  tp3?: number
  notional?: number
  stopPct?: number
  endIndex?: number
}

export interface Sqz4hOptions {
  acct?: number
  riskPct?: number
  levCap?: number
  minStopPct?: number
  stopBars15?: number
  holdBars15?: number
  chartMinutes?: number
  mintick?: number
  htf4hBars?: KLineData[]
}

const FOUR_HOURS_MS = 4 * 60 * 60 * 1000
const SUPPORTED_MINUTES = new Set([1, 3, 5, 15, 30, 60, 120, 240])

export function aggregateBarsTo4h (bars: KLineData[]): KLineData[] {
  const buckets = new Map<number, KLineData>()
  for (const b of bars) {
    const bucketTs = Math.floor(b.timestamp / FOUR_HOURS_MS) * FOUR_HOURS_MS
    const existing = buckets.get(bucketTs)
    if (!existing) {
      buckets.set(bucketTs, {
        timestamp: bucketTs,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
        volume: b.volume ?? 0
      })
    } else {
      existing.high = Math.max(existing.high, b.high)
      existing.low = Math.min(existing.low, b.low)
      existing.close = b.close
      existing.volume = (existing.volume ?? 0) + (b.volume ?? 0)
    }
  }
  return Array.from(buckets.values()).sort((a, b) => a.timestamp - b.timestamp)
}

export function computeSqueezeMomentumSeries (bars4h: KLineData[]): Map<number, number> {
  const n = bars4h.length
  const y = new Array<number>(n).fill(NaN)
  for (let i = 19; i < n; i += 1) {
    let hh = -Infinity
    let ll = Infinity
    let sumClose = 0
    for (let j = i - 19; j <= i; j += 1) {
      hh = Math.max(hh, bars4h[j].high)
      ll = Math.min(ll, bars4h[j].low)
      sumClose += bars4h[j].close
    }
    const avgHL = (hh + ll) / 2
    const sma = sumClose / 20
    const center = (avgHL + sma) / 2
    y[i] = bars4h[i].close - center
  }

  // x = 0..19 선형회귀 끝점 (a + b * 19)
  const sumX = 190
  const sumX2 = 2470
  const denom = 20 * sumX2 - sumX * sumX

  const result = new Map<number, number>()
  for (let k = 38; k < n; k += 1) {
    let valid = true
    let sumY = 0
    let sumXY = 0
    for (let j = 0; j < 20; j += 1) {
      const val = y[k - 19 + j]
      if (!Number.isFinite(val)) {
        valid = false
        break
      }
      sumY += val
      sumXY += j * val
    }
    if (valid) {
      const slope = (20 * sumXY - sumX * sumY) / denom
      const intercept = (sumY - slope * sumX) / 20
      result.set(Math.floor(bars4h[k].timestamp / FOUR_HOURS_MS) * FOUR_HOURS_MS, intercept + slope * 19)
    }
  }
  return result
}

export function computeSqz4hSignals (bars: KLineData[], options: Sqz4hOptions = {}): { rows: Sqz4hResultRow[], supported: boolean } {
  const chartMinutes = options.chartMinutes ?? 15
  const stopBars15 = options.stopBars15 ?? 80
  const holdBars15 = options.holdBars15 ?? 192

  const supported = SUPPORTED_MINUTES.has(chartMinutes) &&
    (stopBars15 * 15) % chartMinutes === 0 &&
    (holdBars15 * 15) % chartMinutes === 0

  const rows: Sqz4hResultRow[] = bars.map(() => ({
    side: 0,
    flip: false,
    valid: false,
    skipped: false
  }))

  if (!supported || bars.length === 0) {
    return { rows, supported }
  }

  const acct = options.acct ?? 10000
  const riskPct = options.riskPct ?? 1.0
  const levCap = options.levCap ?? 5.0
  const minStopPct = options.minStopPct ?? 0.3
  const mintick = options.mintick ?? 0.1
  const stopBars = Math.round((stopBars15 * 15) / chartMinutes)
  const holdBars = Math.round((holdBars15 * 15) / chartMinutes)

  // HTF 캐시(4H)와 현재 차트 봉에서 합성한 4H를 병합해 충분한 과거/최신 연속성을 보장
  const mergedMap = new Map<number, KLineData>()
  for (const b of aggregateBarsTo4h(bars)) {
    mergedMap.set(b.timestamp, b)
  }
  for (const b of options.htf4hBars ?? []) {
    const ts = Math.floor(b.timestamp / FOUR_HOURS_MS) * FOUR_HOURS_MS
    mergedMap.set(ts, { ...b, timestamp: ts })
  }
  const bars4h = Array.from(mergedMap.values()).sort((a, b) => a.timestamp - b.timestamp)
  const sqzMap = computeSqueezeMomentumSeries(bars4h)

  let side: -1 | 0 | 1 = 0
  let activeSignalIdx = -1

  for (let i = 0; i < bars.length; i += 1) {
    const curBucket = Math.floor(bars[i].timestamp / FOUR_HOURS_MS) * FOUR_HOURS_MS
    const prevBucket = i > 0 ? Math.floor(bars[i - 1].timestamp / FOUR_HOURS_MS) * FOUR_HOURS_MS : -1
    const new4h = i === 0 || curBucket !== prevBucket
    let flip = false

    if (new4h) {
      const v1 = sqzMap.get(curBucket - FOUR_HOURS_MS)
      const v2 = sqzMap.get(curBucket - 2 * FOUR_HOURS_MS)
      const sg = v1 === undefined || !Number.isFinite(v1) || v1 === 0 ? 0 : (v1 > 0 ? 1 : -1)
      const pg = v2 === undefined || !Number.isFinite(v2) || v2 === 0 ? 0 : (v2 > 0 ? 1 : -1)

      if (sg === 0) {
        side = 0
      } else if (sg !== pg && v2 !== undefined && Number.isFinite(v2)) {
        side = sg as -1 | 1
        flip = true
      }

      if (activeSignalIdx >= 0 && side !== rows[activeSignalIdx].side) {
        rows[activeSignalIdx].endIndex = Math.min(rows[activeSignalIdx].endIndex ?? i, i)
        activeSignalIdx = -1
      }
    }

    rows[i].side = side
    rows[i].flip = flip

    if (flip && side !== 0) {
      const enough = i >= stopBars
      if (!enough) {
        rows[i].skipped = true
        continue
      }
      let extreme = side > 0 ? Infinity : -Infinity
      for (let j = i - stopBars; j < i; j += 1) {
        extreme = side > 0 ? Math.min(extreme, bars[j].low) : Math.max(extreme, bars[j].high)
      }
      const stopPx = side > 0 ? extreme - mintick : extreme + mintick
      const entryPx = bars[i].open * (1 + side * 0.0001)
      const rd = side * (entryPx - stopPx)
      const valid = rd > 0 && rd >= (minStopPct / 100) * entryPx
      if (valid) {
        const tp1 = entryPx + side * rd
        const tp3 = entryPx + side * 3 * rd
        const notional = Math.min(acct * (riskPct / 100) / (rd / entryPx), acct * levCap)
        rows[i].valid = true
        rows[i].entryPx = entryPx
        rows[i].stopPx = stopPx
        rows[i].tp1 = tp1
        rows[i].tp3 = tp3
        rows[i].notional = notional
        rows[i].stopPct = (rd / entryPx) * 100
        rows[i].endIndex = i + holdBars
        activeSignalIdx = i
      } else {
        rows[i].skipped = true
      }
    }
  }

  return { rows, supported }
}

const sqz4hGuide: IndicatorTemplate<Sqz4hResultRow> = {
  name: 'SQZ4H_GUIDE',
  shortName: 'SQZ4H',
  series: 'price' as IndicatorSeries,
  calcParams: [10000, 1.0, 5.0, 0.3, 80, 192],
  figures: [],
  calc: (dataList, indicator) => {
    const ctx = extractIndicatorContext(indicator.extendData)
    const [acct = 10000, riskPct = 1.0, levCap = 5.0, minStopPct = 0.3, stopBars15 = 80, holdBars15 = 192] = indicator.calcParams
    const { rows } = computeSqz4hSignals(dataList, {
      acct,
      riskPct,
      levCap,
      minStopPct,
      stopBars15,
      holdBars15,
      chartMinutes: ctx.chartMinutes,
      mintick: ctx.mintick,
      htf4hBars: ctx.htf4hBars
    })
    return rows
  },
  draw: ({ ctx, indicator, visibleRange, bounding, barSpace, xAxis, yAxis }) => {
    const runtime = extractIndicatorContext(indicator.extendData)
    const results = indicator.result
    if (!results || results.length === 0) return true

    if (!SUPPORTED_MINUTES.has(runtime.chartMinutes)) {
      drawBadge(ctx, bounding.left + 12, bounding.top + 36, 'SQZ4H: 1·3·5·15·30·60·120·240분봉에서만 지원됩니다.', 'rgba(220, 60, 60, 0.85)')
      return true
    }

    ctx.save()
    ctx.beginPath()
    ctx.rect(bounding.left, bounding.top, bounding.width, bounding.height)
    ctx.clip()

    // 1. 4시간봉 방향 배경 틴트
    const fromIdx = Math.max(0, visibleRange.from - 1)
    const toIdx = Math.min(results.length - 1, visibleRange.to + 1)
    const halfBar = Math.max(barSpace.bar / 2, 1)

    for (let i = fromIdx; i <= toIdx; i += 1) {
      const r = results[i]
      if (!r || r.side === 0) continue
      const x = xAxis.convertToPixel(i)
      ctx.fillStyle = r.side > 0 ? 'rgba(59, 130, 246, 0.065)' : 'rgba(255, 109, 0, 0.065)'
      ctx.fillRect(x - halfBar, bounding.top, Math.max(barSpace.bar, 2), bounding.height)
    }

    // 2. 기준가 · 손절 · 1R · 3R 수평선 및 라벨
    for (let i = 0; i < results.length; i += 1) {
      const r = results[i]
      if (!r) continue
      const endIdx = r.endIndex ?? i
      if (endIdx < visibleRange.from || i > visibleRange.to) continue

      if (r.skipped) {
        const x = xAxis.convertToPixel(i)
        drawBadge(ctx, x - 20, bounding.top + 48, '건너뜀', 'rgba(100, 110, 125, 0.85)')
        continue
      }
      if (!r.valid || r.entryPx === undefined || r.stopPx === undefined || r.tp1 === undefined || r.tp3 === undefined) continue

      const x1 = xAxis.convertToPixel(i)
      const x2 = xAxis.convertToPixel(endIdx)
      const isLong = r.side > 0
      const mainColor = isLong ? '#3B82F6' : '#FF6D00'

      const drawHorizontal = (price: number, color: string, dash: number[], width: number) => {
        const y = yAxis.convertToPixel(price)
        ctx.save()
        ctx.strokeStyle = color
        ctx.lineWidth = width
        ctx.setLineDash(dash)
        ctx.beginPath()
        ctx.moveTo(x1, y)
        ctx.lineTo(x2, y)
        ctx.stroke()
        ctx.restore()
      }

      drawHorizontal(r.entryPx, mainColor, [], 1.2)
      drawHorizontal(r.stopPx, '#ef4444', [4, 3], 1.2)
      drawHorizontal(r.tp1, '#10b981', [2, 3], 1)
      drawHorizontal(r.tp3, '#10b981', [], 1.2)

      const yEntry = yAxis.convertToPixel(r.entryPx)
      const labelY = isLong ? Math.min(bounding.top + bounding.height - 54, yEntry + 10) : Math.max(bounding.top + 8, yEntry - 54)
      const labelText = `${isLong ? '롱' : '숏'} 손절 ${formatPrice(r.stopPx, runtime.mintick)} (${(r.stopPct ?? 0).toFixed(2)}%)\n1R ${formatPrice(r.tp1, runtime.mintick)} / 3R ${formatPrice(r.tp3, runtime.mintick)}\n명목 ${Math.round(r.notional ?? 0).toLocaleString()} USDT`
      drawBadge(ctx, x1 + 4, labelY, labelText, isLong ? 'rgba(59, 130, 246, 0.88)' : 'rgba(235, 98, 0, 0.88)')
    }

    ctx.restore()
    return true
  }
}

export default sqz4hGuide
