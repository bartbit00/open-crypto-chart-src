import { IndicatorSeries, IndicatorTemplate, KLineData, LineType } from 'klinecharts'
import { drawBadge, extractIndicatorContext, formatPrice, measureBadge } from './context'

export interface WyckoffStructRow {
  ema?: number
  upper?: number
  lower?: number
  atr?: number
  stopFloorPct?: number
}

export function computeWyckoffStruct (
  bars: KLineData[],
  emaLen = 200,
  atrLen = 14,
  atrMult = 1.5
): WyckoffStructRow[] {
  const rows: WyckoffStructRow[] = bars.map(() => ({}))
  if (bars.length === 0) return rows

  const emaPeriod = Math.max(2, Math.round(emaLen))
  const atrPeriod = Math.max(2, Math.round(atrLen))

  // EMA 계산
  let emaVal: number | undefined
  if (bars.length >= emaPeriod) {
    let sum = 0
    for (let i = 0; i < emaPeriod; i += 1) sum += bars[i].close
    emaVal = sum / emaPeriod
    rows[emaPeriod - 1].ema = emaVal
    const k = 2 / (emaPeriod + 1)
    for (let i = emaPeriod; i < bars.length; i += 1) {
      emaVal = bars[i].close * k + emaVal * (1 - k)
      rows[i].ema = emaVal
    }
  }

  // ATR (Wilder RMA) 계산
  const tr = new Array<number>(bars.length).fill(0)
  for (let i = 0; i < bars.length; i += 1) {
    if (i === 0) {
      tr[i] = bars[i].high - bars[i].low
    } else {
      const prevClose = bars[i - 1].close
      tr[i] = Math.max(
        bars[i].high - bars[i].low,
        Math.abs(bars[i].high - prevClose),
        Math.abs(bars[i].low - prevClose)
      )
    }
  }

  if (bars.length >= atrPeriod) {
    let sumTr = 0
    for (let i = 0; i < atrPeriod; i += 1) sumTr += tr[i]
    let atr = sumTr / atrPeriod
    for (let i = atrPeriod - 1; i < bars.length; i += 1) {
      if (i >= atrPeriod) {
        atr = (atr * (atrPeriod - 1) + tr[i]) / atrPeriod
      }
      rows[i].atr = atr
      rows[i].stopFloorPct = bars[i].close > 0 ? ((atr * atrMult) / bars[i].close) * 100 : 0
      const ema = rows[i].ema
      if (ema !== undefined) {
        rows[i].upper = ema + atr * atrMult
        rows[i].lower = ema - atr * atrMult
      }
    }
  }

  return rows
}

// klinecharts 범례(OHLC + Wyckoff 행)는 패인이 좁을수록 줄바꿈되어 아래로 늘어난다 (행당 약 20px)
export function estimateLegendHeight (paneWidth: number): number {
  if (paneWidth >= 600) return 48
  if (paneWidth >= 320) return 88
  if (paneWidth >= 260) return 128
  return 168
}

export interface BoxLabelInput {
  bounding: { left: number, top: number, width: number, height: number }
  boxLeft: number
  boxTop: number
  labelWidth: number
  labelHeight: number
}

// 범례 아래에 라벨이 들어갈 자리가 없으면 null
export function placeBoxLabel ({ bounding, boxLeft, boxTop, labelWidth, labelHeight }: BoxLabelInput): { x: number, y: number } | null {
  const safeTop = bounding.top + estimateLegendHeight(bounding.width)
  const maxY = bounding.top + bounding.height - labelHeight - 4
  if (maxY < safeTop) return null

  const minX = bounding.left + 8
  const maxX = bounding.left + bounding.width - labelWidth - 8
  const x = Math.max(minX, Math.min(boxLeft + 4, maxX))

  const aboveBox = boxTop - labelHeight - 2
  const y = aboveBox >= safeTop ? Math.min(aboveBox, maxY) : maxY
  return { x, y }
}

