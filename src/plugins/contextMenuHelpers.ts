export interface MenuPosition {
  left: number
  top: number
}

export interface InstantPositionPoint {
  timestamp: number
  value: number
}

/**
 * 뷰포트 밖으로 컨텍스트 메뉴가 잘리지 않도록 화면 안쪽으로 클램핑합니다.
 */
export function clampMenuPosition (
  x: number,
  y: number,
  menuWidth: number,
  menuHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  margin = 8
): MenuPosition {
  const safeMaxLeft = Math.max(margin, viewportWidth - menuWidth - margin)
  const safeMaxTop = Math.max(margin, viewportHeight - menuHeight - margin)
  return {
    left: Math.min(Math.max(margin, x), safeMaxLeft),
    top: Math.min(Math.max(margin, y), safeMaxTop)
  }
}

/**
 * 심볼 가격 정밀도에 맞춰 메뉴에 표시할 가격 문자열을 만듭니다.
 */
export function formatMenuPrice (price: number | undefined, precision = 2): string {
  if (typeof price !== 'number' || !Number.isFinite(price)) return '-'
  const digits = Math.max(0, Math.min(8, Math.round(precision)))
  return price.toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits
  })
}

/**
 * 커서 가격이 현재가보다 위면 상향 돌파(above), 아래면 하향 이탈(below)을 자동 판정합니다.
 */
export function inferAlertCondition (cursorPrice: number, lastPrice?: number): 'above' | 'below' {
  if (typeof lastPrice === 'number' && Number.isFinite(lastPrice) && cursorPrice < lastPrice) {
    return 'below'
  }
  return 'above'
}

/**
 * 우클릭 위치 기준 1:3 손익비(±1.5% 손절, ±4.5% 익절) 롱/숏 포지션 3포인트를 생성합니다.
 * point 순서: [0]=진입가, [1]=손절가, [2]=익절가 (positionOverlay.ts 규약)
 */
export function buildInstantPositionPoints (
  isLong: boolean,
  entryPrice: number,
  anchorTimestamp: number,
  periodMinutes: number
): [InstantPositionPoint, InstantPositionPoint, InstantPositionPoint] {
  const safePrice = Number.isFinite(entryPrice) && entryPrice > 0 ? entryPrice : 1
  const barMs = Math.max(1, periodMinutes) * 60 * 1000
  const endTimestamp = anchorTimestamp + barMs * 20
  const stopRatio = 0.015
  const tpRatio = 0.045
  const stopPrice = isLong ? safePrice * (1 - stopRatio) : safePrice * (1 + stopRatio)
  const tpPrice = isLong ? safePrice * (1 + tpRatio) : safePrice * (1 - tpRatio)

  return [
    { timestamp: anchorTimestamp, value: safePrice },
    { timestamp: endTimestamp, value: stopPrice },
    { timestamp: endTimestamp, value: tpPrice }
  ]
}
