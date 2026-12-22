import { OverlayTemplate } from 'klinecharts'

export const ALERT_LINE_NAME = 'ocAlertLine'
/** 작도 저장·실행 취소 대상(activeOverlayIds)에 넣지 않는 별도 묶음 */
export const ALERT_LINE_GROUP = 'oc_alert_lines'

const COLOR = '#f59e0b'

const alertLine: OverlayTemplate = {
  name: ALERT_LINE_NAME,
  totalStep: 2,
  needDefaultPointFigure: false,
  needDefaultXAxisFigure: false,
  needDefaultYAxisFigure: false,
  createPointFigures: ({ coordinates, bounding, overlay }) => {
    if (coordinates.length === 0) return []
    const y = coordinates[0].y
    return [
      {
        type: 'line',
        attrs: { coordinates: [{ x: 0, y }, { x: bounding.width, y }] },
        styles: { style: 'dashed', color: COLOR, size: 1, dashedValue: [6, 4] }
      },
      {
        type: 'text',
        attrs: { x: bounding.width - 4, y: y - 2, text: `🔔 ${overlay.extendData?.label ?? ''}`, align: 'right', baseline: 'bottom' },
        styles: {
          color: '#111318',
          backgroundColor: COLOR,
          size: 11,
          paddingLeft: 4,
          paddingRight: 4,
          paddingTop: 2,
          paddingBottom: 2,
          borderRadius: 2
        }
      }
    ]
  }
}

export default alertLine
