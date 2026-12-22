import { Component, For, Show, createEffect, createMemo, createSignal, onCleanup } from 'solid-js'
import { SymbolInfo } from '../../types'
import { exchangeLabel } from '../../datafeed/exchanges'
import { DEFAULT_CRYPTO_SYMBOLS } from '../../datafeed/defaultSymbols'
import { HubRows, tickerHub } from '../../datafeed/live/tickerHub'
import { exchangeOf, MarketExchange, MarketKey, toMarketKey } from '../../datafeed/marketKey'
import { isTradfi, rankSymbols } from '../../search/symbolSearch'
import {
  activeGroup, addSymbol, createGroup, deleteGroup, moveSymbol, renameGroup, setActiveGroup,
  sortSymbols, SortMode, toggleSymbol, WatchlistState
} from '../stores/watchlistStore'

const labelOf = (s: SymbolInfo): string => exchangeLabel(exchangeOf(s), s.ticker)

type WatchTab = 'fav' | 'futures' | 'synthetic' | 'multi'

const TABS: Array<{ id: WatchTab, label: string }> = [
  { id: 'fav', label: '★ 관심' },
  { id: 'futures', label: '선물' },
  { id: 'synthetic', label: '김프·갭' },
  { id: 'multi', label: '타거래소' }
]

const inTab = (tab: Exclude<WatchTab, 'fav'>, exchange: MarketExchange): boolean => {
  if (tab === 'synthetic') return exchange === 'SYNTHETIC'
  const binance = exchange === 'BINANCE_PERP' || exchange === 'BINANCE_SPOT'
  return tab === 'futures' ? binance : !binance && exchange !== 'SYNTHETIC'
}

export interface WatchlistPanelProps {
  open: boolean
  state: WatchlistState
  catalog: SymbolInfo[]
  activeSymbol: SymbolInfo
  onChange: (next: WatchlistState) => void
  onSelect: (symbol: SymbolInfo) => void
  onStartReview: (label: string, symbols: SymbolInfo[]) => void
  /** 화면에 보이는 순서. `[` `]` 순회에 쓴다 */
  onVisibleChange: (symbols: SymbolInfo[]) => void
}

