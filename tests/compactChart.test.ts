import { describe, expect, it } from 'vitest'
import { legendLayout } from '../src/chart/compactChart'

const rowHeight = (compact: boolean): number => {
  const text = legendLayout(compact).styles.candle!.tooltip!.text!
  return text.marginTop! + text.size! + text.marginBottom!
}

describe('협폭 범례 배치', () => {
  it('협폭은 줄 높이를 줄이고 캔들 위 여백을 늘린다', () => {
    expect(rowHeight(true)).toBeLessThan(rowHeight(false))
    expect(legendLayout(true).candleGapTop).toBeGreaterThan(legendLayout(false).candleGapTop)
    expect(legendLayout(true).iconMarginTop).toBeLessThan(legendLayout(false).iconMarginTop)
  })

  it('넓은 화면 값은 klinecharts 기본값과 같다', () => {
    expect(legendLayout(false)).toMatchObject({
      styles: {
        candle: { tooltip: { offsetTop: 6, text: { size: 12, marginTop: 4, marginBottom: 4 } } },
        indicator: { tooltip: { offsetTop: 6, text: { size: 12, marginTop: 4, marginBottom: 4 } } }
      },
      candleGapTop: 0.2,
      iconMarginTop: 7
    })
  })
})
