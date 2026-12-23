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

import { batch, createSignal, createEffect, onMount, Show, onCleanup, startTransition, untrack, Component } from 'solid-js'
import { Portal } from 'solid-js/web'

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
import i18n from './i18n'
import { registerCustomIndicators } from './indicators'
import { periodToMinutes } from './indicators/context'
import { registerOverlayBarsProvider } from './extension/advancedDrawings'
import ReferralPanel from './plugins/referralPanel'
import { PALETTE } from './plugins/colorPresets'
import DrawingFloatingBar from './plugins/drawingFloatingBar'
import ReplayBar from './plugins/replayBar'
import ChartContextMenu, { ChartContextMenuState, YAxisScaleType } from './plugins/contextMenu'
import { buildInstantPositionPoints } from './plugins/contextMenuHelpers'
import { QuickPeriodHud, ShortcutHelpModal } from './plugins/shortcutModal'
import { getNormalizedKey, parseQuickPeriodInput, resolveBracketAction } from './plugins/shortcutHelpers'
import ShareChartModal, { ShareReceiveModal } from './plugins/shareModal'
import {
  buildShareUrl,
  encodeSharedChartState,
  extractShareTokenFromHash,
  SharedChartPayload
} from './plugins/shareChartHelpers'
import { commitSharedDrawings, inspectShareToken, SHARE_MAX_DRAWINGS } from './plugins/shareValidation'
import { buildColorStyles } from './plugins/colorPresets'
import { COMPACT_CHART_QUERY, legendLayout } from './chart/compactChart'
import { resolveCrosshairTarget } from './app/sync/crosshairBus'
import {
  commitDrawingChanges,
  createDrawingSubscriber,
  createOriginId,
  drawingChangeFor,
  getDrawingHub,
  mergeDrawingLists,
  sameDrawingList
} from './storage/drawingSync'
import { getDrawingStorageKey } from './storage/drawingStorage'
import { toMarketKey } from './datafeed/marketKey'
import { alertStore, inferDirection, isValidAlertPrice } from './alerts/alertStore'
import { alertEngine, formatFireMessage } from './alerts/alertEngine'
import { ALERT_LINE_GROUP, ALERT_LINE_NAME } from './extension/alertLine'
import {
  ChannelBound,
  isChannelDrawing,
  lineExtendOf,
  linePointCount,
  TrendlineSpec,
  trendlinePriceAt
} from './alerts/lineValue'
import { UndoStack } from './storage/undoManager'
import { createChartSession } from './chart/chartSession'
import { createPriceAxisScale, PriceAxisScale } from './chart/priceAxisScale'
import { formatBarCountdown, remainingBarMs } from './chart/barCountdown'
import { CompareBadge, createCompareController } from './chart/compareController'
import CompareBadges from './plugins/compareBadges'
import { getIndicatorPlugin } from './plugins/indicatorPlugin'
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

import {
  SymbolInfo, Period, ChartProOptions, ChartPro, ExtendedKLineData,
  ColorPreset, CrosshairInput, IndicatorState, IndicatorStateSet
} from './types'

