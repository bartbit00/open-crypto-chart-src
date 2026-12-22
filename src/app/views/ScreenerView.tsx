import { Component, For, Show, createEffect, createMemo, createSignal, onCleanup, onMount, untrack } from 'solid-js'
import { tradfiGroupOf, TradfiGroup, TRADFI_GROUPS } from '../../search/tradfiGroups'
import { applyScreenerQuery, DEFAULT_QUERY, exportScreenerCsv } from '../../screener/filter'
import { miniBarsLoader, MiniBar } from '../../screener/miniBarsLoader'
import { applyPreset, findPreset, SCREENER_PRESETS } from '../../screener/presets'
import { screenerSource } from '../../screener/sources'
import {
  ScreenerAssetFilter, ScreenerExchange, ScreenerGridSize, ScreenerGridTf, ScreenerQuery, ScreenerResult,
  ScreenerRow, ScreenerSortKey
} from '../../screener/types'
import { serializeScreenerQuery } from '../../screener/urlCodec'
import { ColorPreset, FavoriteControls } from '../../types'
import MiniCandleCanvas from '../components/MiniCandleCanvas'
import { exchangeLabel, getExchangeAdapter, screenerExchanges } from '../../datafeed/exchanges'

const TABLE_PAGE_SIZE = 100

const GRID_SHAPES: Record<ScreenerGridSize, [number, number]> = { '2x2': [2, 2], '3x2': [3, 2], '3x3': [3, 3], '4x3': [4, 3] }

const SORT_LABELS: Record<ScreenerSortKey, string> = {
  quoteVolume24h: '24h 거래대금',
  change24hPct: '24h 등락률',
  price: '현재가',
  rangePos24h: '24h 위치',
  fundingRatePct: '펀딩비',
  openInterestUsd: '미결제약정'
}

const RANGE_FIELDS: Array<{ label: string, min: keyof ScreenerQuery, max: keyof ScreenerQuery, unit: number }> = [
  { label: '24h 거래대금 (백만 $)', min: 'minVolUsd', max: 'maxVolUsd', unit: 1e6 },
  { label: '24h 등락률 (%)', min: 'minChangePct', max: 'maxChangePct', unit: 1 },
  { label: '24h 고저 위치 (0–100%)', min: 'minRangePos', max: 'maxRangePos', unit: 1 },
  { label: '펀딩비 (%)', min: 'minFundingPct', max: 'maxFundingPct', unit: 1 },
  { label: '미결제약정 (백만 $)', min: 'minOiUsd', max: 'maxOiUsd', unit: 1e6 }
]

const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 })
const usd = (value: number | null): string => value === null ? '—' : `$${compact.format(value)}`
const signed = (value: number, digits = 2): string => `${value >= 0 ? '+' : ''}${value.toFixed(digits)}%`
const funding = (value: number | null): string => value === null ? '—' : signed(value, 4)
const tone = (value: number | null): string => value === null ? '' : value >= 0 ? 'pos' : 'neg'
const price = (row: ScreenerRow): string =>
  (row.symbol.priceCurrency === 'KRW' ? '₩' : '') + row.price.toLocaleString(undefined, { maximumFractionDigits: row.symbol.pricePrecision ?? 4 })
const nameOf = (row: ScreenerRow): string => row.symbol.shortName ?? row.symbol.ticker

/** 차트 작업판에 다녀와도 조건·페이지·스크롤이 남도록 화면 밖에서 들고 있는 상태 */
export function createScreenerSession (initial: ScreenerQuery) {
  const [query, setQuery] = createSignal<ScreenerQuery>(initial)
  const [page, setPage] = createSignal(0)
  const [data, setData] = createSignal<ScreenerResult | null>(null)
  const [filterOpen, setFilterOpen] = createSignal(false)
  return {
    query,
    setQuery,
    page,
    setPage,
    data,
    setData,
    filterOpen,
    setFilterOpen,
    scrollTop: 0,
    /** 복기에서 돌아올 때는 보던 목록 순서를 그대로 둔다 */
    resume: false
  }
}

export type ScreenerSession = ReturnType<typeof createScreenerSession>

