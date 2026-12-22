import { Component, For, Show, createEffect, createMemo, onCleanup, onMount, untrack } from 'solid-js'
import { getAppConfig, watermarkHtml } from '../config'
import { FavoriteControls, KLineChartPro, MultiExchangeDatafeed } from '../../index'
import { toMarketKey } from '../../datafeed/marketKey'
import { ChartWorkspaceState, Period } from '../../types'
import { ColorPreset, LayoutMode, PaneState, samePeriod } from '../stores/workspaceStore'
import { CrosshairBus } from '../sync/crosshairBus'

const appConfig = getAppConfig()

export interface PaneChangeFlags {
  symbol: boolean
  period: boolean
  timezone: boolean
}

interface PaneCommonProps {
  layout: LayoutMode
  theme: string
  timezone: string
  colorPreset: ColorPreset
  drawingBar: boolean
  storageKey: string
  bus: CrosshairBus
  favorites: FavoriteControls
  onReviewKey: (action: 'prev' | 'next' | 'exit') => boolean
  onFocus: (index: number) => void
  onToggleMaximize: (index: number) => void
  onInstance: (index: number, chart: KLineChartPro, mounted: boolean) => void
  onPaneChange: (index: number, next: PaneState, changed: PaneChangeFlags, timezone: string) => void
  onDrawingBarToggle: (visible: boolean) => void
}

interface ChartPaneProps extends PaneCommonProps {
  paneIndex: number
  initialState: PaneState
  isActive: boolean
  isMaximized: boolean
  isHidden: boolean
}

