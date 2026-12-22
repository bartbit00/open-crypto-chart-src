import { Component, Index } from 'solid-js'

import i18n from '../i18n'
import type { CompareBadge } from '../chart/compareController'
import { formatPct } from '../indicators/compareOverlay'

export interface CompareBadgesProps {
  locale: string
  compares: CompareBadge[]
  onRemoveCompare: (key: string) => void
}

// 차트의 끌기 처리보다 먼저 막아야 해서 위임 이벤트 대신 직접 등록한다
const keep = (e: Event): void => { e.stopPropagation() }

const CompareBadges: Component<CompareBadgesProps> = props => (
  <div class="klinecharts-pro-compare-badges">
    <Index each={props.compares}>
      {badge => (
        <div class="compare-badge" on:mousedown={keep} on:touchstart={keep}>
          <span class="dot" style={{ 'background-color': badge().color }}/>
          <span>{badge().label}</span>
          <span class="pct" style={{ color: badge().color }}>
            {badge().pct !== undefined ? formatPct(badge().pct!) : badge().status === 'loading' ? '…' : '-'}
          </span>
          <button
            type="button"
            aria-label={`${i18n('compare_remove', props.locale)} ${badge().label}`}
            title={i18n('compare_remove', props.locale)}
            onClick={e => {
              // 남은 배지가 이 버튼을 물려받으므로 Enter로 연달아 지워지지 않게 한다
              e.currentTarget.blur()
              props.onRemoveCompare(badge().key)
            }}>×</button>
        </div>
      )}
    </Index>
  </div>
)

export default CompareBadges
