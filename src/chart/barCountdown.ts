import { periodToMs } from '../datafeed/barMath'
import { Period } from '../types'

export { periodToMs }

/** 마감 직후 다음 봉이 도착할 때까지 00:00을 보여 주는 시간 */
export const CLOSE_GRACE_MS = 5000

export function barCloseTime (openTime: number, period: Period): number {
  if (period.timespan === 'month' || period.timespan === 'year') {
    const open = new Date(openTime)
    const months = period.timespan === 'year' ? period.multiplier * 12 : period.multiplier
    return Date.UTC(open.getUTCFullYear(), open.getUTCMonth() + months, open.getUTCDate(), open.getUTCHours(), open.getUTCMinutes())
  }
  return openTime + periodToMs(period)
}

/** 남은 시간(ms). 마감이 한참 지난 봉(휴장·과거 데이터)은 null */
export function remainingBarMs (openTime: number, period: Period, now: number): number | null {
  const close = barCloseTime(openTime, period)
  const left = close - now
  if (!Number.isFinite(left) || left < -CLOSE_GRACE_MS) return null
  // 기기 시계가 느려도 봉 길이보다 길게 보이지 않게 한다
  return Math.min(Math.max(0, left), close - openTime)
}

const pad = (value: number): string => String(value).padStart(2, '0')

export function formatBarCountdown (ms: number, locale = 'ko-KR'): string {
  const total = Math.max(0, Math.ceil(ms / 1000))
  const days = Math.floor(total / 86400)
  const hours = Math.floor((total % 86400) / 3600)
  const clock = `${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`
  if (days > 0) return `${days}${locale === 'ko-KR' ? '일' : 'd'} ${pad(hours)}:${clock}`
  return hours > 0 ? `${pad(hours)}:${clock}` : clock
}