export interface ScreenerViewProps {
  session: ScreenerSession
  favorites: FavoriteControls
  favoriteKeys: ReadonlySet<string>
  theme: string
  timezone: string
  colorPreset: ColorPreset
  onOpen: (rows: ScreenerRow[], index: number, label: string) => void
}

interface CardProps {
  row: ScreenerRow
  tf: ScreenerGridTf
  refreshKey: number
  view: ScreenerViewProps
  onOpen: () => void
}

const Star: Component<{ row: ScreenerRow, favorites: FavoriteControls }> = props => (
  <button
    type="button"
    class="star-btn"
    classList={{ on: props.favorites.isFavorite(props.row.symbol) }}
    title="관심종목"
    onClick={e => {
      e.stopPropagation()
      props.favorites.toggle(props.row.symbol)
    }}
  >★</button>
)

const MiniCard: Component<CardProps> = props => {
  const [bars, setBars] = createSignal<MiniBar[] | null>(null)
  const [failed, setFailed] = createSignal(false)
  let loadedTf: ScreenerGridTf | undefined
  // 값이 실제로 바뀔 때만 다시 받는다. props를 바로 읽으면 다른 조건 변경에도 요청이 취소·재전송된다
  const gridTf = createMemo(() => props.tf)
  const refreshKey = createMemo(() => props.refreshKey)

  createEffect(() => {
    const tf = gridTf()
    refreshKey()
    const symbol = untrack(() => props.row.symbol)
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    setFailed(false)
    if (loadedTf !== tf) setBars(null)
    miniBarsLoader.load(symbol, tf, controller.signal).then(
      next => {
        if (controller.signal.aborted) return
        loadedTf = tf
        setBars(next)
      },
      () => { if (!controller.signal.aborted) setFailed(true) }
    )
  })

  const formatTime = (timestamp: number): string => new Date(timestamp).toLocaleString('ko-KR', {
    timeZone: props.view.timezone, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false
  })

  return (
    <div
      class="sc-card"
      role="button"
      tabindex="0"
      onClick={props.onOpen}
      onKeyDown={e => { if (e.key === 'Enter' && e.target === e.currentTarget) props.onOpen() }}
    >
      <div class="sc-card-head">
        <Star row={props.row} favorites={props.view.favorites} />
        <b>{nameOf(props.row)}</b>
        <span class="sc-ko">{props.row.symbol.koName}</span>
        <span class="sc-badge">{exchangeLabel(props.row.exchange, props.row.symbol.ticker)}</span>
      </div>
      <div class="sc-card-stats">
        <b>{price(props.row)}</b>
        <span class={tone(props.row.change24hPct)}>{signed(props.row.change24hPct)}</span>
        <span class="muted">펀딩</span>
        <span class={tone(props.row.fundingRatePct)}>{funding(props.row.fundingRatePct)}</span>
      </div>
      <Show
        when={bars()}
        fallback={<div class="sc-card-empty">{failed() ? '봉을 불러오지 못했습니다' : '불러오는 중'}</div>}
      >
        <MiniCandleCanvas
          bars={bars()!}
          colorPreset={props.view.colorPreset}
          theme={props.view.theme}
          showEma={props.view.session.query().showEma}
          pricePrecision={props.row.symbol.pricePrecision}
          formatTime={formatTime}
        />
      </Show>
    </div>
  )
}

