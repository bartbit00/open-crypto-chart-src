import { ChannelBound, isChannelDrawing, linePointCount } from '../alerts/lineValue'
import { PALETTE } from './colorPresets'
import { Component, For, Show, createSignal } from 'solid-js'

const COLORS = ['#1677ff', PALETTE.up, PALETTE.down, '#f59e0b', '#a855f7', '#38bdf8', '#f8fafc']

export interface DrawingFloatingBarProps {
  overlayId: string
  overlayName: string
  isLocked: boolean
  initialText?: string
  onColorChange: (color: string) => void
  onWidthChange: (width: number) => void
  onStyleChange: (style: 'solid' | 'dashed') => void
  onTextChange?: (text: string) => void
  onToggleLock: () => void
  onDuplicate: () => void
  onDelete: () => void
  onAddTrendlineAlert: (bound?: ChannelBound) => void
  onClose: () => void
}

const DrawingFloatingBar: Component<DrawingFloatingBarProps> = props => {
  const [noteInput, setNoteInput] = createSignal(props.initialText ?? '')

  return (
    <div class="klinecharts-pro-floating-bar" onMouseDown={e => e.stopPropagation()}>
      <div class="color-group">
        <For each={COLORS}>
          {c => (
            <button
              type="button"
              class="color-dot"
              style={{ 'background-color': c }}
              title={`색상 ${c}`}
              onClick={() => props.onColorChange(c)}
            />
          )}
        </For>
      </div>
      <span class="divider" />
      <div class="btn-group">
        <button type="button" class="tool-btn" onClick={() => props.onWidthChange(1)} title="두께 1px">1px</button>
        <button type="button" class="tool-btn" onClick={() => props.onWidthChange(2)} title="두께 2px">2px</button>
        <button type="button" class="tool-btn" onClick={() => props.onWidthChange(3)} title="두께 3px">3px</button>
      </div>
      <span class="divider" />
      <div class="btn-group">
        <button type="button" class="tool-btn" onClick={() => props.onStyleChange('solid')}>실선</button>
        <button type="button" class="tool-btn" onClick={() => props.onStyleChange('dashed')}>점선</button>
      </div>
      <Show when={props.overlayName === 'textNote' && props.onTextChange}>
        <span class="divider" />
        <input
          name="drawingNoteText"
          aria-label="메모 내용 입력"
          type="text"
          class="note-input"
          placeholder="메모 내용 입력"
          value={noteInput()}
          onInput={e => {
            const val = e.currentTarget.value
            setNoteInput(val)
            props.onTextChange?.(val)
          }}
        />
      </Show>
      <Show when={linePointCount(props.overlayName)}>
        <span class="divider" />
        <Show
          when={isChannelDrawing(props.overlayName)}
          fallback={<button type="button" class="tool-btn alert" onClick={() => props.onAddTrendlineAlert()}>🔔 추세선 알람 추가</button>}
        >
          <button type="button" class="tool-btn alert" onClick={() => props.onAddTrendlineAlert('upper')}>🔔 상단 알람</button>
          <button type="button" class="tool-btn alert" onClick={() => props.onAddTrendlineAlert('lower')}>🔔 하단 알람</button>
        </Show>
      </Show>
      <span class="divider" />
      <button type="button" class="tool-btn" onClick={props.onToggleLock}>
        {props.isLocked ? '잠금해제' : '잠금'}
      </button>
      <button type="button" class="tool-btn" onClick={props.onDuplicate}>복제</button>
      <button type="button" class="tool-btn danger" onClick={props.onDelete}>삭제</button>
      <button type="button" class="tool-btn" aria-label="닫기" onClick={props.onClose}>×</button>
    </div>
  )
}

export default DrawingFloatingBar