const wyckoffStruct: IndicatorTemplate<WyckoffStructRow> = {
  name: 'WYCKOFF_STRUCT',
  shortName: 'Wyckoff',
  series: 'price' as IndicatorSeries,
  calcParams: [200, 14, 1.5, 60],
  figures: [
    { key: 'ema', title: 'EMA200: ', type: 'line' },
    { key: 'upper', title: 'Upper: ', type: 'line' },
    { key: 'lower', title: 'Lower: ', type: 'line' }
  ],
  styles: {
    lines: [
      { color: '#f59e0b', size: 2, style: 'solid' as LineType, smooth: false, dashedValue: [2, 2] },
      { color: 'rgba(245, 158, 11, 0.4)', size: 1, style: 'dashed' as LineType, smooth: false, dashedValue: [4, 4] },
      { color: 'rgba(245, 158, 11, 0.4)', size: 1, style: 'dashed' as LineType, smooth: false, dashedValue: [4, 4] }
    ]
  },
  calc: (dataList, indicator) => {
    const [emaLen = 200, atrLen = 14, atrMult = 1.5] = indicator.calcParams
    return computeWyckoffStruct(dataList, emaLen, atrLen, atrMult)
  },
  draw: ({ ctx, kLineDataList, indicator, visibleRange, bounding, xAxis, yAxis }) => {
    const runtime = extractIndicatorContext(indicator.extendData)
    const results = indicator.result
    if (!kLineDataList || kLineDataList.length === 0) return false

    const rangeBars = Math.max(10, Math.round(indicator.calcParams[3] ?? 60))
    const atrMult = indicator.calcParams[2] ?? 1.5
    const endIdx = kLineDataList.length - 1
    const startIdx = Math.max(0, endIdx - rangeBars + 1)

    let boxHigh = -Infinity
    let boxLow = Infinity
    for (let i = startIdx; i <= endIdx; i += 1) {
      boxHigh = Math.max(boxHigh, kLineDataList[i].high)
      boxLow = Math.min(boxLow, kLineDataList[i].low)
    }

    if (endIdx >= visibleRange.from && startIdx <= visibleRange.to && Number.isFinite(boxHigh) && Number.isFinite(boxLow)) {
      const x1 = xAxis.convertToPixel(startIdx)
      const x2 = xAxis.convertToPixel(endIdx)
      const yTop = yAxis.convertToPixel(boxHigh)
      const yBot = yAxis.convertToPixel(boxLow)

      ctx.save()
      ctx.beginPath()
      ctx.rect(bounding.left, bounding.top, bounding.width, bounding.height)
      ctx.clip()

      ctx.fillStyle = 'rgba(245, 158, 11, 0.06)'
      ctx.fillRect(x1, yTop, Math.max(x2 - x1, 4), Math.max(yBot - yTop, 2))
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.55)'
      ctx.lineWidth = 1
      ctx.setLineDash([5, 4])
      ctx.strokeRect(x1, yTop, Math.max(x2 - x1, 4), Math.max(yBot - yTop, 2))

      const lastRow = results[endIdx]
      const lastBar = kLineDataList[endIdx]
      const atrFloor = lastRow?.atr ? lastRow.atr * atrMult : 0
      const boxH = boxHigh - boxLow
      const regime = lastRow?.ema ? (lastBar.close >= lastRow.ema ? 'EMA200 위(상승 국면)' : 'EMA200 아래(하락 국면)') : 'EMA200 워밍업 부족'
      const badge = `와이코프 ${rangeBars}봉 박스: ${formatPrice(boxLow, runtime.mintick)} – ${formatPrice(boxHigh, runtime.mintick)} (폭 ${formatPrice(boxH, runtime.mintick)})\n${regime} | 최소 손절폭(${atrMult}×ATR): ${formatPrice(atrFloor, runtime.mintick)} (${(lastRow?.stopFloorPct ?? 0).toFixed(2)}%)`
      let label = badge
      let size = measureBadge(ctx, label)
      if (size.width > bounding.width - 16) {
        label = `${rangeBars}봉 ${formatPrice(boxLow, runtime.mintick)} – ${formatPrice(boxHigh, runtime.mintick)}\n손절 ≥ ${formatPrice(atrFloor, runtime.mintick)} (${(lastRow?.stopFloorPct ?? 0).toFixed(2)}%)`
        size = measureBadge(ctx, label)
      }
      const pos = placeBoxLabel({ bounding, boxLeft: x1, boxTop: yTop, labelWidth: size.width, labelHeight: size.height })
      if (pos) drawBadge(ctx, pos.x, pos.y, label, 'rgba(24, 28, 38, 0.88)', '#fbbf24')

      ctx.restore()
    }

    // false 반환 시 klinecharts가 figures(EMA200, Upper, Lower)도 이어서 그려 줌
    return false
  }
}

export default wyckoffStruct