const ScreenerView: Component<ScreenerViewProps> = props => {
  const session = untrack(() => props.session)
  const query = session.query
  const [loading, setLoading] = createSignal(false)
  const [error, setError] = createSignal('')
  const [copied, setCopied] = createSignal(false)
  /** 좁은 화면에서 보조 도구를 펼쳤는지. 데스크톱은 항상 다 보인다 */
  const [tools, setTools] = createSignal(false)
  let body: HTMLDivElement | undefined
  let copiedTimer: ReturnType<typeof setTimeout> | undefined

  const rows = createMemo(() => applyScreenerQuery(session.data()?.rows ?? [], query(), props.favoriteKeys))
  const groupCounts = createMemo(() => {
    const counts = new Map<TradfiGroup, number>()
    if (query().assetClass !== 'tradfi') return counts
    const list = applyScreenerQuery(session.data()?.rows ?? [], { ...query(), tradfiGroup: undefined }, props.favoriteKeys)
    counts.set('all', list.length)
    for (const row of list) {
      const id = tradfiGroupOf(row.symbol)
      counts.set(id, (counts.get(id) ?? 0) + 1)
    }
    return counts
  })
  const pageSize = createMemo(() => {
    if (query().viewMode === 'table') return TABLE_PAGE_SIZE
    const [cols, lines] = GRID_SHAPES[query().gridSize]
    return cols * lines
  })
  const pageCount = createMemo(() => Math.max(1, Math.ceil(rows().length / pageSize())))
  const page = createMemo(() => Math.min(session.page(), pageCount() - 1))
  const pageStart = createMemo(() => page() * pageSize())
  const pageRows = createMemo(() => rows().slice(pageStart(), pageStart() + pageSize()))
  const rowByKey = createMemo(() => new Map(pageRows().map(r => [r.marketKey as string, r])))
  const pageKeys = createMemo(() => pageRows().map(r => r.marketKey as string))

  const resetPosition = (): void => {
    session.setPage(0)
    session.scrollTop = 0
    if (body) body.scrollTop = 0
  }
  /** 조건을 직접 바꾸면 프리셋 표시는 해제한다 */
  const setFilter = (patch: Partial<ScreenerQuery>): void => {
    session.setQuery(q => ({ ...q, ...patch, preset: null }))
    resetPosition()
  }
  const setView = (patch: Partial<ScreenerQuery>): void => {
    session.setQuery(q => ({ ...q, ...patch }))
    resetPosition()
  }
  const goPage = (next: number): void => {
    resetPosition()
    session.setPage(next)
  }
  const sortBy = (key: ScreenerSortKey): void => {
    setView({ sortBy: key, sortDir: query().sortBy === key && query().sortDir === 'desc' ? 'asc' : 'desc' })
  }

  const load = async (force: boolean): Promise<void> => {
    setLoading(true)
    try {
      session.setData(await screenerSource.load(force))
      setError('')
    } catch (e) {
      setError(e instanceof Error ? e.message : '시세를 받지 못했습니다')
    } finally {
      setLoading(false)
    }
  }

  onMount(() => {
    if (!session.data() || !session.resume) load(false)
    session.resume = false
    const top = session.scrollTop
    queueMicrotask(() => { if (body) body.scrollTop = top })
  })
  onCleanup(() => clearTimeout(copiedTimer))

  const label = (): string => findPreset(query().preset)?.label ?? '직접 조건'
  const open = (row: ScreenerRow): void => {
    const list = rows()
    props.onOpen(list, list.findIndex(r => r.marketKey === row.marketKey), label())
  }

  const copyLink = async (): Promise<void> => {
    const url = `${window.location.origin}${window.location.pathname}${window.location.search}${serializeScreenerQuery(query())}`
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      clearTimeout(copiedTimer)
      copiedTimer = setTimeout(() => setCopied(false), 2000)
    } catch {
      window.prompt('아래 링크를 복사해 주세요', url)
    }
  }

  const toggleExchange = (exchange: ScreenerExchange): void => {
    const on = query().exchanges.includes(exchange)
    setFilter({ exchanges: screenerExchanges().filter(e => e === exchange ? !on : query().exchanges.includes(e)) })
  }

  const activeFilters = createMemo(() =>
    RANGE_FIELDS.filter(f => query()[f.min] !== null || query()[f.max] !== null).length + (query().onlyFavorites ? 1 : 0))

  const notes = createMemo(() => {
    const q = query()
    const list: string[] = []
    const data = session.data()
    if (data?.failed.length) list.push(`${data.failed.map(e => exchangeLabel(e)).join(', ')} 시세를 받지 못해 제외했습니다`)
    if (data?.missing.length) list.push(`${data.missing.join(', ')} 미수신`)
    if (q.minOiUsd !== null || q.maxOiUsd !== null || q.sortBy === 'openInterestUsd') {
      list.push('Binance는 일괄 미결제약정이 없어 —로 표시됩니다')
    }
    if (q.minFundingPct !== null || q.maxFundingPct !== null || q.sortBy === 'fundingRatePct') {
      list.push('OKX는 일괄 펀딩비가 없어 —로 표시됩니다')
    }
    const byFunding = q.minFundingPct !== null || q.maxFundingPct !== null || q.sortBy === 'fundingRatePct'
    for (const exchange of new Set(data?.rows.map(r => r.exchange))) {
      if (q.exchanges.length > 0 && !q.exchanges.includes(exchange)) continue
      const screener = getExchangeAdapter(exchange)?.screener
      if (screener?.note) list.push(screener.note)
      if (byFunding && screener?.fundingNote) list.push(screener.fundingNote)
    }
    return list
  })

  const asOf = (): string => {
    const at = session.data()?.fetchedAt
    return at
      ? new Date(at).toLocaleTimeString('ko-KR', { timeZone: props.timezone, hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' })
      : '—'
  }

  const SortHead: Component<{ id: ScreenerSortKey }> = head => (
    <th aria-sort={query().sortBy === head.id ? (query().sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button type="button" onClick={() => sortBy(head.id)}>
        {SORT_LABELS[head.id]}{query().sortBy === head.id ? (query().sortDir === 'asc' ? ' ▲' : ' ▼') : ''}
      </button>
    </th>
  )

  return (
    <section class="oc-screener">
      <div class="sc-bar">
        <For each={SCREENER_PRESETS}>
          {p => (
            <button
              type="button"
              class="sc-chip"
              classList={{ active: query().preset === p.id }}
              onClick={() => {
                session.setQuery(q => applyPreset(q, p.id))
                resetPosition()
              }}
            >{p.label}</button>
          )}
        </For>
      </div>

      <div class="sc-bar sc-toolbar" classList={{ expanded: tools() }}>
        <input
          name="screenerSearch"
          type="search"
          class="sc-search"
          aria-label="종목 검색"
          placeholder="검색 (비트, ㅂㅌ, btc, bybit:eth)"
          maxLength={60}
          value={query().search}
          onInput={e => setView({ search: e.currentTarget.value })}
        />
        <div class="sc-group" role="group" aria-label="거래소">
          <button type="button" classList={{ active: query().exchanges.length === 0 }} onClick={() => setFilter({ exchanges: [] })}>전체</button>
          <For each={screenerExchanges()}>
            {ex => (
              <button type="button" classList={{ active: query().exchanges.includes(ex) }} onClick={() => toggleExchange(ex)}>
                {exchangeLabel(ex).split(' ')[0]}
              </button>
            )}
          </For>
        </div>
        <div class="sc-group" role="group" aria-label="자산">
          <For each={[['all', '전체'], ['crypto', '코인'], ['tradfi', 'TradFi']] as Array<[ScreenerAssetFilter, string]>}>
            {([id, text]) => (
              <button type="button" classList={{ active: query().assetClass === id }} onClick={() => setFilter({ assetClass: id, tradfiGroup: undefined })}>{text}</button>
            )}
          </For>
        </div>
        <div class="sc-group" role="group" aria-label="보기">
          <button type="button" classList={{ active: query().viewMode === 'table' }} onClick={() => setView({ viewMode: 'table' })}>표</button>
          <button type="button" classList={{ active: query().viewMode === 'grid' }} onClick={() => setView({ viewMode: 'grid' })}>차트 격자</button>
        </div>
        <button
          type="button"
          class="sc-chip"
          classList={{ active: session.filterOpen() }}
          aria-expanded={session.filterOpen()}
          onClick={() => session.setFilterOpen(v => !v)}
        >
          조건 필터{activeFilters() ? ` (${activeFilters()})` : ''} {session.filterOpen() ? '▲' : '▼'}
        </button>
        <button type="button" class="sc-chip sc-tools-toggle" aria-expanded={tools()} onClick={() => setTools(v => !v)}>
          보기 옵션 {tools() ? '▲' : '▼'}
        </button>
        <span class="sc-spacer" />
        <span class="muted sc-asof">기준 시각 {asOf()}</span>
        <button type="button" class="sc-chip" disabled={rows().length === 0} onClick={() => exportScreenerCsv(rows())}>CSV</button>
        <button type="button" class="sc-chip" onClick={copyLink}>{copied() ? '복사했습니다' : '링크 복사'}</button>
        <button type="button" class="sc-chip" disabled={loading()} onClick={() => load(true)}>{loading() ? '불러오는 중' : '새로고침'}</button>
      </div>

      <Show when={query().assetClass === 'tradfi'}>
        <div class="sc-bar sc-subgroups">
          <div class="sc-group" role="group" aria-label="TradFi 분류">
            <For each={TRADFI_GROUPS}>
              {item => (
                <button
                  type="button"
                  classList={{ active: (query().tradfiGroup ?? 'all') === item.id }}
                  aria-pressed={(query().tradfiGroup ?? 'all') === item.id}
                  onClick={() => setView({ tradfiGroup: item.id === 'all' ? undefined : item.id })}
                >
                  {item.label} <span class="muted">{groupCounts().get(item.id) ?? 0}</span>
                </button>
              )}
            </For>
          </div>
        </div>
      </Show>

      <Show when={session.filterOpen()}>
        <div class="sc-bar sc-filters">
          <For each={RANGE_FIELDS}>
            {field => {
              const input = (key: keyof ScreenerQuery, placeholder: string) => (
                <input
                  name={`screenerRange-${String(key)}`}
                  type="number"
                  step="any"
                  aria-label={`${field.label} ${placeholder}`}
                  placeholder={placeholder}
                  value={query()[key] === null ? '' : String((query()[key] as number) / field.unit)}
                  onChange={e => {
                    const raw = e.currentTarget.value
                    const value = Number(raw)
                    setFilter({ [key]: raw === '' || !Number.isFinite(value) ? null : value * field.unit })
                  }}
                />
              )
              return (
                <fieldset>
                  <legend>{field.label}</legend>
                  {input(field.min, '최소')}
                  <span>–</span>
                  {input(field.max, '최대')}
                </fieldset>
              )
            }}
          </For>
          <label class="sc-check">
            <input name="screenerOnlyFavorites" type="checkbox" checked={query().onlyFavorites} onChange={e => setFilter({ onlyFavorites: e.currentTarget.checked })} />
            관심종목만
          </label>
          <label class="sc-check">
            정렬
            <select name="screenerSortBy" onChange={e => setView({ sortBy: e.currentTarget.value as ScreenerSortKey })}>
              <For each={Object.entries(SORT_LABELS)}>
                {([id, text]) => <option value={id} selected={query().sortBy === id}>{text}</option>}
              </For>
            </select>
            <button type="button" class="sc-chip" onClick={() => setView({ sortDir: query().sortDir === 'desc' ? 'asc' : 'desc' })}>
              {query().sortDir === 'desc' ? '내림차순' : '오름차순'}
            </button>
          </label>
          <button
            type="button"
            class="sc-chip"
            onClick={() => {
              const { viewMode, gridSize, gridTf, showEma } = query()
              session.setQuery({ ...DEFAULT_QUERY, exchanges: [], viewMode, gridSize, gridTf, showEma })
              resetPosition()
            }}
          >조건 초기화</button>
        </div>
      </Show>

      <div class="sc-bar sc-status">
        <span>{label()} · <b>{rows().length}</b>종 / 전체 {session.data()?.rows.length ?? 0}종</span>
        <For each={notes()}>{note => <span class="muted">{note}</span>}</For>
        <Show when={error()}><span class="sc-error" role="alert">{error()}</span></Show>
        <span class="sc-spacer" />
        <Show when={query().viewMode === 'grid'}>
          <div class="sc-group" role="group" aria-label="격자 크기">
            <For each={Object.keys(GRID_SHAPES) as ScreenerGridSize[]}>
              {size => (
                <button type="button" classList={{ active: query().gridSize === size }} onClick={() => setView({ gridSize: size })}>
                  {size.replace('x', '×')}
                </button>
              )}
            </For>
          </div>
          <div class="sc-group" role="group" aria-label="봉 주기">
            <For each={['1h', '4h', '1d'] as ScreenerGridTf[]}>
              {tf => (
                <button type="button" classList={{ active: query().gridTf === tf }} onClick={() => session.setQuery(q => ({ ...q, gridTf: tf }))}>
                  {tf.toUpperCase()}
                </button>
              )}
            </For>
          </div>
          <button
            type="button"
            class="sc-chip"
            classList={{ active: query().showEma }}
            aria-pressed={query().showEma}
            onClick={() => session.setQuery(q => ({ ...q, showEma: !q.showEma }))}
          >EMA 20·50</button>
        </Show>
      </div>

      <div class="sc-body" ref={body} onScroll={e => { session.scrollTop = e.currentTarget.scrollTop }}>
        <Show
          when={rows().length > 0}
          fallback={
            <div class="sc-empty">
              {loading() ? '거래소 시세를 불러오는 중입니다' : session.data() ? '조건에 맞는 종목이 없습니다' : '새로고침을 눌러 다시 시도해 주세요'}
            </div>
          }
        >
          <Show
            when={query().viewMode === 'table'}
            fallback={
              <div
                class="sc-grid"
                style={{
                  'grid-template-columns': `repeat(${GRID_SHAPES[query().gridSize][0]}, minmax(0, 1fr))`,
                  '--sc-rows': String(GRID_SHAPES[query().gridSize][1])
                }}
              >
                <For each={pageKeys()}>
                  {key => {
                    const row = createMemo<ScreenerRow>(previous => rowByKey().get(key) ?? previous, rowByKey().get(key)!)
                    return (
                      <MiniCard
                        row={row()}
                        tf={query().gridTf}
                        refreshKey={session.data()?.fetchedAt ?? 0}
                        view={props}
                        onOpen={() => open(row())}
                      />
                    )
                  }}
                </For>
              </div>
            }
          >
            <table class="sc-table">
              <thead>
                <tr>
                  <th class="sc-star-col" />
                  <th class="sc-name-col">종목</th>
                  <SortHead id="price" />
                  <SortHead id="change24hPct" />
                  <SortHead id="quoteVolume24h" />
                  <SortHead id="rangePos24h" />
                  <SortHead id="fundingRatePct" />
                  <SortHead id="openInterestUsd" />
                </tr>
              </thead>
              <tbody>
                <For each={pageRows()}>
                  {row => (
                    <tr
                      tabindex="0"
                      onClick={() => open(row)}
                      onKeyDown={e => { if (e.key === 'Enter' && e.target === e.currentTarget) open(row) }}
                    >
                      <td class="sc-star-col"><Star row={row} favorites={props.favorites} /></td>
                      <td class="sc-name-col">
                        <b>{nameOf(row)}</b>
                        <span class="sc-ko">{row.symbol.koName}</span>
                        <span class="sc-badge">{exchangeLabel(row.exchange, row.symbol.ticker)}{row.assetClass === 'tradfi' ? ' · TradFi' : ''}</span>
                      </td>
                      <td>{price(row)}</td>
                      <td class={tone(row.change24hPct)}>{signed(row.change24hPct)}</td>
                      <td>{usd(row.quoteVolume24h)}</td>
                      <td>
                        <Show when={row.rangePos24h !== null} fallback="—">
                          <span class="sc-gauge" title={`저가 ${row.low24h} · 고가 ${row.high24h}`}>
                            <i style={{ left: `${row.rangePos24h}%` }} />
                          </span>
                          <span class="sc-gauge-num">{Math.round(row.rangePos24h!)}%</span>
                        </Show>
                      </td>
                      <td class={tone(row.fundingRatePct)}>{funding(row.fundingRatePct)}</td>
                      <td>{usd(row.openInterestUsd)}</td>
                    </tr>
                  )}
                </For>
              </tbody>
            </table>
          </Show>
        </Show>
      </div>

      <div class="sc-bar sc-pager">
        <button type="button" class="sc-chip" disabled={page() === 0} onClick={() => goPage(page() - 1)}>◀ 이전</button>
        <span>{page() + 1} / {pageCount()} 페이지</span>
        <button type="button" class="sc-chip" disabled={page() >= pageCount() - 1} onClick={() => goPage(page() + 1)}>다음 ▶</button>
      </div>
    </section>
  )
}

export default ScreenerView
