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
import { binanceMiniTicker } from '../datafeed/live/binanceMiniTicker'
import { upbitLive } from '../datafeed/live/upbitLive'
import { getMarketCapability } from '../datafeed/marketCapabilities'
import { exchangeOf, MarketExchange, normalizeTicker, toMarketKey } from '../datafeed/marketKey'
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

const EXCHANGE_LABELS: Record<MarketExchange, string> = {
  BINANCE_PERP: 'Binance 선물',
  BINANCE_SPOT: 'Binance 현물',
  BYBIT_PERP: 'Bybit 선물',
  OKX_PERP: 'OKX 선물',
  UPBIT_KRW: '업비트',
  SYNTHETIC: '합성'
}

const FEED_LABELS = {
  live: '실시간',
  polling: '10초 갱신',
  delayed: '지연',
  connecting: '연결 중'
}

const PERP_WATCH_TICKERS = new Set(
  DEFAULT_CRYPTO_SYMBOLS.filter(s => s.exchange === 'BINANCE_PERP').map(s => s.ticker)
)

const signed = (value: number, digits = 2): string => `${value >= 0 ? '+' : ''}${value.toFixed(digits)}%`
const tone = (value: number): string => value >= 0 ? 'pos' : 'neg'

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

  const [summary, setSummary] = createSignal<LiveMarketSummary | null>(null)
  const [liveQuote, setLiveQuote] = createSignal<{ key: string, price: number, pct: number } | null>(null)
  const [kimpPrices, setKimpPrices] = createSignal<{ usdt?: number, btcKrw?: number, btcUsd?: number }>({})
  const [restOkAt, setRestOkAt] = createSignal(0)
  const [now, setNow] = createSignal(Date.now())
  const [watchTickers, setWatchTickers] = createSignal<Record<string, { price: number, pct: number }>>({})

  const paneInstances: Array<KLineChartPro | null> = [null, null, null, null]

  const paneIndices = createMemo(() => {
    const l = layout()
    if (l === '1') return [0]
    if (l === '2h' || l === '2v') return [0, 1]
    return [0, 1, 2, 3]
  })

  const activeSymbol = createMemo(() => paneSymbols()[activePaneIdx()] ?? DEFAULT_CRYPTO_SYMBOLS[0])

  const activeKey = createMemo(() => toMarketKey(activeSymbol()))

  const toggleFav = (s: SymbolInfo, e: MouseEvent) => {
    e.stopPropagation()
    const key = toMarketKey(s)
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
      return DEFAULT_CRYPTO_SYMBOLS.filter(s => favSet.has(toMarketKey(s)))
    }
    if (tab === 'futures') {
      return DEFAULT_CRYPTO_SYMBOLS.filter(s => s.exchange === 'BINANCE_PERP' || s.exchange === 'BINANCE_SPOT')
    }
    if (tab === 'synthetic') {
      return DEFAULT_CRYPTO_SYMBOLS.filter(s => s.exchange === 'SYNTHETIC')
    }
    return DEFAULT_CRYPTO_SYMBOLS.filter(s => s.exchange === 'BYBIT_PERP' || s.exchange === 'OKX_PERP' || s.exchange === 'UPBIT_KRW')
  })

  onMount(() => {
    document.documentElement.setAttribute('data-theme', theme())
    const clock = setInterval(() => setNow(Date.now()), 2000)
    const offMini = binanceMiniTicker.subscribe(rows => {
      const changes: Record<string, { price: number, pct: number }> = {}
      for (const row of rows) {
        const key = `BINANCE_PERP:${row.symbol}`
        if (PERP_WATCH_TICKERS.has(row.symbol)) changes[key] = { price: row.price, pct: row.changePct }
        if (row.symbol === 'BTCUSDT') setKimpPrices(prev => ({ ...prev, btcUsd: row.price }))
        if (key === activeKey()) setLiveQuote({ key, price: row.price, pct: row.changePct })
      }
      if (Object.keys(changes).length > 0) setWatchTickers(prev => ({ ...prev, ...changes }))
    })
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
                  const isFav = () => favKeys().includes(toMarketKey(sym))
                  const isSelected = () => toMarketKey(activeSymbol()) === toMarketKey(sym)
                  const tick = () => watchTickers()[toMarketKey(sym)]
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
