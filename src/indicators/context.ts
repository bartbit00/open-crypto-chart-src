import { KLineData } from 'klinecharts'
import { Period, SymbolInfo } from '../types'
import { getCachedHtfBars } from '../datafeed/BinanceDatafeed'

export interface IndicatorRuntimeContext {
  symbol?: SymbolInfo
  period?: Period
  chartMinutes: number
  mintick: number
  htf4hBars: KLineData[]
  htf1hBars: KLineData[]
}

export function periodToMinutes (period?: Period): number {
  if (!period) return 15
  switch (period.timespan) {
    case 'minute': return period.multiplier
    case 'hour': return period.multiplier * 60
    case 'day': return period.multiplier * 1440
    case 'week': return period.multiplier * 10080
    case 'month': return period.multiplier * 43200
    default: return 15
  }
}

export function extractIndicatorContext (extendData: any): IndicatorRuntimeContext {
  if (extendData && typeof extendData === 'object' && typeof extendData.chartMinutes === 'number') {
    const symbol: SymbolInfo | undefined = extendData.symbol
    const htf4hBars: KLineData[] = Array.isArray(extendData.htf4hBars) && extendData.htf4hBars.length > 0
      ? extendData.htf4hBars
      : (symbol ? getCachedHtfBars(symbol, '4h') : [])
    const htf1hBars: KLineData[] = Array.isArray(extendData.htf1hBars) && extendData.htf1hBars.length > 0
      ? extendData.htf1hBars
      : (symbol ? getCachedHtfBars(symbol, '1h') : [])
    return {
      symbol,
      period: extendData.period,
      chartMinutes: extendData.chartMinutes,
      mintick: typeof extendData.mintick === 'number' && extendData.mintick > 0 ? extendData.mintick : 0.1,
      htf4hBars,
      htf1hBars
    }
  }
  return {
    chartMinutes: 15,
    mintick: 0.1,
    htf4hBars: [],
    htf1hBars: []
  }
}

export function formatPrice (val: number, mintick: number): string {
  if (!Number.isFinite(val)) return '-'
  const str = mintick.toString()
  const dot = str.indexOf('.')
  const decimals = dot === -1 ? 0 : Math.min(6, str.length - dot - 1)
  return val.toFixed(decimals)
}

export function drawBadge (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  text: string,
  bgColor: string,
  textColor = '#ffffff'
): void {
  ctx.save()
  ctx.font = 'bold 11px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
  const lines = text.split('\n')
  const lineHeight = 14
  let maxW = 0
  for (const line of lines) {
    maxW = Math.max(maxW, ctx.measureText(line).width)
  }
  const padX = 6
  const padY = 4
  const boxW = maxW + padX * 2
  const boxH = lines.length * lineHeight + padY * 2

  ctx.fillStyle = bgColor
  ctx.beginPath()
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, boxW, boxH, 4)
  } else {
    ctx.rect(x, y, boxW, boxH)
  }
  ctx.fill()

  ctx.fillStyle = textColor
  ctx.textBaseline = 'top'
  lines.forEach((line, idx) => {
    ctx.fillText(line, x + padX, y + padY + idx * lineHeight)
  })
  ctx.restore()
}
