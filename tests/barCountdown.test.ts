import { describe, expect, it } from 'vitest'
import { barCloseTime, formatBarCountdown, periodToMs, remainingBarMs } from '../src/chart/barCountdown'

const period = (multiplier: number, timespan: string) => ({ multiplier, timespan, text: `${multiplier}${timespan}` })
const at = (iso: string): number => Date.parse(iso)

describe('봉 마감 카운트다운', () => {
  it('주기 길이', () => {
    expect(periodToMs(period(1, 'minute'))).toBe(60_000)
    expect(periodToMs(period(4, 'hour'))).toBe(14_400_000)
    expect(periodToMs(period(1, 'week'))).toBe(604_800_000)
  })

  it('월봉은 달력의 다음 달 1일', () => {
    expect(barCloseTime(at('2026-02-01T00:00:00Z'), period(1, 'month'))).toBe(at('2026-03-01T00:00:00Z'))
    expect(barCloseTime(at('2026-12-01T00:00:00Z'), period(1, 'month'))).toBe(at('2027-01-01T00:00:00Z'))
  })

  it('남은 시간, 마감 직후 유예, 지난 봉 숨김', () => {
    const open = at('2026-12-22T00:00:00Z')
    const m1 = period(1, 'minute')
    expect(remainingBarMs(open, m1, open + 15_000)).toBe(45_000)
    expect(remainingBarMs(open, m1, open + 62_000)).toBe(0)
    expect(remainingBarMs(open, m1, open + 66_000)).toBeNull()
    expect(remainingBarMs(open, m1, open - 3_000)).toBe(60_000)
  })

  it('표시 형식', () => {
    expect(formatBarCountdown(45_000)).toBe('00:45')
    expect(formatBarCountdown(44_001)).toBe('00:45')
    expect(formatBarCountdown(3_725_000)).toBe('01:02:05')
    expect(formatBarCountdown(90_061_000)).toBe('1일 01:01:01')
    expect(formatBarCountdown(90_061_000, 'en-US')).toBe('1d 01:01:01')
    expect(formatBarCountdown(-1)).toBe('00:00')
  })
})
