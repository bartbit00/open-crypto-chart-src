import { Component, Show, createEffect, createMemo, createSignal, onCleanup, onMount } from 'solid-js'
import { COLOR_PRESETS } from '../../plugins/colorPresets'
import { ema, MiniBar } from '../../screener/miniBarsLoader'
import { ColorPreset } from '../../types'

export interface MiniCandleCanvasProps {
  bars: MiniBar[]
  colorPreset: ColorPreset
  theme: string
  showEma: boolean
  pricePrecision?: number
  formatTime: (timestamp: number) => string
}

const EMA_LINES = [{ length: 20, color: '#f59e0b' }, { length: 50, color: '#a78bfa' }]
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 })

const MiniCandleCanvas: Component<MiniCandleCanvasProps> = props => {
  let canvas: HTMLCanvasElement | undefined
  const [size, setSize] = createSignal({ width: 0, height: 0 })
  const [hover, setHover] = createSignal<{ index: number, y: number } | null>(null)
  const closes = createMemo(() => props.bars.map(b => b.close))
  const emaValues = createMemo(() => props.showEma ? EMA_LINES.map(l => ema(closes(), l.length)) : [])

  onMount(() => {
    const observer = new ResizeObserver(() => {
      setSize({ width: canvas!.clientWidth, height: canvas!.clientHeight })
    })
    observer.observe(canvas!)
    onCleanup(() => observer.disconnect())
  })

  createEffect(() => {
    const { width, height } = size()
    const bars = props.bars
    const lines = emaValues()
    const colors = COLOR_PRESETS[props.colorPreset] ?? COLOR_PRESETS.global
    const cross = hover()
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx || !width || !height) return

    const dpr = window.devicePixelRatio || 1
    canvas.width = Math.round(width * dpr)
    canvas.height = Math.round(height * dpr)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, width, height)
    if (bars.length === 0) return

    const priceHeight = height * 0.78
    const volumeTop = height * 0.81
    let low = Infinity
    let high = -Infinity
    let volumeMax = 0
    for (const bar of bars) {
      low = Math.min(low, bar.low)
      high = Math.max(high, bar.high)
      volumeMax = Math.max(volumeMax, bar.volume || 0)
    }
    const span = high - low || high || 1
    const y = (price: number): number => 3 + (high - price) / span * (priceHeight - 6)
    const step = width / bars.length
    const x = (i: number): number => i * step + step / 2
    const body = Math.max(1, step * 0.66)

    bars.forEach((bar, i) => {
      ctx.fillStyle = bar.close >= bar.open ? colors.up : colors.down
      ctx.fillRect(x(i) - 0.5, y(bar.high), 1, Math.max(1, y(bar.low) - y(bar.high)))
      const top = y(Math.max(bar.open, bar.close))
      ctx.fillRect(x(i) - body / 2, top, body, Math.max(1, y(Math.min(bar.open, bar.close)) - top))
      if (volumeMax > 0) {
        const barHeight = (bar.volume || 0) / volumeMax * (height - volumeTop)
        ctx.globalAlpha = 0.45
        ctx.fillRect(x(i) - body / 2, height - barHeight, body, barHeight)
        ctx.globalAlpha = 1
      }
    })

    lines.forEach((values, line) => {
      ctx.strokeStyle = EMA_LINES[line].color
      ctx.lineWidth = 1
      ctx.beginPath()
      let drawing = false
      values.forEach((value, i) => {
        if (value === null) return
        if (drawing) ctx.lineTo(x(i), y(value))
        else ctx.moveTo(x(i), y(value))
        drawing = true
      })
      ctx.stroke()
    })

    if (cross && cross.index < bars.length) {
      ctx.strokeStyle = props.theme === 'light' ? 'rgba(15,23,42,0.5)' : 'rgba(230,237,243,0.5)'
      ctx.setLineDash([3, 3])
      ctx.beginPath()
      ctx.moveTo(x(cross.index), 0)
      ctx.lineTo(x(cross.index), height)
      ctx.moveTo(0, cross.y)
      ctx.lineTo(width, cross.y)
      ctx.stroke()
      ctx.setLineDash([])
    }
  })

  const hovered = (): MiniBar | undefined => {
    const h = hover()
    return h ? props.bars[h.index] : undefined
  }
  const price = (value: number): string => value.toLocaleString(undefined, { maximumFractionDigits: props.pricePrecision ?? 4 })

  return (
    <div class="sc-canvas-wrap">
      <canvas
        ref={canvas}
        onMouseMove={e => {
          const rect = e.currentTarget.getBoundingClientRect()
          const index = Math.floor((e.clientX - rect.left) / rect.width * props.bars.length)
          setHover({ index: Math.min(props.bars.length - 1, Math.max(0, index)), y: e.clientY - rect.top })
        }}
        onMouseLeave={() => setHover(null)}
      />
      <Show when={hovered()}>
        <div class="sc-tip" classList={{ right: hover()!.index < props.bars.length / 2 }}>
          <b>{props.formatTime(hovered()!.timestamp)}</b>
          <span>시 {price(hovered()!.open)}</span>
          <span>고 {price(hovered()!.high)}</span>
          <span>저 {price(hovered()!.low)}</span>
          <span>종 {price(hovered()!.close)}</span>
          <span>량 {compact.format(hovered()!.volume)}</span>
        </div>
      </Show>
    </div>
  )
}

export default MiniCandleCanvas
