import { describe, expect, it } from 'vitest'
import { createCrosshairBus, CrosshairPoint, resolveCrosshairTarget } from '../src/app/sync/crosshairBus'

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const T0 = Date.UTC(2026, 11, 22)
const bars = (step: number, count: number) => Array.from({ length: count }, (_, i) => ({ timestamp: T0 + i * step }))
const point: CrosshairPoint = { timestamp: T0 + 45 * MIN, price: 100, symbolKey: 'BINANCE_PERP:BTCUSDT' }

describe('시간봉 간 타임스탬프 스냅', () => {
  it('15m 시각을 1H·4H 봉에, 1D 시각을 15m 첫 봉에 맞춘다', () => {
    expect(resolveCrosshairTarget(point, bars(HOUR, 10))).toMatchObject({ dataIndex: 0, timestamp: T0 })
    expect(resolveCrosshairTarget({ timestamp: T0 + 5 * HOUR }, bars(4 * HOUR, 10))).toMatchObject({ dataIndex: 1 })
    expect(resolveCrosshairTarget({ timestamp: T0 + DAY }, bars(15 * MIN, 200))).toMatchObject({ dataIndex: 96, timestamp: T0 + DAY })
  })

  it('모든 봉 위치에서 인덱스가 정확하다', () => {
    const list = bars(MIN, 137)
    list.forEach((bar, i) => expect(resolveCrosshairTarget({ timestamp: bar.timestamp + 1 }, list)!.dataIndex).toBe(i))
  })

  it('데이터 범위 밖은 표시하지 않는다', () => {
    expect(resolveCrosshairTarget({ timestamp: T0 - 1 }, bars(HOUR, 3))).toBeNull()
    expect(resolveCrosshairTarget({ timestamp: T0 + 10 * HOUR }, bars(HOUR, 3))).toBeNull()
    expect(resolveCrosshairTarget(point, [])).toBeNull()
  })

  it('같은 종목일 때만 가격선을 맞춘다', () => {
    expect(resolveCrosshairTarget({ ...point, sameSymbol: true }, bars(HOUR, 3))!.price).toBe(100)
    expect(resolveCrosshairTarget({ ...point, sameSymbol: false }, bars(HOUR, 3))!.price).toBeUndefined()
  })
})

describe('crosshairBus', () => {
  const setup = () => {
    const queue: Array<() => void> = []
    const bus = createCrosshairBus(run => { queue.push(run) })
    const frame = () => queue.splice(0).forEach(run => run())
    return { bus, frame, queue }
  }

  it('한 프레임에 마지막 값만, 발신 패널을 빼고 전달한다', () => {
    const { bus, frame, queue } = setup()
    const got: Array<[number, number | null]> = []
    for (const id of [0, 1, 2]) bus.register(id, p => got.push([id, p?.timestamp ?? null]))
    bus.publish(0, { ...point, timestamp: 1 })
    bus.publish(0, { ...point, timestamp: 2 })
    expect(queue).toHaveLength(1)
    frame()
    expect(got).toEqual([[1, 2], [2, 2]])
  })

  it('수신 중 되받아 발행해도 루프가 생기지 않는다', () => {
    const { bus, frame, queue } = setup()
    let calls = 0
    for (const id of [0, 1]) {
      bus.register(id, p => {
        calls += 1
        bus.publish(id, p)
      })
    }
    bus.publish(0, point)
    frame()
    expect(calls).toBe(1)
    expect(queue).toHaveLength(0)
  })

  it('동기화를 끄면 다른 패널의 선을 지우고 더 보내지 않는다', () => {
    const { bus, frame } = setup()
    const got: unknown[] = []
    const off = bus.register(1, p => got.push(p))
    bus.publish(0, point)
    bus.setEnabled(false)
    frame()
    bus.publish(0, point)
    frame()
    expect(got).toEqual([null])
    off()
    bus.setEnabled(true)
    bus.publish(0, point)
    frame()
    expect(got).toEqual([null])
  })
})
