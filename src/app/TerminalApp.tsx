import { Component, For, Show, createEffect, createMemo, createSignal, onCleanup, onMount, untrack } from 'solid-js'
import {
  DEFAULT_CRYPTO_SYMBOLS,
  KLineChartPro,
  MultiExchangeDatafeed,
  Period,
  SymbolInfo,
  fetchLiveMarketSummary,
  loadWorkspaceState,
  saveWorkspaceState
} from '../index'
import type { LiveMarketSummary } from '../datafeed/MultiExchangeDatafeed'
import { getNormalizedKey } from '../plugins/shortcutHelpers'

type LayoutMode = '1' | '2h' | '2v' | '4'
type WatchTab = 'fav' | 'futures' | 'synthetic' | 'multi'

const STORAGE_KEY = 'open-crypto-chart-terminal'
const FAV_STORAGE_KEY = 'open-crypto-chart-favs'

const DEFAULT_PERIODS: Period[] = [
  { multiplier: 15, timespan: 'minute', text: '15m' },
  { multiplier: 4, timespan: 'hour', text: '4H' },
  { multiplier: 1, timespan: 'hour', text: '1H' },
  { multiplier: 1, timespan: 'day', text: '1D' }
]

const DEFAULT_FAVS = [
  'BINANCE_PERP:BTCUSDT',
  'BINANCE_PERP:ETHUSDT',
  'BINANCE_PERP:SOLUSDT',
  'SYNTHETIC:KIMP:BTC',
  'SYNTHETIC:RATIO:ETHBTC'
]

function symbolKey (s: Pick<SymbolInfo, 'exchange' | 'ticker'>): string {
  return `${s.exchange ?? 'BINANCE_PERP'}:${s.ticker}`
}

function loadFavorites (): string[] {
  try {
    const raw = localStorage.getItem(FAV_STORAGE_KEY)
    if (!raw) return DEFAULT_FAVS
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) && parsed.length > 0 ? parsed : DEFAULT_FAVS
  } catch {
    return DEFAULT_FAVS
  }
}

interface ChartPaneProps {
  paneIndex: number
  isActive: boolean
  initialSymbol: SymbolInfo
  initialPeriod: Period
  theme: string
  mainIndicators: string[]
  subIndicators: string[]
  onFocus: () => void
  onInstanceReady: (chart: KLineChartPro) => void
  onWorkspaceChange?: (symbol: SymbolInfo, period: Period, main: string[], sub: string[]) => void
}

const ChartPane: Component<ChartPaneProps> = props => {
  let containerRef: HTMLDivElement | undefined
  let chartInstance: KLineChartPro | null = null

  onMount(() => {
    if (!containerRef) return
    const datafeed = new MultiExchangeDatafeed()
    chartInstance = new KLineChartPro({
      container: containerRef,
      theme: props.theme,
      locale: 'ko-KR',
      timezone: 'Asia/Seoul',
      drawingBarVisible: props.paneIndex === 0,
      symbol: props.initialSymbol,
      period: props.initialPeriod,
      mainIndicators: props.mainIndicators,
      subIndicators: props.subIndicators,
      datafeed,
      storageKey: STORAGE_KEY,
      watermark: '<span class="oc-watermark">OPEN CRYPTO TERMINAL</span>',
      referral: {
        enabled: true,
        defaultMargin: 10000,
        defaultLeverage: 5,
        defaultMonthlyTurnover: 30
      },
      onWorkspaceChange: (st) => {
        untrack(() => {
          props.onWorkspaceChange?.(st.symbol, st.period, st.mainIndicators, Object.keys(st.subIndicators))
        })
      }
    })
    props.onInstanceReady(chartInstance)
  })

  onCleanup(() => {
    chartInstance?.destroy()
    chartInstance = null
  })

  createEffect(() => {
    chartInstance?.setTheme(props.theme)
  })

  return (
    <div
      class={`oc-pane ${props.isActive ? 'active' : ''}`}
      onMouseDown={props.onFocus}
    >
      <div ref={containerRef} class="oc-pane-inner" />
    </div>
  )
}

