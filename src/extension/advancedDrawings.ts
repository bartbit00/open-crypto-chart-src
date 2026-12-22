import { KLineData, OverlayTemplate } from 'klinecharts'

// 같은 작도 id가 여러 패널에 존재하므로 id가 아니라 차트가 만든 오버레이 인스턴스를 키로 쓴다
const overlayBarsLookup = new WeakMap<object, () => KLineData[]>()

export function registerOverlayBarsProvider (overlay: object, getter: () => KLineData[]): void {
  overlayBarsLookup.set(overlay, getter)
}

export function getOverlayBarsProvider (overlay: object): (() => KLineData[]) | undefined {
  return overlayBarsLookup.get(overlay)
}

function formatDuration (ms: number): string {
  const abs = Math.abs(ms)
  const mins = Math.floor(abs / 60000)
  if (mins < 60) return `${mins}분`
  const hrs = Math.floor(mins / 60)
  const remM = mins % 60
  if (hrs < 24) return remM > 0 ? `${hrs}시간 ${remM}분` : `${hrs}시간`
  const days = Math.floor(hrs / 24)
  const remH = hrs % 24
  return remH > 0 ? `${days}일 ${remH}시간` : `${days}일`
}

export const measureRuler: OverlayTemplate = {
  name: 'measureRuler',
  totalStep: 3,
  needDefaultPointFigure: true,
  needDefaultXAxisFigure: true,
  needDefaultYAxisFigure: true,
  createPointFigures: ({ coordinates, overlay }) => {
    if (coordinates.length < 2) return []
    const p0 = coordinates[0]
    const p1 = coordinates[1]
    const pt0 = overlay.points[0]
    const pt1 = overlay.points[1]
    const isUp = (pt1?.value ?? 0) >= (pt0?.value ?? 0)
    const accent = isUp ? '#10b981' : '#ef4444'
    const fill = isUp ? 'rgba(16, 185, 129, 0.14)' : 'rgba(239, 68, 68, 0.14)'

    const diffVal = (pt1?.value ?? 0) - (pt0?.value ?? 0)
    const pct = pt0?.value ? (diffVal / pt0.value) * 100 : 0
    const barCount = Math.abs((pt1?.dataIndex ?? 0) - (pt0?.dataIndex ?? 0))
    const timeText = (pt0?.timestamp && pt1?.timestamp) ? formatDuration(pt1.timestamp - pt0.timestamp) : ''
    const label = `${diffVal >= 0 ? '+' : ''}${diffVal.toFixed(2)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)\n${barCount}봉${timeText ? ` · ${timeText}` : ''}`

    const midX = (p0.x + p1.x) / 2
    const labelY = isUp ? Math.min(p0.y, p1.y) - 38 : Math.max(p0.y, p1.y) + 8

    return [
      {
        type: 'polygon',
        attrs: {
          coordinates: [
            p0,
            { x: p1.x, y: p0.y },
            p1,
            { x: p0.x, y: p1.y }
          ]
        },
        styles: {
          style: 'stroke_fill',
          color: fill,
          borderColor: accent,
          borderSize: 1
        }
      },
      {
        type: 'line',
        attrs: { coordinates: [p0, p1] },
        styles: { color: accent, size: 1.5, style: 'dashed' }
      },
      {
        type: 'text',
        ignoreEvent: true,
        attrs: {
          x: midX - 50,
          y: labelY,
          text: label
        },
        styles: {
          color: '#ffffff',
          backgroundColor: isUp ? 'rgba(8, 130, 108, 0.92)' : 'rgba(200, 40, 55, 0.92)',
          paddingLeft: 6,
          paddingRight: 6,
          paddingTop: 4,
          paddingBottom: 4,
          borderRadius: 4,
          size: 11
        }
      }
    ]
  }
}

export const textNote: OverlayTemplate = {
  name: 'textNote',
  totalStep: 2,
  needDefaultPointFigure: true,
  needDefaultXAxisFigure: true,
  needDefaultYAxisFigure: true,
  createPointFigures: ({ coordinates, overlay }) => {
    if (coordinates.length === 0) return []
    const p = coordinates[0]
    const rawText = typeof overlay.extendData === 'string'
      ? overlay.extendData
      : (overlay.extendData?.text ?? '메모 (선택 후 상단에서 수정)')
    const color = overlay.styles?.text?.color ?? '#f8fafc'
    return [
      {
        type: 'text',
        attrs: {
          x: p.x + 6,
          y: p.y - 12,
          text: rawText
        },
        styles: {
          color,
          backgroundColor: 'rgba(22, 119, 255, 0.25)',
          borderColor: '#1677ff',
          borderSize: 1,
          paddingLeft: 8,
          paddingRight: 8,
          paddingTop: 5,
          paddingBottom: 5,
          borderRadius: 4,
          size: 12
        }
      }
    ]
  }
}

export const scenarioPath: OverlayTemplate = {
  name: 'scenarioPath',
  totalStep: 5,
  needDefaultPointFigure: true,
  needDefaultXAxisFigure: true,
  needDefaultYAxisFigure: true,
  createPointFigures: ({ coordinates, overlay }) => {
    if (coordinates.length < 2) return []
    const lineColor = overlay.styles?.line?.color ?? '#38bdf8'
    const lineSize = overlay.styles?.line?.size ?? 2
    const figures: any[] = [
      {
        type: 'line',
        attrs: { coordinates },
        styles: { color: lineColor, size: lineSize }
      }
    ]
    const last = coordinates[coordinates.length - 1]
    const prev = coordinates[coordinates.length - 2]
    const dx = last.x - prev.x
    const dy = last.y - prev.y
    const len = Math.hypot(dx, dy)
    if (len > 4) {
      const ux = dx / len
      const uy = dy / len
      const head = 10
      const wing = 5
      figures.push({
        type: 'polygon',
        attrs: {
          coordinates: [
            last,
            { x: last.x - ux * head - uy * wing, y: last.y - uy * head + ux * wing },
            { x: last.x - ux * head + uy * wing, y: last.y - uy * head - ux * wing }
          ]
        },
        styles: { style: 'fill', color: lineColor }
      })
    }
    return figures
  }
}

