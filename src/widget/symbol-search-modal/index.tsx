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

import { Component, For, createEffect, createSignal, createResource, Show } from 'solid-js'

import { Modal, List, Input } from '../../component'

import i18n from '../../i18n'

import { SymbolInfo, Datafeed, FavoriteControls } from '../../types'
import { exchangeLabel, getExchangeAdapter } from '../../datafeed/exchanges'
import { exchangeOf, toMarketKey } from '../../datafeed/marketKey'
import { isTradfi, matchesCategory, SearchCategory, SEARCH_CATEGORIES } from '../../search/symbolSearch'
import { matchesTradfiGroup, TradfiGroup, TRADFI_GROUPS } from '../../search/tradfiGroups'

const badgeOf = (symbol: SymbolInfo): string => {
  const exchange = exchangeOf(symbol)
  return getExchangeAdapter(exchange)?.badge?.(symbol.ticker) ?? exchangeLabel(exchange, symbol.ticker)
}

export interface SymbolSearchModalProps {
  locale: string
  datafeed: Datafeed
  initialQuery?: string
  favorites?: FavoriteControls
  onSymbolSelected: (symbol: SymbolInfo) => void
  onClose: () => void
}

const SymbolSearchModal: Component<SymbolSearchModalProps> = props => {
  const [value, setValue] = createSignal(props.initialQuery ?? '')
  const [activeIndex, setActiveIndex] = createSignal(0)

  const [category, setCategory] = createSignal<SearchCategory>('all')

  const [group, setGroup] = createSignal<TradfiGroup>('all')

  const [symbolList] = createResource(
    () => ({ query: value(), category: category(), group: category() === 'tradfi' ? group() : 'all' as TradfiGroup }),
    async source => {
      const items = await props.datafeed.searchSymbols(source.query, { category: source.category, tradfiGroup: source.group })
      // 분류를 모르는 외부 datafeed를 위해 한 번 더 거른다
      return items.filter(s => matchesCategory(s, source.category) && matchesTradfiGroup(s, source.group))
    }
  )

  createEffect(() => {
    void symbolList()
    setActiveIndex(0)
  })

  const selectIndex = (idx: number) => {
    const items = symbolList() ?? []
    const item = items[idx]
    if (!item) return
    props.onSymbolSelected(item)
    props.onClose()
  }

  return (
    <Modal
      title={i18n('symbol_search', props.locale)}
      width={460}
      onClose={props.onClose}>
      <Input
        name="symbolSearchQuery"
        class="klinecharts-pro-symbol-search-modal-input"
        placeholder={i18n('symbol_code', props.locale)}
        autoFocus={true}
        suffix={
          <svg viewBox="0 0 1024 1024">
            <path d="M945.066667 898.133333l-189.866667-189.866666c55.466667-64 87.466667-149.333333 87.466667-241.066667 0-204.8-168.533333-373.333333-373.333334-373.333333S96 264.533333 96 469.333333 264.533333 842.666667 469.333333 842.666667c91.733333 0 174.933333-34.133333 241.066667-87.466667l189.866667 189.866667c6.4 6.4 14.933333 8.533333 23.466666 8.533333s17.066667-2.133333 23.466667-8.533333c8.533333-12.8 8.533333-34.133333-2.133333-46.933334zM469.333333 778.666667C298.666667 778.666667 160 640 160 469.333333S298.666667 160 469.333333 160 778.666667 298.666667 778.666667 469.333333 640 778.666667 469.333333 778.666667z"/>
          </svg>
        }
        value={value()}
        onKeyDown={e => {
          if (e.isComposing) return
          const items = symbolList() ?? []
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            if (items.length > 0) setActiveIndex(i => Math.min(items.length - 1, i + 1))
          } else if (e.key === 'ArrowUp') {
            e.preventDefault()
            if (items.length > 0) setActiveIndex(i => Math.max(0, i - 1))
          } else if (e.key === 'Enter') {
            e.preventDefault()
            selectIndex(activeIndex())
          } else if (e.key === 'Escape') {
            e.preventDefault()
            props.onClose()
          }
        }}
        onChange={v => {
          const va = `${v}`
          setValue(va)
        }}/>
      <div class="klinecharts-pro-symbol-search-modal-chips">
        <For each={SEARCH_CATEGORIES}>
          {chip => (
            <button type="button" class={category() === chip.id ? 'active' : ''} onClick={() => setCategory(chip.id)}>
              {chip.label}
            </button>
          )}
        </For>
      </div>
      <Show when={category() === 'tradfi'}>
        <div class="klinecharts-pro-symbol-search-modal-chips sub" role="group" aria-label="TradFi 분류">
          <For each={TRADFI_GROUPS}>
            {chip => (
              <button type="button" class={group() === chip.id ? 'active' : ''} aria-pressed={group() === chip.id} onClick={() => setGroup(chip.id)}>
                {chip.label}
              </button>
            )}
          </For>
        </div>
      </Show>
      <List
        class="klinecharts-pro-symbol-search-modal-list"
        loading={symbolList.loading}
        dataSource={symbolList() ?? []}
        renderItem={(symbol: SymbolInfo) => {
          const isActive = () => (symbolList() ?? [])[activeIndex()]?.ticker === symbol.ticker &&
            (symbolList() ?? [])[activeIndex()]?.exchange === symbol.exchange
          const starred = () => props.favorites?.isFavorite(symbol) === true
          return (
            <li
              class={isActive() ? 'active' : ''}
              onClick={() => {
                props.onSymbolSelected(symbol)
                props.onClose()
              }}>
              <div>
                <Show when={props.favorites}>
                  <button
                    type="button"
                    class={`star ${starred() ? 'on' : ''}`}
                    title={starred() ? '관심종목에서 빼기' : '관심종목에 담기'}
                    data-key={toMarketKey(symbol)}
                    onClick={e => {
                      e.stopPropagation()
                      props.favorites!.toggle(symbol)
                    }}
                  >★</button>
                </Show>
                <Show when={symbol.logo}>
                  <img alt="symbol" src={symbol.logo}/>
                </Show>
                <span title={symbol.name ?? ''}>{symbol.shortName ?? symbol.ticker}{`${symbol.name ? `(${symbol.name})` : ''}`}</span>
              </div>
              <div class="badges">
                <Show when={isTradfi(symbol) && symbol.type === 'futures'}>
                  <em class="tradfi">무기한 가격</em>
                </Show>
                <em>{badgeOf(symbol)}</em>
              </div>
            </li>
          )
        }}>
      </List>
    </Modal>
  )
}

export default SymbolSearchModal
