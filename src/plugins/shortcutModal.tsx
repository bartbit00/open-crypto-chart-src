import { Component, For, Show, createMemo, createSignal, onCleanup, onMount } from 'solid-js'
import { Period } from '../types'
import { SHORTCUT_GROUPS, parseQuickPeriodInput } from './shortcutHelpers'

export interface ShortcutHelpModalProps {
  onClose: () => void
}

export const ShortcutHelpModal: Component<ShortcutHelpModalProps> = props => {
  let searchInputRef: HTMLInputElement | undefined
  const [query, setQuery] = createSignal('')

  onMount(() => {
    requestAnimationFrame(() => searchInputRef?.focus())
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        props.onClose()
      }
    }
    window.addEventListener('keydown', handleKey, true)
    onCleanup(() => window.removeEventListener('keydown', handleKey, true))
  })

  const filteredGroups = createMemo(() => {
    const q = query().trim().toLowerCase()
    if (!q) return SHORTCUT_GROUPS
    return SHORTCUT_GROUPS
      .map(group => ({
        ...group,
        items: group.items.filter(
          item =>
            item.description.toLowerCase().includes(q) ||
            item.keys.some(k => k.toLowerCase().includes(q)) ||
            group.title.toLowerCase().includes(q)
        )
      }))
      .filter(group => group.items.length > 0)
  })

  return (
    <div class="klinecharts-pro-modal klinecharts-pro-shortcut-backdrop" onClick={props.onClose}>
      <div class="klinecharts-pro-shortcut-modal" onClick={e => e.stopPropagation()}>
        <div class="shortcut-modal-header">
          <div class="title-wrap">
            <span class="title">⌨ 키보드 단축키</span>
            <span class="subtitle">한/영 상태·macOS Option(Alt) 관계없이 물리 키 기준으로 동작합니다</span>
          </div>
          <button type="button" class="close-btn" aria-label="닫기" onClick={props.onClose} title="닫기 (Esc)">×</button>
        </div>

        <div class="shortcut-search-bar">
          <input
            ref={searchInputRef}
            name="shortcutSearch"
            aria-label="단축키 또는 기능 검색"
            type="text"
            placeholder="단축키 또는 기능 검색 (예: 수평선, 리플레이, 줌, Alt)..."
            value={query()}
            onInput={e => setQuery(e.currentTarget.value)}
          />
          <Show when={query().length > 0}>
            <button type="button" class="clear-btn" onClick={() => setQuery('')}>지우기</button>
          </Show>
        </div>

        <div class="shortcut-groups-grid">
          <For each={filteredGroups()} fallback={<div class="shortcut-empty">일치하는 단축키가 없습니다.</div>}>
            {group => (
              <section class="shortcut-group-card">
                <h4>{group.title}</h4>
                <ul>
                  <For each={group.items}>
                    {item => (
                      <li>
                        <span class="desc">{item.description}</span>
                        <span class="keys">
                          <For each={item.keys}>
                            {(k, idx) => (
                              <>
                                <Show when={idx() > 0}>
                                  <span class="plus">+</span>
                                </Show>
                                <kbd>{k}</kbd>
                              </>
                            )}
                          </For>
                        </span>
                      </li>
                    )}
                  </For>
                </ul>
              </section>
            )}
          </For>
        </div>
      </div>
    </div>
  )
}

export interface QuickPeriodHudProps {
  value: string
  availablePeriods: Period[]
  onConfirm: (period: Period) => void
  onCancel: () => void
}

export const QuickPeriodHud: Component<QuickPeriodHudProps> = props => {
  const parsed = createMemo(() => parseQuickPeriodInput(props.value, props.availablePeriods))

  return (
    <div class="klinecharts-pro-quick-period-hud" onMouseDown={e => e.stopPropagation()}>
      <div class="hud-title">빠른 시간봉 전환</div>
      <div class="hud-value">{props.value}</div>
      <div class={`hud-preview ${parsed() ? 'valid' : 'invalid'}`}>
        {parsed() ? `→ ${parsed()!.label} · Enter 확정` : '예: 5, 15, 60(1시간), 240(4시간), 1d, 1w, 1M'}
      </div>
      <div class="hud-actions">
        <Show when={parsed()}>
          <button
            type="button"
            class="confirm-btn"
            onClick={() => props.onConfirm(parsed()!.period)}
          >
            전환 (Enter)
          </button>
        </Show>
        <button type="button" class="cancel-btn" onClick={props.onCancel}>취소 (Esc)</button>
      </div>
    </div>
  )
}
