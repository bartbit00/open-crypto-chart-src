import { Component, For, Show, createEffect, createMemo, createSignal, onCleanup, onMount, untrack } from 'solid-js'
import {
  DEFAULT_CRYPTO_SYMBOLS,
  FavoriteControls,
  KLineChartPro,
  MultiExchangeDatafeed,
  Period,
  SymbolInfo,
  fetchLiveMarketSummary,
  loadWorkspaceState,
  saveWorkspaceState
} from '../index'
import type { LiveMarketSummary } from '../datafeed/MultiExchangeDatafeed'
import { binanceMiniTicker } from '../datafeed/live/binanceMiniTicker'
import { upbitLive } from '../datafeed/live/upbitLive'
import { getMarketCapability } from '../datafeed/marketCapabilities'
import { exchangeOf, normalizeTicker, toMarketKey } from '../datafeed/marketKey'
import { catalogKeyMap, getCatalogSymbols, subscribeCatalog } from '../datafeed/symbolCatalog'
import ReviewBar from './components/ReviewBar'
import WatchlistPanel, { EXCHANGE_LABELS } from './components/WatchlistPanel'
import { createReviewQueue, neighborSymbol, ReviewQueue, reviewSymbol, stepReview } from './stores/reviewQueue'
import { hasSymbol, hydrateSymbols, loadWatchlists, saveWatchlists, toggleSymbol, WatchlistState } from './stores/watchlistStore'
import { getNormalizedKey } from '../plugins/shortcutHelpers'

type LayoutMode = '1' | '2h' | '2v' | '4'

const STORAGE_KEY = 'open-crypto-chart-terminal'

const DEFAULT_PERIODS: Period[] = [
  { multiplier: 15, timespan: 'minute', text: '15m' },
  { multiplier: 4, timespan: 'hour', text: '4H' },
  { multiplier: 1, timespan: 'hour', text: '1H' },
  { multiplier: 1, timespan: 'day', text: '1D' }
]

const FEED_LABELS = {
  live: '실시간',
  polling: '10초 갱신',
  delayed: '지연',
  connecting: '연결 중'
}

const signed = (value: number, digits = 2): string => `${value >= 0 ? '+' : ''}${value.toFixed(digits)}%`
const tone = (value: number): string => value >= 0 ? 'pos' : 'neg'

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
  favorites: FavoriteControls
  onReviewKey: (action: 'prev' | 'next' | 'exit') => boolean
}