const WatchlistPanel: Component<WatchlistPanelProps> = props => {
  const [tab, setTab] = createSignal<WatchTab>('fav')
  const [sort, setSort] = createSignal<SortMode>('manual')
  const [ticks, setTicks] = createSignal<HubRows>({})
  const [query, setQuery] = createSignal('')
  const [nameEdit, setNameEdit] = createSignal<{ mode: 'new' | 'rename', value: string } | null>(null)

  const group = createMemo(() => activeGroup(props.state))

  const baseSymbols = createMemo(() => {
    const current = tab()
    if (current === 'fav') return group().items.map(i => i.symbol)
    return DEFAULT_CRYPTO_SYMBOLS.filter(s => inTab(current, exchangeOf(s)))
  })
  const visible = createMemo(() => sortSymbols(baseSymbols(), sort(), ticks()))
  createEffect(() => props.onVisibleChange(visible()))

  const watchedKeys = createMemo(() => props.open ? baseSymbols().map(toMarketKey).sort().join(' ') : '')
  createEffect(() => {
    const keys = watchedKeys()
    if (!keys) return
    onCleanup(tickerHub.watch(keys.split(' ') as MarketKey[], rows => setTicks(prev => ({ ...prev, ...rows }))))
  })

  const results = createMemo(() => query().trim() ? rankSymbols(query(), props.catalog).slice(0, 8) : [])
  const isFav = (s: SymbolInfo): boolean => group().items.some(i => i.key === toMarketKey(s))

  const add = (s: SymbolInfo): void => {
    props.onChange(addSymbol(props.state, s))
    setQuery('')
  }

  const submitName = (): void => {
    const edit = nameEdit()
    if (!edit) return
    props.onChange(edit.mode === 'new'
      ? createGroup(props.state, edit.value)
      : renameGroup(props.state, group().id, edit.value))
    setNameEdit(null)
  }

  const removeGroup = (): void => {
    if (window.confirm(`'${group().name}' 묶음을 삭제할까요?`)) props.onChange(deleteGroup(props.state, group().id))
  }

  return (
    <Show when={props.open}>
      <aside class="oc-watchlist">
        <div class="wl-tabs">
          <For each={TABS}>
            {t => <button type="button" class={tab() === t.id ? 'active' : ''} onClick={() => setTab(t.id)}>{t.label}</button>}
          </For>
        </div>

        <Show when={tab() === 'fav'}>
          <div class="wl-tools">
            <Show
              when={nameEdit()}
              fallback={
                <>
                  <select name="watchlistGroup" aria-label="관심 묶음" onChange={e => props.onChange(setActiveGroup(props.state, e.currentTarget.value))}>
                    <For each={props.state.groups}>
                      {g => <option value={g.id} selected={g.id === group().id}>{g.name} ({g.items.length})</option>}
                    </For>
                  </select>
                  <button type="button" title="새 묶음" onClick={() => setNameEdit({ mode: 'new', value: '' })}>＋</button>
                  <button type="button" title="이름 변경" onClick={() => setNameEdit({ mode: 'rename', value: group().name })}>✎</button>
                  <button type="button" title="묶음 삭제" disabled={props.state.groups.length <= 1} onClick={removeGroup}>🗑</button>
                </>
              }
            >
              <input
                name="watchlistGroupName"
                aria-label="묶음 이름"
                ref={el => setTimeout(() => el.focus())}
                placeholder="묶음 이름"
                value={nameEdit()!.value}
                onInput={e => setNameEdit({ mode: nameEdit()!.mode, value: e.currentTarget.value })}
                onKeyDown={e => {
                  if (e.isComposing) return
                  if (e.key === 'Enter') submitName()
                  if (e.key === 'Escape') setNameEdit(null)
                }}
              />
              <button type="button" onClick={submitName}>저장</button>
              <button type="button" onClick={() => setNameEdit(null)}>취소</button>
            </Show>
          </div>
          <div class="wl-tools">
            <input
              name="watchlistSymbolSearch"
              aria-label="종목 추가 검색"
              placeholder="종목 추가 (예: 테슬라, bybit:eth)"
              value={query()}
              onInput={e => setQuery(e.currentTarget.value)}
              onKeyDown={e => {
                if (e.isComposing) return
                if (e.key === 'Enter' && results()[0]) add(results()[0])
                if (e.key === 'Escape') setQuery('')
              }}
            />
          </div>
          <Show when={results().length > 0}>
            <div class="wl-results">
              <For each={results()}>
                {s => (
                  <button type="button" disabled={isFav(s)} onClick={() => add(s)}>
                    <span>{s.shortName ?? s.ticker}</span>
                    <span class="wl-ex">{labelOf(s)}{isFav(s) ? ' · 추가됨' : ''}</span>
                  </button>
                )}
              </For>
            </div>
          </Show>
        </Show>

        <div class="wl-tools">
          <select name="watchlistSort" aria-label="정렬" value={sort()} onChange={e => setSort(e.currentTarget.value as SortMode)}>
            <option value="manual">내 순서</option>
            <option value="price">가격순</option>
            <option value="pct">24h 등락률순</option>
          </select>
          <button
            type="button"
            class="wl-review"
            disabled={visible().length === 0}
            onClick={() => props.onStartReview(tab() === 'fav' ? group().name : TABS.find(t => t.id === tab())!.label, visible())}
          >
            ▶ 연속 복기
          </button>
        </div>

        <div class="wl-list">
          <Show when={visible().length === 0}>
            <div class="wl-empty">담은 종목이 없습니다</div>
          </Show>
          <For each={visible()}>
            {(sym, index) => {
              const key = toMarketKey(sym)
              const tick = () => ticks()[key]
              const move = (delta: -1 | 1, e: MouseEvent) => {
                e.stopPropagation()
                props.onChange(moveSymbol(props.state, key, delta))
              }
              return (
                <div class={`wl-row ${toMarketKey(props.activeSymbol) === key ? 'selected' : ''}`} onClick={() => props.onSelect(sym)}>
                  <div class="wl-left">
                    <button
                      type="button"
                      class={`star-btn ${isFav(sym) ? 'on' : ''}`}
                      onClick={e => {
                        e.stopPropagation()
                        props.onChange(toggleSymbol(props.state, sym))
                      }}
                    >★</button>
                    <div>
                      <div class="wl-sym">{sym.shortName ?? sym.ticker}</div>
                      <div class="wl-ex">{labelOf(sym)}{isTradfi(sym) ? ' · TradFi' : ''}</div>
                    </div>
                  </div>
                  <div class="wl-right">
                    <Show when={tick()} fallback={<span class="wl-ex">—</span>}>
                      <div class="wl-px">
                        {tick()!.price.toLocaleString(undefined, { maximumFractionDigits: sym.pricePrecision ?? 4 })}
                        {exchangeOf(sym) === 'SYNTHETIC' && sym.priceCurrency === '%' ? '%' : ''}
                      </div>
                      <Show
                        when={exchangeOf(sym) !== 'SYNTHETIC'}
                        fallback={<div class="wl-ex">{sym.priceCurrency === 'bps' ? 'bps' : sym.priceCurrency === '%' ? '김프' : '비율'}</div>}
                      >
                        <div class={`wl-pct ${tick()!.pct24h >= 0 ? 'pos' : 'neg'}`}>
                          {tick()!.pct24h >= 0 ? '+' : ''}{tick()!.pct24h.toFixed(2)}%
                        </div>
                      </Show>
                    </Show>
                  </div>
                  <Show when={tab() === 'fav' && sort() === 'manual'}>
                    <div class="wl-move">
                      <button type="button" title="위로" disabled={index() === 0} onClick={e => move(-1, e)}>▲</button>
                      <button type="button" title="아래로" disabled={index() === visible().length - 1} onClick={e => move(1, e)}>▼</button>
                    </div>
                  </Show>
                </div>
              )
            }}
          </For>
        </div>
      </aside>
    </Show>
  )
}

export default WatchlistPanel
