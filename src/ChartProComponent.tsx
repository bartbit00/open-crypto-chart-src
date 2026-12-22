/**
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at

 * http://www.apache.org/licenses/LICENSE-2.0

 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { createSignal, createEffect, onMount, Show, onCleanup, startTransition, untrack, Component } from 'solid-js'

import {
  init, dispose, utils, Nullable, Chart, OverlayMode, OverlayCreate, Styles,
  TooltipIconPosition, ActionType, PaneOptions, Indicator, DomPosition, FormatDateType, LineType, YAxisType
} from 'klinecharts'

import lodashSet from 'lodash/set'
import lodashClone from 'lodash/cloneDeep'

import { SelectDataSourceItem, Loading } from './component'

import {
  PeriodBar, DrawingBar, IndicatorModal, TimezoneModal, SettingModal,
  ScreenshotModal, IndicatorSettingModal, SymbolSearchModal
} from './widget'

import { translateTimezone } from './widget/timezone-modal/data'
import { registerCustomIndicators } from './indicators'
import { periodToMinutes } from './indicators/context'
import { registerOverlayBarsProvider, unregisterOverlayBarsProvider } from './extension/advancedDrawings'
import ReferralPanel from './plugins/referralPanel'
import DrawingFloatingBar from './plugins/drawingFloatingBar'
import ReplayBar from './plugins/replayBar'
import ChartContextMenu, { ChartContextMenuState, YAxisScaleType } from './plugins/contextMenu'
import { buildInstantPositionPoints } from './plugins/contextMenuHelpers'
import { QuickPeriodHud, ShortcutHelpModal } from './plugins/shortcutModal'
import { getNormalizedKey, parseQuickPeriodInput, resolveBracketAction } from './plugins/shortcutHelpers'
import ShareChartModal from './plugins/shareModal'
import {
  buildShareUrl,
  decodeSharedChartState,
  encodeSharedChartState,
  extractShareTokenFromHash
} from './plugins/shareChartHelpers'
import {
  evaluatePriceAlerts,
  loadPriceAlerts,
  savePriceAlerts,
  sendBrowserAndWebhookAlert
} from './plugins/priceAlert'
import { UndoStack } from './storage/undoManager'
import { createChartSession } from './chart/chartSession'
import { periodToMs } from './datafeed/MultiExchangeDatafeed'
import {
  SavedDrawing,
  exportDrawingsJson,
  loadDrawingsFromStorage,
  parseImportedDrawingsJson,
  saveDrawingsToStorage,
  serializeOverlay,
  toOverlayCreate
} from './storage/drawingStorage'

import { SymbolInfo, Period, ChartProOptions, ChartPro, ExtendedKLineData, PriceAlertItem } from './types'

export interface ChartProComponentProps extends Required<Omit<ChartProOptions, 'container' | 'storageKey' | 'referral' | 'toolbarExtraSlot' | 'onWorkspaceChange' | 'favorites' | 'onReviewKey'>> {
  storageKey?: string
  referral?: ChartProOptions['referral']
  toolbarExtraSlot?: ChartProOptions['toolbarExtraSlot']
  onWorkspaceChange?: ChartProOptions['onWorkspaceChange']
  favorites?: ChartProOptions['favorites']
  onReviewKey?: ChartProOptions['onReviewKey']
  ref: (chart: ChartPro) => void
}

interface PrevSymbolPeriod {
  symbol: SymbolInfo
  period: Period
}

function createIndicator (
  widget: Nullable<Chart>,
  indicatorName: string,
  isStack?: boolean,
  paneOptions?: PaneOptions,
  extendData?: any
): Nullable<string> {
  if (indicatorName === 'VOL') {
    paneOptions = { gap: { bottom: 2 }, ...paneOptions }
  }
  return widget?.createIndicator({
    name: indicatorName,
    extendData,
    // @ts-expect-error
    createTooltipDataSource: ({ indicator, defaultStyles }) => {
      const icons = []
      if (indicator.visible) {
        icons.push(defaultStyles.tooltip.icons[1])
        icons.push(defaultStyles.tooltip.icons[2])
        icons.push(defaultStyles.tooltip.icons[3])
      } else {
        icons.push(defaultStyles.tooltip.icons[0])
        icons.push(defaultStyles.tooltip.icons[2])
        icons.push(defaultStyles.tooltip.icons[3])
      }
      return { icons }
    }
  }, isStack, paneOptions) ?? null
}

const ChartProComponent: Component<ChartProComponentProps> = props => {
  let widgetRef: HTMLDivElement | undefined = undefined
  let widget: Nullable<Chart> = null

  let priceUnitDom: HTMLElement
  let loading = false
  const session = createChartSession()
  let loadingMoreGen = -1
  let resyncGen = -1
  let resyncRetryAt = 0
  let pendingTick: ExtendedKLineData | undefined

  const activeOverlayIds = new Set<string>()
  const savedOverlayMap = new Map<string, SavedDrawing>()
  const undoStack = new UndoStack<SavedDrawing[]>([])
  let suppressOverlayPersist = false
  let replayTimer: ReturnType<typeof setInterval> | null = null
  let lastOverlayRightClickAt = 0
  let lastDrawingCancelRightClickAt = 0
  let xAxisDomRef: Nullable<HTMLElement> = null

  const [theme, setTheme] = createSignal(props.theme)
  const [styles, setStyles] = createSignal(props.styles)
  const [locale, setLocale] = createSignal(props.locale)

  const [symbol, setSymbol] = createSignal(props.symbol)
  const [period, setPeriod] = createSignal(props.period)
  const [indicatorModalVisible, setIndicatorModalVisible] = createSignal(false)
  const [mainIndicators, setMainIndicators] = createSignal([...(props.mainIndicators!)])
  const [subIndicators, setSubIndicators] = createSignal<Record<string, string>>({})

  const [timezoneModalVisible, setTimezoneModalVisible] = createSignal(false)
  const [timezone, setTimezone] = createSignal<SelectDataSourceItem>({ key: props.timezone, text: translateTimezone(props.timezone, props.locale) })

  const [settingModalVisible, setSettingModalVisible] = createSignal(false)
  const [widgetDefaultStyles, setWidgetDefaultStyles] = createSignal<Styles>()

  const [screenshotUrl, setScreenshotUrl] = createSignal('')
  const [drawingBarVisible, setDrawingBarVisible] = createSignal(props.drawingBarVisible)
  const [symbolSearchModalVisible, setSymbolSearchModalVisible] = createSignal(false)
  const [symbolSearchInitialQuery, setSymbolSearchInitialQuery] = createSignal('')
  const [shortcutModalVisible, setShortcutModalVisible] = createSignal(false)
  const [shareModalState, setShareModalState] = createSignal<{
    visible: boolean
    url: string
    pngDataUrl: string
    drawingCount: number
  }>({ visible: false, url: '', pngDataUrl: '', drawingCount: 0 })
  const [quickPeriodText, setQuickPeriodText] = createSignal('')
  const [magnetMode, setMagnetMode] = createSignal<'normal' | 'weak_magnet' | 'strong_magnet'>('normal')
  const [drawingsVisible, setDrawingsVisible] = createSignal(true)
  const [loadingVisible, setLoadingVisible] = createSignal(false)
  const [referralPanelVisible, setReferralPanelVisible] = createSignal(false)
  const [drawingCount, setDrawingCount] = createSignal(0)
  const [lastPrice, setLastPrice] = createSignal<number | undefined>(undefined)

  // 선택된 작도 플로팅 편집 바 상태
  const [selectedOverlay, setSelectedOverlay] = createSignal<{ id: string, name: string, lock: boolean, text?: string } | null>(null)

  // 바 리플레이 상태
  const [replayActive, setReplayActive] = createSignal(false)
  const [replayCursor, setReplayCursor] = createSignal(0)
  const [replayTotal, setReplayTotal] = createSignal(0)
  const [replayPlaying, setReplayPlaying] = createSignal(false)
  const [replayTime, setReplayTime] = createSignal<number | undefined>(undefined)

  // 가격 알림 상태
  const [alerts, setAlerts] = createSignal<PriceAlertItem[]>(loadPriceAlerts(props.storageKey))
  const [toastMsg, setToastMsg] = createSignal('')
  const [yAxisType, setYAxisType] = createSignal<YAxisScaleType>('normal')
  const [gridVisible, setGridVisible] = createSignal(true)
  const [scrolledBack, setScrolledBack] = createSignal(false)
  const [contextMenu, setContextMenu] = createSignal<ChartContextMenuState>({
    visible: false,
    mode: 'canvas',
    clientX: 0,
    clientY: 0
  })

  const showToast = (msg: string) => {
    setToastMsg(msg)
    setTimeout(() => setToastMsg(''), 4500)
  }

  const [indicatorSettingModalParams, setIndicatorSettingModalParams] = createSignal({
    visible: false, indicatorName: '', paneId: '', calcParams: [] as Array<any>
  })

  const buildExtendData = (s: SymbolInfo, p: Period) => ({
    symbol: s,
    period: p,
    chartMinutes: periodToMinutes(p),
    mintick: s.mintick ?? (s.pricePrecision !== undefined ? Math.pow(10, -s.pricePrecision) : 0.1)
  })

  const refreshIndicatorsContext = (s: SymbolInfo, p: Period) => {
    if (!widget) return
    const extendData = buildExtendData(s, p)
    for (const name of mainIndicators()) {
      widget.overrideIndicator({ name, extendData }, 'candle_pane')
    }
    for (const [name, paneId] of Object.entries(subIndicators())) {
      widget.overrideIndicator({ name, extendData }, paneId)
    }
  }

  const syncSavedSnapshot = (pushUndo = true): SavedDrawing[] => {
    if (!widget) return []
    const nextList: SavedDrawing[] = []
    for (const id of Array.from(activeOverlayIds)) {
      const ov = widget.getOverlayById(id)
      if (!ov) {
        activeOverlayIds.delete(id)
        savedOverlayMap.delete(id)
        unregisterOverlayBarsProvider(id)
        continue
      }
      const serialized = serializeOverlay(ov, savedOverlayMap.get(id), session.bars)
      if (serialized) {
        savedOverlayMap.set(id, serialized)
        nextList.push(serialized)
      }
    }
    setDrawingCount(nextList.length)
    saveDrawingsToStorage(props.storageKey, symbol(), nextList)
    if (pushUndo) undoStack.push(nextList)
    return nextList
  }

  const persistDrawings = () => {
    if (suppressOverlayPersist) return
    syncSavedSnapshot(true)
  }

  const attachOverlayLifecycle = (ov: OverlayCreate): OverlayCreate => ({
    ...ov,
    onDrawEnd: () => {
      persistDrawings()
      return true
    },
    onPressedMoveEnd: () => {
      persistDrawings()
      return true
    },
    onSelected: (event: any) => {
      const target = event?.overlay
      if (target?.id) {
        const text = typeof target.extendData === 'string'
          ? target.extendData
          : target.extendData?.text
        setSelectedOverlay({
          id: target.id,
          name: target.name,
          lock: Boolean(target.lock),
          text
        })
      }
      return true
    },
    onDeselected: (event: any) => {
      const id = event?.overlay?.id
      if (!id || selectedOverlay()?.id === id) {
        setSelectedOverlay(null)
      }
      return true
    },
    onRemoved: (event: any) => {
      const id = event?.overlay?.id
      if (id) {
        activeOverlayIds.delete(id)
        savedOverlayMap.delete(id)
        unregisterOverlayBarsProvider(id)
        if (selectedOverlay()?.id === id) setSelectedOverlay(null)
      }
      persistDrawings()
      return true
    },
    onRightClick: (event: any) => {
      const target = event?.overlay
      if (!target) return true
      if (typeof target.isDrawing === 'function' && target.isDrawing()) {
        lastDrawingCancelRightClickAt = Date.now()
        return false
      }
      lastOverlayRightClickAt = Date.now()
      const text = typeof target.extendData === 'string'
        ? target.extendData
        : target.extendData?.text
      setSelectedOverlay({
        id: target.id,
        name: target.name,
        lock: Boolean(target.lock),
        text
      })
      setContextMenu({
        visible: true,
        mode: 'overlay',
        clientX: event?.pageX ?? 0,
        clientY: event?.pageY ?? 0,
        overlayId: target.id,
        overlayName: target.name,
        overlayLocked: Boolean(target.lock)
      })
      return true
    }
  })

  const applyDrawingsSnapshot = (list: SavedDrawing[], bars: ExtendedKLineData[], resetUndo = false) => {
    if (!widget) return
    suppressOverlayPersist = true
    try {
      for (const id of Array.from(activeOverlayIds)) {
        unregisterOverlayBarsProvider(id)
      }
      widget.removeOverlay()
      activeOverlayIds.clear()
      savedOverlayMap.clear()
      setSelectedOverlay(null)

      for (const item of list) {
        const createPayload = attachOverlayLifecycle(toOverlayCreate(item, bars))
        const createdId = widget.createOverlay(createPayload)
        if (typeof createdId === 'string') {
          activeOverlayIds.add(createdId)
          savedOverlayMap.set(createdId, { ...item, id: createdId })
          if (item.name === 'fixedRangeVp') {
            registerOverlayBarsProvider(createdId, () => session.bars)
          }
        }
      }
      setDrawingCount(activeOverlayIds.size)
      saveDrawingsToStorage(props.storageKey, symbol(), list)
      if (resetUndo) undoStack.reset(list)
    } finally {
      suppressOverlayPersist = false
    }
  }

  const restoreDrawingsForCurrentSymbol = (bars: ExtendedKLineData[]) => {
    const saved = loadDrawingsFromStorage(props.storageKey, symbol())
    applyDrawingsSnapshot(saved, bars, true)
  }

  const createTrackedOverlay = (overlay: OverlayCreate): Nullable<string> => {
    if (!widget) return null
    const createdId = widget.createOverlay(attachOverlayLifecycle(overlay))
    if (typeof createdId === 'string') {
      activeOverlayIds.add(createdId)
      if (overlay.name === 'fixedRangeVp') {
        registerOverlayBarsProvider(createdId, () => session.bars)
      }
      persistDrawings()
      return createdId
    }
    return null
  }

  const exportDrawings = (): string => {
    persistDrawings()
    const list = loadDrawingsFromStorage(props.storageKey, symbol())
    return exportDrawingsJson(list, symbol())
  }

  const importDrawings = (json: string): number => {
    const parsed = parseImportedDrawingsJson(json)
    const existing = loadDrawingsFromStorage(props.storageKey, symbol())
    const mergedMap = new Map<string, SavedDrawing>()
    for (const d of existing) mergedMap.set(d.id, d)
    for (const d of parsed) mergedMap.set(d.id, d)
    const merged = Array.from(mergedMap.values())
    saveDrawingsToStorage(props.storageKey, symbol(), merged)
    applyDrawingsSnapshot(merged, session.bars, false)
    undoStack.push(merged)
    return parsed.length
  }

  const clearDrawings = () => {
    applyDrawingsSnapshot([], session.bars, false)
    undoStack.push([])
  }

  // 리플레이 제어
  const stopReplayTimer = () => {
    if (replayTimer) {
      clearInterval(replayTimer)
      replayTimer = null
    }
    setReplayPlaying(false)
  }

  const renderReplaySlice = (cursor: number) => {
    if (!widget || session.bars.length === 0) return
    const clamped = Math.max(10, Math.min(session.bars.length, cursor))
    const slice = session.chartData(clamped)
    setReplayCursor(clamped)
    setReplayTotal(session.bars.length)
    setReplayTime(slice[slice.length - 1]?.timestamp)
    widget.applyNewData(slice, false)
    if (clamped >= session.bars.length) {
      stopReplayTimer()
    }
  }

  const enterReplay = (startIndex?: number) => {
    if (session.bars.length < 30) return
    stopReplayTimer()
    setReplayActive(true)
    session.setReplay(true)
    const startIdx = typeof startIndex === 'number' && Number.isFinite(startIndex)
      ? Math.max(10, Math.min(session.bars.length - 1, Math.round(startIndex)))
      : Math.max(20, Math.floor(session.bars.length * 0.7))
    renderReplaySlice(startIdx)
  }

  const resetChartView = () => {
    if (!widget) return
    widget.setStyles({ yAxis: { type: yAxisType() as YAxisType } })
    widget.scrollToRealTime(200)
    setScrolledBack(false)
  }

  const applyYAxisScaleType = (nextType: YAxisScaleType) => {
    setYAxisType(nextType)
    widget?.setStyles({ yAxis: { type: nextType as YAxisType } })
  }

  const toggleGridLines = () => {
    const next = !gridVisible()
    setGridVisible(next)
    widget?.setStyles({ grid: { show: next } })
  }

  const addAlertQuick = (condition: 'above' | 'below', targetPrice: number, note?: string) => {
    const precision = symbol()?.pricePrecision ?? 2
    const rounded = Number(targetPrice.toFixed(Math.max(0, Math.min(8, precision))))
    const item: PriceAlertItem = {
      id: `alert_${Date.now()}`,
      ticker: symbol().ticker,
      exchange: symbol().exchange ?? 'BINANCE_PERP',
      condition,
      targetPrice: rounded,
      note,
      triggered: false,
      createdAt: Date.now()
    }
    const next = [item, ...alerts()]
    setAlerts(next)
    savePriceAlerts(props.storageKey, next)
    if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
      Notification.requestPermission().catch(() => {})
    }
    showToast(`[${symbol().shortName ?? symbol().ticker}] ${rounded} ${condition === 'above' ? '돌파' : '이탈'} 알림 추가됨`)
  }

  const duplicateOverlayById = (overlayId: string) => {
    const orig = widget?.getOverlayById(overlayId)
    if (!orig || !orig.points?.length) return
    const shiftedPoints = orig.points.map(pt => ({
      timestamp: pt.timestamp,
      value: typeof pt.value === 'number' ? pt.value * 1.002 : pt.value
    }))
    createTrackedOverlay({
      name: orig.name,
      groupId: orig.groupId ?? 'drawing_tools',
      points: shiftedPoints,
      styles: orig.styles,
      extendData: orig.extendData
    })
  }

  const deleteOverlayById = (overlayId: string) => {
    widget?.removeOverlay({ id: overlayId })
    activeOverlayIds.delete(overlayId)
    savedOverlayMap.delete(overlayId)
    if (selectedOverlay()?.id === overlayId) setSelectedOverlay(null)
    persistDrawings()
  }

  const openSymbolSearch = (initialQuery = '') => {
    setSymbolSearchInitialQuery(initialQuery)
    setSymbolSearchModalVisible(true)
  }

  const captureChartScreenshot = () => {
    if (widget) {
      const url = widget.getConvertPictureUrl(true, 'jpeg', theme() === 'dark' ? '#131722' : '#ffffff')
      setScreenshotUrl(url)
    }
  }

  const openShareModal = async () => {
    try {
      const drawings = syncSavedSnapshot(false)
      const token = await encodeSharedChartState({
        symbol: symbol(),
        period: period(),
        mainIndicators: mainIndicators(),
        subIndicators: Object.keys(subIndicators()),
        yAxisType: yAxisType(),
        drawings
      })
      const url = buildShareUrl(token)
      let pngDataUrl = ''
      try {
        pngDataUrl = widget
          ? widget.getConvertPictureUrl(true, 'png', theme() === 'dark' ? '#131722' : '#ffffff')
          : ''
      } catch {
        pngDataUrl = ''
      }
      setShareModalState({
        visible: true,
        url,
        pngDataUrl,
        drawingCount: drawings.length
      })
    } catch {
      showToast('공유 링크 생성 중 오류가 발생했습니다')
    }
  }

  const applyIncomingShareHash = async () => {
    if (typeof window === 'undefined') return
    const paneEl = (widgetRef as HTMLElement | undefined)?.closest('.oc-pane')
    if (paneEl && !paneEl.classList.contains('active')) return

    const token = extractShareTokenFromHash(window.location.hash)
    if (!token) return
    const shared = await decodeSharedChartState(token)
    if (!shared) return

    try {
      window.history.replaceState(null, '', window.location.pathname + window.location.search)
    } catch {}

    const prevExisting = loadDrawingsFromStorage(props.storageKey, shared.symbol)
    if (prevExisting.length > 0) undoStack.push(prevExisting)
    saveDrawingsToStorage(props.storageKey, shared.symbol, shared.drawings)

    if (shared.yAxisType) {
      applyYAxisScaleType(shared.yAxisType)
    }

    // 지표 동기화
    const extendData = buildExtendData(shared.symbol, shared.period)
    const curMain = [...mainIndicators()]
    for (const m of curMain) {
      if (!shared.mainIndicators.includes(m)) {
        widget?.removeIndicator('candle_pane', m)
      }
    }
    for (const m of shared.mainIndicators) {
      if (!curMain.includes(m)) {
        createIndicator(widget, m, true, { id: 'candle_pane' }, extendData)
      }
    }
    setMainIndicators([...shared.mainIndicators])

    const curSub = { ...subIndicators() }
    for (const [name, paneId] of Object.entries(curSub)) {
      if (!shared.subIndicators.includes(name)) {
        widget?.removeIndicator(paneId, name)
        delete curSub[name]
      }
    }
    for (const name of shared.subIndicators) {
      if (!curSub[name]) {
        const paneId = createIndicator(widget, name, true, undefined, extendData)
        if (paneId) curSub[name] = paneId
      }
    }
    setSubIndicators(curSub)

    const curSym = symbol()
    const curPer = period()
    const sameSym = curSym.ticker === shared.symbol.ticker && (curSym.exchange ?? 'BINANCE_PERP') === (shared.symbol.exchange ?? 'BINANCE_PERP')
    const samePer = curPer.multiplier === shared.period.multiplier && curPer.timespan === shared.period.timespan

    if (!sameSym) setSymbol(shared.symbol)
    if (!samePer) setPeriod(shared.period)
    if (sameSym && samePer && session.bars.length > 0) {
      applyDrawingsSnapshot(shared.drawings, session.bars, false)
    }

    const symLabel = shared.symbol.shortName ?? shared.symbol.ticker
    showToast(`📨 공유받은 차트(${symLabel} · ${shared.period.text}, 작도 ${shared.drawings.length}개)를 불러왔습니다`)
  }

  const toggleDrawingBar = async () => {
    try {
      await startTransition(() => setDrawingBarVisible(!drawingBarVisible()))
      widget?.resize()
    } catch {}
  }

  const cycleMagnetMode = () => {
    const order: Array<'normal' | 'weak_magnet' | 'strong_magnet'> = ['normal', 'weak_magnet', 'strong_magnet']
    const labels: Record<'normal' | 'weak_magnet' | 'strong_magnet', string> = {
      normal: '끄기',
      weak_magnet: '약한 자석',
      strong_magnet: '강한 자석'
    }
    const next = order[(order.indexOf(magnetMode()) + 1) % order.length]
    setMagnetMode(next)
    widget?.overrideOverlay({ mode: next as OverlayMode })
    showToast(`자석 모드: ${labels[next]}`)
  }

  const handleWidgetContextMenu = (e: MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    const now = Date.now()
    if (now - lastDrawingCancelRightClickAt < 180) {
      setContextMenu(prev => ({ ...prev, visible: false }))
      return
    }
    if (now - lastOverlayRightClickAt < 180) {
      setContextMenu(prev => (prev.mode === 'overlay'
        ? { ...prev, visible: true, clientX: e.clientX, clientY: e.clientY }
        : prev))
      return
    }
    const widgetEl = widgetRef as HTMLDivElement | undefined
    if (!widget || !widgetEl) return

    const rect = widgetEl.getBoundingClientRect()
    const x = e.clientX - rect.left
    const y = e.clientY - rect.top
    const yAxisDom = widget.getDom('candle_pane', DomPosition.YAxis)
    const yAxisRect = yAxisDom?.getBoundingClientRect()
    const isYAxis = Boolean(
      (yAxisDom && e.target instanceof Node && yAxisDom.contains(e.target)) ||
      (yAxisRect && e.clientX >= yAxisRect.left && e.clientX <= yAxisRect.right && e.clientY >= yAxisRect.top && e.clientY <= yAxisRect.bottom)
    )

    const converted = widget.convertFromPixel([{ x, y }], { paneId: 'candle_pane', absolute: true })
    const point = Array.isArray(converted) ? converted[0] : converted
    const fallbackTs = session.bars[session.bars.length - 1]?.timestamp

    setContextMenu({
      visible: true,
      mode: isYAxis ? 'yaxis' : 'canvas',
      clientX: e.clientX,
      clientY: e.clientY,
      price: typeof point?.value === 'number' && Number.isFinite(point.value) ? point.value : undefined,
      timestamp: typeof point?.timestamp === 'number' ? point.timestamp : fallbackTs,
      dataIndex: typeof point?.dataIndex === 'number' ? point.dataIndex : undefined
    })
  }

  const exitReplay = () => {
    stopReplayTimer()
    setReplayActive(false)
    session.setReplay(false)
    if (widget && session.bars.length > 0) {
      widget.applyNewData(session.chartData(), true)
      // 리플레이 중에 버린 실시간 틱 구간을 다시 받는다
      resync(session.generation, symbol(), period())
    }
  }

  const toggleReplayPlay = () => {
    if (replayPlaying()) {
      stopReplayTimer()
      return
    }
    setReplayPlaying(true)
    replayTimer = setInterval(() => {
      const next = replayCursor() + 1
      if (next > session.bars.length) {
        stopReplayTimer()
      } else {
        renderReplaySlice(next)
      }
    }, 450)
  }

  const handleAlertCheck = (price: number) => {
    if (!Number.isFinite(price)) return
    setLastPrice(price)
    const s = symbol()
    const { triggered, nextAlerts } = evaluatePriceAlerts(alerts(), s.ticker, s.exchange ?? 'BINANCE_PERP', price)
    if (triggered.length > 0) {
      setAlerts(nextAlerts)
      savePriceAlerts(props.storageKey, nextAlerts)
      const first = triggered[0]
      sendBrowserAndWebhookAlert(first, price, props.referral?.telegramWebhookUrl)
      showToast(`[${first.ticker}] 목표가 ${first.targetPrice} ${first.condition === 'above' ? '돌파' : '이탈'} (현재 ${price})`)
    }
  }

  // applyNewData는 화면 위치를 초기화하므로 과거를 보던 중이면 같은 봉으로 되돌린다
  const applyBarsKeepingView = () => {
    if (!widget) return
    const shown = widget.getDataList()
    const range = widget.getVisibleRange()
    const anchor = range.to < shown.length ? shown[range.to - 1]?.timestamp : undefined
    widget.applyNewData(session.chartData(), true)
    if (anchor !== undefined) widget.scrollToTimestamp(anchor)
  }

  const resync = async (gen: number, s: SymbolInfo, p: Period, tick?: ExtendedKLineData) => {
    if (!session.isReady(gen) || replayActive()) return
    if (tick) pendingTick = tick
    if (resyncGen === gen || Date.now() < resyncRetryAt) return
    resyncGen = gen
    try {
      const last = session.bars[session.bars.length - 1]
      const to = Date.now()
      const from = last?.timestamp ?? adjustFromTo(p, to, 500)[0]
      const fetched = await props.datafeed.getHistoryKLineData(s, p, from, to)
      if (!session.isCurrent(gen)) return
      if (fetched.length === 0) {
        resyncRetryAt = Date.now() + 5000
        return
      }
      const result = session.applyBackfill(gen, fetched, periodToMs(p), pendingTick)
      pendingTick = undefined
      if (result.mode === 'reload') applyBarsKeepingView()
      else result.updates.forEach(bar => { widget?.updateData(bar) })
    } catch {
      resyncRetryAt = Date.now() + 5000
    } finally {
      if (resyncGen === gen) resyncGen = -1
    }
  }

  const handleTick = (gen: number, s: SymbolInfo, p: Period, data: ExtendedKLineData) => {
    const result = session.applyTick(gen, data, periodToMs(p))
    if (result === 'discard' || result === 'blocked' || result === 'ignore-stale') return
    handleAlertCheck(data.close)
    if (result === 'require-backfill') resync(gen, s, p, data)
    else widget?.updateData({ ...data })
  }

  props.ref({
    setTheme,
    getTheme: () => theme(),
    setStyles,
    getStyles: () => widget!.getStyles(),
    setLocale,
    getLocale: () => locale(),
    setTimezone: (tz: string) => { setTimezone({ key: tz, text: translateTimezone(tz, locale()) }) },
    getTimezone: () => timezone().key,
    setSymbol,
    getSymbol: () => symbol(),
    setPeriod,
    getPeriod: () => period(),
    exportDrawings,
    importDrawings,
    clearDrawings
  })

  const documentResize = () => {
    widget?.resize()
  }

  const handleKeyDown = (e: KeyboardEvent) => {
    const targetEl = e.target as HTMLElement | null
    const tag = targetEl?.tagName?.toLowerCase()
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || targetEl?.isContentEditable) return

    // 멀티차트 환경에서는 활성 차트 패널만 키보드 단축키 처리
    const paneEl = (widgetRef as HTMLElement | undefined)?.closest('.oc-pane')
    if (paneEl && !paneEl.classList.contains('active')) return

    const normKey = getNormalizedKey(e.code, e.key)

    // 빠른 시간봉 HUD 입력 모드 처리
    if (quickPeriodText().length > 0) {
      if (e.key === 'Escape') {
        e.preventDefault()
        setQuickPeriodText('')
        return
      }
      if (e.key === 'Backspace') {
        e.preventDefault()
        setQuickPeriodText(t => t.slice(0, -1))
        return
      }
      if (e.key === 'Enter') {
        e.preventDefault()
        const parsed = parseQuickPeriodInput(quickPeriodText(), props.periods)
        if (parsed) {
          setPeriod(parsed.period)
          showToast(`시간봉 전환: ${parsed.label}`)
        } else {
          showToast('지원하지 않는 시간봉입니다 (예: 15, 240, 4h, 1d, 1w, 1M)')
        }
        setQuickPeriodText('')
        return
      }
      if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.isComposing && /^[a-zA-Z0-9]$/.test(e.key)) {
        e.preventDefault()
        setQuickPeriodText(t => (t + e.key).slice(0, 8))
        return
      }
      return
    }

    // 단축키 안내 모달 열기/닫기 (? / F1)
    if (
      (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === '?' || (e.shiftKey && normKey === '/'))) ||
      e.key === 'F1'
    ) {
      e.preventDefault()
      setShortcutModalVisible(v => !v)
      return
    }

    // 다른 모달이 열려 있으면 Esc 닫기만 허용
    const otherModalOpen =
      symbolSearchModalVisible() ||
      indicatorModalVisible() ||
      timezoneModalVisible() ||
      settingModalVisible() ||
      indicatorSettingModalParams().visible ||
      screenshotUrl().length > 0 ||
      shortcutModalVisible() ||
      shareModalState().visible

    if (otherModalOpen) {
      if (e.key === 'Escape') {
        e.preventDefault()
        setSymbolSearchModalVisible(false)
        setIndicatorModalVisible(false)
        setTimezoneModalVisible(false)
        setSettingModalVisible(false)
        setIndicatorSettingModalParams({ visible: false, indicatorName: '', paneId: '', calcParams: [] })
        setScreenshotUrl('')
        setShortcutModalVisible(false)
        setShareModalState(prev => ({ ...prev, visible: false }))
      }
      return
    }

    // Ctrl / Cmd 조합
    if (e.metaKey || e.ctrlKey) {
      if (!e.altKey && normKey === 'k') {
        e.preventDefault()
        openSymbolSearch('')
        return
      }
      if (!e.altKey && normKey === 'z') {
        e.preventDefault()
        const snapshot = e.shiftKey ? undoStack.redo() : undoStack.undo()
        if (snapshot) applyDrawingsSnapshot(snapshot, session.bars, false)
        return
      }
      if (!e.altKey && normKey === 'y') {
        e.preventDefault()
        const snapshot = undoStack.redo()
        if (snapshot) applyDrawingsSnapshot(snapshot, session.bars, false)
        return
      }
      if (!e.altKey && normKey === 'd') {
        const sel = selectedOverlay()
        if (sel) {
          e.preventDefault()
          duplicateOverlayById(sel.id)
        }
        return
      }
      if (e.shiftKey && normKey === 's') {
        e.preventDefault()
        captureChartScreenshot()
        return
      }
      return
    }

    if (e.key === 'Escape') {
      const dismissing = contextMenu().visible || selectedOverlay() !== null
      setContextMenu(prev => ({ ...prev, visible: false }))
      setSelectedOverlay(null)
      if (!dismissing && !replayActive() && props.onReviewKey?.('exit')) e.preventDefault()
      return
    }

    if (e.key === 'Delete' || e.key === 'Backspace') {
      const sel = selectedOverlay()
      if (sel && widget) {
        e.preventDefault()
        deleteOverlayById(sel.id)
      }
      return
    }

    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      if (!e.altKey) {
        e.preventDefault()
        const step = e.shiftKey ? 240 : 80
        widget?.scrollByDistance(e.key === 'ArrowLeft' ? step : -step, 100)
      }
      return
    }

    if (e.key === 'Home' && !e.altKey) {
      e.preventDefault()
      resetChartView()
      return
    }

    // 바 리플레이 제어 (Space, [, ])
    if (replayActive() && !e.altKey) {
      if (e.code === 'Space' || e.key === ' ') {
        e.preventDefault()
        toggleReplayPlay()
        return
      }
    }

    if (!e.altKey && (!e.shiftKey || replayActive())) {
      // 다른 분할 패널의 모달도 확인한다
      const action = resolveBracketAction(normKey, {
        typing: e.isComposing,
        modalOpen: document.querySelector('.klinecharts-pro-modal') !== null,
        replayActive: replayActive()
      })
      if (action === 'bar-prev' || action === 'bar-next') {
        e.preventDefault()
        renderReplaySlice(replayCursor() + (action === 'bar-prev' ? -1 : 1))
        return
      }
      if (action && props.onReviewKey?.(action)) {
        e.preventDefault()
        return
      }
    }

    // Alt 조합 (물리 키 기준이라 macOS Option 특수문자 및 한글 IME 무관)
    if (e.altKey) {
      if ((e.shiftKey && normKey === 'r') || normKey === 'e') {
        e.preventDefault()
        if (replayActive()) exitReplay()
        else enterReplay()
        return
      }
      if (normKey === 'r') {
        e.preventDefault()
        resetChartView()
        return
      }
      if (e.shiftKey && normKey === 'l') {
        e.preventDefault()
        const next = yAxisType() === 'log' ? 'normal' : 'log'
        applyYAxisScaleType(next)
        showToast(next === 'log' ? '로그(Log) 스케일 켜짐' : '일반 스케일 복귀')
        return
      }
      if (e.shiftKey && normKey === 'p') {
        e.preventDefault()
        const next = yAxisType() === 'percentage' ? 'normal' : 'percentage'
        applyYAxisScaleType(next)
        showToast(next === 'percentage' ? '백분율(%) 스케일 켜짐' : '일반 스케일 복귀')
        return
      }
      if (e.shiftKey && normKey === 'g') {
        e.preventDefault()
        toggleGridLines()
        return
      }
      if (e.shiftKey && normKey === 'h') {
        e.preventDefault()
        const nextVis = !drawingsVisible()
        setDrawingsVisible(nextVis)
        widget?.overrideOverlay({ visible: nextVis })
        persistDrawings()
        showToast(nextVis ? '모든 작도 도형 표시됨' : '모든 작도 도형 일시 숨김')
        return
      }
      if (normKey === 'g') {
        e.preventDefault()
        cycleMagnetMode()
        return
      }
      if (normKey === 'b') {
        e.preventDefault()
        toggleDrawingBar()
        return
      }
      if (normKey === 'k') {
        const sel = selectedOverlay()
        if (sel) {
          e.preventDefault()
          const nextLock = !sel.lock
          widget?.overrideOverlay({ id: sel.id, lock: nextLock })
          setSelectedOverlay({ ...sel, lock: nextLock })
          persistDrawings()
          showToast(nextLock ? '도형 잠금' : '도형 잠금 해제')
        }
        return
      }
      if (normKey === 'a') {
        e.preventDefault()
        const lp = lastPrice()
        if (typeof lp === 'number' && Number.isFinite(lp)) {
          addAlertQuick('above', lp, '단축키 빠른 알림')
        }
        return
      }
      if (normKey === 'i') {
        e.preventDefault()
        captureChartScreenshot()
        return
      }
      if (normKey === 'u') {
        e.preventDefault()
        openShareModal()
        return
      }

      const shortcutMap: Record<string, string> = {
        h: 'horizontalStraightLine',
        j: 'horizontalRayLine',
        v: 'verticalStraightLine',
        t: 'straightLine',
        p: 'parallelStraightLine',
        f: 'fibonacciLine',
        d: 'measureRuler',
        l: 'longPosition',
        s: 'shortPosition',
        m: 'textNote'
      }
      const name = shortcutMap[normKey]
      if (name) {
        e.preventDefault()
        createTrackedOverlay({ groupId: 'drawing_tools', name, visible: true, lock: false, mode: magnetMode() as OverlayMode })
      }
      return
    }

    // 수정자 없는 단일 키: 지표(/), 줌(=/-), 빠른 시간봉(1–9), 즉시 종목 검색(A–Z)
    if (normKey === '/' && !e.shiftKey) {
      e.preventDefault()
      setIndicatorModalVisible(true)
      return
    }
    if (normKey === '=' || normKey === '-') {
      e.preventDefault()
      widget?.zoomAtCoordinate(normKey === '=' ? 1.2 : 0.84, undefined, 80)
      return
    }
    if (!e.isComposing && !e.shiftKey && normKey >= '1' && normKey <= '9') {
      e.preventDefault()
      setQuickPeriodText(normKey)
      return
    }
    if (!e.isComposing && /^[a-zA-Z]$/.test(e.key)) {
      e.preventDefault()
      openSymbolSearch(e.key.toUpperCase())
    }
  }

  const adjustFromTo = (p: Period, toTimestamp: number, count: number) => {
    let to = toTimestamp
    let from = to
    switch (p.timespan) {
      case 'minute': {
        to = to - (to % (60 * 1000))
        from = to - count * p.multiplier * 60 * 1000
        break
      }
      case 'hour': {
        to = to - (to % (60 * 60 * 1000))
        from = to - count * p.multiplier * 60 * 60 * 1000
        break
      }
      case 'day': {
        to = to - (to % (60 * 60 * 1000))
        from = to - count * p.multiplier * 24 * 60 * 60 * 1000
        break
      }
      case 'week': {
        const date = new Date(to)
        const week = date.getDay()
        const dif = week === 0 ? 6 : week - 1
        to = to - dif * 24 * 60 * 60 * 1000
        const newDate = new Date(to)
        to = new Date(newDate.getFullYear(), newDate.getMonth(), newDate.getDate()).getTime()
        from = to - count * p.multiplier * 7 * 24 * 60 * 60 * 1000
        break
      }
      case 'month': {
        const date = new Date(to)
        const year = date.getFullYear()
        const month = date.getMonth()
        to = new Date(year, month, 1).getTime()
        from = new Date(year, month - count * p.multiplier, 1).getTime()
        break
      }
      case 'year': {
        const date = new Date(to)
        const year = date.getFullYear()
        to = new Date(year, 0, 1).getTime()
        from = new Date(year - count * p.multiplier, 0, 1).getTime()
        break
      }
    }
    return [from, to]
  }

  onMount(() => {
    registerCustomIndicators()
    window.addEventListener('resize', documentResize)
    window.addEventListener('keydown', handleKeyDown)
    window.addEventListener('hashchange', applyIncomingShareHash)
    applyIncomingShareHash()

    widget = init(widgetRef!, {
      customApi: {
        formatDate: (dateTimeFormat: Intl.DateTimeFormat, timestamp, _format: string, type: FormatDateType) => {
          const p = period()
          switch (p.timespan) {
            case 'minute': {
              if (type === FormatDateType.XAxis) {
                return utils.formatDate(dateTimeFormat, timestamp, 'HH:mm')
              }
              return utils.formatDate(dateTimeFormat, timestamp, 'YYYY-MM-DD HH:mm')
            }
            case 'hour': {
              if (type === FormatDateType.XAxis) {
                return utils.formatDate(dateTimeFormat, timestamp, 'MM-DD HH:mm')
              }
              return utils.formatDate(dateTimeFormat, timestamp, 'YYYY-MM-DD HH:mm')
            }
            case 'day':
            case 'week': return utils.formatDate(dateTimeFormat, timestamp, 'YYYY-MM-DD')
            case 'month': {
              if (type === FormatDateType.XAxis) {
                return utils.formatDate(dateTimeFormat, timestamp, 'YYYY-MM')
              }
              return utils.formatDate(dateTimeFormat, timestamp, 'YYYY-MM-DD')
            }
            case 'year': {
              if (type === FormatDateType.XAxis) {
                return utils.formatDate(dateTimeFormat, timestamp, 'YYYY')
              }
              return utils.formatDate(dateTimeFormat, timestamp, 'YYYY-MM-DD')
            }
          }
          return utils.formatDate(dateTimeFormat, timestamp, 'YYYY-MM-DD HH:mm')
        }
      }
    })

    // icomoon 웹폰트 로딩 후 캔버스 툴팁 아이콘 리드로우
    if (typeof document !== 'undefined' && document.fonts?.load) {
      document.fonts.load('14px icomoon').then(() => {
        widget?.resize()
      }).catch(() => {})
    }

    if (widget) {
      const watermarkContainer = widget.getDom('candle_pane', DomPosition.Main)
      if (watermarkContainer) {
        const watermark = document.createElement('div')
        watermark.className = 'klinecharts-pro-watermark'
        if (utils.isString(props.watermark)) {
          const str = (props.watermark as string).replace(/(^\s*)|(\s*$)/g, '')
          watermark.innerHTML = str
        } else {
          watermark.appendChild(props.watermark as Node)
        }
        watermarkContainer.appendChild(watermark)
      }

      const priceUnitContainer = widget.getDom('candle_pane', DomPosition.YAxis)
      priceUnitDom = document.createElement('span')
      priceUnitDom.className = 'klinecharts-pro-price-unit'
      priceUnitContainer?.appendChild(priceUnitDom)

      xAxisDomRef = widget.getDom('x_axis_pane', DomPosition.Main)
      xAxisDomRef?.addEventListener('dblclick', resetChartView)
    }

    widget?.subscribeAction(ActionType.OnVisibleRangeChange, (data: any) => {
      if (!data || session.bars.length === 0) return
      setScrolledBack(typeof data.to === 'number' && data.to < session.bars.length - 3)
    })

    const initialExtend = buildExtendData(symbol(), period())
    mainIndicators().forEach(indicator => {
      createIndicator(widget, indicator, true, { id: 'candle_pane' }, initialExtend)
    })
    const subIndicatorMap: Record<string, string> = {}
    props.subIndicators!.forEach(indicator => {
      const paneId = createIndicator(widget, indicator, true, undefined, initialExtend)
      if (paneId) {
        subIndicatorMap[indicator] = paneId
      }
    })
    setSubIndicators(subIndicatorMap)

    widget?.loadMore(timestamp => {
      const gen = session.generation
      // 새 종목 로딩 중이면 화면은 이전 종목이므로 건너뛴다 (다음 applyNewData가 상태를 초기화)
      if (!timestamp || replayActive() || !session.isReady(gen) || loadingMoreGen === gen) return
      loadingMoreGen = gen
      loading = true
      const get = async () => {
        try {
          const p = period()
          const to = timestamp - 1
          const [from] = adjustFromTo(p, to, 500)
          const kLineDataList = await props.datafeed.getHistoryKLineData(symbol(), p, from, to)
          if (!session.isCurrent(gen)) return
          const older = session.prependBars(gen, kLineDataList)
          if (replayActive()) {
            setReplayCursor(c => c + older.length)
            setReplayTotal(session.bars.length)
          } else {
            widget?.applyMoreData(older, older.length > 0)
          }
        } finally {
          if (loadingMoreGen === gen) loadingMoreGen = -1
          if (session.isCurrent(gen)) loading = false
        }
      }
      get()
    })

    widget?.subscribeAction(ActionType.OnTooltipIconClick, (data) => {
      if (data.indicatorName) {
        switch (data.iconId) {
          case 'visible': {
            widget?.overrideIndicator({ name: data.indicatorName, visible: true }, data.paneId)
            break
          }
          case 'invisible': {
            widget?.overrideIndicator({ name: data.indicatorName, visible: false }, data.paneId)
            break
          }
          case 'setting': {
            const indicator = widget?.getIndicatorByPaneId(data.paneId, data.indicatorName) as Indicator
            setIndicatorSettingModalParams({
              visible: true, indicatorName: data.indicatorName, paneId: data.paneId, calcParams: indicator.calcParams
            })
            break
          }
          case 'close': {
            if (data.paneId === 'candle_pane') {
              const newMainIndicators = [...mainIndicators()]
              widget?.removeIndicator('candle_pane', data.indicatorName)
              newMainIndicators.splice(newMainIndicators.indexOf(data.indicatorName), 1)
              setMainIndicators(newMainIndicators)
            } else {
              const newIndicators = { ...subIndicators() }
              widget?.removeIndicator(data.paneId, data.indicatorName)
              delete newIndicators[data.indicatorName]
              setSubIndicators(newIndicators)
            }
          }
        }
      }
    })
  })

  onCleanup(() => {
    session.begin()
    stopReplayTimer()
    xAxisDomRef?.removeEventListener('dblclick', resetChartView)
    props.datafeed.unsubscribe(symbol(), period())
    window.removeEventListener('resize', documentResize)
    window.removeEventListener('keydown', handleKeyDown)
    window.removeEventListener('hashchange', applyIncomingShareHash)
    dispose(widgetRef!)
  })

  createEffect(() => {
    const s = symbol()
    if (priceUnitDom) {
      if (s?.priceCurrency) {
        priceUnitDom.innerHTML = s.priceCurrency.toLocaleUpperCase()
        priceUnitDom.style.display = 'flex'
      } else {
        priceUnitDom.style.display = 'none'
      }
    }
    widget?.setPriceVolumePrecision(s?.pricePrecision ?? 2, s?.volumePrecision ?? 0)
  })

  createEffect((prev?: PrevSymbolPeriod) => {
    if (prev) {
      props.datafeed.unsubscribe(prev.symbol, prev.period)
    }
    stopReplayTimer()
    setReplayActive(false)
    const s = symbol()
    const p = period()
    const gen = session.begin()
    pendingTick = undefined
    resyncRetryAt = 0
    loading = true
    setLoadingVisible(true)
    const get = async () => {
      try {
        const [from, to] = adjustFromTo(p, new Date().getTime(), 500)
        const kLineDataList = await props.datafeed.getHistoryKLineData(s, p, from, to)
        if (!session.setBars(gen, kLineDataList)) return
        if (kLineDataList.length > 0) {
          setLastPrice(kLineDataList[kLineDataList.length - 1].close)
        }
        refreshIndicatorsContext(s, p)
        widget?.applyNewData(session.chartData(), kLineDataList.length > 0)
        restoreDrawingsForCurrentSymbol(session.bars)
        props.datafeed.subscribe(s, p, data => { handleTick(gen, s, p, data) }, {
          onResync: () => { resync(gen, s, p) }
        })
      } finally {
        if (session.isCurrent(gen)) {
          loading = false
          setLoadingVisible(false)
        }
      }
    }
    get()
    return { symbol: s, period: p }
  })

  createEffect(() => {
    const payload = {
      symbol: symbol(),
      period: period(),
      mainIndicators: mainIndicators(),
      subIndicators: subIndicators(),
      theme: theme()
    }
    untrack(() => {
      props.onWorkspaceChange?.(payload)
    })
  })

  createEffect(() => {
    const t = theme()
    widget?.setStyles(t)
    const color = t === 'dark' ? '#929AA5' : '#76808F'
    widget?.setStyles({
      indicator: {
        tooltip: {
          icons: [
            {
              id: 'visible',
              position: TooltipIconPosition.Middle,
              marginLeft: 8,
              marginTop: 7,
              marginRight: 0,
              marginBottom: 0,
              paddingLeft: 0,
              paddingTop: 0,
              paddingRight: 0,
              paddingBottom: 0,
              icon: '\ue903',
              fontFamily: 'icomoon',
              size: 14,
              color: color,
              activeColor: color,
              backgroundColor: 'transparent',
              activeBackgroundColor: 'rgba(22, 119, 255, 0.15)'
            },
            {
              id: 'invisible',
              position: TooltipIconPosition.Middle,
              marginLeft: 8,
              marginTop: 7,
              marginRight: 0,
              marginBottom: 0,
              paddingLeft: 0,
              paddingTop: 0,
              paddingRight: 0,
              paddingBottom: 0,
              icon: '\ue901',
              fontFamily: 'icomoon',
              size: 14,
              color: color,
              activeColor: color,
              backgroundColor: 'transparent',
              activeBackgroundColor: 'rgba(22, 119, 255, 0.15)'
            },
            {
              id: 'setting',
              position: TooltipIconPosition.Middle,
              marginLeft: 6,
              marginTop: 7,
              marginBottom: 0,
              marginRight: 0,
              paddingLeft: 0,
              paddingTop: 0,
              paddingRight: 0,
              paddingBottom: 0,
              icon: '\ue902',
              fontFamily: 'icomoon',
              size: 14,
              color: color,
              activeColor: color,
              backgroundColor: 'transparent',
              activeBackgroundColor: 'rgba(22, 119, 255, 0.15)'
            },
            {
              id: 'close',
              position: TooltipIconPosition.Middle,
              marginLeft: 6,
              marginTop: 7,
              marginRight: 0,
              marginBottom: 0,
              paddingLeft: 0,
              paddingTop: 0,
              paddingRight: 0,
              paddingBottom: 0,
              icon: '\ue900',
              fontFamily: 'icomoon',
              size: 14,
              color: color,
              activeColor: color,
              backgroundColor: 'transparent',
              activeBackgroundColor: 'rgba(22, 119, 255, 0.15)'
            }
          ]
        }
      }
    })
  })

  createEffect(() => {
    widget?.setLocale(locale())
  })

  createEffect(() => {
    widget?.setTimezone(timezone().key)
  })

  createEffect(() => {
    if (styles()) {
      widget?.setStyles(styles())
      setWidgetDefaultStyles(lodashClone(widget!.getStyles()))
    }
  })

  const referralEnabled = () => props.referral?.enabled !== false

  return (
    <>
      <i class="icon-close klinecharts-pro-load-icon"/>
      <Show when={toastMsg()}>
        <div class="klinecharts-pro-alert-toast">{toastMsg()}</div>
      </Show>
      <Show when={symbolSearchModalVisible()}>
        <SymbolSearchModal
          locale={locale()}
          datafeed={props.datafeed}
          initialQuery={symbolSearchInitialQuery()}
          favorites={props.favorites}
          onSymbolSelected={s => { setSymbol(s) }}
          onClose={() => { setSymbolSearchModalVisible(false) }}/>
      </Show>
      <Show when={shortcutModalVisible()}>
        <ShortcutHelpModal onClose={() => setShortcutModalVisible(false)} />
      </Show>
      <Show when={shareModalState().visible}>
        <ShareChartModal
          symbolLabel={symbol().shortName ?? symbol().ticker}
          periodText={period().text}
          drawingCount={shareModalState().drawingCount}
          shareUrl={shareModalState().url}
          pngDataUrl={shareModalState().pngDataUrl}
          onCopied={msg => showToast(msg)}
          onClose={() => setShareModalState(prev => ({ ...prev, visible: false }))}
        />
      </Show>
      <Show when={quickPeriodText().length > 0}>
        <QuickPeriodHud
          value={quickPeriodText()}
          availablePeriods={props.periods}
          onConfirm={p => {
            setPeriod(p)
            setQuickPeriodText('')
          }}
          onCancel={() => setQuickPeriodText('')}
        />
      </Show>
      <Show when={indicatorModalVisible()}>
        <IndicatorModal
          locale={locale()}
          mainIndicators={mainIndicators()}
          subIndicators={subIndicators()}
          onClose={() => { setIndicatorModalVisible(false) }}
          onMainIndicatorChange={data => {
            const newMainIndicators = [...mainIndicators()]
            const extendData = buildExtendData(symbol(), period())
            if (data.added) {
              createIndicator(widget, data.name, true, { id: 'candle_pane' }, extendData)
              newMainIndicators.push(data.name)
            } else {
              widget?.removeIndicator('candle_pane', data.name)
              const idx = newMainIndicators.indexOf(data.name)
              if (idx >= 0) newMainIndicators.splice(idx, 1)
            }
            setMainIndicators(newMainIndicators)
          }}
          onSubIndicatorChange={data => {
            const newSubIndicators = { ...subIndicators() }
            const extendData = buildExtendData(symbol(), period())
            if (data.added) {
              const paneId = createIndicator(widget, data.name, true, undefined, extendData)
              if (paneId) {
                newSubIndicators[data.name] = paneId
              }
            } else {
              if (data.paneId) {
                widget?.removeIndicator(data.paneId, data.name)
                delete newSubIndicators[data.name]
              }
            }
            setSubIndicators(newSubIndicators)
          }}/>
      </Show>
      <Show when={timezoneModalVisible()}>
        <TimezoneModal
          locale={locale()}
          timezone={timezone()}
          onClose={() => { setTimezoneModalVisible(false) }}
          onConfirm={setTimezone}
        />
      </Show>
      <Show when={settingModalVisible()}>
        <SettingModal
          locale={locale()}
          currentStyles={utils.clone(widget!.getStyles())}
          onClose={() => { setSettingModalVisible(false) }}
          onChange={style => {
            widget?.setStyles(style)
          }}
          onRestoreDefault={(options: SelectDataSourceItem[]) => {
            const style = {}
            options.forEach(option => {
              const key = option.key
              lodashSet(style, key, utils.formatValue(widgetDefaultStyles(), key))
            })
            widget?.setStyles(style)
          }}
        />
      </Show>
      <Show when={screenshotUrl().length > 0}>
        <ScreenshotModal
          locale={locale()}
          url={screenshotUrl()}
          onClose={() => { setScreenshotUrl('') }}
        />
      </Show>
      <Show when={indicatorSettingModalParams().visible}>
        <IndicatorSettingModal
          locale={locale()}
          params={indicatorSettingModalParams()}
          onClose={() => { setIndicatorSettingModalParams({ visible: false, indicatorName: '', paneId: '', calcParams: [] }) }}
          onConfirm={(params)=> {
            const modalParams = indicatorSettingModalParams()
            widget?.overrideIndicator({ name: modalParams.indicatorName, calcParams: params }, modalParams.paneId)
          }}
        />
      </Show>
      <PeriodBar
        locale={locale()}
        symbol={symbol()}
        spread={drawingBarVisible()}
        period={period()}
        periods={props.periods}
        replayActive={replayActive()}
        onReplayClick={() => {
          if (replayActive()) exitReplay()
          else enterReplay()
        }}
        referralEnabled={referralEnabled()}
        referralActive={referralPanelVisible()}
        onReferralClick={async () => {
          try {
            await startTransition(() => setReferralPanelVisible(!referralPanelVisible()))
            widget?.resize()
          } catch {}
        }}
        onExtraSlotMount={el => { props.toolbarExtraSlot?.(el) }}
        onMenuClick={toggleDrawingBar}
        onSymbolClick={() => openSymbolSearch('')}
        onPeriodChange={setPeriod}
        onIndicatorClick={() => { setIndicatorModalVisible((visible => !visible)) }}
        onTimezoneClick={() => { setTimezoneModalVisible((visible => !visible)) }}
        onSettingClick={() => { setSettingModalVisible((visible => !visible)) }}
        onScreenshotClick={captureChartScreenshot}
        onShareClick={openShareModal}
        onShortcutClick={() => setShortcutModalVisible(true)}
      />
      <Show when={replayActive()}>
        <ReplayBar
          cursor={replayCursor()}
          total={replayTotal()}
          playing={replayPlaying()}
          currentBarTime={replayTime()}
          onBack50={() => renderReplaySlice(replayCursor() - 50)}
          onStepBack={() => renderReplaySlice(replayCursor() - 1)}
          onTogglePlay={toggleReplayPlay}
          onStepForward={() => renderReplaySlice(replayCursor() + 1)}
          onExit={exitReplay}
        />
      </Show>
      <div
        class="klinecharts-pro-content">
        <Show when={loadingVisible()}>
          <Loading/>
        </Show>
        <Show when={selectedOverlay()}>
          {sel => (
            <DrawingFloatingBar
              overlayId={sel().id}
              overlayName={sel().name}
              isLocked={sel().lock}
              initialText={sel().text}
              onColorChange={color => {
                widget?.overrideOverlay({
                  id: sel().id,
                  styles: {
                    line: { color },
                    polygon: { borderColor: color },
                    text: { color }
                  }
                })
                persistDrawings()
              }}
              onWidthChange={size => {
                widget?.overrideOverlay({
                  id: sel().id,
                  styles: { line: { size } }
                })
                persistDrawings()
              }}
              onStyleChange={style => {
                widget?.overrideOverlay({
                  id: sel().id,
                  styles: { line: { style: style as LineType } }
                })
                persistDrawings()
              }}
              onTextChange={text => {
                widget?.overrideOverlay({
                  id: sel().id,
                  extendData: { text }
                })
                setSelectedOverlay({ ...sel(), text })
                persistDrawings()
              }}
              onToggleLock={() => {
                const nextLock = !sel().lock
                widget?.overrideOverlay({ id: sel().id, lock: nextLock })
                setSelectedOverlay({ ...sel(), lock: nextLock })
                persistDrawings()
              }}
              onDuplicate={() => duplicateOverlayById(sel().id)}
              onDelete={() => deleteOverlayById(sel().id)}
              onClose={() => setSelectedOverlay(null)}
            />
          )}
        </Show>
        <Show when={drawingBarVisible()}>
          <DrawingBar
            locale={locale()}
            onDrawingItemClick={overlay => { createTrackedOverlay(overlay) }}
            onModeChange={mode => {
              widget?.overrideOverlay({ mode: mode as OverlayMode })
              persistDrawings()
            }}
            onLockChange={lock => {
              widget?.overrideOverlay({ lock })
              persistDrawings()
            }}
            onVisibleChange={visible => {
              widget?.overrideOverlay({ visible })
              persistDrawings()
            }}
            onRemoveClick={() => {
              clearDrawings()
            }}/>
        </Show>
        <div
          ref={widgetRef}
          class='klinecharts-pro-widget'
          data-drawing-bar-visible={drawingBarVisible()}
          onContextMenu={handleWidgetContextMenu}/>
        <Show when={scrolledBack() && !replayActive()}>
          <button
            type="button"
            class="klinecharts-pro-goto-realtime"
            title="최신 봉으로 이동 및 자동 맞춤 (Alt+R)"
            onClick={resetChartView}
          >
            ≫ 최신 봉
          </button>
        </Show>
        <ChartContextMenu
          state={contextMenu()}
          lastPrice={lastPrice()}
          pricePrecision={symbol()?.pricePrecision ?? 2}
          yAxisType={yAxisType()}
          gridVisible={gridVisible()}
          drawingCount={drawingCount()}
          canStartReplay={session.bars.length >= 30 && !replayActive()}
          onClose={() => setContextMenu(prev => ({ ...prev, visible: false }))}
          onResetView={resetChartView}
          onAddPriceAlert={(price, condition) => addAlertQuick(condition, price, '우클릭 빠른 알림')}
          onDrawHorizontalLine={(price, timestamp) => {
            createTrackedOverlay({
              name: 'horizontalStraightLine',
              groupId: 'drawing_tools',
              visible: true,
              lock: false,
              mode: 'normal' as OverlayMode,
              points: [{ timestamp: timestamp ?? session.bars[session.bars.length - 1]?.timestamp, value: price }]
            })
          }}
          onDrawVerticalLine={(timestamp, price) => {
            const ts = timestamp ?? session.bars[session.bars.length - 1]?.timestamp
            if (!ts) return
            createTrackedOverlay({
              name: 'verticalStraightLine',
              groupId: 'drawing_tools',
              visible: true,
              lock: false,
              mode: 'normal' as OverlayMode,
              points: [{ timestamp: ts, value: price ?? lastPrice() ?? 0 }]
            })
          }}
          onAddTextNote={(price, timestamp) => {
            const ts = timestamp ?? session.bars[session.bars.length - 1]?.timestamp
            if (!ts) return
            const text = '메모'
            const createdId = createTrackedOverlay({
              name: 'textNote',
              groupId: 'drawing_tools',
              visible: true,
              lock: false,
              mode: 'normal' as OverlayMode,
              points: [{ timestamp: ts, value: price }],
              extendData: { text }
            })
            if (createdId) {
              setSelectedOverlay({ id: createdId, name: 'textNote', lock: false, text })
            }
          }}
          onPlacePosition={(isLong, price, timestamp) => {
            const ts = timestamp ?? session.bars[session.bars.length - 1]?.timestamp
            if (!ts) return
            const pts = buildInstantPositionPoints(isLong, price, ts, periodToMinutes(period()))
            createTrackedOverlay({
              name: isLong ? 'longPosition' : 'shortPosition',
              groupId: 'drawing_tools',
              visible: true,
              lock: false,
              mode: 'normal' as OverlayMode,
              points: pts
            })
          }}
          onStartReplayHere={dataIndex => enterReplay(dataIndex)}
          onCopyPrice={price => {
            const precision = symbol()?.pricePrecision ?? 2
            const formatted = String(Number(price.toFixed(Math.max(0, Math.min(8, precision)))))
            navigator.clipboard?.writeText(formatted).catch(() => {})
            showToast(`가격 복사됨: ${formatted}`)
          }}
          onSetYAxisType={applyYAxisScaleType}
          onToggleGrid={toggleGridLines}
          onCaptureScreenshot={captureChartScreenshot}
          onClearDrawings={clearDrawings}
          onOpenSettings={() => setSettingModalVisible(true)}
          onOpenShortcuts={() => setShortcutModalVisible(true)}
          onShareChart={openShareModal}
          onOverlayColorChange={(overlayId, color) => {
            widget?.overrideOverlay({
              id: overlayId,
              styles: {
                line: { color },
                polygon: { borderColor: color },
                text: { color }
              }
            })
            persistDrawings()
          }}
          onOverlayStyleChange={(overlayId, style) => {
            widget?.overrideOverlay({
              id: overlayId,
              styles: { line: { style: style as LineType } }
            })
            persistDrawings()
          }}
          onOverlayToggleLock={overlayId => {
            const ov = widget?.getOverlayById(overlayId)
            if (!ov) return
            const nextLock = !ov.lock
            widget?.overrideOverlay({ id: overlayId, lock: nextLock })
            if (selectedOverlay()?.id === overlayId) {
              setSelectedOverlay(prev => (prev ? { ...prev, lock: nextLock } : null))
            }
            persistDrawings()
          }}
          onOverlayDuplicate={duplicateOverlayById}
          onOverlayDelete={deleteOverlayById}
        />
        <Show when={referralEnabled() && referralPanelVisible()}>
          <ReferralPanel
            options={props.referral}
            currentTicker={symbol().shortName ?? symbol().ticker}
            currentExchange={symbol().exchange ?? 'BINANCE_PERP'}
            lastPrice={lastPrice()}
            alerts={alerts()}
            drawingCount={drawingCount()}
            onAddAlert={(condition, targetPrice, note) => {
              addAlertQuick(condition, targetPrice, note)
            }}
            onDeleteAlert={id => {
              const next = alerts().filter(a => a.id !== id)
              setAlerts(next)
              savePriceAlerts(props.storageKey, next)
            }}
            onExportDrawings={() => {
              const json = exportDrawings()
              const blob = new Blob([json], { type: 'application/json' })
              const url = URL.createObjectURL(blob)
              const a = document.createElement('a')
              a.href = url
              a.download = `drawings-${symbol().ticker}-${new Date().toISOString().slice(0, 10)}.json`
              a.click()
              URL.revokeObjectURL(url)
            }}
            onImportDrawings={json => {
              importDrawings(json)
            }}
            onClearDrawings={() => {
              clearDrawings()
            }}
            onClose={async () => {
              try {
                await startTransition(() => setReferralPanelVisible(false))
                widget?.resize()
              } catch {}
            }}
          />
        </Show>
      </div>
    </>
  )
}

export default ChartProComponent
