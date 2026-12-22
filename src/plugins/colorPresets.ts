import { ColorPreset } from '../types'

export const PALETTE = { accent: '#3B82F6', up: '#10B981', down: '#EF4444', darkBg: '#0B0F17' }

export const COLOR_PRESETS: Record<ColorPreset, { label: string, up: string, down: string }> = {
  global: { label: '글로벌 (초록/빨강)', up: PALETTE.up, down: PALETTE.down },
  korean: { label: '한국식 (빨강/파랑)', up: '#E11D48', down: '#2563EB' }
}

const withAlpha = (hex: string, alpha: number): string => {
  const value = parseInt(hex.slice(1), 16)
  return `rgba(${value >> 16}, ${(value >> 8) & 255}, ${value & 255}, ${alpha})`
}

/** KLineChart setStyles에 그대로 넘기는 캔들·거래량 색 */
export function buildColorStyles (preset: ColorPreset): any {
  const { up, down } = COLOR_PRESETS[preset] ?? COLOR_PRESETS.global
  return {
    candle: {
      bar: {
        upColor: up,
        downColor: down,
        upBorderColor: up,
        downBorderColor: down,
        upWickColor: up,
        downWickColor: down
      },
      priceMark: { last: { upColor: up, downColor: down } }
    },
    indicator: {
      ohlc: { upColor: up, downColor: down, noChangeColor: '#888888' },
      bars: [{
        style: 'fill',
        borderStyle: 'solid',
        borderSize: 1,
        borderDashedValue: [2, 2],
        upColor: withAlpha(up, 0.7),
        downColor: withAlpha(down, 0.7),
        noChangeColor: '#888888'
      }]
    }
  }
}
