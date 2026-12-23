import { ChannelBound, isChannelDrawing, linePointCount } from '../alerts/lineValue'
import { PALETTE } from './colorPresets'
import { Component, For, Show, createEffect, createSignal, onCleanup, onMount } from 'solid-js'
import { clampMenuPosition, formatMenuPrice, inferAlertCondition } from './contextMenuHelpers'

const QUICK_COLORS = ['#1677ff', PALETTE.up, PALETTE.down, '#f59e0b', '#a855f7', '#38bdf8', '#f8fafc']

const OVERLAY_LABELS: Record<string, string> = {
  horizontalStraightLine: '수평선',
  horizontalRayLine: '수평 반직선',
  horizontalSegment: '수평 선분',
  verticalStraightLine: '수직선',
  verticalRayLine: '수직 반직선',
  verticalSegment: '수직 선분',
  straightLine: '추세선',
  rayLine: '반직선',
  segment: '선분',
  priceChannelLine: '가격 채널',
  parallelStraightLine: '평행 채널',
  fibonacciLine: '피보나치 되돌림',
  longPosition: '롱 포지션 (R:R)',
  shortPosition: '숏 포지션 (R:R)',
  measureRuler: '가격/기간 자',
  textNote: '텍스트 메모',
  scenarioPath: '시나리오 경로',
  fixedRangeVp: '고정구간 매물대'
}

export type ContextMenuMode = 'canvas' | 'overlay' | 'yaxis'

export type YAxisScaleType = 'normal' | 'percentage' | 'log'

export interface ChartContextMenuState {
  visible: boolean
  mode: ContextMenuMode
  clientX: number
  clientY: number
  price?: number
  timestamp?: number
  dataIndex?: number
  overlayId?: string
  overlayName?: string
  overlayLocked?: boolean
}

export interface ChartContextMenuProps {
  state: ChartContextMenuState
  lastPrice?: number
  pricePrecision?: number
  yAxisType: YAxisScaleType
  gridVisible: boolean
  drawingCount: number
  canStartReplay: boolean
  onClose: () => void
  onResetView: () => void
  onAutoPriceFit: () => void
  onAddPriceAlert: (price: number, condition: 'above' | 'below') => void
  onAddTrendlineAlert: (overlayId: string, bound?: ChannelBound) => void
  onDrawHorizontalLine: (price: number, timestamp?: number) => void
  onDrawVerticalLine: (timestamp?: number, price?: number) => void
  onAddTextNote: (price: number, timestamp?: number) => void
  onPlacePosition: (isLong: boolean, price: number, timestamp?: number) => void
  onStartReplayHere: (dataIndex?: number) => void
  onCopyPrice: (price: number) => void
  onSetYAxisType: (type: YAxisScaleType) => void
  onToggleGrid: () => void
  onCaptureScreenshot: () => void
  onClearDrawings: () => void
  onOpenSettings: () => void
  onOpenShortcuts?: () => void
  onShareChart?: () => void
  onOverlayColorChange: (overlayId: string, color: string) => void
  onOverlayStyleChange: (overlayId: string, style: 'solid' | 'dashed') => void
  onOverlayToggleLock: (overlayId: string) => void
  onOverlayDuplicate: (overlayId: string) => void
  onOverlayDelete: (overlayId: string) => void
}

