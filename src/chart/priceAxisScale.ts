import { Chart, DomPosition } from 'klinecharts'

export const DRAG_GAIN = 2
export const MIN_DRAG_HEIGHT = 240
export const START_DISTANCE = 3
export const RANGE_LIMIT = 50

export interface AxisRange {
  from: number
  to: number
  range: number
  realFrom: number
  realTo: number
  realRange: number
}

export function dragFactor (dy: number, height: number): number {
  return Math.exp(DRAG_GAIN * dy / Math.max(height, MIN_DRAG_HEIGHT))
}

export function scaleRange (start: AxisRange, factor: number, autoRange: number, toReal: (value: number) => number): AxisRange | null {
  if (!(start.range > 0) || !(autoRange > 0) || !(factor > 0)) return null
  const center = (start.from + start.to) / 2
  const min = Math.min(autoRange / RANGE_LIMIT, start.range)
  const max = Math.max(autoRange * RANGE_LIMIT, start.range)
  const range = Math.min(max, Math.max(min, start.range * factor))
  const from = center - range / 2
  const to = center + range / 2
  const realFrom = toReal(from)
  const realTo = toReal(to)
  const next = { from, to, range, realFrom, realTo, realRange: realTo - realFrom }
  return Object.values(next).every(Number.isFinite) ? next : null
}

export interface PaneAxis {
  range: () => AxisRange
  autoRange: () => number
  toReal: (value: number) => number
  apply: (range: AxisRange) => void
  isAuto: () => boolean
  restoreAuto: () => void
  height: () => number
  zoomEnabled: () => boolean
  suspendNativeZoom: () => () => void
  hasPressedOverlay: () => boolean
  releasePressedOverlay: () => void
}

/** klinecharts 9.8.12 내부 API 접근은 이 함수에만 둔다 */
export function paneAxisOf (chart: Chart | null, paneId: string): PaneAxis | null {
  const internal = chart as any
  const pane = internal?.getDrawPaneById?.(paneId)
  const axis = pane?.getAxisComponent?.()
  const overlays = internal?.getChartStore?.()?.getOverlayStore?.()
  const axisMethods = ['getRange', 'setRange', 'calcRange', 'setAutoCalcTickFlag', 'getAutoCalcTickFlag', 'convertToRealValue']
  if (
    !axis || axisMethods.some(name => typeof axis[name] !== 'function') ||
    typeof internal.adjustPaneViewport !== 'function' ||
    typeof pane.getOptions !== 'function' ||
    typeof overlays?.getPressedInstanceInfo !== 'function' ||
    typeof overlays?.setPressedInstanceInfo !== 'function'
  ) return null

  return {
    range: () => ({ ...axis.getRange() }),
    autoRange: () => axis.calcRange().range,
    toReal: value => axis.convertToRealValue(value),
    apply: range => {
      axis.setRange(range)
      internal.adjustPaneViewport(false, true, true, true)
    },
    isAuto: () => axis.getAutoCalcTickFlag(),
    restoreAuto: () => { axis.setAutoCalcTickFlag(true) },
    height: () => internal.getSize(paneId, DomPosition.YAxis)?.height ?? 0,
    zoomEnabled: () => pane.getOptions().axisOptions?.scrollZoomEnabled !== false,
    suspendNativeZoom: () => {
      const options = pane.getOptions().axisOptions
      const previous = options.scrollZoomEnabled
      options.scrollZoomEnabled = false
      return () => { options.scrollZoomEnabled = previous }
    },
    hasPressedOverlay: () => Boolean(overlays.getPressedInstanceInfo().instance),
    releasePressedOverlay: () => {
      if (!overlays.getPressedInstanceInfo().instance) return
      overlays.setPressedInstanceInfo({ paneId, instance: null, figureType: 0, figureKey: '', figureIndex: -1, attrsIndex: -1 })
    }
  }
}

export interface PriceAxisScaleDeps {
  host: HTMLElement
  chart: () => Chart | null
  paneIds: () => string[]
  onManualChange: (manual: boolean) => void
}

export interface PriceAxisScale {
  cancel: () => void
  resetAuto: () => void
  sync: () => void
  dispose: () => void
}

interface Gesture {
  pointerId: number
  pointerType: string
  captureEl: HTMLElement
  axis: PaneAxis
  start: AxisRange
  autoRange: number
  height: number
  startY: number
  lastY: number
  active: boolean
  frame: number
  restore: Array<() => void>
}

