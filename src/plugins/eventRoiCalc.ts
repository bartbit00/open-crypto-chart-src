import { BonusEventPreset } from '../types'

export interface EventRoiInput {
  depositUsdt: number
  bonusUsdt: number
  reqVolumeUsdt: number
  lossCoverPct: number
  takerFeePct: number
  paybackPct: number
}

export interface EventRoiResult {
  grossFee: number
  paybackFee: number
  netFee: number
  effectiveBonus: number
  netProfit: number
  realRoiPct: number
  volumeMultiple: number
  breakEvenVolume: number
  breakEvenMultiple: number
}

export const DEFAULT_EVENT_PRESETS: BonusEventPreset[] = [
  {
    id: 'preset-full-cover',
    exchange: '보너스 100% 공제형 (예시)',
    title: '입금 2,000 + 거래량 1M → 500 보너스',
    depositUsdt: 2000,
    bonusUsdt: 500,
    reqVolumeUsdt: 1000000,
    lossCoverPct: 100,
    takerFeePct: 0.05,
    paybackPct: 45
  },
  {
    id: 'preset-half-cover',
    exchange: '보너스 50% 공제형 (예시)',
    title: '입금 6,000 + 거래량 3M → 1,500 보너스',
    depositUsdt: 6000,
    bonusUsdt: 1500,
    reqVolumeUsdt: 3000000,
    lossCoverPct: 50,
    takerFeePct: 0.05,
    paybackPct: 50
  },
  {
    id: 'preset-high-vol',
    exchange: '고거래량 미션형 (예시)',
    title: '입금 5,000 + 거래량 7M → 4,200 보너스 (40%)',
    depositUsdt: 5000,
    bonusUsdt: 4200,
    reqVolumeUsdt: 7000000,
    lossCoverPct: 40,
    takerFeePct: 0.06,
    paybackPct: 55
  }
]

export function calculateEventRealRoi (input: EventRoiInput): EventRoiResult {
  const deposit = Math.max(0, Number.isFinite(input.depositUsdt) ? input.depositUsdt : 0)
  const bonus = Math.max(0, Number.isFinite(input.bonusUsdt) ? input.bonusUsdt : 0)
  const volume = Math.max(0, Number.isFinite(input.reqVolumeUsdt) ? input.reqVolumeUsdt : 0)
  const cover = Math.min(100, Math.max(0, Number.isFinite(input.lossCoverPct) ? input.lossCoverPct : 0))
  const taker = Math.max(0, Number.isFinite(input.takerFeePct) ? input.takerFeePct : 0)
  const payback = Math.min(100, Math.max(0, Number.isFinite(input.paybackPct) ? input.paybackPct : 0))

  const grossFee = volume * (taker / 100)
  const paybackFee = grossFee * (payback / 100)
  const netFee = grossFee - paybackFee
  const effectiveBonus = bonus * (cover / 100)
  const netProfit = effectiveBonus - netFee
  const realRoiPct = deposit > 0 ? (netProfit / deposit) * 100 : 0
  const volumeMultiple = deposit > 0 ? volume / deposit : 0

  const effectiveFeeRate = (taker / 100) * (1 - payback / 100)
  const breakEvenVolume = effectiveFeeRate > 0 ? effectiveBonus / effectiveFeeRate : Infinity
  const breakEvenMultiple = deposit > 0 && Number.isFinite(breakEvenVolume) ? breakEvenVolume / deposit : 0

  return {
    grossFee,
    paybackFee,
    netFee,
    effectiveBonus,
    netProfit,
    realRoiPct,
    volumeMultiple,
    breakEvenVolume,
    breakEvenMultiple
  }
}
