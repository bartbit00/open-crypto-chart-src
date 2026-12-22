import { afterEach, describe, expect, it, vi } from 'vitest'
import { aggregateBars, classifyBarUpdate, findGap, mergeBars, rollLiveBar } from '../src/datafeed/barMath'
import MultiExchangeDatafeed from '../src/datafeed/MultiExchangeDatafeed'

const HOUR = 3600_000
const T0 = Date.UTC(2026, 11, 22, 0, 0)

const bar = (ts: number, open: number, high: number, low: number, close: number, volume = 1) =>
  ({ timestamp: ts, open, high, low, close, volume })
const flat = (ts: number, price = 1) => bar(ts, price, price, price, price)

afterEach(() => { vi.unstubAllGlobals() })

describe('barMath', () => {
  it('mergeBars는 같은 시각을 새 값으로 바꾸고 정렬한다', () => {
    const merged = mergeBars([flat(2, 2), flat(1, 1)], [flat(3, 3), flat(2, 20)])
    expect(merged.map(b => [b.timestamp, b.close])).toEqual([[1, 1], [2, 20], [3, 3]])
  })

  it('classifyBarUpdate는 교체·추가·지연 무시·구멍을 구분한다', () => {
    const bars = [flat(T0), flat(T0 + HOUR)]
    expect(classifyBarUpdate(bars, flat(T0 + HOUR), HOUR)).toBe('replace-last')
    expect(classifyBarUpdate(bars, flat(T0 + 2 * HOUR), HOUR)).toBe('append')
    expect(classifyBarUpdate(bars, flat(T0), HOUR)).toBe('ignore-stale')
    expect(classifyBarUpdate(bars, flat(T0 + 3 * HOUR), HOUR)).toBe('require-backfill')
    expect(classifyBarUpdate([], flat(T0), HOUR)).toBe('append')
    // 31일짜리 달은 30일 근사 간격에서도 구멍이 아니다
    expect(classifyBarUpdate([flat(Date.UTC(2026, 6, 1))], flat(Date.UTC(2026, 7, 1)), 30 * 24 * HOUR)).toBe('append')
  })

  it('findGap은 첫 구멍의 위치와 빠진 개수를 알려 준다', () => {
    expect(findGap([flat(T0), flat(T0 + HOUR)], HOUR)).toBeNull()
    expect(findGap([flat(T0), flat(T0 + HOUR), flat(T0 + 4 * HOUR)], HOUR))
      .toEqual({ fromTs: T0 + HOUR, toTs: T0 + 4 * HOUR, missing: 2 })
  })

  it('aggregateBars는 60분봉 2개를 2H OHLCV로 합산한다', () => {
    const result = aggregateBars([
      bar(T0 + HOUR, 105, 130, 104, 125, 7),
      bar(T0, 100, 110, 90, 105, 3),
      bar(T0 + 2 * HOUR, 125, 126, 120, 121, 2)
    ], 2 * HOUR)
    expect(result).toEqual([
      bar(T0, 100, 130, 90, 125, 10),
      bar(T0 + 2 * HOUR, 125, 126, 120, 121, 2)
    ])
  })

  it('rollLiveBar는 같은 구간을 갱신하고 다음 구간을 연다', () => {
    const last = bar(T0, 100, 110, 90, 105, 3)
    expect(rollLiveBar(last, { price: 120, ts: T0 + 1000, volume: 2 }, HOUR)).toEqual(bar(T0, 100, 120, 90, 120, 5))
    expect(rollLiveBar(last, { price: 80, ts: T0 + HOUR + 5, volume: 1 }, HOUR)).toEqual(bar(T0 + HOUR, 80, 80, 80, 80, 1))
    expect(rollLiveBar(last, { price: 1, ts: T0 - 1 }, HOUR)).toBe(last)
  })

  it('업비트 2H는 60분봉을 받아 합산하고 to에 마지막 봉을 포함한다', async () => {
    const row = (hour: number, o: number, h: number, l: number, c: number, v: number) => ({
      candle_date_time_utc: new Date(T0 + hour * HOUR).toISOString().slice(0, 19),
      opening_price: o,
      high_price: h,
      low_price: l,
      trade_price: c,
      candle_acc_trade_volume: v,
      candle_acc_trade_price: v * c
    })
    const fetchMock = vi.fn(async (_url: string) => ({
      ok: true,
      status: 200,
      json: async () => [row(1, 105, 130, 104, 125, 7), row(0, 100, 110, 90, 105, 3)]
    }))
    vi.stubGlobal('fetch', fetchMock)

    const bars = await new MultiExchangeDatafeed().getHistoryKLineData(
      { ticker: 'KRW-BTC', exchange: 'UPBIT_KRW' },
      { multiplier: 2, timespan: 'hour', text: '2H' },
      T0 - 1000 * HOUR,
      T0 + HOUR
    )
    expect(bars).toHaveLength(1)
    expect(bars[0]).toMatchObject({ timestamp: T0, open: 100, high: 130, low: 90, close: 125, volume: 10 })
    const url = new URL(fetchMock.mock.calls[0][0])
    expect(url.pathname).toBe('/v1/candles/minutes/60')
    expect(url.searchParams.get('count')).toBe('200')
    expect(url.searchParams.get('to')).toBe('2026-12-22T01:00:01Z')
  })
})
