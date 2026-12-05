import { IndicatorSeries, IndicatorTemplate, KLineData, LineType } from 'klinecharts'
import { getCachedFundingHistory, getCachedOpenInterest } from '../datafeed/MultiExchangeDatafeed'
import { ExtendedKLineData } from '../types'
import { drawBadge, extractIndicatorContext, formatPrice } from './context'

export interface VolumeProfileResult {
  minPrice: number
  maxPrice: number
  stepPrice: number
  pocIndex: number
  pocPrice: number
  maxVol: number
  bins: Array<{ buyVol: number, sellVol: number, totalVol: number }>
}

export function computeVolumeProfile (bars: KLineData[], rows = 24): VolumeProfileResult | null {
  if (!bars || bars.length === 0) return null
  const safeRows = Math.max(8, Math.min(60, Math.round(rows)))
  let minPrice = Infinity
  let maxPrice = -Infinity
  for (const b of bars) {
    minPrice = Math.min(minPrice, b.low)
    maxPrice = Math.max(maxPrice, b.high)
  }
  if (!Number.isFinite(minPrice) || !Number.isFinite(maxPrice) || maxPrice <= minPrice) return null

  const stepPrice = (maxPrice - minPrice) / safeRows
  const bins = Array.from({ length: safeRows }, () => ({ buyVol: 0, sellVol: 0, totalVol: 0 }))

  for (const b of bars) {
    const vol = b.volume ?? 0
    if (vol <= 0) continue
    const typical = (b.high + b.low + b.close) / 3
    const idx = Math.min(safeRows - 1, Math.max(0, Math.floor((typical - minPrice) / stepPrice)))
    if (b.close >= b.open) bins[idx].buyVol += vol
    else bins[idx].sellVol += vol
    bins[idx].totalVol += vol
  }

  let maxVol = 0
  let pocIndex = 0
  for (let i = 0; i < safeRows; i += 1) {
    if (bins[i].totalVol > maxVol) {
      maxVol = bins[i].totalVol
      pocIndex = i
    }
  }
  if (maxVol <= 0) return null

  return {
    minPrice,
    maxPrice,
    stepPrice,
    pocIndex,
    pocPrice: minPrice + (pocIndex + 0.5) * stepPrice,
    maxVol,
    bins
  }
}

export interface SessionVwapRow {
  vwap?: number
  upper?: number
  lower?: number
}

export function computeSessionVwap (bars: KLineData[], bandMult = 1.0): SessionVwapRow[] {
  const rows: SessionVwapRow[] = bars.map(() => ({}))
  let prevDay = -1
  let sumPV = 0
  let sumV = 0
  let sumP2V = 0

  for (let i = 0; i < bars.length; i += 1) {
    const b = bars[i]
    const day = Math.floor(b.timestamp / 86400000)
    if (day !== prevDay) {
      prevDay = day
      sumPV = 0
      sumV = 0
      sumP2V = 0
    }
    const tp = (b.high + b.low + b.close) / 3
    const vol = Math.max(b.volume ?? 0, 1e-9)
    sumPV += tp * vol
    sumV += vol
    sumP2V += tp * tp * vol

    const vwap = sumPV / sumV
    const variance = Math.max(0, sumP2V / sumV - vwap * vwap)
    const std = Math.sqrt(variance)
    rows[i] = {
      vwap,
      upper: vwap + bandMult * std,
      lower: vwap - bandMult * std
    }
  }
  return rows
}

export interface CvdRow {
  delta: number
  cvd: number
}

export function computeCvdSeries (bars: ExtendedKLineData[]): CvdRow[] {
  let cvd = 0
  return bars.map(b => {
    const vol = b.volume ?? 0
    let buyVol: number
    if (typeof b.takerBuyVolume === 'number' && Number.isFinite(b.takerBuyVolume)) {
      buyVol = b.takerBuyVolume
    } else {
      const range = b.high - b.low
      const ratio = range > 0 ? Math.min(1, Math.max(0, (b.close - b.low) / range)) : (b.close >= b.open ? 0.65 : 0.35)
      buyVol = vol * ratio
    }
    const delta = 2 * buyVol - vol
    cvd += delta
    return { delta, cvd }
  })
}