const ChartPane: Component<ChartPaneProps> = props => {
  let containerRef: HTMLDivElement | undefined
  let chartInstance: KLineChartPro | null = null

  onMount(() => {
    if (!containerRef) return
    // 구독 상태는 패널별이고, 조회 캐시·진행 중 요청·실시간 소켓은 모듈 전체가 공유한다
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
      favorites: props.favorites,
      onReviewKey: props.onReviewKey,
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
  const [watchlists, setWatchlists] = createSignal<WatchlistState>(loadWatchlists())
  const [catalog, setCatalog] = createSignal<SymbolInfo[]>(DEFAULT_CRYPTO_SYMBOLS)
  const [review, setReview] = createSignal<ReviewQueue | null>(null)
  let visibleSymbols: SymbolInfo[] = []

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

  const [summary, setSummary] = createSignal<LiveMarketSummary | null>(null)
  const [liveQuote, setLiveQuote] = createSignal<{ key: string, price: number, pct: number } | null>(null)
  const [kimpPrices, setKimpPrices] = createSignal<{ usdt?: number, btcKrw?: number, btcUsd?: number }>({})
  const [restOkAt, setRestOkAt] = createSignal(0)
  const [now, setNow] = createSignal(Date.now())

  const paneInstances: Array<KLineChartPro | null> = [null, null, null, null]

  const paneIndices = createMemo(() => {
    const l = layout()
    if (l === '1') return [0]
    if (l === '2h' || l === '2v') return [0, 1]
    return [0, 1, 2, 3]
  })

  const activeSymbol = createMemo(() => paneSymbols()[activePaneIdx()] ?? DEFAULT_CRYPTO_SYMBOLS[0])

  const activeKey = createMemo(() => toMarketKey(activeSymbol()))

  const updateWatchlists = (next: WatchlistState) => {
    setWatchlists(next)
    saveWatchlists(next)
  }

  const favorites: FavoriteControls = {
    isFavorite: s => hasSymbol(watchlists(), s),
    toggle: s => updateWatchlists(toggleSymbol(watchlists(), s))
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

  const startReview = (label: string, symbols: SymbolInfo[]) => {
    const queue = createReviewQueue('watchlist', label, symbols, activeSymbol())
    if (!queue) return
    setReview(queue)
    selectWatchSymbol(reviewSymbol(queue))
    setTimeout(() => window.dispatchEvent(new Event('resize')), 30)
  }

  const closeReview = () => {
    setReview(null)
    setTimeout(() => window.dispatchEvent(new Event('resize')), 30)
  }

  const returnFromReview = () => {
    const queue = review()
    if (!queue) return
    selectWatchSymbol(queue.returnTo)
    closeReview()
  }

  const handleReviewKey = (action: 'prev' | 'next' | 'exit'): boolean => {
    const queue = review()
    if (action === 'exit') {
      if (!queue) return false
      closeReview()
      return true
    }
    const delta = action === 'prev' ? -1 : 1
    if (queue) {
      const next = stepReview(queue, delta)
      if (next !== queue) {
        setReview(next)
        selectWatchSymbol(reviewSymbol(next))
      }
      return true
    }
    const symbol = neighborSymbol(visibleSymbols, activeSymbol(), delta)
    if (symbol) selectWatchSymbol(symbol)
    return true
  }

  // 분할 수를 줄이면 활성 패널 번호를 범위 안으로
  createEffect(() => {
    const last = paneIndices().length - 1
    if (activePaneIdx() > last) setActivePaneIdx(last)
  })

  onMount(() => {
    document.documentElement.setAttribute('data-theme', theme())
    const clock = setInterval(() => setNow(Date.now()), 2000)
    const offMini = binanceMiniTicker.subscribe(rows => {
      for (const row of rows) {
        const key = `BINANCE_PERP:${row.symbol}`
        if (row.symbol === 'BTCUSDT') setKimpPrices(prev => ({ ...prev, btcUsd: row.price }))
        if (key === activeKey()) setLiveQuote({ key, price: row.price, pct: row.changePct })
      }
    })
    const offCatalog = subscribeCatalog(symbols => {
      setCatalog(symbols)
      const hydrated = hydrateSymbols(watchlists(), catalogKeyMap(symbols))
      if (hydrated !== watchlists()) updateWatchlists(hydrated)
    })
    getCatalogSymbols().catch(() => {})
    const offUsdt = upbitLive.subscribeTicker('KRW-USDT', t => setKimpPrices(prev => ({ ...prev, usdt: t.price })))
    const offBtc = upbitLive.subscribeTicker('KRW-BTC', t => setKimpPrices(prev => ({ ...prev, btcKrw: t.price })))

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
      clearInterval(clock)
      offMini()
      offCatalog()
      offUsdt()
      offBtc()
      window.removeEventListener('keydown', handleGlobalShortcuts)
    })
  })

  createEffect(() => {
    const key = activeKey()
    const sym = untrack(activeSymbol)
    const ex = exchangeOf(sym)
    let cancelled = false
    setRestOkAt(0)

    // 선택 종목이 실시간 스트림이면 REST는 펀딩·환율 확인용으로만 30초마다 부른다
    const streamed = ex === 'BINANCE_PERP' || ex === 'UPBIT_KRW'
    const cached = ex === 'BINANCE_PERP' ? binanceMiniTicker.getTicker(normalizeTicker(sym.ticker)) : undefined
    setLiveQuote(cached ? { key, price: cached.price, pct: cached.changePct } : null)

    const offTicker = ex === 'UPBIT_KRW' || sym.ticker.startsWith('KIMP:')
      ? upbitLive.subscribeTicker(
        ex === 'UPBIT_KRW' ? normalizeTicker(sym.ticker) : `KRW-${sym.ticker.split(':')[1]}`,
        t => {
          if (ex === 'UPBIT_KRW') setLiveQuote({ key, price: t.price, pct: t.changePct })
        }
      )
      : undefined

    let pending = false
    const refresh = async (skipPrice: boolean) => {
      if (pending) return
      pending = true
      try {
        const next = await fetchLiveMarketSummary(sym, { skipPrice })
        if (cancelled) return
        // 같은 종목이면 이번에 못 받은 항목은 이전 값을 유지한다 (끊김은 상태 표시가 알린다)
        setSummary(prev => prev?.marketKey === next.marketKey
          ? { ...prev, ...Object.fromEntries(Object.entries(next).filter(([, v]) => v !== undefined)) as LiveMarketSummary }
          : next)
        if (next.lastPrice !== undefined) setRestOkAt(Date.now())
      } catch {
        // 다음 주기에 재시도. 상태 표시는 지연으로 바뀐다
      } finally {
        pending = false
      }
    }
    refresh(false)
    const timer = setInterval(() => refresh(ex === 'BINANCE_PERP'), streamed ? 30_000 : 10_000)

    onCleanup(() => {
      cancelled = true
      clearInterval(timer)
      offTicker?.()
    })
  })

  createEffect(() => {
    document.documentElement.setAttribute('data-theme', theme())
  })

  const activeSummary = () => {
    const s = summary()
    return s?.marketKey === activeKey() ? s : null
  }
  const activeQuote = () => {
    const live = liveQuote()
    if (live?.key === activeKey()) return { price: live.price, pct: live.pct as number | undefined }
    const rest = activeSummary()
    return rest?.lastPrice === undefined ? null : { price: rest.lastPrice, pct: rest.change24hPct }
  }
  const priceUnit = () => {
    const s = activeSymbol()
    const unit = s.priceCurrency ?? (exchangeOf(s) === 'UPBIT_KRW' ? 'KRW' : 'USDT')
    return unit === 'RATIO' ? '' : unit
  }
  const fxRate = () => summary()?.fx.rate ?? null
  const usdtKimp = () => {
    const rate = fxRate()
    const { usdt } = kimpPrices()
    return rate && usdt ? ((usdt / rate) - 1) * 100 : summary()?.usdtKimpPct
  }
  const btcKimp = () => {
    const rate = fxRate()
    const { btcKrw, btcUsd } = kimpPrices()
    return rate && btcKrw && btcUsd ? ((btcKrw / (btcUsd * rate)) - 1) * 100 : summary()?.btcKimpPct
  }

  const feedStatus = (): keyof typeof FEED_LABELS => {
    const at = now()
    const ex = exchangeOf(activeSymbol())
    const stream = ex === 'BINANCE_PERP' ? binanceMiniTicker : (ex === 'UPBIT_KRW' ? upbitLive : null)
    if (stream) {
      const status = stream.status()
      if (status === 'connecting') return 'connecting'
      return status === 'open' && at - stream.lastMessageAt() < 10_000 ? 'live' : 'delayed'
    }
    if (!restOkAt()) return 'connecting'
    return at - restOkAt() < 25_000 ? 'polling' : 'delayed'
  }

  const countdownText = () => {
    const nxt = activeSummary()?.nextFundingTime
    if (!nxt) return ''
    const diff = Math.max(0, nxt - now())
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
          <span class={`live-dot ${feedStatus()}`} title="헤더 시세 수신 상태" />
          <span class="muted">{FEED_LABELS[feedStatus()]}</span>
          <span class="t-item">
            <b>{activeSymbol().shortName ?? activeSymbol().ticker}</b>
            <span class="muted">{EXCHANGE_LABELS[exchangeOf(activeSymbol())]}</span>
            <Show when={activeQuote()} fallback={<span class="t-val">—</span>}>
              <span class="t-val">
                {activeQuote()!.price.toLocaleString(undefined, { maximumFractionDigits: activeSymbol().pricePrecision ?? 4 })} {priceUnit()}
              </span>
              <Show when={activeQuote()!.pct !== undefined}>
                <span class={tone(activeQuote()!.pct!)} title={exchangeOf(activeSymbol()) === 'UPBIT_KRW' ? '전일 대비' : '24시간 대비'}>
                  {signed(activeQuote()!.pct!)}
                </span>
              </Show>
            </Show>
          </span>
          <Show when={getMarketCapability(activeSymbol()).funding}>
            <span class="t-item">
              펀딩
              <Show when={activeSummary()?.fundingRatePct !== undefined} fallback={<b>—</b>}>
                <b class={tone(activeSummary()!.fundingRatePct!)}>{activeSummary()!.fundingRatePct!.toFixed(4)}%</b>
              </Show>
              <Show when={countdownText()}>
                <span class="muted">({countdownText()})</span>
              </Show>
            </span>
          </Show>
          <span class="t-item">
            <Show when={fxRate() !== null} fallback={<span class="muted">{summary() ? '환율 미수신' : '환율 —'}</span>}>
              환율 <b>{Math.round(fxRate()!).toLocaleString()}원</b>
              <Show when={summary()?.fx.status === 'cached'}>
                <span class="muted">(이전 값)</span>
              </Show>
            </Show>
          </span>
          <Show when={usdtKimp() !== undefined}>
            <span class="t-item">테더김프 <b class={tone(usdtKimp()!)}>{usdtKimp()!.toFixed(2)}%</b></span>
          </Show>
          <Show when={btcKimp() !== undefined}>
            <span class="t-item">BTC김프 <b class={tone(btcKimp()!)}>{btcKimp()!.toFixed(2)}%</b></span>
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

      <Show when={review()}>
        <ReviewBar
          queue={review()!}
          onPrev={() => handleReviewKey('prev')}
          onNext={() => handleReviewKey('next')}
          onReturn={returnFromReview}
          onClose={closeReview}
        />
      </Show>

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
                favorites={favorites}
                onReviewKey={handleReviewKey}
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

        <WatchlistPanel
          open={watchlistOpen()}
          state={watchlists()}
          catalog={catalog()}
          activeSymbol={activeSymbol()}
          onChange={updateWatchlists}
          onSelect={selectWatchSymbol}
          onStartReview={startReview}
          onVisibleChange={symbols => { visibleSymbols = symbols }}
        />
      </div>
    </div>
  )
}

export default TerminalApp
