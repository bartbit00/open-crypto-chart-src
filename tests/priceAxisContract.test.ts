import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createFakeDom, fire } from './helpers/fakeDom'

const dom = createFakeDom()
let kc: typeof import('klinecharts')
let lib: typeof import('../src/chart/priceAxisScale')
const cleanups: Array<() => void> = []

beforeAll(async () => {
  vi.stubGlobal('window', dom.win)
  vi.stubGlobal('document', dom.doc)
  vi.stubGlobal('navigator', dom.win.navigator)
  kc = await import('klinecharts')
  lib = await import('../src/chart/priceAxisScale')
})
afterEach(() => { cleanups.splice(0).forEach(fn => fn()) })
afterAll(() => { vi.unstubAllGlobals() })

const tick = () => new Promise(resolve => setTimeout(resolve, 0))
const bars = (base: number) => Array.from({ length: 200 }, (_, i) => {
  const mid = base * (1 + Math.sin(i / 9) * 0.05)
  return { timestamp: 1700000000000 + i * 60000, open: mid, high: mid * 1.01, low: mid * 0.99, close: mid * 1.002, volume: 10 + i % 7 }
})

async function setup () {
  const host = dom.createElement('div')
  dom.doc.body.appendChild(host)
  const chart = kc.init(host as any)!
  const volumePane = chart.createIndicator('VOL')!
  chart.applyNewData(bars(100))
  await tick()
  const manual = vi.fn()
  const scale = lib.createPriceAxisScale({
    host: host as any, chart: () => chart, paneIds: () => ['candle_pane', volumePane], onManualChange: manual
  })
  cleanups.push(() => {
    scale.dispose()
    kc.dispose(host as any)
    dom.doc.body.removeChild(host)
  })

  const container = chart.getDom() as any
  const yAxis = chart.getDom('candle_pane', kc.DomPosition.YAxis) as any
  const axis = lib.paneAxisOf(chart, 'candle_pane')!
  const point = () => {
    const pane = chart.getSize('candle_pane', kc.DomPosition.Root)!
    const bound = chart.getSize('candle_pane', kc.DomPosition.YAxis)!
    const x = bound.left + bound.width / 2
    const y = pane.top + bound.height / 2
    return { x, y }
  }
  const at = (dy = 0) => {
    const { x, y } = point()
    return { clientX: x, clientY: y + dy, pageX: x, pageY: y + dy, button: 0, buttons: 1 }
  }
  const pointer = { pointerId: 1, pointerType: 'mouse', isPrimary: true }

  /** 브라우저처럼 포인터 이벤트 다음에 호환 마우스 이벤트를 보낸다 */
  const mouseDrag = (dy: number) => {
    fire(yAxis, 'pointerdown', { ...pointer, ...at() })
    fire(yAxis, 'mousedown', at())
    fire(yAxis, 'pointermove', { ...pointer, ...at(dy) })
    fire(yAxis, 'mousemove', at(dy))
    dom.flushFrames()
    fire(yAxis, 'pointerup', { ...pointer, ...at(dy) })
    fire(yAxis, 'mouseup', at(dy))
  }
  const nativeDrag = (dy: number) => {
    fire(yAxis, 'mousedown', at())
    fire(yAxis, 'mousemove', at(dy))
    fire(yAxis, 'mouseup', at(dy))
  }
  const click = () => {
    fire(yAxis, 'mousedown', at())
    fire(yAxis, 'mouseup', at())
  }
  const tap = () => {
    const touch = { identifier: 1, ...at() }
    fire(yAxis, 'touchstart', { touches: [touch], changedTouches: [touch] })
    fire(yAxis, 'touchend', { touches: [], changedTouches: [touch] })
  }

  return { chart, host, container, yAxis, axis, volumePane, scale, manual, mouseDrag, nativeDrag, click, tap }
}