export const vrvpIndicator: IndicatorTemplate = {
  name: 'VRVP',
  shortName: 'VRVP',
  series: 'price' as IndicatorSeries,
  calcParams: [24],
  figures: [],
  calc: (dataList) => dataList.map(() => ({})),
  draw: ({ ctx, kLineDataList, indicator, visibleRange, bounding, yAxis }) => {
    const runtime = extractIndicatorContext(indicator.extendData)
    const rows = indicator.calcParams[0] ?? 24
    const from = Math.max(0, visibleRange.from)
    const to = Math.min(kLineDataList.length - 1, visibleRange.to)
    if (to < from) return true

    const slice = kLineDataList.slice(from, to + 1)
    const vp = computeVolumeProfile(slice, rows)
    if (!vp) return true

    ctx.save()
    ctx.beginPath()
    ctx.rect(bounding.left, bounding.top, bounding.width, bounding.height)
    ctx.clip()

    const maxBarW = Math.min(92, bounding.width * 0.22)
    const rightEdge = bounding.left + bounding.width

    for (let i = 0; i < vp.bins.length; i += 1) {
      const bin = vp.bins[i]
      if (bin.totalVol <= 0) continue
      const pLow = vp.minPrice + i * vp.stepPrice
      const pHigh = pLow + vp.stepPrice
      const yTop = yAxis.convertToPixel(pHigh)
      const yBot = yAxis.convertToPixel(pLow)
      const barH = Math.max(1.5, Math.abs(yBot - yTop) - 1)
      const totalW = (bin.totalVol / vp.maxVol) * maxBarW
      const buyW = totalW * (bin.buyVol / bin.totalVol)
      const sellW = totalW - buyW

      if (sellW > 0.5) {
        ctx.fillStyle = 'rgba(242, 54, 69, 0.34)'
        ctx.fillRect(rightEdge - sellW, Math.min(yTop, yBot), sellW, barH)
      }
      if (buyW > 0.5) {
        ctx.fillStyle = 'rgba(16, 185, 129, 0.38)'
        ctx.fillRect(rightEdge - totalW, Math.min(yTop, yBot), buyW, barH)
      }
    }

    const pocY = yAxis.convertToPixel(vp.pocPrice)
    ctx.strokeStyle = 'rgba(251, 191, 36, 0.85)'
    ctx.lineWidth = 1.2
    ctx.setLineDash([4, 4])
    ctx.beginPath()
    ctx.moveTo(bounding.left, pocY)
    ctx.lineTo(rightEdge, pocY)
    ctx.stroke()

    drawBadge(ctx, rightEdge - 108, Math.max(bounding.top + 6, pocY - 18), `POC ${formatPrice(vp.pocPrice, runtime.mintick)}`, 'rgba(15, 23, 42, 0.85)', '#fbbf24')
    ctx.restore()
    return true
  }
}

export const sessionVwapIndicator: IndicatorTemplate<SessionVwapRow> = {
  name: 'SESSION_VWAP',
  shortName: 'VWAP',
  series: 'price' as IndicatorSeries,
  calcParams: [1.0],
  figures: [
    { key: 'vwap', title: 'VWAP: ', type: 'line' },
    { key: 'upper', title: '+1σ: ', type: 'line' },
    { key: 'lower', title: '-1σ: ', type: 'line' }
  ],
  styles: {
    lines: [
      { color: '#38bdf8', size: 2, style: 'solid' as LineType, smooth: false, dashedValue: [2, 2] },
      { color: 'rgba(56, 189, 248, 0.4)', size: 1, style: 'dashed' as LineType, smooth: false, dashedValue: [4, 4] },
      { color: 'rgba(56, 189, 248, 0.4)', size: 1, style: 'dashed' as LineType, smooth: false, dashedValue: [4, 4] }
    ]
  },
  calc: (dataList, indicator) => {
    const mult = indicator.calcParams[0] ?? 1.0
    return computeSessionVwap(dataList, mult)
  }
}