const ChartPane: Component<ChartPaneProps> = props => {
  let paneRef: HTMLDivElement | undefined
  let containerRef: HTMLDivElement | undefined
  let chart: KLineChartPro | null = null
  let ready = false
  let last: { symbol: string, period: Period, timezone: string }
  const disposers: Array<() => void> = []
  const index = untrack(() => props.paneIndex)

  const handleChange = (state: ChartWorkspaceState) => {
    if (!ready) return
    const changed = {
      symbol: toMarketKey(state.symbol) !== last.symbol,
      period: !samePeriod(state.period, last.period),
      timezone: state.timezone !== last.timezone
    }
    const timezone = state.timezone ?? last.timezone
    last = { symbol: toMarketKey(state.symbol), period: state.period, timezone }
    props.onPaneChange(index, {
      symbol: state.symbol,
      period: state.period,
      mainIndicators: state.indicatorState?.main ?? [],
      subIndicators: state.indicatorState?.sub ?? [],
      yAxisType: state.yAxisType ?? 'normal',
      candleType: state.candleType
    }, changed, timezone)
  }

  onMount(() => {
    if (!containerRef || !paneRef) return
    const initial = untrack(() => props.initialState)
    // 구독 상태는 패널별이고, 조회 캐시·진행 중 요청·실시간 소켓은 모듈 전체가 공유한다
    const instance = new KLineChartPro({
      container: containerRef,
      theme: untrack(() => props.theme),
      locale: 'ko-KR',
      timezone: untrack(() => props.timezone),
      drawingBarVisible: untrack(() => props.isActive && props.drawingBar),
      symbol: initial.symbol,
      period: initial.period,
      mainIndicators: initial.mainIndicators.map(i => i.name),
      subIndicators: initial.subIndicators.map(i => i.name),
      datafeed: new MultiExchangeDatafeed(),
      storageKey: props.storageKey,
      favorites: props.favorites,
      onReviewKey: props.onReviewKey,
      watermark: watermarkHtml(appConfig.watermark, 'oc-watermark'),
      referral: {
        enabled: appConfig.enableReferral,
        defaultMargin: 10000,
        defaultLeverage: 5,
        defaultMonthlyTurnover: 30
      },
      onDrawingBarToggle: visible => props.onDrawingBarToggle(visible),
      onWorkspaceChange: state => { untrack(() => handleChange(state)) }
    })
    chart = instance
    instance.applyIndicatorState({ main: initial.mainIndicators, sub: initial.subIndicators })
    instance.setYAxisType(initial.yAxisType)
    instance.setCandleType(initial.candleType ?? 'candle_solid')
    instance.setColorPreset(untrack(() => props.colorPreset))
    last = { symbol: toMarketKey(instance.getSymbol()), period: instance.getPeriod(), timezone: instance.getTimezone() }
    ready = true
    props.onInstance(index, instance, true)

    disposers.push(instance.onCrosshairChange(point => {
      props.bus.publish(index, point && { timestamp: point.timestamp, price: point.price, symbolKey: toMarketKey(instance.getSymbol()) })
    }))
    disposers.push(props.bus.register(index, point => {
      instance.setCrosshair(point && {
        timestamp: point.timestamp,
        price: point.price,
        sameSymbol: point.symbolKey === toMarketKey(instance.getSymbol())
      })
    }))

    let frame = 0
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (paneRef!.clientWidth > 0 && paneRef!.clientHeight > 0) instance.resize()
      })
    })
    observer.observe(paneRef)
    disposers.push(() => {
      cancelAnimationFrame(frame)
      observer.disconnect()
    })
  })

  onCleanup(() => {
    ready = false
    disposers.forEach(off => off())
    if (chart) props.onInstance(index, chart, false)
    chart?.destroy()
    chart = null
  })

  // 차트 메서드는 내부 신호를 읽으므로 추적에서 빼야 되돌림 루프가 생기지 않는다
  createEffect(() => {
    const theme = props.theme
    untrack(() => chart?.setTheme(theme))
  })
  createEffect(() => {
    const timezone = props.timezone
    untrack(() => {
      if (chart && chart.getTimezone() !== timezone) chart.setTimezone(timezone)
    })
  })
  createEffect(() => {
    const preset = props.colorPreset
    untrack(() => chart?.setColorPreset(preset))
  })
  createEffect(() => {
    const visible = props.isActive && props.drawingBar
    untrack(() => chart?.setDrawingBarVisible(visible))
  })

  return (
    <div
      ref={paneRef}
      class="oc-pane"
      classList={{ active: props.isActive, maximized: props.isMaximized, concealed: props.isHidden }}
      onMouseDown={() => props.onFocus(index)}
    >
      <div ref={containerRef} class="oc-pane-inner" />
      <Show when={props.layout !== '1'}>
        <button
          type="button"
          class="oc-pane-max"
          title={props.isMaximized ? '원래 크기 (Alt+Enter)' : '최대화 (Alt+Enter)'}
          onClick={() => props.onToggleMaximize(index)}
        >
          {props.isMaximized ? '복원' : '최대화'}
        </button>
      </Show>
    </div>
  )
}

export interface ChartGridProps extends PaneCommonProps {
  /** `배치세대:패널번호`. 세대가 바뀌면 패널을 새로 만든다 */
  paneKeys: string[]
  activePane: number
  maximizedPane: number | null
  initialPane: (index: number) => PaneState
}

const ChartGrid: Component<ChartGridProps> = props => (
  <div class={`oc-chart-grid layout-${props.layout}`}>
    <For each={props.paneKeys}>
      {key => {
        const index = Number(key.split(':')[1])
        const initialState = createMemo(() => untrack(() => props.initialPane(index)))
        return (
          <ChartPane
            paneIndex={index}
            initialState={initialState()}
            isActive={props.activePane === index}
            isMaximized={props.maximizedPane === index}
            isHidden={props.maximizedPane !== null && props.maximizedPane !== index}
            layout={props.layout}
            theme={props.theme}
            timezone={props.timezone}
            colorPreset={props.colorPreset}
            drawingBar={props.drawingBar}
            storageKey={props.storageKey}
            bus={props.bus}
            favorites={props.favorites}
            onReviewKey={props.onReviewKey}
            onFocus={props.onFocus}
            onToggleMaximize={props.onToggleMaximize}
            onInstance={props.onInstance}
            onPaneChange={props.onPaneChange}
            onDrawingBarToggle={props.onDrawingBarToggle}
          />
        )
      }}
    </For>
  </div>
)

export default ChartGrid