export const fixedRangeVp: OverlayTemplate = {
  name: 'fixedRangeVp',
  totalStep: 3,
  needDefaultPointFigure: true,
  needDefaultXAxisFigure: true,
  needDefaultYAxisFigure: true,
  createPointFigures: ({ coordinates, overlay }) => {
    if (coordinates.length < 2) return []
    const p0 = coordinates[0]
    const p1 = coordinates[1]
    const x1 = Math.min(p0.x, p1.x)
    const x2 = Math.max(p0.x, p1.x)
    const y1 = Math.min(p0.y, p1.y)
    const y2 = Math.max(p0.y, p1.y)
    const width = Math.max(x2 - x1, 20)
    const height = Math.max(y2 - y1, 20)

    const figures: any[] = [
      {
        type: 'polygon',
        attrs: {
          coordinates: [
            { x: x1, y: y1 },
            { x: x2, y: y1 },
            { x: x2, y: y2 },
            { x: x1, y: y2 }
          ]
        },
        styles: {
          style: 'stroke_fill',
          color: 'rgba(56, 189, 248, 0.06)',
          borderColor: 'rgba(56, 189, 248, 0.5)',
          borderSize: 1
        }
      }
    ]

    const barsGetter = overlayBarsLookup.get(overlay)
    const bars = barsGetter?.() ?? []
    const tStart = Math.min(overlay.points[0]?.timestamp ?? 0, overlay.points[1]?.timestamp ?? 0)
    const tEnd = Math.max(overlay.points[0]?.timestamp ?? 0, overlay.points[1]?.timestamp ?? 0)

    if (bars.length > 0 && tStart > 0 && tEnd > tStart) {
      const slice = bars.filter(b => b.timestamp >= tStart && b.timestamp <= tEnd)
      if (slice.length > 0) {
        let minP = Infinity
        let maxP = -Infinity
        for (const b of slice) {
          minP = Math.min(minP, b.low)
          maxP = Math.max(maxP, b.high)
        }
        if (maxP > minP) {
          const rows = 20
          const stepP = (maxP - minP) / rows
          const buyBins = new Array<number>(rows).fill(0)
          const sellBins = new Array<number>(rows).fill(0)

          for (const b of slice) {
            const vol = b.volume ?? 0
            const isBull = b.close >= b.open
            const mid = (b.high + b.low + b.close) / 3
            const bin = Math.min(rows - 1, Math.max(0, Math.floor((mid - minP) / stepP)))
            if (isBull) buyBins[bin] += vol
            else sellBins[bin] += vol
          }

          let maxBinVol = 0
          let pocIdx = 0
          for (let i = 0; i < rows; i += 1) {
            const tot = buyBins[i] + sellBins[i]
            if (tot > maxBinVol) {
              maxBinVol = tot
              pocIdx = i
            }
          }

          if (maxBinVol > 0) {
            const rowH = height / rows
            const maxBarW = width * 0.72
            for (let i = 0; i < rows; i += 1) {
              const tot = buyBins[i] + sellBins[i]
              if (tot <= 0) continue
              const yBottom = y2 - i * rowH
              const yTop = yBottom - Math.max(rowH - 1, 2)
              const totalW = (tot / maxBinVol) * maxBarW
              const buyW = totalW * (buyBins[i] / tot)
              const sellW = totalW - buyW

              if (buyW > 0.5) {
                figures.push({
                  type: 'polygon',
                  ignoreEvent: true,
                  attrs: {
                    coordinates: [
                      { x: x1, y: yTop },
                      { x: x1 + buyW, y: yTop },
                      { x: x1 + buyW, y: yBottom },
                      { x: x1, y: yBottom }
                    ]
                  },
                  styles: { style: 'fill', color: 'rgba(16, 185, 129, 0.38)' }
                })
              }
              if (sellW > 0.5) {
                figures.push({
                  type: 'polygon',
                  ignoreEvent: true,
                  attrs: {
                    coordinates: [
                      { x: x1 + buyW, y: yTop },
                      { x: x1 + buyW + sellW, y: yTop },
                      { x: x1 + buyW + sellW, y: yBottom },
                      { x: x1 + buyW, y: yBottom }
                    ]
                  },
                  styles: { style: 'fill', color: 'rgba(239, 68, 68, 0.38)' }
                })
              }
            }

            const pocY = y2 - (pocIdx + 0.5) * rowH
            const pocPrice = minP + (pocIdx + 0.5) * stepP
            figures.push({
              type: 'line',
              ignoreEvent: true,
              attrs: {
                coordinates: [
                  { x: x1, y: pocY },
                  { x: x2, y: pocY }
                ]
              },
              styles: { color: '#fbbf24', size: 1.5, style: 'dashed' }
            })
            figures.push({
              type: 'text',
              ignoreEvent: true,
              attrs: {
                x: x1 + 4,
                y: pocY - 14,
                text: `POC ${pocPrice.toFixed(2)}`
              },
              styles: {
                color: '#fbbf24',
                backgroundColor: 'rgba(15, 23, 42, 0.8)',
                paddingLeft: 4,
                paddingRight: 4,
                paddingTop: 1,
                paddingBottom: 1,
                size: 10
              }
            })
          }
        }
      }
    }

    return figures
  }
}
