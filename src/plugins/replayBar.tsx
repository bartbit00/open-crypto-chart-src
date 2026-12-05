import { Component } from 'solid-js'

export interface ReplayBarProps {
  cursor: number
  total: number
  playing: boolean
  currentBarTime?: number
  onBack50: () => void
  onStepBack: () => void
  onTogglePlay: () => void
  onStepForward: () => void
  onExit: () => void
}

const ReplayBar: Component<ReplayBarProps> = props => {
  const formattedTime = () => {
    if (!props.currentBarTime) return '-'
    const d = new Date(props.currentBarTime)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  }

  return (
    <div class="klinecharts-pro-replay-bar">
      <span class="replay-badge">바 리플레이</span>
      <span class="replay-time">{formattedTime()} ({props.cursor}/{props.total})</span>
      <div class="replay-controls">
        <button type="button" onClick={props.onBack50} title="50봉 뒤로">-50봉</button>
        <button type="button" onClick={props.onStepBack} title="이전 봉">◀ 이전</button>
        <button type="button" class="primary" onClick={props.onTogglePlay}>
          {props.playing ? '⏸ 일시정지' : '▶ 자동재생'}
        </button>
        <button type="button" onClick={props.onStepForward} title="다음 봉">▶| 다음</button>
        <button type="button" class="danger" onClick={props.onExit}>실시간 복귀</button>
      </div>
    </div>
  )
}

export default ReplayBar