export const cvdSubIndicator: IndicatorTemplate<CvdRow> = {
  name: 'CVD_SUB',
  shortName: 'CVD',
  series: 'normal' as IndicatorSeries,
  precision: 2,
  calcParams: [],
  figures: [
    {
      key: 'delta',
      title: 'Delta: ',
      type: 'bar',
      baseValue: 0,
      styles: (data) => {
        const v = data.current?.indicatorData?.delta ?? 0
        return { color: v >= 0 ? 'rgba(16, 185, 129, 0.55)' : 'rgba(242, 54, 69, 0.55)' }
      }
    },
    {
      key: 'cvd',
      title: 'CVD: ',
      type: 'line'
    }
  ],
  styles: {
    lines: [
      { color: '#f59e0b', size: 1.6, style: 'solid' as LineType, smooth: false, dashedValue: [2, 2] }
    ]
  },
  calc: (dataList) => computeCvdSeries(dataList as ExtendedKLineData[])
}

export const oiHistIndicator: IndicatorTemplate<{ oiValue?: number }> = {
  name: 'OI_HIST',
  shortName: 'OI (USDT)',
  series: 'normal' as IndicatorSeries,
  precision: 0,
  calcParams: [],
  figures: [
    { key: 'oiValue', title: 'OI($): ', type: 'line' }
  ],
  styles: {
    lines: [
      { color: '#a855f7', size: 1.8, style: 'solid' as LineType, smooth: false, dashedValue: [2, 2] }
    ]
  },
  calc: (dataList, indicator) => {
    const ctx = extractIndicatorContext(indicator.extendData)
    if (!ctx.symbol || !ctx.period) return dataList.map(() => ({}))
    const points = getCachedOpenInterest(ctx.symbol, ctx.period)
    if (points.length === 0) return dataList.map(() => ({}))

    let ptr = 0
    return dataList.map(b => {
      while (ptr + 1 < points.length && points[ptr + 1].timestamp <= b.timestamp) {
        ptr += 1
      }
      if (points[ptr] && Math.abs(points[ptr].timestamp - b.timestamp) <= 12 * 60 * 60 * 1000) {
        return { oiValue: points[ptr].oiValue }
      }
      return {}
    })
  }
}

export const fundingHistIndicator: IndicatorTemplate<{ ratePct?: number }> = {
  name: 'FUNDING_HIST',
  shortName: 'Funding %',
  series: 'normal' as IndicatorSeries,
  precision: 4,
  calcParams: [],
  figures: [
    {
      key: 'ratePct',
      title: '펀딩(%): ',
      type: 'bar',
      baseValue: 0,
      styles: (data) => {
        const v = data.current?.indicatorData?.ratePct ?? 0
        return { color: v >= 0 ? 'rgba(16, 185, 129, 0.78)' : 'rgba(242, 54, 69, 0.78)' }
      }
    }
  ],
  calc: (dataList, indicator) => {
    const ctx = extractIndicatorContext(indicator.extendData)
    if (!ctx.symbol) return dataList.map(() => ({}))
    const points = getCachedFundingHistory(ctx.symbol)
    if (points.length === 0) return dataList.map(() => ({}))

    let ptr = 0
    return dataList.map(b => {
      while (ptr + 1 < points.length && points[ptr + 1].timestamp <= b.timestamp) {
        ptr += 1
      }
      if (points[ptr] && points[ptr].timestamp <= b.timestamp) {
        return { ratePct: points[ptr].ratePct }
      }
      return {}
    })
  }
}
