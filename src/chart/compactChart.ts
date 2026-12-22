import type { DeepPartial, Styles } from 'klinecharts'

export const COMPACT_CHART_QUERY = '(max-width: 768px)'

/** 협폭에서는 범례가 여러 줄로 꺾여 고가 라벨을 덮으므로 줄 높이를 줄이고 캔들 위 여백을 늘린다 */
export function legendLayout (compact: boolean): { styles: DeepPartial<Styles>, candleGapTop: number, iconMarginTop: number } {
  // false 쪽은 klinecharts 9.8.12 기본값
  const text = compact ? { size: 10, marginTop: 4, marginBottom: 0 } : { size: 12, marginTop: 4, marginBottom: 4 }
  const tooltip = { offsetTop: compact ? 3 : 6, text }
  return {
    styles: { candle: { tooltip }, indicator: { tooltip } },
    candleGapTop: compact ? 0.3 : 0.2,
    iconMarginTop: compact ? 2 : 7
  }
}
