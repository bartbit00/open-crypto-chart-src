import { OverlayTemplate } from 'klinecharts'

function buildPositionOverlay (isLong: boolean): OverlayTemplate {
  return {
    name: isLong ? 'longPosition' : 'shortPosition',
    totalStep: 4,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: ({ coordinates, overlay }) => {
      if (coordinates.length < 2) return []
      const p0 = coordinates[0]
      const p1 = coordinates[1]
      const p2 = coordinates[2]
      const leftX = Math.min(p0.x, p1.x)
      const rightX = Math.max(p0.x, p1.x)
      const width = Math.max(rightX - leftX, 24)
      const endX = p0.x <= p1.x ? leftX + width : rightX - width
      const x1 = Math.min(p0.x, endX)
      const x2 = Math.max(p0.x, endX)

      const entryVal = overlay.points[0]?.value
      const stopVal = overlay.points[1]?.value
      const tpVal = overlay.points[2]?.value

      const figures: any[] = [
        // 손절 영역 (빨강 반투명)
        {
          type: 'polygon',
          attrs: {
            coordinates: [
              { x: x1, y: p0.y },
              { x: x2, y: p0.y },
              { x: x2, y: p1.y },
              { x: x1, y: p1.y }
            ]
          },
          styles: {
            style: 'stroke_fill',
            color: 'rgba(239, 68, 68, 0.22)',
            borderColor: '#EF4444',
            borderSize: 1
          }
        },
        // 진입 기준선
        {
          type: 'line',
          attrs: {
            coordinates: [
              { x: x1, y: p0.y },
              { x: x2, y: p0.y }
            ]
          },
          styles: {
            color: '#9598a1',
            size: 1.5
          }
        }
      ]

      if (typeof entryVal === 'number' && typeof stopVal === 'number' && entryVal > 0) {
        const slPct = isLong
          ? ((stopVal - entryVal) / entryVal) * 100
          : ((entryVal - stopVal) / entryVal) * 100
        figures.push({
          type: 'text',
          ignoreEvent: true,
          attrs: {
            x: x1 + 6,
            y: isLong ? Math.max(p0.y, p1.y) - 16 : Math.min(p0.y, p1.y) + 4,
            text: `손절 ${slPct.toFixed(2)}% (${stopVal})`
          },
          styles: {
            color: '#ff8a93',
            backgroundColor: 'rgba(20, 24, 34, 0.8)',
            paddingLeft: 4,
            paddingRight: 4,
            paddingTop: 2,
            paddingBottom: 2,
            borderRadius: 2,
            size: 11
          }
        })
      }

      if (p2) {
        figures.push({
          type: 'polygon',
          attrs: {
            coordinates: [
              { x: x1, y: p0.y },
              { x: x2, y: p0.y },
              { x: x2, y: p2.y },
              { x: x1, y: p2.y }
            ]
          },
          styles: {
            style: 'stroke_fill',
            color: 'rgba(16, 185, 129, 0.22)',
            borderColor: '#10B981',
            borderSize: 1
          }
        })

        if (typeof entryVal === 'number' && typeof stopVal === 'number' && typeof tpVal === 'number' && entryVal > 0) {
          const risk = isLong ? entryVal - stopVal : stopVal - entryVal
          const reward = isLong ? tpVal - entryVal : entryVal - tpVal
          const rr = risk > 0 ? reward / risk : 0
          const tpPct = isLong
            ? ((tpVal - entryVal) / entryVal) * 100
            : ((entryVal - tpVal) / entryVal) * 100
          figures.push({
            type: 'text',
            ignoreEvent: true,
            attrs: {
              x: x1 + 6,
              y: isLong ? Math.min(p0.y, p2.y) + 4 : Math.max(p0.y, p2.y) - 16,
              text: `${isLong ? '롱' : '숏'} 익절 ${tpPct >= 0 ? '+' : ''}${tpPct.toFixed(2)}% | 손익비 1 : ${rr.toFixed(2)}`
            },
            styles: {
              color: '#4ce0c4',
              backgroundColor: 'rgba(20, 24, 34, 0.85)',
              paddingLeft: 4,
              paddingRight: 4,
              paddingTop: 2,
              paddingBottom: 2,
              borderRadius: 2,
              size: 11
            }
          })
        }
      }

      return figures
    }
  }
}

export const longPosition = buildPositionOverlay(true)
export const shortPosition = buildPositionOverlay(false)
export default longPosition
