import { ReferralExchange } from '../types'

export interface PaybackCalcResult {
  monthlyVolume: number
  grossFee: number
  paybackAmount: number
  netFee: number
  effectiveFeePct: number
  yearlyPayback: number
}

export const DEFAULT_REFERRAL_EXCHANGES: ReferralExchange[] = [
  {
    id: 'binance',
    name: 'Binance Futures',
    takerFeePct: 0.05,
    makerFeePct: 0.02,
    paybackPct: 20,
    referralCode: 'YOUR_CODE',
    signupUrl: '',
    note: '제휴 코드 입력 슬롯 (외부 옵션으로 주입)'
  },
  {
    id: 'bybit',
    name: 'Bybit Perp',
    takerFeePct: 0.055,
    makerFeePct: 0.02,
    paybackPct: 40,
    referralCode: 'YOUR_CODE',
    signupUrl: '',
    note: '제휴 코드 입력 슬롯'
  },
  {
    id: 'okx',
    name: 'OKX Perp',
    takerFeePct: 0.05,
    makerFeePct: 0.02,
    paybackPct: 45,
    referralCode: 'YOUR_CODE',
    signupUrl: '',
    note: '제휴 코드 입력 슬롯'
  },
  {
    id: 'bitget',
    name: 'Bitget Futures',
    takerFeePct: 0.06,
    makerFeePct: 0.02,
    paybackPct: 50,
    referralCode: 'YOUR_CODE',
    signupUrl: '',
    note: '제휴 코드 입력 슬롯'
  }
]

export const PLACEHOLDER_REFERRAL_CODE = 'YOUR_CODE'

export function isPlaceholderReferralCode (code?: string): boolean {
  const trimmed = code?.trim() ?? ''
  return trimmed.length === 0 || trimmed.toUpperCase() === PLACEHOLDER_REFERRAL_CODE
}

export function calculatePayback (
  marginUsdt: number,
  leverage: number,
  monthlyRoundTrips: number,
  takerFeePct: number,
  paybackPct: number
): PaybackCalcResult {
  const safeMargin = Math.max(0, Number.isFinite(marginUsdt) ? marginUsdt : 0)
  const safeLev = Math.max(0, Number.isFinite(leverage) ? leverage : 0)
  const safeTrips = Math.max(0, Number.isFinite(monthlyRoundTrips) ? monthlyRoundTrips : 0)
  const safeFee = Math.max(0, Number.isFinite(takerFeePct) ? takerFeePct : 0)
  const safePayback = Math.min(100, Math.max(0, Number.isFinite(paybackPct) ? paybackPct : 0))

  // 왕복 1회 = 진입 + 청산 (명목 거래대금 2배)
  const monthlyVolume = safeMargin * safeLev * safeTrips * 2
  const grossFee = monthlyVolume * (safeFee / 100)
  const paybackAmount = grossFee * (safePayback / 100)
  const netFee = grossFee - paybackAmount
  const effectiveFeePct = safeFee * (1 - safePayback / 100)

  return {
    monthlyVolume,
    grossFee,
    paybackAmount,
    netFee,
    effectiveFeePct,
    yearlyPayback: paybackAmount * 12
  }
}