const TerminalApp: Component = () => {
  const saved = loadWorkspaceState(STORAGE_KEY)
  const [theme, setTheme] = createSignal(saved?.theme ?? 'dark')
  const [layout, setLayout] = createSignal<LayoutMode>('1')
  const [syncSymbol, setSyncSymbol] = createSignal(true)
  const [activePaneIdx, setActivePaneIdx] = createSignal(0)
  const [watchlistOpen, setWatchlistOpen] = createSignal(true)
  const [watchTab, setWatchTab] = createSignal<WatchTab>('futures')
  const [favKeys, setFavKeys] = createSignal<string[]>(loadFavorites())

  const [paneSymbols, setPaneSymbols] = createSignal<SymbolInfo[]>([
    saved?.symbol ?? DEFAULT_CRYPTO_SYMBOLS[0],
    saved?.symbol ?? DEFAULT_CRYPTO_SYMBOLS[0],
    saved?.symbol ?? DEFAULT_CRYPTO_SYMBOLS[0],
    saved?.symbol ?? DEFAULT_CRYPTO_SYMBOLS[0]
  ])
  const [panePeriods, setPanePeriods] = createSignal<Period[]>([
    saved?.period ?? DEFAULT_PERIODS[0],
    DEFAULT_PERIODS[1],
    DEFAULT_PERIODS[2],
    DEFAULT_PERIODS[3]
  ])
  const [mainIndicators, setMainIndicators] = createSignal<string[]>(saved?.mainIndicators ?? ['WYCKOFF_STRUCT'])
  const [subIndicators, setSubIndicators] = createSignal<string[]>(saved?.subIndicators ?? ['VOL'])

  const [summary, setSummary] = createSignal<LiveMarketSummary>({ usdKrw: 1350 })
  const [watchTickers, setWatchTickers] = createSignal<Record<string, { price: number, pct: number }>>({})

  const paneInstances: Array<KLineChartPro | null> = [null, null, null, null]

  const paneIndices = createMemo(() => {
    const l = layout()
    if (l === '1') return [0]
    if (l === '2h' || l === '2v') return [0, 1]
    return [0, 1, 2, 3]
  })

  const activeSymbol = createMemo(() => paneSymbols()[activePaneIdx()] ?? DEFAULT_CRYPTO_SYMBOLS[0])

  const toggleFav = (s: SymbolInfo, e: MouseEvent) => {
    e.stopPropagation()
    const key = symbolKey(s)
    const cur = favKeys()
    const next = cur.includes(key) ? cur.filter(k => k !== key) : [...cur, key]
    setFavKeys(next)
    try {
      localStorage.setItem(FAV_STORAGE_KEY, JSON.stringify(next))
    } catch {}
  }

  const selectWatchSymbol = (s: SymbolInfo) => {
    if (syncSymbol()) {
      setPaneSymbols([s, s, s, s])
      for (const idx of paneIndices()) {
        paneInstances[idx]?.setSymbol(s)
      }
    } else {
      const idx = activePaneIdx()
      const next = [...paneSymbols()]
      next[idx] = s
      setPaneSymbols(next)
      paneInstances[idx]?.setSymbol(s)
    }
  }

  const filteredWatchSymbols = createMemo(() => {
    const tab = watchTab()
    if (tab === 'fav') {
      const favSet = new Set(favKeys())
      return DEFAULT_CRYPTO_SYMBOLS.filter(s => favSet.has(symbolKey(s)))
    }
    if (tab === 'futures') {
      return DEFAULT_CRYPTO_SYMBOLS.filter(s => s.exchange === 'BINANCE_PERP' || s.exchange === 'BINANCE_SPOT')
    }
    if (tab === 'synthetic') {
      return DEFAULT_CRYPTO_SYMBOLS.filter(s => s.exchange === 'SYNTHETIC')
    }
    return DEFAULT_CRYPTO_SYMBOLS.filter(s => s.exchange === 'BYBIT_PERP' || s.exchange === 'OKX_PERP' || s.exchange === 'UPBIT_KRW')
  })

  const refreshLiveHeader = async () => {
    try {
      const [sum, binanceRes] = await Promise.all([
        fetchLiveMarketSummary(activeSymbol()),
        fetch('https://fapi.binance.com/fapi/v1/ticker/24hr').then(r => r.json()).catch(() => [])
      ])
      setSummary(sum)
      if (Array.isArray(binanceRes)) {
        const map: Record<string, { price: number, pct: number }> = {}
        for (const t of binanceRes) {
          map[`BINANCE_PERP:${t.symbol}`] = {
            price: parseFloat(t.lastPrice),
            pct: parseFloat(t.priceChangePercent)
          }
        }
        setWatchTickers(map)
      }
    } catch {
      // ignore
    }
  }

  onMount(() => {
    document.documentElement.setAttribute('data-theme', theme())
    refreshLiveHeader()
    const timer = setInterval(refreshLiveHeader, 12000)

    const handleGlobalShortcuts = (e: KeyboardEvent) => {
      const targetEl = e.target as HTMLElement | null
      const tag = targetEl?.tagName?.toLowerCase()
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || targetEl?.isContentEditable) return

      const normKey = getNormalizedKey(e.code, e.key)
      if (e.altKey && !e.ctrlKey && !e.metaKey) {
        if (normKey === '1') {
          e.preventDefault()
          setLayout('1')
          setActivePaneIdx(0)
          setTimeout(() => window.dispatchEvent(new Event('resize')), 30)
          return
        }
        if (normKey === '2') {
          e.preventDefault()
          setLayout('2h')
          setTimeout(() => window.dispatchEvent(new Event('resize')), 30)
          return
        }
        if (normKey === '3') {
          e.preventDefault()
          setLayout('2v')
          setTimeout(() => window.dispatchEvent(new Event('resize')), 30)
          return
        }
        if (normKey === '4') {
          e.preventDefault()
          setLayout('4')
          setTimeout(() => window.dispatchEvent(new Event('resize')), 30)
          return
        }
        if (normKey === 'w') {
          e.preventDefault()
          setWatchlistOpen(v => !v)
          setTimeout(() => window.dispatchEvent(new Event('resize')), 50)
          return
        }
      }

      if (e.key === 'Tab' && !e.altKey && !e.ctrlKey && !e.metaKey) {
        const count = paneIndices().length
        if (count > 1 && !document.querySelector('.klinecharts-pro-modal')) {
          e.preventDefault()
          setActivePaneIdx(i => (i + 1) % count)
        }
      }
    }

    window.addEventListener('keydown', handleGlobalShortcuts)
    onCleanup(() => {
      clearInterval(timer)
      window.removeEventListener('keydown', handleGlobalShortcuts)
    })
  })

  createEffect(() => {
    void activeSymbol()
    refreshLiveHeader()
  })

  createEffect(() => {
    document.documentElement.setAttribute('data-theme', theme())
  })

  const countdownText = () => {
    const nxt = summary().nextFundingTime
    if (!nxt) return ''
    const diff = Math.max(0, nxt - Date.now())
    const hrs = Math.floor(diff / 3600000)
    const mins = Math.floor((diff % 3600000) / 60000)
    return `${hrs}h ${String(mins).padStart(2, '0')}m`
  }

  return (
    <div class="oc-terminal-root" data-theme={theme()}>
      <header class="oc-global-header">
        <div class="oc-header-left">
          <span class="oc-brand">OPEN CRYPTO</span>
          <div class="oc-layout-group" title="화면 분할">
            <button type="button" class={layout() === '1' ? 'active' : ''} onClick={() => { setLayout('1'); setActivePaneIdx(0) }}>1</button>
            <button type="button" class={layout() === '2h' ? 'active' : ''} onClick={() => setLayout('2h')}>2◫</button>
            <button type="button" class={layout() === '2v' ? 'active' : ''} onClick={() => setLayout('2v')}>2⊟</button>
            <button type="button" class={layout() === '4' ? 'active' : ''} onClick={() => setLayout('4')}>4⊞</button>
          </div>
          <Show when={layout() !== '1'}>
            <button
              type="button"
              class={`oc-chip-btn ${syncSymbol() ? 'active' : ''}`}
              onClick={() => setSyncSymbol(!syncSymbol())}
              title="켜면 관심종목 선택 시 모든 분할 차트 종목이 함께 바뀝니다"
            >
              종목 동기화
            </button>
          </Show>
        </div>

        <div class="oc-header-ticker">
          <span class="live-dot" title="실시간 데이터 연결" />
          <span class="t-item">
            <b>{activeSymbol().shortName ?? activeSymbol().ticker}</b>
            <Show
              when={!activeSymbol().ticker.startsWith('KIMP:')}
              fallback={
                <Show when={summary().btcKimpPct !== undefined}>
                  <span class={(summary().btcKimpPct ?? 0) >= 0 ? 'pos' : 'neg'}>
                    BTC 기준 {(summary().btcKimpPct ?? 0) >= 0 ? '+' : ''}{(summary().btcKimpPct ?? 0).toFixed(2)}%
                  </span>
                </Show>
              }
            >
              <Show when={summary().lastPrice !== undefined}>
                <span class="t-val">{summary().lastPrice?.toLocaleString()}</span>
                <span class={(summary().change24hPct ?? 0) >= 0 ? 'pos' : 'neg'}>
                  {(summary().change24hPct ?? 0) >= 0 ? '+' : ''}{(summary().change24hPct ?? 0).toFixed(2)}%
                </span>
              </Show>
            </Show>
          </span>
          <Show when={summary().fundingRatePct !== undefined}>
            <span class="t-item">
              펀딩 <b class={(summary().fundingRatePct ?? 0) >= 0 ? 'pos' : 'neg'}>{(summary().fundingRatePct ?? 0).toFixed(4)}%</b>
              <Show when={countdownText()}>
                <span class="muted">({countdownText()})</span>
              </Show>
            </span>
          </Show>
          <span class="t-item">환율 <b>{Math.round(summary().usdKrw).toLocaleString()}원</b></span>
          <Show when={summary().usdtKimpPct !== undefined}>
            <span class="t-item">테더김프 <b class={(summary().usdtKimpPct ?? 0) >= 0 ? 'pos' : 'neg'}>{(summary().usdtKimpPct ?? 0).toFixed(2)}%</b></span>
          </Show>
          <Show when={summary().btcKimpPct !== undefined}>
            <span class="t-item">BTC김프 <b class={(summary().btcKimpPct ?? 0) >= 0 ? 'pos' : 'neg'}>{(summary().btcKimpPct ?? 0).toFixed(2)}%</b></span>
          </Show>
        </div>

        <div class="oc-header-right">
          <button
            type="button"
            class={`oc-chip-btn ${watchlistOpen() ? 'active' : ''}`}
            onClick={() => {
              setWatchlistOpen(!watchlistOpen())
              setTimeout(() => window.dispatchEvent(new Event('resize')), 50)
            }}
          >
            ★ 관심종목
          </button>
          <button
            type="button"
            class="oc-chip-btn"
            onClick={() => setTheme(theme() === 'dark' ? 'light' : 'dark')}
          >
            {theme() === 'dark' ? '라이트' : '다크'}
          </button>
        </div>
      </header>

      <div class="oc-workspace">
        <div class={`oc-chart-grid layout-${layout()}`}>
          <For each={paneIndices()}>
            {idx => (
              <ChartPane
                paneIndex={idx}
                isActive={activePaneIdx() === idx}
                initialSymbol={paneSymbols()[idx]}
                initialPeriod={panePeriods()[idx]}
                theme={theme()}
                mainIndicators={mainIndicators()}
                subIndicators={subIndicators()}
                onFocus={() => setActivePaneIdx(idx)}
                onInstanceReady={chart => {
                  paneInstances[idx] = chart
                  if (idx === 0) {
                    ;(window as any).__OPEN_CRYPTO_CHART__ = chart
                  }
                }}
                onWorkspaceChange={(sym, per, main, sub) => {
                  const nextSyms = [...paneSymbols()]
                  nextSyms[idx] = sym
                  setPaneSymbols(nextSyms)
                  const nextPers = [...panePeriods()]
                  nextPers[idx] = per
                  setPanePeriods(nextPers)
                  if (idx === 0) {
                    setMainIndicators(main)
                    setSubIndicators(sub)
                    saveWorkspaceState(STORAGE_KEY, {
                      symbol: sym,
                      period: per,
                      mainIndicators: main,
                      subIndicators: sub,
                      theme: theme()
                    })
                  }
                }}
              />
            )}
          </For>
        </div>

        <Show when={watchlistOpen()}>
          <aside class="oc-watchlist">
            <div class="wl-tabs">
              <button type="button" class={watchTab() === 'fav' ? 'active' : ''} onClick={() => setWatchTab('fav')}>★ 즐겨찾기</button>
              <button type="button" class={watchTab() === 'futures' ? 'active' : ''} onClick={() => setWatchTab('futures')}>선물</button>
              <button type="button" class={watchTab() === 'synthetic' ? 'active' : ''} onClick={() => setWatchTab('synthetic')}>김프·갭</button>
              <button type="button" class={watchTab() === 'multi' ? 'active' : ''} onClick={() => setWatchTab('multi')}>타거래소</button>
            </div>
            <div class="wl-list">
              <For each={filteredWatchSymbols()}>
                {sym => {
                  const isFav = () => favKeys().includes(symbolKey(sym))
                  const isSelected = () => symbolKey(activeSymbol()) === symbolKey(sym)
                  const tick = () => watchTickers()[symbolKey(sym)]
                  return (
                    <div
                      class={`wl-row ${isSelected() ? 'selected' : ''}`}
                      onClick={() => selectWatchSymbol(sym)}
                    >
                      <div class="wl-left">
                        <button type="button" class={`star-btn ${isFav() ? 'on' : ''}`} onClick={e => toggleFav(sym, e)}>★</button>
                        <div>
                          <div class="wl-sym">{sym.shortName ?? sym.ticker}</div>
                          <div class="wl-ex">{sym.exchange}</div>
                        </div>
                      </div>
                      <div class="wl-right">
                        <Show when={tick()} fallback={<span class="wl-ex">열기</span>}>
                          <div class="wl-px">{tick()!.price.toLocaleString()}</div>
                          <div class={`wl-pct ${tick()!.pct >= 0 ? 'pos' : 'neg'}`}>
                            {tick()!.pct >= 0 ? '+' : ''}{tick()!.pct.toFixed(2)}%
                          </div>
                        </Show>
                      </div>
                    </div>
                  )
                }}
              </For>
            </div>
          </aside>
        </Show>
      </div>
    </div>
  )
}

export default TerminalApp