export interface ChartProComponentProps extends Required<Omit<ChartProOptions, 'container' | 'storageKey' | 'referral' | 'toolbarExtraSlot' | 'onWorkspaceChange' | 'favorites' | 'onReviewKey' | 'onDrawingBarToggle'>> {
  storageKey?: string
  referral?: ChartProOptions['referral']
  toolbarExtraSlot?: ChartProOptions['toolbarExtraSlot']
  onWorkspaceChange?: ChartProOptions['onWorkspaceChange']
  favorites?: ChartProOptions['favorites']
  onReviewKey?: ChartProOptions['onReviewKey']
  onDrawingBarToggle?: ChartProOptions['onDrawingBarToggle']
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
  const ownTooltip = getIndicatorPlugin(indicatorName)?.template.createTooltipDataSource
  if (indicatorName === 'VOL') {
    paneOptions = { gap: { bottom: 2 }, ...paneOptions }
  }
  return widget?.createIndicator({
    name: indicatorName,
    extendData,
    // @ts-expect-error
    createTooltipDataSource: (params) => {
      const { indicator, defaultStyles } = params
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
      return { ...ownTooltip?.(params), icons }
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
  let disposed = false

  // 작도 동기화: chartSymbol은 화면에 올라간 작도의 종목, syncedBase는 이 패널이 마지막으로 본 작도
  const originId = createOriginId()
  const drawingHub = getDrawingHub()
  let chartSymbol: SymbolInfo | null = null
  let syncedBase: SavedDrawing[] = []
  let pressedMoving = false
  let pendingUndoSeed: { key: string, before: SavedDrawing[] } | null = null
  const crosshairListeners = new Set<(point: CrosshairInput | null) => void>()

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
  const compactQuery = typeof window !== 'undefined' ? window.matchMedia?.(COMPACT_CHART_QUERY) : undefined
  const [compactLegend, setCompactLegend] = createSignal(compactQuery?.matches ?? false)
  const handleCompactLegend = (e: MediaQueryListEvent) => { setCompactLegend(e.matches) }
  compactQuery?.addEventListener?.('change', handleCompactLegend)
  onCleanup(() => compactQuery?.removeEventListener?.('change', handleCompactLegend))
  let compactLegendApplied = false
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
  const [candleType, setCandleType] = createSignal('candle_solid')
  const [colorPreset, setColorPreset] = createSignal<ColorPreset | null>(null)
  const [indicatorRevision, setIndicatorRevision] = createSignal(0)
  const [shareReceive, setShareReceive] = createSignal<{ payload: SharedChartPayload, existingCount: number } | null>(null)
  const [preview, setPreview] = createSignal<{
    payload: SharedChartPayload
    key: string
    restore: { symbol: SymbolInfo, period: Period, indicators: IndicatorStateSet, yAxis: YAxisScaleType }
  } | null>(null)

  // 선택된 작도 플로팅 편집 바 상태
  const [selectedOverlay, setSelectedOverlay] = createSignal<{ id: string, name: string, lock: boolean, text?: string } | null>(null)

  // 바 리플레이 상태
  const [replayActive, setReplayActive] = createSignal(false)
  const [replayCursor, setReplayCursor] = createSignal(0)
  const [replayTotal, setReplayTotal] = createSignal(0)
  const [replayPlaying, setReplayPlaying] = createSignal(false)
  const [replayTime, setReplayTime] = createSignal<number | undefined>(undefined)

  const [toastMsg, setToastMsg] = createSignal('')
  let countdownDom: HTMLElement | undefined
  const [cornerHost, setCornerHost] = createSignal<HTMLElement | null>(null)
  let axisScale: PriceAxisScale | undefined
  const [widgetHost, setWidgetHost] = createSignal<HTMLElement | null>(null)
  const [priceScaleManual, setPriceScaleManual] = createSignal(false)
  const [compareBadges, setCompareBadges] = createSignal<CompareBadge[]>([])
  const [compareSearchVisible, setCompareSearchVisible] = createSignal(false)
  let secondTimer: ReturnType<typeof setInterval> | null = null
  let secondCount = 0
  let compareFrame = 0

  const compare = createCompareController({
    datafeed: props.datafeed,
    chart: () => widget,
    period: () => period(),
    mainSymbol: () => symbol(),
    onChange: setCompareBadges
  })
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

  let alertDragging = false
  let stopAlerts: Array<() => void> = []

  /** 화면의 봉과 선택 종목이 같은 종목일 때만 그 종목의 알람선·현재가를 믿는다 */
  const chartMatchesSymbol = (): boolean => chartSymbol !== null && toMarketKey(chartSymbol) === toMarketKey(symbol())

  const renderAlertLines = () => {
    if (!widget || alertDragging) return
    widget.removeOverlay({ groupId: ALERT_LINE_GROUP })
    if (!chartMatchesSymbol()) return
    const key = toMarketKey(symbol())
    const precision = Math.max(0, Math.min(8, symbol().pricePrecision ?? 2))
    for (const alert of alertStore.list()) {
      // 추세선 알람은 작도 자체가 화면의 선이다
      if (alert.status !== 'active' || alert.symbolKey !== key || alert.kind !== 'price') continue
      widget.createOverlay({
        id: `oc_line_${alert.id}`,
        name: ALERT_LINE_NAME,
        groupId: ALERT_LINE_GROUP,
        points: [{ value: alert.targetPrice }],
        lock: false,
        visible: true,
        mode: 'normal' as OverlayMode,
        extendData: { label: alert.targetPrice.toLocaleString(undefined, { maximumFractionDigits: 8 }) },
        // 처리하지 않으면 라이브러리가 우클릭한 도형을 지운다
        onRightClick: () => true,
        onPressedMoveStart: () => {
          alertDragging = true
          return false
        },
        onPressedMoveEnd: (event: any) => {
          const value = event?.overlay?.points?.[0]?.value
          alertDragging = false
          setTimeout(() => {
            if (disposed) return
            if (typeof value === 'number' && value !== alert.targetPrice) {
              const rounded = Number(value.toFixed(precision))
              if (isValidAlertPrice(alert.symbolKey, rounded)) {
                alertStore.updateAlertPrice(alert.id, rounded, lastPrice())
              }
            }
            renderAlertLines()
          }, 0)
          return true
        }
      })
    }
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

  const drawingSymbol = (): SymbolInfo => chartSymbol ?? symbol()

  const isDrawingBusy = (): boolean =>
    preview() !== null || pressedMoving ||
    Array.from(activeOverlayIds).some(id => Boolean((widget?.getOverlayById(id) as any)?.isDrawing?.()))

  const serializeChart = (): SavedDrawing[] => {
    if (!widget) return []
    const nextList: SavedDrawing[] = []
    for (const id of Array.from(activeOverlayIds)) {
      const ov = widget.getOverlayById(id)
      if (!ov) {
        activeOverlayIds.delete(id)
        savedOverlayMap.delete(id)
        continue
      }
      // 그리는 중인 도형은 좌표가 덜 채워져 있어 저장하지 않는다
      if ((ov as any).isDrawing?.()) continue
      const serialized = serializeOverlay(ov, savedOverlayMap.get(id), session.bars)
      if (serialized) {
        savedOverlayMap.set(id, serialized)
        nextList.push(serialized)
      }
    }
    return nextList
  }

  const publishDrawings = (s: SymbolInfo) => {
    drawingHub.publish(drawingChangeFor(props.storageKey, s, originId))
  }

  const lineScale = () => yAxisType() === 'log' ? 'log' as const : 'linear' as const

  const syncDrawingAlerts = (s: SymbolInfo, before: SavedDrawing[], after: SavedDrawing[]) => {
    alertStore.syncDrawings(getDrawingStorageKey(props.storageKey, s), before, after, {
      scale: lineScale(),
      currentPrice: chartMatchesSymbol() ? lastPrice() : undefined
    })
  }

  /** 저장소를 통째로 덮지 않고, 이 패널이 바꾼 것만 병합해 다른 패널·탭의 작도를 지킨다 */
  const syncSavedSnapshot = (pushUndo = true): SavedDrawing[] => {
    if (!widget) return []
    const list = serializeChart()
    setDrawingCount(list.length)
    if (preview()) return list
    const s = drawingSymbol()
    const { merged, written } = commitDrawingChanges(props.storageKey, s, syncedBase, list)
    syncDrawingAlerts(s, syncedBase, merged)
    syncedBase = list
    if (pushUndo) undoStack.push(list)
    if (written) publishDrawings(s)
    if (!sameDrawingList(merged, list)) drawingSubscriber.defer()
    return list
  }

  // 라이브러리 이벤트 처리 중에 작도를 지우고 다시 만들지 않도록 한 박자 늦춘다
  const scheduleDrawingFlush = () => {
    setTimeout(() => { if (!disposed) drawingSubscriber.flush() }, 0)
  }

  const persistDrawings = () => {
    if (suppressOverlayPersist) return
    syncSavedSnapshot(true)
    scheduleDrawingFlush()
  }

  const attachOverlayLifecycle = (ov: OverlayCreate): OverlayCreate => ({
    ...ov,
    onDrawEnd: () => {
      persistDrawings()
      return true
    },
    onPressedMoveStart: () => {
      pressedMoving = true
      return false
    },
    onPressedMoveEnd: () => {
      pressedMoving = false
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

  const bindOverlayBars = (id: string, name: string) => {
    if (name !== 'fixedRangeVp') return
    const instance = widget?.getOverlayById(id)
    if (instance) registerOverlayBarsProvider(instance, () => session.bars)
  }

  /** 화면만 바꾼다. 저장은 호출하는 쪽 책임 */
  const applyDrawingsSnapshot = (list: SavedDrawing[], bars: ExtendedKLineData[]) => {
    if (!widget) return
    suppressOverlayPersist = true
    try {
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
          bindOverlayBars(createdId, item.name)
        }
      }
      syncedBase = serializeChart()
      setDrawingCount(activeOverlayIds.size)
    } finally {
      suppressOverlayPersist = false
    }
    // 위에서 도형을 모두 지웠으므로 알람선을 다시 올린다
    renderAlertLines()
  }

  const restoreDrawingsForCurrentSymbol = (bars: ExtendedKLineData[]) => {
    const s = symbol()
    const current = preview()
    chartSymbol = s
    if (current && current.key === toMarketKey(s)) {
      applyDrawingsSnapshot(current.payload.drawings, bars)
      return
    }
    applyDrawingsSnapshot(loadDrawingsFromStorage(props.storageKey, s), bars)
    if (pendingUndoSeed?.key === toMarketKey(s)) {
      undoStack.reset(pendingUndoSeed.before)
      undoStack.push(syncedBase)
    } else {
      undoStack.reset(syncedBase)
    }
    pendingUndoSeed = null
  }

  /** 다른 패널·탭이 저장한 작도를 다시 읽는다. 작도·드래그 중이면 끝난 뒤로 미룬다 */
  const reloadDrawings = () => {
    if (!widget || !chartSymbol) return
    if (isDrawingBusy()) {
      drawingSubscriber.defer()
      return
    }
    const stored = loadDrawingsFromStorage(props.storageKey, chartSymbol)
    const before = syncedBase
    if (sameDrawingList(stored, before)) return
    // 실행 취소 이력에도 원격 변경을 반영해 Ctrl+Z가 남의 작도를 지우지 않게 한다
    undoStack.map(entry => mergeDrawingLists(before, stored, entry))
    applyDrawingsSnapshot(stored, session.bars)
  }

  const drawingSubscriber = createDrawingSubscriber(drawingHub, {
    originId,
    storageKey: () => chartSymbol ? getDrawingStorageKey(props.storageKey, chartSymbol) : null,
    isBusy: isDrawingBusy,
    reload: reloadDrawings
  })

  /** 가져오기·전체 삭제·실행 취소처럼 목록을 명시적으로 바꿀 때 */
  const commitDrawingList = (list: SavedDrawing[]) => {
    const s = drawingSymbol()
    const before = loadDrawingsFromStorage(props.storageKey, s)
    if (saveDrawingsToStorage(props.storageKey, s, list)) syncDrawingAlerts(s, before, list)
    publishDrawings(s)
    applyDrawingsSnapshot(list, session.bars)
  }

  const applyHistory = (direction: 'undo' | 'redo') => {
    if (preview()) return
    const before = undoStack.current()
    const after = direction === 'undo' ? undoStack.undo() : undoStack.redo()
    if (!after) return
    const stored = loadDrawingsFromStorage(props.storageKey, drawingSymbol())
    commitDrawingList(mergeDrawingLists(before, stored, after))
  }

  const createTrackedOverlay = (overlay: OverlayCreate): Nullable<string> => {
    if (!widget) return null
    // 탭끼리 id가 겹치지 않게 직접 만든다
    const createdId = widget.createOverlay(attachOverlayLifecycle({ ...overlay, id: overlay.id ?? `overlay_${createOriginId()}` }))
    if (typeof createdId === 'string') {
      activeOverlayIds.add(createdId)
      bindOverlayBars(createdId, overlay.name)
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
    exitPreview()
    const existing = loadDrawingsFromStorage(props.storageKey, drawingSymbol())
    const mergedMap = new Map<string, SavedDrawing>()
    for (const d of existing) mergedMap.set(d.id, d)
    for (const d of parsed) mergedMap.set(d.id, d)
    commitDrawingList(Array.from(mergedMap.values()))
    undoStack.push(syncedBase)
    return parsed.length
  }

  const clearDrawings = () => {
    exitPreview()
    commitDrawingList([])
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
    axisScale?.resetAuto()
    renderReplaySlice(startIdx)
    axisScale?.sync()
  }

  /** 시간축 위치는 두고 가격축만 자동 맞춤으로 되돌린다 */
  const autoFitPrice = () => {
    axisScale?.resetAuto()
    widget?.setStyles({ yAxis: { type: yAxisType() as YAxisType } })
    axisScale?.sync()
  }

  const resetChartView = () => {
    if (!widget) return
    autoFitPrice()
    widget.scrollToRealTime(200)
    setScrolledBack(false)
  }

  const applyYAxisScaleType = (nextType: YAxisScaleType) => {
    setYAxisType(nextType)
    widget?.setStyles({ yAxis: { type: nextType as YAxisType } })
    axisScale?.sync()
  }

  const applyCandleType = (type: string) => {
    setCandleType(type)
    widget?.setStyles({ candle: { type: type as any } })
  }

  const applyColorStyles = () => {
    const preset = colorPreset()
    if (preset) widget?.setStyles(buildColorStyles(preset))
  }

  const applyColorPreset = (preset: ColorPreset) => {
    setColorPreset(preset)
    applyColorStyles()
  }

  /** 설정 창에서 바꾼 캔들·가격축도 워크스페이스에 저장되도록 되읽는다 */
  const syncStyleSignals = () => {
    const current = widget?.getStyles()
    if (!current) return
    setCandleType(current.candle.type)
    setYAxisType(current.yAxis.type as YAxisScaleType)
    axisScale?.sync()
  }

  const bumpIndicators = () => setIndicatorRevision(v => v + 1)

  const readIndicator = (paneId: string, name: string): IndicatorState => {
    const instance = widget?.getIndicatorByPaneId(paneId, name) as Indicator | null | undefined
    const state: IndicatorState = { name }
    const params = instance?.calcParams as unknown[] | undefined
    if (params && params.every(n => Number.isFinite(n))) state.calcParams = [...(params as number[])]
    if (instance?.visible === false) state.visible = false
    return state
  }

  const getIndicatorState = (): IndicatorStateSet => ({
    main: mainIndicators().map(name => readIndicator('candle_pane', name)),
    sub: Object.entries(subIndicators()).map(([name, paneId]) => readIndicator(paneId, name))
  })

  const applyIndicatorState = (state: IndicatorStateSet) => {
    if (!widget) return
    const extendData = buildExtendData(symbol(), period())
    const override = (item: IndicatorState, paneId: string) => {
      if (!item.calcParams && item.visible !== false) return
      widget?.overrideIndicator({
        name: item.name,
        ...(item.calcParams ? { calcParams: item.calcParams } : {}),
        visible: item.visible !== false
      }, paneId)
    }

    const current = mainIndicators()
    const wanted = state.main.map(i => i.name)
    current.filter(name => !wanted.includes(name)).forEach(name => { widget?.removeIndicator('candle_pane', name) })
    const nextMain = wanted.filter(name => current.includes(name) || createIndicator(widget, name, true, { id: 'candle_pane' }, extendData))

    const nextSub = { ...subIndicators() }
    const wantedSub = state.sub.map(i => i.name)
    for (const [name, paneId] of Object.entries(nextSub)) {
      if (!wantedSub.includes(name)) {
        widget.removeIndicator(paneId, name)
        delete nextSub[name]
      }
    }
    for (const name of wantedSub) {
      if (nextSub[name]) continue
      const paneId = createIndicator(widget, name, true, undefined, extendData)
      if (paneId) nextSub[name] = paneId
    }

    state.main.forEach(item => { if (nextMain.includes(item.name)) override(item, 'candle_pane') })
    state.sub.forEach(item => { if (nextSub[item.name]) override(item, nextSub[item.name]) })
    batch(() => {
      setMainIndicators(nextMain)
      setSubIndicators(nextSub)
      bumpIndicators()
    })
  }

  // ---- 봉 마감 카운트다운 · 비교 갱신 ----
  const showCountdown = (text: string) => {
    if (!countdownDom) return
    countdownDom.textContent = text
    countdownDom.title = i18n('bar_close_in', locale())
    countdownDom.style.display = text ? 'block' : 'none'
  }

  const updateCountdown = () => {
    const bar = session.isReady(session.generation) ? session.bars[session.bars.length - 1] : undefined
    const left = bar && !replayActive() && !scrolledBack() ? remainingBarMs(bar.timestamp, period(), Date.now()) : null
    showCountdown(left === null ? '' : formatBarCountdown(left, locale()))
  }

  const onSecond = () => {
    updateCountdown()
    secondCount += 1
    if (secondCount % 10 === 0 && !replayActive()) compare.refresh()
  }

  // 탭이 가려진 동안에는 타이머를 멈춘다
  const syncSecondTimer = () => {
    if (document.hidden) {
      if (secondTimer) clearInterval(secondTimer)
      secondTimer = null
    } else if (!secondTimer) {
      secondTimer = setInterval(onSecond, 1000)
      updateCountdown()
    }
  }

  const scheduleCompareRange = () => {
    if (compare.size === 0 || compareFrame) return
    compareFrame = requestAnimationFrame(() => {
      compareFrame = 0
      if (!disposed) compare.rangeChanged()
    })
  }

  const addCompare = async (target: SymbolInfo) => {
    const result = await compare.add(target)
    if (result === 'full') showToast('비교 종목은 3개까지 추가할 수 있습니다')
    else if (result === 'duplicate') showToast('이미 차트에 있는 종목입니다')
  }

  // ---- 십자선 ----
  const emitCrosshair = (point: CrosshairInput | null) => {
    crosshairListeners.forEach(listener => listener(point))
  }

  const handleCrosshairMove = (data: any) => {
    if (crosshairListeners.size === 0 || !widget) return
    if (!data?.kLineData || data.dataIndex !== data.realDataIndex) {
      emitCrosshair(null)
      return
    }
    let price: number | undefined
    if (data.paneId === 'candle_pane' && typeof data.y === 'number') {
      const converted = widget.convertFromPixel([{ x: data.x, y: data.y }], { paneId: 'candle_pane' })
      price = (Array.isArray(converted) ? converted[0] : converted)?.value
    }
    emitCrosshair({ timestamp: data.kLineData.timestamp, price })
  }

  const handleCrosshairLeave = () => emitCrosshair(null)

  const setCrosshair = (point: CrosshairInput | null) => {
    if (!widget) return
    const target = point ? resolveCrosshairTarget(point, widget.getDataList()) : null
    if (!target) {
      // paneId를 false로 주면 선 없이 마지막 봉 툴팁 상태로 돌아간다
      widget.executeAction(ActionType.OnCrosshairChange, { paneId: false })
      return
    }
    const converted = widget.convertToPixel([{ dataIndex: target.dataIndex, value: target.price }], { paneId: 'candle_pane' })
    const coordinate = Array.isArray(converted) ? converted[0] : converted
    const withPrice = target.price !== undefined && Number.isFinite(coordinate?.y)
    widget.executeAction(ActionType.OnCrosshairChange, {
      x: coordinate?.x,
      y: withPrice ? coordinate?.y : 0,
      // 가격을 맞출 수 없으면 존재하지 않는 패널을 지정해 세로선만 그린다
      paneId: withPrice ? 'candle_pane' : 'oc_time_only'
    })
  }


  const toggleGridLines = () => {
    const next = !gridVisible()
    setGridVisible(next)
    widget?.setStyles({ grid: { show: next } })
  }

  const addAlertQuick = (targetPrice: number, note?: string) => {
    if (!chartMatchesSymbol()) {
      showToast('시세를 불러오는 중입니다. 잠시 후 다시 시도해 주세요')
      return
    }
    const precision = symbol()?.pricePrecision ?? 2
    const rounded = Number(targetPrice.toFixed(Math.max(0, Math.min(8, precision))))
    const direction = inferDirection(rounded, lastPrice())
    if (!alertStore.addAlert({ symbol: symbol(), direction, targetPrice: rounded, note })) return
    if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
      Notification.requestPermission().catch(() => {})
    }
    const label = direction === 'cross_up' ? '돌파' : direction === 'cross_down' ? '이탈' : '도달'
    showToast(`[${symbol().shortName ?? symbol().ticker}] ${rounded} ${label} 알림 추가됨`)
  }

  const addTrendlineAlert = (overlayId: string, channelBound?: ChannelBound) => {
    if (preview()) {
      showToast('미리보기 중인 작도에는 알람을 걸 수 없습니다')
      return
    }
    if (!chartMatchesSymbol()) {
      showToast('시세를 불러오는 중입니다. 잠시 후 다시 시도해 주세요')
      return
    }
    const overlay = widget?.getOverlayById(overlayId)
    if (!overlay) return
    if (overlay.paneId && overlay.paneId !== 'candle_pane') {
      showToast('보조지표 창의 선에는 가격 알람을 걸 수 없습니다')
      return
    }
    persistDrawings()
    const s = symbol()
    const drawing = loadDrawingsFromStorage(props.storageKey, s).find(d => d.id === overlayId)
    if (!drawing || drawing.points.length !== linePointCount(drawing.name)) {
      showToast('마지막 봉 오른쪽에 찍은 점은 저장되지 않아 알람을 걸 수 없습니다. 점을 봉 위로 옮겨 주세요')
      return
    }
    const points = drawing.points.map(p => ({ timestamp: p.rawTimestamp, value: p.value }))
    const line: TrendlineSpec = {
      drawingId: overlayId,
      drawingKey: getDrawingStorageKey(props.storageKey, s),
      drawingName: drawing.name,
      points,
      extend: lineExtendOf(drawing.name, points),
      scale: lineScale(),
      channelBound: isChannelDrawing(drawing.name) ? channelBound ?? 'upper' : undefined
    }
    const value = trendlinePriceAt(line, Date.now())
    if (value === null || !isValidAlertPrice(toMarketKey(s), value)) {
      showToast('지금 시각에는 선의 가격이 없습니다. 선분·왼쪽 반직선은 추세선(직선)이나 오른쪽 반직선으로 그려 주세요')
      return
    }
    const direction = inferDirection(value, lastPrice())
    if (!alertStore.addAlert({ symbol: s, direction, targetPrice: value, trendline: line })) return
    if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
      Notification.requestPermission().catch(() => {})
    }
    const bound = line.channelBound === 'upper' ? '채널 상단' : line.channelBound === 'lower' ? '채널 하단' : '추세선'
    showToast(`[${s.shortName ?? s.ticker}] ${bound} 알람 추가됨 (현재 선 가격 ${Number(value.toPrecision(8))})`)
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
      const url = widget.getConvertPictureUrl(true, 'jpeg', theme() === 'dark' ? PALETTE.darkBg : '#ffffff')
      setScreenshotUrl(url)
    }
  }

  const openShareModal = async () => {
    try {
      const drawings = syncSavedSnapshot(false)
      if (drawings.length > SHARE_MAX_DRAWINGS) {
        showToast(`작도가 ${SHARE_MAX_DRAWINGS}개를 넘으면 받는 쪽에서 열 수 없습니다`)
        return
      }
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
          ? widget.getConvertPictureUrl(true, 'png', theme() === 'dark' ? PALETTE.darkBg : '#ffffff')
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

  const clearShareHash = () => {
    try {
      if (extractShareTokenFromHash(window.location.hash)) {
        window.history.replaceState(null, '', window.location.pathname + window.location.search)
      }
    } catch {}
  }

  const isViewOf = (payload: SharedChartPayload): boolean =>
    toMarketKey(symbol()) === toMarketKey(payload.symbol) &&
    period().multiplier === payload.period.multiplier && period().timespan === payload.period.timespan

  const changeView = (payload: SharedChartPayload) => {
    batch(() => {
      if (toMarketKey(symbol()) !== toMarketKey(payload.symbol)) setSymbol(payload.symbol)
      if (period().multiplier !== payload.period.multiplier || period().timespan !== payload.period.timespan) setPeriod(payload.period)
    })
  }

  const applySharedView = (payload: SharedChartPayload) => {
    applyIndicatorState({
      main: payload.mainIndicators.map(name => ({ name })),
      sub: payload.subIndicators.map(name => ({ name }))
    })
    applyYAxisScaleType(payload.yAxisType ?? 'normal')
  }

  const applyIncomingShareHash = async () => {
    if (typeof window === 'undefined') return
    const paneEl = (widgetRef as HTMLElement | undefined)?.closest('.oc-pane')
    if (paneEl && !paneEl.classList.contains('active')) return

    const token = extractShareTokenFromHash(window.location.hash)
    if (!token) return
    const result = await inspectShareToken(token)
    if (disposed || extractShareTokenFromHash(window.location.hash) !== token) return
    if (!result.ok) {
      clearShareHash()
      showToast(`공유 링크를 열 수 없습니다: ${result.reason}`)
      return
    }
    // 여기서는 아무것도 저장하지 않는다. 사용자가 고른 뒤에만 반영한다
    exitPreview()
    setShareReceive({
      payload: result.payload,
      existingCount: loadDrawingsFromStorage(props.storageKey, result.payload.symbol).length
    })
  }

  const enterPreview = () => {
    const payload = shareReceive()?.payload
    if (!payload) return
    setShareReceive(null)
    clearShareHash()
    const same = isViewOf(payload)
    const restore = { symbol: symbol(), period: period(), indicators: getIndicatorState(), yAxis: yAxisType() }
    batch(() => {
      setPreview({ payload, key: toMarketKey(payload.symbol), restore })
      changeView(payload)
    })
    applySharedView(payload)
    if (same && session.isReady(session.generation)) applyDrawingsSnapshot(payload.drawings, session.bars)
  }

  /** 미리보기 전 상태로 되돌린다. keepSymbol을 주면 그 종목으로 빠져나간다 */
  const exitPreview = (keepSymbol?: SymbolInfo) => {
    const current = preview()
    if (!current) {
      if (keepSymbol) setSymbol(keepSymbol)
      return
    }
    applyDrawingsSnapshot([], session.bars)
    chartSymbol = null
    applyIndicatorState(current.restore.indicators)
    applyYAxisScaleType(current.restore.yAxis)
    const shownSymbol = symbol()
    const shownPeriod = period()
    batch(() => {
      setSymbol(keepSymbol ?? current.restore.symbol)
      if (!keepSymbol) setPeriod(current.restore.period)
      setPreview(null)
    })
    // 종목·주기가 그대로면 다시 조회하지 않으므로 여기서 저장된 작도를 올린다
    if (symbol() === shownSymbol && period() === shownPeriod && session.isReady(session.generation)) {
      restoreDrawingsForCurrentSymbol(session.bars)
    }
  }

  const changeSymbol = (next: SymbolInfo) => exitPreview(next)

  const commitShare = (mode: 'merge' | 'replace') => {
    const payload = shareReceive()?.payload ?? preview()?.payload
    if (!payload) return
    exitPreview()
    const before = loadDrawingsFromStorage(props.storageKey, payload.symbol)
    const result = commitSharedDrawings(mode, props.storageKey, payload)
    if (!result.ok) {
      showToast(result.reason)
      return
    }
    syncDrawingAlerts(payload.symbol, before, loadDrawingsFromStorage(props.storageKey, payload.symbol))
    setShareReceive(null)
    clearShareHash()
    publishDrawings(payload.symbol)

    const key = toMarketKey(payload.symbol)
    const onScreen = isViewOf(payload) && chartSymbol !== null && toMarketKey(chartSymbol) === key
    applySharedView(payload)
    if (onScreen) {
      applyDrawingsSnapshot(result.after, session.bars)
      undoStack.push(syncedBase)
    } else {
      pendingUndoSeed = { key, before: result.before }
      changeView(payload)
    }

    const label = payload.symbol.shortName ?? payload.symbol.ticker
    showToast(mode === 'merge'
      ? `${label} 작도를 병합했습니다 (총 ${result.after.length}개)`
      : `${label} 작도를 교체했습니다. Ctrl/⌘+Z로 되돌릴 수 있습니다`)
  }

  const cancelShare = () => {
    setShareReceive(null)
    clearShareHash()
  }

  const showDrawingBar = async (visible: boolean) => {
    if (visible === drawingBarVisible()) return
    try {
      await startTransition(() => setDrawingBarVisible(visible))
      widget?.resize()
    } catch {}
  }

  const toggleDrawingBar = () => {
    const next = !drawingBarVisible()
    showDrawingBar(next)
    props.onDrawingBarToggle?.(next)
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
    renderAlertLines()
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
      axisScale?.resetAuto()
      widget.applyNewData(session.chartData(), true)
      axisScale?.sync()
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
    if (Number.isFinite(data.close)) setLastPrice(data.close)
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
    setSymbol: changeSymbol,
    getSymbol: () => symbol(),
    setPeriod,
    getPeriod: () => period(),
    exportDrawings,
    importDrawings,
    clearDrawings,
    getChart: () => widget,
    getIndicatorState,
    applyIndicatorState,
    setYAxisType: applyYAxisScaleType,
    setCandleType: applyCandleType,
    setDrawingBarVisible: showDrawingBar,
    setColorPreset: applyColorPreset,
    setCrosshair,
    onCrosshairChange: callback => {
      crosshairListeners.add(callback)
      return () => { crosshairListeners.delete(callback) }
    },
    reloadDrawings,
    resize: () => { widget?.resize() }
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
    // 다른 화면(스크리너)에 가려 비활성인 동안에는 키를 받지 않는다
    if (paneEl?.closest('[inert]')) return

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
      compareSearchVisible() ||
      indicatorModalVisible() ||
      timezoneModalVisible() ||
      settingModalVisible() ||
      indicatorSettingModalParams().visible ||
      screenshotUrl().length > 0 ||
      shortcutModalVisible() ||
      shareModalState().visible ||
      shareReceive() !== null

    if (otherModalOpen) {
      if (e.key === 'Escape') {
        e.preventDefault()
        setSymbolSearchModalVisible(false)
        setCompareSearchVisible(false)
        setIndicatorModalVisible(false)
        setTimezoneModalVisible(false)
        setSettingModalVisible(false)
        setIndicatorSettingModalParams({ visible: false, indicatorName: '', paneId: '', calcParams: [] })
        setScreenshotUrl('')
        setShortcutModalVisible(false)
        setShareModalState(prev => ({ ...prev, visible: false }))
        if (shareReceive()) cancelShare()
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
        applyHistory(e.shiftKey ? 'redo' : 'undo')
        return
      }
      if (!e.altKey && normKey === 'y') {
        e.preventDefault()
        applyHistory('redo')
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
        renderAlertLines()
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
          addAlertQuick(lp, '단축키 빠른 알림')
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

  // 도형을 차트 밖에서 놓아 종료 콜백이 오지 않는 경우
  const releasePointer = () => {
    setTimeout(() => {
      if (alertDragging && !disposed) {
        alertDragging = false
        renderAlertLines()
      }
      if (!pressedMoving || disposed) return
      pressedMoving = false
      persistDrawings()
    }, 0)
  }

  onMount(() => {
    registerCustomIndicators()
    window.addEventListener('mouseup', releasePointer)
    window.addEventListener('resize', documentResize)
    window.addEventListener('keydown', handleKeyDown)
    window.addEventListener('hashchange', applyIncomingShareHash)
    applyIncomingShareHash()
    document.addEventListener('visibilitychange', syncSecondTimer)
    syncSecondTimer()

    alertStore.migrateV1(props.storageKey)
    if (props.referral?.telegramWebhookUrl) alertEngine.setWebhookUrl(props.referral.telegramWebhookUrl)
    stopAlerts = [
      alertStore.subscribe(renderAlertLines),
      alertEngine.onFire(fires => {
        const paneEl = (widgetRef as HTMLElement | undefined)?.closest('.oc-pane')
        if (paneEl && !paneEl.classList.contains('active')) return
        showToast(fires.map(formatFireMessage).join('\n'))
      }),
      alertEngine.start()
    ]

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
      countdownDom = document.createElement('span')
      countdownDom.className = 'klinecharts-pro-countdown'
      priceUnitContainer?.appendChild(countdownDom)

      setCornerHost(widget.getDom('candle_pane', DomPosition.Main))

      widgetRef!.addEventListener('mouseleave', handleCrosshairLeave)
      widget.subscribeAction(ActionType.OnCrosshairChange, handleCrosshairMove)

      axisScale = createPriceAxisScale({
        host: widgetRef!,
        chart: () => widget,
        paneIds: () => untrack(() => ['candle_pane', ...Object.values(subIndicators())]),
        onManualChange: setPriceScaleManual
      })
      setWidgetHost(widgetRef!)

      xAxisDomRef = widget.getDom('x_axis_pane', DomPosition.Main)
      xAxisDomRef?.addEventListener('dblclick', resetChartView)
    }

    widget?.subscribeAction(ActionType.OnVisibleRangeChange, (data: any) => {
      if (!data || session.bars.length === 0) return
      setScrolledBack(typeof data.to === 'number' && data.to < session.bars.length - 3)
      scheduleCompareRange()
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
            compare.reload()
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
            bumpIndicators()
            break
          }
          case 'invisible': {
            widget?.overrideIndicator({ name: data.indicatorName, visible: false }, data.paneId)
            bumpIndicators()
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
    disposed = true
    stopAlerts.forEach(off => off())
    session.begin()
    stopReplayTimer()
    document.removeEventListener('visibilitychange', syncSecondTimer)
    if (secondTimer) clearInterval(secondTimer)
    cancelAnimationFrame(compareFrame)
    compare.dispose()
    drawingSubscriber.dispose()
    crosshairListeners.clear()
    window.removeEventListener('mouseup', releasePointer)
    ;(widgetRef as HTMLElement | undefined)?.removeEventListener('mouseleave', handleCrosshairLeave)
    xAxisDomRef?.removeEventListener('dblclick', resetChartView)
    props.datafeed.unsubscribe(symbol(), period())
    window.removeEventListener('resize', documentResize)
    window.removeEventListener('keydown', handleKeyDown)
    window.removeEventListener('hashchange', applyIncomingShareHash)
    axisScale?.dispose()
    dispose(widgetRef!)
  })

  createEffect(() => {
    const s = symbol()
    if (priceUnitDom) {
      if (s?.priceCurrency) {
        priceUnitDom.textContent = s.priceCurrency.toLocaleUpperCase()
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
    // 새 종목 봉이 올 때까지 이전 종목의 알람선을 걷어 둔다
    widget?.removeOverlay({ groupId: ALERT_LINE_GROUP })
    const s = symbol()
    const p = period()
    const gen = session.begin()
    pendingTick = undefined
    resyncRetryAt = 0
    loading = true
    setLoadingVisible(true)
    untrack(() => {
      compare.reset()
      showCountdown('')
    })
    const get = async () => {
      try {
        const [from, to] = adjustFromTo(p, new Date().getTime(), 500)
        const kLineDataList = await props.datafeed.getHistoryKLineData(s, p, from, to)
        if (!session.setBars(gen, kLineDataList)) return
        if (kLineDataList.length > 0) {
          setLastPrice(kLineDataList[kLineDataList.length - 1].close)
        }
        refreshIndicatorsContext(s, p)
        axisScale?.resetAuto()
        widget?.applyNewData(session.chartData(), kLineDataList.length > 0)
        axisScale?.sync()
        restoreDrawingsForCurrentSymbol(session.bars)
        compare.reload()
        updateCountdown()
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
    const state = {
      symbol: symbol(),
      period: period(),
      mainIndicators: mainIndicators(),
      subIndicators: subIndicators(),
      theme: theme(),
      yAxisType: yAxisType(),
      candleType: candleType(),
      timezone: timezone().key
    }
    indicatorRevision()
    // 미리보기 중의 상태는 저장하지 않는다
    if (preview()) return
    untrack(() => {
      props.onWorkspaceChange?.({ ...state, indicatorState: getIndicatorState() })
    })
  })

  createEffect(() => {
    const t = theme()
    widget?.setStyles(t)
    untrack(applyColorStyles)
    const color = t === 'dark' ? '#929AA5' : '#76808F'
    const { iconMarginTop } = legendLayout(compactLegend())
    widget?.setStyles({
      indicator: {
        tooltip: {
          icons: [
            {
              id: 'visible',
              position: TooltipIconPosition.Middle,
              marginLeft: 8,
              marginTop: iconMarginTop,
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
              marginTop: iconMarginTop,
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
              marginTop: iconMarginTop,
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
              marginTop: iconMarginTop,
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
    const compact = compactLegend()
    // 데스크톱은 사용자 지정 스타일을 건드리지 않는다
    if (!widget || (!compact && !compactLegendApplied)) return
    compactLegendApplied = compact
    const { styles: legendStyles, candleGapTop } = legendLayout(compact)
    widget.setStyles(legendStyles)
    widget.setPaneOptions({ id: 'candle_pane', gap: { top: candleGapTop } })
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
      axisScale?.sync()
    }
  })

  createEffect(() => {
    replayActive()
    scrolledBack()
    locale()
    untrack(updateCountdown)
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
          onSymbolSelected={s => { changeSymbol(s) }}
          onClose={() => { setSymbolSearchModalVisible(false) }}/>
      </Show>
      <Show when={compareSearchVisible()}>
        <SymbolSearchModal
          locale={locale()}
          datafeed={props.datafeed}
          favorites={props.favorites}
          onSymbolSelected={s => { addCompare(s) }}
          onClose={() => { setCompareSearchVisible(false) }}/>
      </Show>
      <Show when={cornerHost() && compareBadges().length > 0}>
        <Portal mount={cornerHost()!}>
          <CompareBadges
            locale={locale()}
            compares={compareBadges()}
            onRemoveCompare={key => compare.remove(key)}/>
        </Portal>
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
      <Show when={shareReceive()}>
        {pending => (
          <ShareReceiveModal
            payload={pending().payload}
            existingCount={pending().existingCount}
            onPreview={enterPreview}
            onMerge={() => commitShare('merge')}
            onReplace={() => commitShare('replace')}
            onCancel={cancelShare}
          />
        )}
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
          currentState={getIndicatorState}
          onApplyTemplate={state => { applyIndicatorState(state) }}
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
            syncStyleSignals()
          }}
          onRestoreDefault={(options: SelectDataSourceItem[]) => {
            const style = {}
            options.forEach(option => {
              const key = option.key
              lodashSet(style, key, utils.formatValue(widgetDefaultStyles(), key))
            })
            widget?.setStyles(style)
            syncStyleSignals()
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
            bumpIndicators()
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
        onCompareClick={() => setCompareSearchVisible(true)}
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
      <Show when={preview()}>
        <div class="klinecharts-pro-share-preview-banner">
          <span>
            공유 차트 미리보기 · {preview()!.payload.symbol.shortName ?? preview()!.payload.symbol.ticker} {preview()!.payload.period.text} · 저장되지 않습니다
          </span>
          <button type="button" onClick={() => commitShare('merge')}>내 작도와 병합</button>
          <button type="button" onClick={() => commitShare('replace')}>교체</button>
          <button type="button" onClick={() => exitPreview()}>미리보기 닫기</button>
        </div>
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
              onAddTrendlineAlert={bound => addTrendlineAlert(sel().id, bound)}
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
              renderAlertLines()
              persistDrawings()
            }}
            onLockChange={lock => {
              widget?.overrideOverlay({ lock })
              renderAlertLines()
              persistDrawings()
            }}
            onVisibleChange={visible => {
              widget?.overrideOverlay({ visible })
              renderAlertLines()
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
        <Show when={widgetHost() && priceScaleManual()}>
          <Portal mount={widgetHost()!}>
            <button
              type="button"
              class="klinecharts-pro-price-auto"
              title="가격 자동 맞춤 (가격축 더블클릭)"
              onClick={autoFitPrice}
            >
              자동
            </button>
          </Portal>
        </Show>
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
          onAutoPriceFit={autoFitPrice}
          onAddPriceAlert={price => addAlertQuick(price, '우클릭 빠른 알림')}
          onAddTrendlineAlert={addTrendlineAlert}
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
            drawingCount={drawingCount()}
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