export function createPriceAxisScale (deps: PriceAxisScaleDeps): PriceAxisScale {
  const { host } = deps
  const doc = host.ownerDocument
  const win = doc.defaultView!
  const timers = new Set<number>()
  let gesture: Gesture | null = null

  const sync = () => {
    const axis = paneAxisOf(deps.chart(), 'candle_pane')
    if (axis) deps.onManualChange(!axis.isAuto())
  }

  const applyDrag = (g: Gesture) => {
    g.frame = 0
    const next = scaleRange(g.start, dragFactor(g.lastY - g.startY, g.height), g.autoRange, g.axis.toReal)
    if (!next) return
    g.axis.apply(next)
    sync()
  }

  const finish = (flush = false) => {
    const g = gesture
    if (!g) return
    gesture = null
    if (g.frame) {
      win.cancelAnimationFrame(g.frame)
      g.frame = 0
      if (flush) applyDrag(g)
    }
    if (g.active && g.captureEl.hasPointerCapture?.(g.pointerId)) g.captureEl.releasePointerCapture(g.pointerId)
    // Chrome은 userSelect와 webkitUserSelect가 같은 속성이라 역순으로 풀어야 원래 값이 남는다
    g.restore.reverse().forEach(undo => undo())
    sync()
  }

  const overrideStyle = (style: any, name: string, value: string) => {
    const previous = style[name]
    style[name] = value
    return () => { style[name] = previous }
  }

  // stopPropagation 금지: 멀티패널 활성화가 document 위임 mousedown에 의존한다
  const onPointerDown = (e: PointerEvent) => {
    if (gesture) {
      const sameId = gesture.pointerId === e.pointerId
      finish()
      if (!sameId) return
    }
    if (!e.isPrimary || e.button !== 0 || (e.pointerType === 'mouse' && e.ctrlKey)) return
    const chart = deps.chart()
    const target = e.target as HTMLElement
    const paneId = deps.paneIds().find(id => chart?.getDom(id, DomPosition.YAxis)?.contains(target))
    if (!paneId) return
    const axis = paneAxisOf(chart, paneId)
    if (!axis || !axis.zoomEnabled()) return
    axis.releasePressedOverlay()
    const rootStyle = doc.documentElement.style as any
    gesture = {
      pointerId: e.pointerId,
      pointerType: e.pointerType,
      captureEl: chart!.getDom(paneId, DomPosition.YAxis)!,
      axis,
      start: axis.range(),
      autoRange: axis.autoRange(),
      height: axis.height(),
      startY: e.clientY,
      lastY: e.clientY,
      active: false,
      frame: 0,
      restore: [
        axis.suspendNativeZoom(),
        overrideStyle(rootStyle, 'userSelect', 'none'),
        overrideStyle(rootStyle, 'webkitUserSelect', 'none')
      ]
    }
  }

  const onPointerMove = (e: PointerEvent) => {
    const g = gesture
    if (!g || e.pointerId !== g.pointerId) return
    if (g.pointerType === 'mouse' && (e.buttons & 1) === 0) { finish(); return }
    if (!g.active) {
      if (Math.abs(e.clientY - g.startY) < START_DISTANCE) return
      // 축 위의 작도 라벨을 잡은 경우에는 작도 이동에 맡긴다
      if (g.axis.hasPressedOverlay()) { finish(); return }
      g.active = true
      g.captureEl.setPointerCapture?.(g.pointerId)
      g.restore.push(overrideStyle(doc.documentElement.style, 'cursor', 'ns-resize'))
    }
    g.lastY = e.clientY
    if (!g.frame) g.frame = win.requestAnimationFrame(() => applyDrag(g))
  }

  const onPointerUp = (e: PointerEvent) => {
    if (gesture?.pointerId === e.pointerId) finish(true)
  }

  const onPointerCancel = (e: PointerEvent) => {
    if (gesture?.pointerId === e.pointerId) finish()
  }

  const onLostCapture = (e: PointerEvent) => {
    // 터치의 암묵적 캡처가 옮겨질 때도 오므로 우리가 잡은 요소만 본다
    if (gesture?.active && e.pointerId === gesture.pointerId && e.target === gesture.captureEl) finish(true)
  }

  const onTouchMove = (e: TouchEvent) => {
    if (!gesture || gesture.pointerType === 'mouse') return
    if (e.touches.length > 1) { finish(); return }
    if (e.cancelable) e.preventDefault()
  }

  const onInterrupt = () => finish()

  /** 내장 더블클릭·더블탭 복귀는 klinecharts가 처리한 뒤에 읽어야 한다 */
  const syncLater = () => {
    const timer = win.setTimeout(() => {
      timers.delete(timer)
      sync()
    }, 0)
    timers.add(timer)
  }

  const listeners: Array<[EventTarget, string, (e: any) => void, AddEventListenerOptions?]> = [
    [host, 'pointerdown', onPointerDown],
    [host, 'lostpointercapture', onLostCapture],
    [host, 'touchmove', onTouchMove, { passive: false }],
    [win, 'pointermove', onPointerMove],
    [win, 'pointerup', onPointerUp],
    [win, 'pointercancel', onPointerCancel],
    [win, 'contextmenu', onInterrupt, { capture: true }],
    [win, 'blur', onInterrupt],
    [win, 'mouseup', syncLater],
    [win, 'touchend', syncLater],
    [win, 'dblclick', syncLater]
  ]
  listeners.forEach(([target, type, listener, options]) => target.addEventListener(type, listener, options))

  return {
    cancel: () => finish(),
    resetAuto: () => {
      finish()
      const chart = deps.chart()
      deps.paneIds().forEach(id => paneAxisOf(chart, id)?.restoreAuto())
    },
    sync,
    dispose: () => {
      finish()
      listeners.forEach(([target, type, listener, options]) => target.removeEventListener(type, listener, options))
      timers.forEach(timer => win.clearTimeout(timer))
      timers.clear()
    }
  }
}