const ChartContextMenu: Component<ChartContextMenuProps> = props => {
  let menuRef: HTMLDivElement | undefined
  const [pos, setPos] = createSignal({ left: 0, top: 0 })

  const updatePosition = () => {
    if (!props.state.visible) return
    const width = menuRef?.offsetWidth || 268
    const height = menuRef?.offsetHeight || 420
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800
    setPos(clampMenuPosition(props.state.clientX, props.state.clientY, width, height, vw, vh))
  }

  createEffect(() => {
    if (props.state.visible) {
      // 먼저 대략 위치 배치 후 DOM 측정으로 재클램핑
      updatePosition()
      requestAnimationFrame(() => updatePosition())
    }
  })

  onMount(() => {
    const handleOutsideMouseDown = (e: MouseEvent) => {
      if (!props.state.visible) return
      if (menuRef && e.target instanceof Node && menuRef.contains(e.target)) return
      props.onClose()
    }
    const handleWheel = () => {
      if (props.state.visible) props.onClose()
    }
    const handleBlurOrResize = () => {
      if (props.state.visible) props.onClose()
    }
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && props.state.visible) {
        props.onClose()
      }
    }
    window.addEventListener('mousedown', handleOutsideMouseDown, true)
    window.addEventListener('wheel', handleWheel, { passive: true })
    window.addEventListener('resize', handleBlurOrResize)
    window.addEventListener('blur', handleBlurOrResize)
    window.addEventListener('keydown', handleKey)

    onCleanup(() => {
      window.removeEventListener('mousedown', handleOutsideMouseDown, true)
      window.removeEventListener('wheel', handleWheel)
      window.removeEventListener('resize', handleBlurOrResize)
      window.removeEventListener('blur', handleBlurOrResize)
      window.removeEventListener('keydown', handleKey)
    })
  })

  const formattedPrice = () => formatMenuPrice(props.state.price, props.pricePrecision ?? 2)
  const alertCondition = () => {
    const p = props.state.price
    if (typeof p !== 'number' || !Number.isFinite(p)) return 'above' as const
    return inferAlertCondition(p, props.lastPrice)
  }

  const runAction = (fn: () => void) => {
    fn()
    props.onClose()
  }

  return (
    <Show when={props.state.visible}>
      <div
        ref={menuRef}
        class="klinecharts-pro-context-menu"
        style={{
          left: `${pos().left}px`,
          top: `${pos().top}px`
        }}
        onContextMenu={e => {
          e.preventDefault()
          e.stopPropagation()
        }}
        onMouseDown={e => e.stopPropagation()}
      >
        <Show when={props.state.mode === 'overlay' && props.state.overlayId}>
          <div class="ctx-header">
            <span class="ctx-badge">{OVERLAY_LABELS[props.state.overlayName ?? ''] ?? props.state.overlayName ?? '작도 도형'}</span>
            <span class="ctx-sub">{props.state.overlayLocked ? '잠금됨' : '편집 가능'}</span>
          </div>
          <div class="ctx-colors">
            <For each={QUICK_COLORS}>
              {c => (
                <button
                  type="button"
                  class="ctx-color-dot"
                  style={{ 'background-color': c }}
                  title={`색상 ${c}`}
                  onClick={() => runAction(() => props.onOverlayColorChange(props.state.overlayId!, c))}
                />
              )}
            </For>
          </div>
          <div class="ctx-divider" />
          <Show when={linePointCount(props.state.overlayName ?? '')}>
            <For each={isChannelDrawing(props.state.overlayName ?? '')
              ? [['upper', '채널 상단 알람 추가'], ['lower', '채널 하단 알람 추가']] as Array<[ChannelBound, string]>
              : [[undefined, '추세선 알람 추가']] as Array<[ChannelBound | undefined, string]>}>
              {([bound, text]) => (
                <button type="button" class="ctx-item" onClick={() => runAction(() => props.onAddTrendlineAlert(props.state.overlayId!, bound))}>
                  <span class="ctx-label">🔔 {text}</span>
                </button>
              )}
            </For>
            <div class="ctx-divider" />
          </Show>
          <button type="button" class="ctx-item" onClick={() => runAction(() => props.onOverlayStyleChange(props.state.overlayId!, 'solid'))}>
            <span class="ctx-label">─── 실선으로 변경</span>
          </button>
          <button type="button" class="ctx-item" onClick={() => runAction(() => props.onOverlayStyleChange(props.state.overlayId!, 'dashed'))}>
            <span class="ctx-label">╌╌╌ 점선으로 변경</span>
          </button>
          <button type="button" class="ctx-item" onClick={() => runAction(() => props.onOverlayDuplicate(props.state.overlayId!))}>
            <span class="ctx-label">도형 복제</span>
          </button>
          <button type="button" class="ctx-item" onClick={() => runAction(() => props.onOverlayToggleLock(props.state.overlayId!))}>
            <span class="ctx-label">{props.state.overlayLocked ? '🔓 위치 잠금 해제' : '🔒 위치 잠금'}</span>
          </button>
          <div class="ctx-divider" />
          <button type="button" class="ctx-item danger" onClick={() => runAction(() => props.onOverlayDelete(props.state.overlayId!))}>
            <span class="ctx-label">🗑 도형 삭제</span>
            <span class="ctx-shortcut">Del</span>
          </button>
        </Show>

        <Show when={props.state.mode === 'yaxis'}>
          <div class="ctx-header">
            <span class="ctx-badge">가격 축 (Y축)</span>
            <Show when={typeof props.state.price === 'number'}>
              <span class="ctx-sub">{formattedPrice()}</span>
            </Show>
          </div>
          <button type="button" class="ctx-item" onClick={() => runAction(props.onAutoPriceFit)}>
            <span class="ctx-label">자동 가격 맞춤 (Auto)</span>
            <span class="ctx-shortcut">더블클릭</span>
          </button>
          <div class="ctx-divider" />
          <button type="button" class="ctx-item" onClick={() => runAction(() => props.onSetYAxisType('normal'))}>
            <span class="ctx-label">{props.yAxisType === 'normal' ? '✓ ' : ''}일반 스케일 (Normal)</span>
          </button>
          <button type="button" class="ctx-item" onClick={() => runAction(() => props.onSetYAxisType('percentage'))}>
            <span class="ctx-label">{props.yAxisType === 'percentage' ? '✓ ' : ''}백분율 스케일 (%)</span>
          </button>
          <button type="button" class="ctx-item" onClick={() => runAction(() => props.onSetYAxisType('log'))}>
            <span class="ctx-label">{props.yAxisType === 'log' ? '✓ ' : ''}로그 스케일 (Log)</span>
          </button>
          <Show when={typeof props.state.price === 'number'}>
            <div class="ctx-divider" />
            <button
              type="button"
              class="ctx-item"
              onClick={() => runAction(() => props.onAddPriceAlert(props.state.price!, alertCondition()))}
            >
              <span class="ctx-label">🔔 {formattedPrice()} 가격 알림</span>
              <span class="ctx-shortcut">{alertCondition() === 'above' ? '돌파' : '이탈'}</span>
            </button>
            <button
              type="button"
              class="ctx-item"
              onClick={() => runAction(() => props.onDrawHorizontalLine(props.state.price!, props.state.timestamp))}
            >
              <span class="ctx-label">─ {formattedPrice()} 수평선 그리기</span>
              <span class="ctx-shortcut">Alt+H</span>
            </button>
          </Show>
        </Show>

        <Show when={props.state.mode === 'canvas'}>
          <button type="button" class="ctx-item" onClick={() => runAction(props.onResetView)}>
            <span class="ctx-label">↺ 차트 뷰 초기화 (최신 봉)</span>
            <span class="ctx-shortcut">Alt+R</span>
          </button>
          <Show when={typeof props.state.price === 'number'}>
            <div class="ctx-divider" />
            <button
              type="button"
              class="ctx-item"
              onClick={() => runAction(() => props.onAddPriceAlert(props.state.price!, alertCondition()))}
            >
              <span class="ctx-label">🔔 {formattedPrice()} 에 가격 알림 추가</span>
              <span class="ctx-shortcut">{alertCondition() === 'above' ? '돌파' : '이탈'}</span>
            </button>
            <button
              type="button"
              class="ctx-item"
              onClick={() => runAction(() => props.onDrawHorizontalLine(props.state.price!, props.state.timestamp))}
            >
              <span class="ctx-label">─ {formattedPrice()} 에 수평선 그리기</span>
              <span class="ctx-shortcut">Alt+H</span>
            </button>
            <button
              type="button"
              class="ctx-item"
              onClick={() => runAction(() => props.onDrawVerticalLine(props.state.timestamp, props.state.price))}
            >
              <span class="ctx-label">│ 여기에 수직선 그리기</span>
              <span class="ctx-shortcut">Alt+V</span>
            </button>
            <button
              type="button"
              class="ctx-item"
              onClick={() => runAction(() => props.onAddTextNote(props.state.price!, props.state.timestamp))}
            >
              <span class="ctx-label">📝 여기에 텍스트 메모 추가</span>
              <span class="ctx-shortcut">Alt+M</span>
            </button>
            <button
              type="button"
              class="ctx-item"
              onClick={() => runAction(() => props.onPlacePosition(true, props.state.price!, props.state.timestamp))}
            >
              <span class="ctx-label">📈 여기에 롱 포지션 배치 (1:3)</span>
              <span class="ctx-shortcut">Alt+L</span>
            </button>
            <button
              type="button"
              class="ctx-item"
              onClick={() => runAction(() => props.onPlacePosition(false, props.state.price!, props.state.timestamp))}
            >
              <span class="ctx-label">📉 여기에 숏 포지션 배치 (1:3)</span>
              <span class="ctx-shortcut">Alt+S</span>
            </button>
          </Show>
          <div class="ctx-divider" />
          <Show when={props.canStartReplay}>
            <button
              type="button"
              class="ctx-item"
              onClick={() => runAction(() => props.onStartReplayHere(props.state.dataIndex))}
            >
              <span class="ctx-label">✂ 이 봉부터 바 리플레이 시작</span>
            </button>
          </Show>
          <Show when={typeof props.state.price === 'number'}>
            <button
              type="button"
              class="ctx-item"
              onClick={() => runAction(() => props.onCopyPrice(props.state.price!))}
            >
              <span class="ctx-label">📋 가격 복사 ({formattedPrice()})</span>
            </button>
          </Show>
          <div class="ctx-divider" />
          <button
            type="button"
            class="ctx-item"
            onClick={() => runAction(() => props.onSetYAxisType(props.yAxisType === 'log' ? 'normal' : 'log'))}
          >
            <span class="ctx-label">{props.yAxisType === 'log' ? '✓ ' : ''}로그(Log) 스케일</span>
          </button>
          <button
            type="button"
            class="ctx-item"
            onClick={() => runAction(() => props.onSetYAxisType(props.yAxisType === 'percentage' ? 'normal' : 'percentage'))}
          >
            <span class="ctx-label">{props.yAxisType === 'percentage' ? '✓ ' : ''}백분율(%) 스케일</span>
          </button>
          <button type="button" class="ctx-item" onClick={() => runAction(props.onToggleGrid)}>
            <span class="ctx-label">{props.gridVisible ? '✓ ' : ''}배경 격자선 표시</span>
          </button>
          <div class="ctx-divider" />
          <button type="button" class="ctx-item" onClick={() => runAction(props.onCaptureScreenshot)}>
            <span class="ctx-label">📷 차트 스냅샷 캡처</span>
          </button>
          <button
            type="button"
            class="ctx-item danger"
            disabled={props.drawingCount === 0}
            onClick={() => runAction(props.onClearDrawings)}
          >
            <span class="ctx-label">🗑 현재 종목 작도 모두 지우기 ({props.drawingCount})</span>
          </button>
          <button type="button" class="ctx-item" onClick={() => runAction(props.onOpenSettings)}>
            <span class="ctx-label">⚙ 차트 상세 설정…</span>
          </button>
          <Show when={props.onShareChart}>
            <button type="button" class="ctx-item" onClick={() => runAction(() => props.onShareChart?.())}>
              <span class="ctx-label">🔗 작도 포함 차트 링크 공유</span>
              <span class="ctx-shortcut">Alt+U</span>
            </button>
          </Show>
          <Show when={props.onOpenShortcuts}>
            <button type="button" class="ctx-item" onClick={() => runAction(() => props.onOpenShortcuts?.())}>
              <span class="ctx-label">⌨ 키보드 단축키 안내</span>
              <span class="ctx-shortcut">?</span>
            </button>
          </Show>
        </Show>
      </div>
    </Show>
  )
}

export default ChartContextMenu
