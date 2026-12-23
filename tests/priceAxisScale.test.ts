import { describe, expect, it, vi } from 'vitest'
import {
  AxisRange, MIN_DRAG_HEIGHT, RANGE_LIMIT, createPriceAxisScale, dragFactor, paneAxisOf, scaleRange
} from '../src/chart/priceAxisScale'
import { createFakeDom, fire } from './helpers/fakeDom'

const identity = (v: number) => v
const rangeOf = (from: number, to: number, toReal = identity): AxisRange => ({
  from, to, range: to - from, realFrom: toReal(from), realTo: toReal(to), realRange: toReal(to) - toReal(from)
})

describe('dragFactor', () => {
  it('움직임이 없으면 1이고 아래는 축소, 위는 확대 방향이다', () => {
    expect(dragFactor(0, 400)).toBe(1)
    expect(dragFactor(50, 400)).toBeGreaterThan(1)
    expect(dragFactor(-50, 400)).toBeLessThan(1)
    expect(dragFactor(50, 400) * dragFactor(-50, 400)).toBeCloseTo(1, 12)
  })

  it('낮은 패인은 최소 높이로 계산한다', () => {
    expect(dragFactor(30, 80)).toBe(dragFactor(30, MIN_DRAG_HEIGHT))
  })
})

describe('scaleRange', () => {
  it('중앙값을 유지한 채 범위만 바꾼다', () => {
    const next = scaleRange(rangeOf(100, 200), 2, 100, identity)!
    expect((next.from + next.to) / 2).toBe(150)
    expect(next.range).toBe(200)
    expect(next.realRange).toBe(200)
  })

  it('자동 범위의 1/50–50배로 제한하되 이미 벗어난 시작값은 튀지 않는다', () => {
    const start = rangeOf(100, 200)
    expect(scaleRange(start, 1e9, 100, identity)!.range).toBe(100 * RANGE_LIMIT)
    expect(scaleRange(start, 1e-9, 100, identity)!.range).toBe(100 / RANGE_LIMIT)
    expect(scaleRange(start, 1, 0.001, identity)!.range).toBe(100)
  })

  it('로그 축은 실제 값을 변환해 채운다', () => {
    const pow = (v: number) => Math.pow(10, v)
    const next = scaleRange(rangeOf(1, 3, pow), 0.5, 2, pow)!
    expect(next.realFrom).toBeCloseTo(pow(1.5))
    expect(next.realTo).toBeCloseTo(pow(2.5))
    expect(next.realRange).toBeCloseTo(pow(2.5) - pow(1.5))
  })

  it('비정상 입력은 null', () => {
    const start = rangeOf(0, 10)
    expect(scaleRange(start, NaN, 10, identity)).toBeNull()
    expect(scaleRange(start, 0, 10, identity)).toBeNull()
    expect(scaleRange(start, -1, 10, identity)).toBeNull()
    expect(scaleRange(start, 1, 0, identity)).toBeNull()
    expect(scaleRange(start, 1, NaN, identity)).toBeNull()
    expect(scaleRange(rangeOf(10, 10), 1, 10, identity)).toBeNull()
    expect(scaleRange(start, 1, 10, () => Infinity)).toBeNull()
  })
})

