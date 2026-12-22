import { describe, expect, it } from 'vitest'
import { trueRanges, wilderAtr } from '../src/indicators/math/atr'
import { emaSeries, smaSeries } from '../src/indicators/math/common'
import { computeDonchian } from '../src/indicators/math/donchian'
import { computeIchimoku } from '../src/indicators/math/ichimoku'
import { computeKeltner } from '../src/indicators/math/keltner'
import { computeStochRsi, wilderRsi } from '../src/indicators/math/stochRsi'
import { computeSuperTrend } from '../src/indicators/math/supertrend'
import { bandRuns } from '../src/indicators/core/draw'

const hlc = (high: number, low: number, close: number) => ({ high, low, close })
const BARS = [hlc(10, 8, 9), hlc(11, 9, 10), hlc(13, 10, 12), hlc(12, 10, 11), hlc(15, 11, 14)]

const close = (actual: Array<number | undefined>, expected: Array<number | undefined>): void => {
  expect(actual).toHaveLength(expected.length)
  expected.forEach((value, i) => {
    if (value === undefined) expect(actual[i]).toBeUndefined()
    else expect(actual[i]).toBeCloseTo(value, 6)
  })
}

describe('공통 평균', () => {
  it('EMA는 단순평균 씨앗, SMA는 빈 값에서 다시 시작', () => {
    close(emaSeries([9, 10, 12, 11, 14], 3), [undefined, undefined, 31 / 3, 32 / 3, 37 / 3])
    close(smaSeries([1, 3, undefined, 5, 7, 9], 2), [undefined, 2, undefined, undefined, 6, 8])
  })
})

describe('ATR (Wilder)', () => {
  it('TR과 3기간 ATR', () => {
    expect(trueRanges(BARS)).toEqual([2, 2, 3, 2, 4])
    close(wilderAtr(BARS, 3), [undefined, undefined, 7 / 3, 20 / 9, 76 / 27])
  })

  it('봉이 기간보다 적으면 값이 없다', () => {
    close(wilderAtr(BARS.slice(0, 2), 3), [undefined, undefined])
  })
})

describe('일목균형표', () => {
  const rows = computeIchimoku(BARS, 2, 3, 4, 2)

  it('전환선·기준선', () => {
    close(rows.map(r => r.tenkan), [undefined, 9.5, 11, 11.5, 12.5, undefined, undefined])
    close(rows.map(r => r.kijun), [undefined, undefined, 10.5, 11, 12.5, undefined, undefined])
  })

  it('선행스팬은 2봉 앞, 후행스팬은 2봉 뒤', () => {
    close(rows.map(r => r.spanA), [undefined, undefined, undefined, undefined, 10.75, 11.25, 12.5])
    close(rows.map(r => r.spanB), [undefined, undefined, undefined, undefined, undefined, 10.5, 12])
    close(rows.map(r => r.chikou), [12, 11, 14, undefined, undefined, undefined, undefined])
  })
})

describe('슈퍼트렌드', () => {
  const rows = computeSuperTrend([...BARS, hlc(12, 6, 7)], 3, 1)

  it('상승 추세선은 내려가지 않고, 종가가 깨면 상단선으로 전환', () => {
    close(rows.map(r => r.up), [undefined, undefined, 11.5 - 7 / 3, 11.5 - 7 / 3, 13 - 76 / 27, undefined])
    close(rows.map(r => r.down), [undefined, undefined, undefined, undefined, undefined, 9 + 368 / 81])
    expect(rows.map(r => r.trend)).toEqual([undefined, undefined, 1, 1, 1, -1])
    expect(rows.map(r => r.flip === true)).toEqual([false, false, false, false, false, true])
  })
})

describe('돈치안·켈트너', () => {
  it('돈치안 3', () => {
    const rows = computeDonchian(BARS, 3)
    close(rows.map(r => r.upper), [undefined, undefined, 13, 13, 15])
    close(rows.map(r => r.lower), [undefined, undefined, 8, 9, 10])
    close(rows.map(r => r.mid), [undefined, undefined, 10.5, 11, 12.5])
  })

  it('켈트너 EMA 3, ATR 3, 배수 1', () => {
    const rows = computeKeltner(BARS, 3, 3, 1)
    close(rows.map(r => r.mid), [undefined, undefined, 31 / 3, 32 / 3, 37 / 3])
    close(rows.map(r => r.upper), [undefined, undefined, 38 / 3, 32 / 3 + 20 / 9, 37 / 3 + 76 / 27])
    close(rows.map(r => r.lower), [undefined, undefined, 8, 32 / 3 - 20 / 9, 37 / 3 - 76 / 27])
  })
})

describe('스토캐스틱 RSI', () => {
  const closes = [10, 11, 10, 12, 13, 12, 12]

  it('Wilder RSI 2', () => {
    close(wilderRsi(closes, 2), [undefined, undefined, 50, 250 / 3, 90, 50, 50])
  })

  it('%K·%D (RSI 2, 스토캐스틱 3, 평활 2·2)', () => {
    const rows = computeStochRsi(closes, 2, 3, 2, 2)
    close(rows.map(r => r.k), [undefined, undefined, undefined, undefined, undefined, 50, 0])
    close(rows.map(r => r.d), [undefined, undefined, undefined, undefined, undefined, undefined, 25])
  })

  it('가격이 움직이지 않으면 50', () => {
    expect(computeStochRsi(new Array(10).fill(5), 2, 3, 1, 1)[9]).toEqual({ k: 50, d: 50 })
  })
})

describe('구름 구간 나누기', () => {
  it('두 선이 교차하면 교차점에서 끊는다', () => {
    const a = [3, 3, 1]
    const b = [1, 2, 2]
    const runs = bandRuns(i => a[i], i => b[i], 0, 2)
    expect(runs.map(r => r.aboveA)).toEqual([true, false])
    expect(runs[0].points[2].index).toBeCloseTo(1.5, 6)
    expect(runs[1].points[0]).toEqual(runs[0].points[2])
  })
})