describe('klinecharts 9.8.12 가격축 계약', () => {
  it('버전이 고정돼 있고 캔들·보조지표 패인에서 어댑터가 나온다', async () => {
    const t = await setup()
    expect(kc.version()).toBe('9.8.12')
    expect(lib.paneAxisOf(t.chart, 'candle_pane')).not.toBeNull()
    expect(lib.paneAxisOf(t.chart, t.volumePane)).not.toBeNull()
    expect(t.axis.height()).toBeGreaterThan(0)
    expect(t.axis.range().range).toBeGreaterThan(0)
  })

  it('calcRange는 현재 범위를 바꾸지 않는다', async () => {
    const t = await setup()
    t.mouseDrag(60)
    const held = t.axis.range()
    expect(t.axis.autoRange()).toBeGreaterThan(0)
    expect(t.axis.range()).toEqual(held)
    expect(t.axis.isAuto()).toBe(false)
  })

  it.each([
    ['normal', false], ['log', false], ['percentage', false], ['normal', true]
  ] as const)('%s reverse=%s 에서 같은 드래그는 같은 배율', async (type, reverse) => {
    const t = await setup()
    t.chart.setStyles({ yAxis: { type: type as any, reverse } })
    const before = t.axis.range()
    const height = t.axis.height()
    t.mouseDrag(80)
    const after = t.axis.range()
    expect(after.range / before.range).toBeCloseTo(lib.dragFactor(80, height), 6)
    expect((after.from + after.to) / 2).toBeCloseTo((before.from + before.to) / 2, 8)
    const ticks = (t.chart as any).getDrawPaneById('candle_pane').getAxisComponent().getTicks()
    expect(ticks.length).toBeGreaterThanOrEqual(1)
    expect(t.manual).toHaveBeenLastCalledWith(true)
  })

  it('내장 드래그는 끄면 1.000배, 켜면 동작한다', async () => {
    const t = await setup()
    const before = t.axis.range().range
    const restore = t.axis.suspendNativeZoom()
    t.nativeDrag(80)
    expect(t.axis.range().range / before).toBe(1)
    expect(t.axis.isAuto()).toBe(true)
    restore()
    t.nativeDrag(80)
    expect(t.axis.range().range / before).not.toBe(1)
  })

  it('틱을 받아도 수동 범위를 유지한다', async () => {
    const t = await setup()
    t.mouseDrag(80)
    const held = t.axis.range()
    const last = bars(100)[199]
    t.chart.updateData({ ...last, high: 500, close: 480 })
    await tick()
    expect(t.axis.range()).toEqual(held)
  })

  it('resetAuto 뒤 종목을 바꾸면 새 가격대에 맞춘다', async () => {
    const t = await setup()
    t.mouseDrag(80)
    t.scale.resetAuto()
    t.chart.applyNewData(bars(100000))
    await tick()
    t.scale.sync()
    const range = t.axis.range()
    expect(range.from).toBeLessThan(100000)
    expect(range.to).toBeGreaterThan(100000)
    expect(range.from).toBeGreaterThan(50000)
    expect(t.manual).toHaveBeenLastCalledWith(false)
  })

  it('내장 드래그가 꺼져 있어도 더블클릭으로 자동 복귀한다', async () => {
    const t = await setup()
    t.mouseDrag(80)
    const restore = t.axis.suspendNativeZoom()
    t.click()
    t.click()
    expect(t.axis.isAuto()).toBe(true)
    restore()
  })

  it('내장 드래그가 꺼져 있어도 두 번 탭으로 자동 복귀한다', async () => {
    const t = await setup()
    t.mouseDrag(80)
    const restore = t.axis.suspendNativeZoom()
    t.tap()
    expect(t.axis.isAuto()).toBe(false)
    t.tap()
    expect(t.axis.isAuto()).toBe(true)
    restore()
  })

  it('차트 밖에서 놓은 작도는 가격축 드래그에 따라 움직이지 않는다', async () => {
    const t = await setup()
    const store = (t.chart as any).getChartStore().getOverlayStore()
    const moved = vi.fn()
    store.setPressedInstanceInfo({
      paneId: 'candle_pane',
      instance: { lock: false, onPressedMoving: moved },
      figureType: 2, figureKey: 'line', figureIndex: 0, attrsIndex: 0
    })
    t.mouseDrag(80)
    expect(moved).not.toHaveBeenCalled()
    expect(t.axis.isAuto()).toBe(false)

    // 지우지 않으면 내장 가격축 드래그가 남은 작도를 끌고 간다
    store.setPressedInstanceInfo({
      paneId: 'candle_pane',
      instance: { lock: false, onPressedMoving: () => { moved(); return true } },
      figureType: 2, figureKey: 'line', figureIndex: 0, attrsIndex: 0
    })
    t.nativeDrag(80)
    expect(moved).toHaveBeenCalled()
  })

  it('가격 자동 맞춤은 보조지표 패인까지 바로 다시 그린다', async () => {
    const t = await setup()
    const volume = lib.paneAxisOf(t.chart, t.volumePane)!
    const component = (t.chart as any).getDrawPaneById(t.volumePane).getAxisComponent()
    const auto = volume.range()
    const autoTicks = component.getTicks().map((tick: any) => tick.text)
    volume.apply({ ...auto, to: auto.to * 40, range: auto.to * 40 - auto.from, realTo: auto.to * 40, realRange: auto.to * 40 - auto.from })
    expect(component.getTicks().map((tick: any) => tick.text)).not.toEqual(autoTicks)
    t.scale.resetAuto()
    t.chart.setStyles({ yAxis: { type: 'normal' as any } })
    expect(volume.range()).toEqual(auto)
    expect(component.getTicks().map((tick: any) => tick.text)).toEqual(autoTicks)
  })
})