function setup () {
  const dom = createFakeDom()
  const host = dom.createElement('div')
  dom.doc.body.appendChild(host)
  const yAxisDom = host.appendChild(dom.createElement('div'))
  const canvas = yAxisDom.appendChild(dom.createElement('canvas'))
  const main = host.appendChild(dom.createElement('canvas'))

  let auto = true
  let range = rangeOf(100, 200)
  let pressed: any = null
  const options = { axisOptions: { scrollZoomEnabled: true as boolean | undefined } }
  const axis = {
    getRange: () => range,
    setRange: (next: AxisRange) => { auto = false; range = next },
    calcRange: () => rangeOf(100, 200),
    setAutoCalcTickFlag: (flag: boolean) => { auto = flag; if (flag) range = rangeOf(100, 200) },
    getAutoCalcTickFlag: () => auto,
    convertToRealValue: identity
  }
  const chart: any = {
    getDrawPaneById: (id: string) => id === 'candle_pane' ? { getAxisComponent: () => axis, getOptions: () => options } : null,
    getDom: (id: string) => id === 'candle_pane' ? yAxisDom : null,
    getSize: () => ({ height: 400 }),
    adjustPaneViewport: vi.fn(),
    getChartStore: () => ({
      getOverlayStore: () => ({
        getPressedInstanceInfo: () => ({ instance: pressed }),
        setPressedInstanceInfo: (info: any) => { pressed = info.instance }
      })
    })
  }
  const onManualChange = vi.fn()
  const scale = createPriceAxisScale({ host: host as any, chart: () => chart, paneIds: () => ['candle_pane'], onManualChange })

  const pointer = (props: Record<string, any> = {}) => ({
    pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0, buttons: 1, clientX: 780, clientY: 100, ...props
  })
  const down = (props?: Record<string, any>, target = canvas) => fire(target, 'pointerdown', pointer(props))
  const move = (clientY: number, props: Record<string, any> = {}, target = main) => {
    const event = fire(target, 'pointermove', pointer({ clientY, ...props }))
    dom.flushFrames()
    return event
  }
  const up = (props?: Record<string, any>) => fire(main, 'pointerup', pointer({ buttons: 0, ...props }))

  return {
    dom, host, yAxisDom, canvas, main, chart, options, scale, onManualChange, down, move, up,
    range: () => range,
    isAuto: () => auto,
    pressed: () => pressed,
    press: (instance: any) => { pressed = instance }
  }
}

