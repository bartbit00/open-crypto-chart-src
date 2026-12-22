import { Component, Show } from 'solid-js'
import { ReviewQueue, reviewSymbol } from '../stores/reviewQueue'

export interface ReviewBarProps {
  queue: ReviewQueue
  onPrev: () => void
  onNext: () => void
  onReturn: () => void
  onClose: () => void
  onScreener: () => void
}

const ReviewBar: Component<ReviewBarProps> = props => (
  <div class="oc-review-bar">
    <Show when={props.queue.source === 'screener'}>
      <button type="button" onClick={props.onScreener}>↩ 스크리너로</button>
    </Show>
    <span class="rv-title">{props.queue.label} <b>{props.queue.index + 1}/{props.queue.items.length}</b></span>
    <span class="rv-symbol">{reviewSymbol(props.queue).shortName ?? reviewSymbol(props.queue).ticker}</span>
    <button type="button" disabled={props.queue.index === 0} onClick={props.onPrev}>◀ 이전 ( [ )</button>
    <button type="button" disabled={props.queue.index >= props.queue.items.length - 1} onClick={props.onNext}>다음 ( ] ) ▶</button>
    <button type="button" onClick={props.onReturn} title={props.queue.returnTo.shortName ?? props.queue.returnTo.ticker}>↩ 원래 종목</button>
    <button type="button" onClick={props.onClose} title="복기 종료 (Esc)">× 닫기</button>
  </div>
)

export default ReviewBar
