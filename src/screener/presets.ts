import { DEFAULT_QUERY } from './filter'
import { ScreenerQuery } from './types'

export interface ScreenerPreset {
  id: string
  label: string
  patch: Partial<ScreenerQuery>
}

export const SCREENER_PRESETS: ScreenerPreset[] = [
  { id: 'volume', label: '거래대금 상위', patch: { minVolUsd: 50e6 } },
  { id: 'gainers', label: '24h 급등', patch: { minVolUsd: 10e6, minChangePct: 5, sortBy: 'change24hPct' } },
  { id: 'losers', label: '24h 급락', patch: { minVolUsd: 10e6, maxChangePct: -5, sortBy: 'change24hPct', sortDir: 'asc' } },
  { id: 'funding-hot', label: '펀딩비 과열 (+)', patch: { minVolUsd: 5e6, minFundingPct: 0.03, sortBy: 'fundingRatePct' } },
  {
    id: 'funding-inverse',
    label: '펀딩비 역배열 (-)',
    patch: { minVolUsd: 5e6, maxFundingPct: -0.02, sortBy: 'fundingRatePct', sortDir: 'asc' }
  },
  { id: 'oi', label: '미결제약정 상위', patch: { minOiUsd: 50e6, sortBy: 'openInterestUsd' } },
  { id: 'tradfi', label: 'TradFi 무기한 (주식·금·원유)', patch: { assetClass: 'tradfi' } }
]

export const findPreset = (id: string | null): ScreenerPreset | undefined =>
  SCREENER_PRESETS.find(p => p.id === id)

/** 필터는 프리셋 값으로 새로 잡고, 보기 설정(표/격자·격자 크기·봉 주기·EMA)은 유지한다 */
export function applyPreset (query: ScreenerQuery, id: string): ScreenerQuery {
  const preset = findPreset(id)
  if (!preset) return query
  const { viewMode, gridSize, gridTf, showEma } = query
  return { ...DEFAULT_QUERY, exchanges: [], viewMode, gridSize, gridTf, showEma, ...preset.patch, preset: id }
}