describe('createPriceAxisScale', () => {
  it('3px 미만은 무시한다', () => {
    const t = setup()
    t.down()
    t.move(102)
    t.up()
    expect(t.isAuto()).toBe(true)
    expect(t.chart.adjustPaneViewport).not.toHaveBeenCalled()
  })

  it('축 밖으로 나가도 계속 조절하고 시작점 기준으로 계산한다', () => {
    const t = setup()
    t.down()
    t.move(160, {}, t.canvas)
    expect(t.range().range).toBeCloseTo(100 * dragFactor(60, 400))
    t.move(300)
    expect(t.range().range).toBeCloseTo(100 * dragFactor(200, 400))
    t.move(40)
    expect(t.range().range).toBeCloseTo(100 * dragFactor(-60, 400))
    expect(t.yAxisDom.hasPointerCapture(1)).toBe(true)
    expect(t.onManualChange).toHaveBeenLastCalledWith(true)
  })

  it('프레임 전에 손을 떼도 마지막 위치를 반영한다', () => {
    const t = setup()
    t.down()
    fire(t.main, 'pointermove', { pointerId: 1, buttons: 1, clientY: 200 })
    t.up()
    expect(t.range().range).toBeCloseTo(100 * dragFactor(100, 400))
  })

  it('차트 다른 곳, 우클릭, 임베드 설정에서는 동작하지 않는다', () => {
    const t = setup()
    t.down({}, t.main)
    t.move(200)
    t.down({ button: 2 })
    t.move(200)
    t.options.axisOptions.scrollZoomEnabled = false
    t.down()
    t.move(200)
    expect(t.isAuto()).toBe(true)
    expect(t.options.axisOptions.scrollZoomEnabled).toBe(false)
  })

  it('두 번째 손가락이 닿으면 제스처를 끝낸다', () => {
    const t = setup()
    t.down({ pointerType: 'touch' })
    t.move(150, { pointerType: 'touch' })
    const held = t.range().range
    t.down({ pointerId: 2, pointerType: 'touch', isPrimary: false }, t.main)
    t.move(300, { pointerType: 'touch' })
    expect(t.range().range).toBe(held)
    expect(t.options.axisOptions.scrollZoomEnabled).toBe(true)
  })

  it('터치 제스처 중에만 페이지 스크롤을 막고 두 손가락은 두지 않는다', () => {
    const t = setup()
    const touches = [{}]
    expect(fire(t.canvas, 'touchmove', { touches }).defaultPrevented).toBe(false)
    t.down({ pointerType: 'touch' })
    expect(fire(t.canvas, 'touchmove', { touches }).defaultPrevented).toBe(true)
    expect(fire(t.canvas, 'touchmove', { touches: [{}, {}] }).defaultPrevented).toBe(false)
    expect(fire(t.canvas, 'touchmove', { touches }).defaultPrevented).toBe(false)
  })

  it('끝나면 내장 줌·커서·선택 설정을 되돌린다', () => {
    const endings: Array<(t: ReturnType<typeof setup>) => void> = [
      t => t.up(),
      t => fire(t.main, 'pointercancel', { pointerId: 1 }),
      t => fire(t.yAxisDom, 'lostpointercapture', { pointerId: 1 }),
      t => fire(t.main, 'contextmenu'),
      t => fire(t.dom.win, 'blur'),
      t => fire(t.main, 'pointermove', { pointerId: 1, buttons: 0, clientY: 300 }),
      t => t.scale.cancel()
    ]
    for (const end of endings) {
      const t = setup()
      const style = t.dom.doc.documentElement.style
      t.down()
      expect(t.options.axisOptions.scrollZoomEnabled).toBe(false)
      t.move(150)
      expect(style.cursor).toBe('ns-resize')
      expect(style.userSelect).toBe('none')
      end(t)
      end(t)
      expect(t.options.axisOptions.scrollZoomEnabled).toBe(true)
      expect(style.cursor).toBeUndefined()
      expect(style.userSelect).toBeUndefined()
      expect(t.yAxisDom.hasPointerCapture(1)).toBe(false)
    }
  })

  it('webkitUserSelect가 별칭인 브라우저에서도 원래 값으로 되돌린다', () => {
    const t = setup()
    const style = t.dom.doc.documentElement.style
    style.userSelect = 'text'
    Object.defineProperty(style, 'webkitUserSelect', {
      get: () => style.userSelect,
      set: (value: string) => { style.userSelect = value }
    })
    t.down()
    t.move(200)
    t.up()
    expect(style.userSelect).toBe('text')
  })

  it('암묵적 터치 캡처 해제는 무시한다', () => {
    const t = setup()
    t.down({ pointerType: 'touch' })
    t.move(150, { pointerType: 'touch' })
    fire(t.canvas, 'lostpointercapture', { pointerId: 1 })
    t.move(200, { pointerType: 'touch' })
    expect(t.range().range).toBeCloseTo(100 * dragFactor(100, 400))
  })

  it('stopPropagation을 호출하지 않는다', () => {
    const t = setup()
    expect(t.down().propagationStopped).toBe(false)
    expect(t.move(200).propagationStopped).toBe(false)
    expect(t.up().propagationStopped).toBe(false)
  })

  it('차트 밖에서 놓아 남은 작도 잡기 상태를 지운다', () => {
    const t = setup()
    t.press({ name: 'segment' })
    t.down()
    expect(t.pressed()).toBeNull()
  })

  it('이번에 축의 작도 라벨을 잡았으면 가격축은 건드리지 않는다', () => {
    const t = setup()
    t.down()
    t.press({ name: 'priceLine' })
    t.move(200)
    expect(t.isAuto()).toBe(true)
    expect(t.pressed()).not.toBeNull()
  })

  it('리셋 뒤 sync는 자동 상태를 알린다', () => {
    const t = setup()
    t.down()
    t.move(200)
    t.scale.resetAuto()
    t.scale.sync()
    expect(t.isAuto()).toBe(true)
    expect(t.onManualChange).toHaveBeenLastCalledWith(false)
    t.move(300)
    expect(t.isAuto()).toBe(true)
  })

  it('내장 더블클릭 복귀는 mouseup 뒤에 읽는다', () => {
    vi.useFakeTimers()
    const t = setup()
    fire(t.main, 'mouseup')
    t.onManualChange.mockClear()
    vi.runAllTimers()
    expect(t.onManualChange).toHaveBeenCalledWith(false)
    vi.useRealTimers()
  })

  it('dispose 후에는 리스너가 남지 않는다', () => {
    const t = setup()
    t.down()
    t.scale.dispose()
    expect(t.host.listenerCount()).toBe(0)
    expect(t.dom.win.listenerCount()).toBe(0)
    expect(t.options.axisOptions.scrollZoomEnabled).toBe(true)
  })

  it('내부 메서드가 없으면 어댑터는 null', () => {
    expect(paneAxisOf(null, 'candle_pane')).toBeNull()
    expect(paneAxisOf({ getDrawPaneById: () => ({ getAxisComponent: () => ({}) }) } as any, 'candle_pane')).toBeNull()
  })
})
