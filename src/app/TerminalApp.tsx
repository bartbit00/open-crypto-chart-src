import { Component, For, Show, batch, createEffect, createMemo, createSignal, onCleanup, onMount, untrack } from 'solid-js'
import {
  DEFAULT_CRYPTO_SYMBOLS,
  FavoriteControls,
  KLineChartPro,
  SymbolInfo,
  fetchLiveMarketSummary
} from '../index'
import { alertEngine } from '../alerts/alertEngine'
import { alertStore, TERMINAL_ALERT_PREFIX } from '../alerts/alertStore'
import type { LiveMarketSummary } from '../datafeed/MultiExchangeDatafeed'
import { binanceMiniTicker } from '../datafeed/live/binanceMiniTicker'
import { upbitLive } from '../datafeed/live/upbitLive'
import { getMarketCapability } from '../datafeed/marketCapabilities'
import { exchangeLabel } from '../datafeed/exchanges'
import { exchangeOf, normalizeTicker, toMarketKey } from '../datafeed/marketKey'
import { catalogKeyMap, getCatalogSymbols, subscribeCatalog } from '../datafeed/symbolCatalog'
import { COLOR_PRESETS } from '../plugins/colorPresets'
import { extractShareTokenFromHash } from '../plugins/shareChartHelpers'
import { DEFAULT_QUERY } from '../screener/filter'
import type { ScreenerRow } from '../screener/types'
import { isScreenerHash, parseScreenerQuery, serializeScreenerQuery } from '../screener/urlCodec'
import { BackupFile, createBackup, parseBackup, restoreBackup } from '../storage/backup'
import AlertPanel from './components/AlertPanel'
import { getAppConfig } from './config'
import ChartGrid, { PaneChangeFlags } from './components/ChartGrid'
import LayoutMenu from './components/LayoutMenu'
import ReviewBar from './components/ReviewBar'
import WatchlistPanel from './components/WatchlistPanel'
import { createReviewQueue, neighborSymbol, ReviewQueue, reviewSymbol, reviewWindow, stepReview } from './stores/reviewQueue'
import { activeGroup, hasSymbol, hydrateSymbols, loadWatchlists, saveWatchlists, toggleSymbol, WatchlistState } from './stores/watchlistStore'
import {
  addLayoutPreset,
  applyLayoutPreset,
  applyPaneChange,
  builtinPresets,
  createDebouncedSaver,
  deleteLayoutPreset,
  focusPane,
  LayoutMode,
  LayoutPreset,
  LAYOUT_PANE_COUNT,
  loadLayoutPresets,
  loadWorkspace,
  PaneState,
  renameLayoutPreset,
  samePeriod,
  saveLayoutPresets,
  saveWorkspace,
  setLayout as withLayout,
  setSync,
  SyncOptions,
  toggleMaximize,
  WorkspaceV2
} from './stores/workspaceStore'
import { createCrosshairBus } from './sync/crosshairBus'
import ScreenerView, { createScreenerSession } from './views/ScreenerView'
import { getNormalizedKey } from '../plugins/shortcutHelpers'

const STORAGE_KEY = 'open-crypto-chart-terminal'

const ALT_LAYOUTS: Record<string, LayoutMode> = { 1: '1', 2: '2h', 3: '2v', 4: '4', 5: '3', 6: '6', 8: '8' }

const FEED_LABELS = {
  live: '실시간',
  polling: '10초 갱신',
  delayed: '지연',
  connecting: '연결 중'
}

const signed = (value: number, digits = 2): string => `${value >= 0 ? '+' : ''}${value.toFixed(digits)}%`
const tone = (value: number): string => value >= 0 ? 'pos' : 'neg'

const { appTitle } = getAppConfig()

const TerminalApp: Component = () => {
  document.title = `${appTitle} — 코인 차트 터미널`
  const [ws, setWs] = createSignal<WorkspaceV2>(loadWorkspace(STORAGE_KEY))
  const [layoutEpoch, setLayoutEpoch] = createSignal(0)
  const [presets, setPresets] = createSignal<LayoutPreset[]>(loadLayoutPresets())
  const [watchlists, setWatchlists] = createSignal<WatchlistState>(loadWatchlists())
  const [catalog, setCatalog] = createSignal<SymbolInfo[]>(DEFAULT_CRYPTO_SYMBOLS)
  const [review, setReview] = createSignal<ReviewQueue | null>(null)
  let visibleSymbols: SymbolInfo[] = []

  // 좁은 화면의 시트·작도 바 상태는 저장하지 않는다. 데스크톱 설정은 그대로 남는다
  const compactQuery = window.matchMedia('(max-width: 768px)')
  const [compact, setCompact] = createSignal(compactQuery.matches)
  const [sheet, setSheet] = createSignal<'watch' | 'alerts' | 'menu' | null>(null)
  const [compactDrawingBar, setCompactDrawingBar] = createSignal(false)

  // #share= 링크는 스크리너 해시가 아니므로 차트가 먼저 열린다
  const initialQuery = parseScreenerQuery(window.location.hash)
  const screener = createScreenerSession(initialQuery ?? DEFAULT_QUERY)
  const [view, setView] = createSignal<'chart' | 'screener'>(initialQuery ? 'screener' : 'chart')
  let workspaceEl: HTMLDivElement | undefined

  alertStore.migrateV1(TERMINAL_ALERT_PREFIX)
  const [alerts, setAlerts] = createSignal(alertStore.list())
  const [alertFires, setAlertFires] = createSignal(alertStore.fires())
  const [soundOn, setSoundOn] = createSignal(alertStore.isSoundOn())
  const activeAlertCount = () => alerts().filter(a => a.status === 'active').length

  const theme = createMemo(() => ws().theme)
  const timezone = createMemo(() => ws().timezone)
  const colorPreset = createMemo(() => ws().colorPreset)
  const layout = createMemo(() => ws().layout)
  const activePaneIdx = createMemo(() => ws().activePane)
  const maximizedPane = createMemo(() => ws().maximizedPane)
  const drawingBar = createMemo(() => ws().ui.drawingBar)
  const watchlistOpen = createMemo(() => ws().ui.watchlistOpen)
  const crosshairSync = createMemo(() => ws().sync.crosshair)
  const sidebarTab = createMemo(() => ws().ui.sidebarTab)

  const workspaceSaver = createDebouncedSaver<WorkspaceV2>(value => { saveWorkspace(value) })
  createEffect(() => workspaceSaver.schedule(ws()))

  const crosshairBus = createCrosshairBus()
  createEffect(() => crosshairBus.setEnabled(crosshairSync()))

  const [summary, setSummary] = createSignal<LiveMarketSummary | null>(null)
  const [liveQuote, setLiveQuote] = createSignal<{ key: string, price: number, pct: number } | null>(null)
  const [kimpPrices, setKimpPrices] = createSignal<{ usdt?: number, btcKrw?: number, btcUsd?: number }>({})
  const [restOkAt, setRestOkAt] = createSignal(0)
  const [now, setNow] = createSignal(Date.now())

  const paneInstances: Array<KLineChartPro | null> = Array(8).fill(null)

  const paneIndices = createMemo(() => Array.from({ length: LAYOUT_PANE_COUNT[layout()] }, (_, i) => i))
  const paneKeys = createMemo(() => paneIndices().map(i => `${layoutEpoch()}:${i}`))

  const activeSymbol = createMemo(() => ws().panes[activePaneIdx()].symbol)

  const activeKey = createMemo(() => toMarketKey(activeSymbol()))

  const updateWatchlists = (next: WatchlistState) => {
    setWatchlists(next)
    saveWatchlists(next)
  }

  const favorites: FavoriteControls = {
    isFavorite: s => hasSymbol(watchlists(), s),
    toggle: s => updateWatchlists(toggleSymbol(watchlists(), s))
  }

  const favoriteKeys = createMemo(() => new Set<string>(activeGroup(watchlists()).items.map(i => i.key)))

  const openChart = () => {
    setView('chart')
    if (isScreenerHash(window.location.hash)) {
      window.history.replaceState(null, '', window.location.pathname + window.location.search)
    }
  }

  const openScreener = () => setView('screener')

  createEffect(() => {
    const screen = view() === 'screener'
    // 작업판은 띄워 둔 채 가린다. inert인 동안 차트는 키 입력·포커스를 받지 않는다
    workspaceEl?.toggleAttribute('inert', screen)
    if (!screen) return
    const hash = serializeScreenerQuery(screener.query())
    if (window.location.hash !== hash) {
      window.history.replaceState(null, '', window.location.pathname + window.location.search + hash)
    }
  })

  const pushSymbols = (indices: number[]) => {
    for (const idx of indices) {
      const chart = paneInstances[idx]
      const target = ws().panes[idx].symbol
      if (chart && toMarketKey(chart.getSymbol()) !== toMarketKey(target)) chart.setSymbol(target)
    }
  }

  const pushPeriods = (indices: number[]) => {
    for (const idx of indices) {
      const chart = paneInstances[idx]
      const target = ws().panes[idx].period
      if (chart && !samePeriod(chart.getPeriod(), target)) chart.setPeriod(target)
    }
  }

  const sideTab = () => {
    if (!compact()) return sidebarTab()
    const open = sheet()
    return open === 'watch' || open === 'alerts' ? open : null
  }
  const sideOpen = () => compact() ? sideTab() !== null : watchlistOpen()

  const openSheet = (next: 'watch' | 'alerts' | 'menu') => {
    if (next !== 'menu') openChart()
    setSheet(current => current === next ? null : next)
  }

  const selectWatchSymbol = (s: SymbolInfo) => {
    setSheet(null)
    const all = ws().sync.symbol
    setWs(w => ({ ...w, panes: w.panes.map((pane, i) => all || i === w.activePane ? { ...pane, symbol: s } : pane) }))
    pushSymbols(all ? paneIndices() : [activePaneIdx()])
  }

  const handlePaneChange = (index: number, next: PaneState, changed: PaneChangeFlags, paneTimezone: string) => {
    setWs(w => {
      const updated = applyPaneChange(w, index, next, changed)
      return changed.timezone ? { ...updated, timezone: paneTimezone } : updated
    })
    if (changed.symbol && ws().sync.symbol) pushSymbols(paneIndices())
    if (changed.period && ws().sync.period) pushPeriods(paneIndices())
  }

  const changeSync = (key: keyof SyncOptions, value: boolean) => {
    setWs(w => setSync(w, key, value))
    if (value && key === 'symbol') pushSymbols(paneIndices())
    if (value && key === 'period') pushPeriods(paneIndices())
  }

  const changeLayout = (next: LayoutMode) => setWs(w => withLayout(w, next))
  const updateUi = (patch: Partial<WorkspaceV2['ui']>) => setWs(w => ({ ...w, ui: { ...w.ui, ...patch } }))

  const updatePresets = (next: LayoutPreset[]): boolean => {
    if (!saveLayoutPresets(next)) return false
    setPresets(next)
    return true
  }

  const findPreset = (id: string): LayoutPreset | undefined =>
    [...builtinPresets(ws()), ...presets()].find(p => p.id === id)

  const loadPreset = (id: string) => {
    const preset = findPreset(id)
    if (!preset) return
    batch(() => {
      setWs(w => applyLayoutPreset(w, preset))
      setLayoutEpoch(v => v + 1)
    })
  }

  const savePreset = (name: string): boolean => {
    const next = addLayoutPreset(presets(), name, ws())
    return next !== null && updatePresets(next)
  }

  const duplicatePreset = (id: string): boolean => {
    const source = findPreset(id)
    const next = source ? addLayoutPreset(presets(), `${source.name} 복사`, source) : null
    return next !== null && updatePresets(next)
  }

  const currentBackup = (): BackupFile => {
    workspaceSaver.flush()
    return createBackup(STORAGE_KEY)
  }

  const exportBackup = () => {
    const blob = new Blob([JSON.stringify(currentBackup(), null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `open-crypto-backup-${new Date().toISOString().slice(0, 10)}.json`
    a.click()
    URL.revokeObjectURL(url)
  }

  const applyBackup = (backup: BackupFile, beforeReload?: () => void): boolean => {
    const symbols = Object.keys(backup.drawings).length
    const message = `백업(${backup.exportedAt.slice(0, 10)})을 복원할까요?\n` +
      `설정·배치·관심종목은 백업 값으로 바뀝니다.\n작도(${symbols}개 종목)·알람·지표 템플릿은 지금 것을 남긴 채 합칩니다.`
    if (!window.confirm(message)) return false
    // 복원한 값을 화면의 이전 상태가 덮지 않게 대기 중인 저장을 버리고 새로 읽는다
    workspaceSaver.cancel()
    restoreBackup(backup, STORAGE_KEY)
    beforeReload?.()
    window.location.reload()
    return true
  }

  const importBackup = async (file: File) => {
    try {
      applyBackup(parseBackup(await file.text()))
    } catch (e) {
      window.alert(e instanceof Error ? e.message : '백업을 불러오지 못했습니다')
    }
  }

  const startReview = (label: string, symbols: SymbolInfo[]) => {
    const queue = createReviewQueue('watchlist', label, symbols, activeSymbol())
    if (!queue) return
    setReview(queue)
    selectWatchSymbol(reviewSymbol(queue))
  }

  const openFromScreener = (rows: ScreenerRow[], index: number, label: string) => {
    const { start, end } = reviewWindow(rows.length, index)
    const queue = createReviewQueue(
      'screener',
      `스크리너: ${label}${start > 0 ? ` (${start + 1}–${end}위)` : ''}`,
      rows.slice(start, end).map(r => r.symbol),
      review()?.returnTo ?? activeSymbol(),
      index - start
    )
    if (!queue) return
    setReview(queue)
    openChart()
    selectWatchSymbol(reviewSymbol(queue))
  }

  const backToScreener = () => {
    screener.resume = true
    openScreener()
  }

  const closeReview = () => {
    setReview(null)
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

  onMount(() => {
    document.documentElement.setAttribute('data-theme', theme())
    const offAlerts = alertStore.subscribe(() => batch(() => {
      setAlerts(alertStore.list())
      setAlertFires(alertStore.fires())
      setSoundOn(alertStore.isSoundOn())
    }))
    // 배치를 새로 불러 패널이 모두 다시 만들어져도 리더 자리를 놓지 않는다
    const stopAlertEngine = alertEngine.start()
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

    const handleHashChange = () => {
      const query = parseScreenerQuery(window.location.hash)
      if (query) {
        batch(() => {
          screener.setQuery(query)
          screener.setPage(0)
          screener.scrollTop = 0
          openScreener()
        })
      } else if (extractShareTokenFromHash(window.location.hash)) {
        setView('chart')
      }
    }

    const handleGlobalShortcuts = (e: KeyboardEvent) => {
      if (view() === 'screener') return
      const targetEl = e.target as HTMLElement | null
      const tag = targetEl?.tagName?.toLowerCase()
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || targetEl?.isContentEditable) return

      const normKey = getNormalizedKey(e.code, e.key)
      if (e.altKey && !e.ctrlKey && !e.metaKey) {
        if (e.key === 'Enter') {
          if (!document.querySelector('.klinecharts-pro-modal')) {
            e.preventDefault()
            setWs(w => toggleMaximize(w, w.activePane))
          }
          return
        }
        if (ALT_LAYOUTS[normKey]) {
          e.preventDefault()
          changeLayout(ALT_LAYOUTS[normKey])
          return
        }
        if (normKey === 'w') {
          e.preventDefault()
          updateUi({ watchlistOpen: !watchlistOpen() })
          return
        }
      }

      if (e.key === 'Tab' && !e.altKey && !e.ctrlKey && !e.metaKey) {
        const count = paneIndices().length
        if (count > 1 && !document.querySelector('.klinecharts-pro-modal')) {
          e.preventDefault()
          setWs(w => focusPane(w, (w.activePane + 1) % count))
        }
      }
    }

    const handleCompact = (e: MediaQueryListEvent) => batch(() => {
      setCompact(e.matches)
      setSheet(null)
    })
    compactQuery.addEventListener('change', handleCompact)
    onCleanup(() => compactQuery.removeEventListener('change', handleCompact))

    window.addEventListener('keydown', handleGlobalShortcuts)
    window.addEventListener('hashchange', handleHashChange)
    window.addEventListener('pagehide', workspaceSaver.flush)
    onCleanup(() => {
      window.removeEventListener('pagehide', workspaceSaver.flush)
      workspaceSaver.flush()
      clearInterval(clock)
      offAlerts()
      stopAlertEngine()
      offMini()
      offCatalog()
      offUsdt()
      offBtc()
      window.removeEventListener('keydown', handleGlobalShortcuts)
      window.removeEventListener('hashchange', handleHashChange)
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

  const layoutMenu = () => (
    <LayoutMenu
      layout={layout()}
      sync={ws().sync}
      colorPreset={colorPreset()}
      builtins={builtinPresets(ws())}
      presets={presets()}
      onLayout={changeLayout}
      onSync={changeSync}
      onColorPreset={preset => setWs(w => ({ ...w, colorPreset: preset }))}
      onLoad={loadPreset}
      onSave={savePreset}
      onDuplicate={duplicatePreset}
      onRename={(id, name) => updatePresets(renameLayoutPreset(presets(), id, name))}
      onDelete={id => updatePresets(deleteLayoutPreset(presets(), id))}
      onExport={exportBackup}
      onImport={importBackup}
      createBackup={currentBackup}
      onRestore={applyBackup}
    />
  )
  const toggleTheme = () => setWs(w => ({ ...w, theme: w.theme === 'dark' ? 'light' : 'dark' }))

  return (
    <div
      class="oc-terminal-root"
      data-theme={theme()}
      style={{ '--oc-up': COLOR_PRESETS[colorPreset()].up, '--oc-down': COLOR_PRESETS[colorPreset()].down }}
    >
      <header class="oc-global-header">
        <div class="oc-header-left">
          <span class="oc-brand">{appTitle}</span>
          <div class="oc-layout-group" role="group" aria-label="화면 전환">
            <button type="button" classList={{ active: view() === 'chart' }} onClick={openChart}>차트 작업판</button>
            <button type="button" classList={{ active: view() === 'screener' }} onClick={openScreener}>스크리너</button>
          </div>
          {layoutMenu()}
        </div>

        <div class="oc-header-ticker">
          <span class={`live-dot ${feedStatus()}`} title="헤더 시세 수신 상태" />
          <span class="muted">{FEED_LABELS[feedStatus()]}</span>
          <span class="t-item t-main">
            <b>{activeSymbol().shortName ?? activeSymbol().ticker}</b>
            <span class="muted">{exchangeLabel(exchangeOf(activeSymbol()), activeSymbol().ticker)}</span>
            <Show when={activeQuote()} fallback={<span class="t-val">—</span>}>
              <span class="t-val">
                {activeQuote()!.price.toLocaleString(undefined, { maximumFractionDigits: activeSymbol().pricePrecision ?? 4 })} {priceUnit()}
              </span>
              <Show when={activeQuote()!.pct !== undefined}>
                <span class={tone(activeQuote()!.pct!)} title={activeSymbol().priceCurrency === 'KRW' ? '전일 대비' : '24시간 대비'}>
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
            onClick={() => updateUi({ watchlistOpen: !watchlistOpen() })}
          >
            ★ 관심종목
          </button>
          <button
            type="button"
            class="oc-chip-btn"
            onClick={toggleTheme}
          >
            {theme() === 'dark' ? '라이트' : '다크'}
          </button>
        </div>
      </header>

      <Show when={view() === 'chart' && review()}>
        <ReviewBar
          queue={review()!}
          onPrev={() => handleReviewKey('prev')}
          onNext={() => handleReviewKey('next')}
          onReturn={returnFromReview}
          onClose={closeReview}
          onScreener={backToScreener}
        />
      </Show>

      <div class="oc-main">
        <div ref={workspaceEl} class="oc-workspace" classList={{ behind: view() === 'screener' }}>
          <ChartGrid
            layout={layout()}
            paneKeys={paneKeys()}
            activePane={activePaneIdx()}
            maximizedPane={maximizedPane()}
            initialPane={idx => ws().panes[idx]}
            theme={theme()}
            timezone={timezone()}
            colorPreset={colorPreset()}
            drawingBar={compact() ? compactDrawingBar() : drawingBar()}
            storageKey={STORAGE_KEY}
            bus={crosshairBus}
            favorites={favorites}
            onReviewKey={handleReviewKey}
            onFocus={idx => setWs(w => focusPane(w, idx))}
            onToggleMaximize={idx => setWs(w => toggleMaximize(w, idx))}
            onPaneChange={handlePaneChange}
            onDrawingBarToggle={visible => compact() ? setCompactDrawingBar(visible) : updateUi({ drawingBar: visible })}
            onInstance={(idx, chart, mounted) => {
              if (mounted) paneInstances[idx] = chart
              else if (paneInstances[idx] === chart) paneInstances[idx] = null
              if (mounted && idx === 0) {
                ;(window as any).__OPEN_CRYPTO_CHART__ = chart
              }
            }}
          />

          <div class="oc-sidebar" classList={{ closed: !sideOpen() }}>
            <div class="oc-sheet-head">
              <b>{sideTab() === 'alerts' ? `알람 (${activeAlertCount()})` : '관심종목'}</b>
              <button type="button" aria-label="닫기" onClick={() => setSheet(null)}>×</button>
            </div>
            <div class="oc-side-tabs">
              <button type="button" class={sidebarTab() === 'watch' ? 'active' : ''} onClick={() => updateUi({ sidebarTab: 'watch' })}>
                ★ 관심종목
              </button>
              <button type="button" class={sidebarTab() === 'alerts' ? 'active' : ''} onClick={() => updateUi({ sidebarTab: 'alerts' })}>
                🔔 알람 ({activeAlertCount()})
              </button>
            </div>
            <WatchlistPanel
              open={sideOpen() && sideTab() === 'watch'}
              state={watchlists()}
              catalog={catalog()}
              activeSymbol={activeSymbol()}
              onChange={updateWatchlists}
              onSelect={selectWatchSymbol}
              onStartReview={startReview}
              onVisibleChange={symbols => { visibleSymbols = symbols }}
            />
            <Show when={sideOpen() && sideTab() === 'alerts'}>
              <AlertPanel
                alerts={alerts()}
                fires={alertFires()}
                soundOn={soundOn()}
                activeSymbol={activeSymbol()}
                currentPrice={activeQuote()?.price}
                catalog={catalog()}
                onSelect={selectWatchSymbol}
              />
            </Show>
          </div>
        </div>
        <Show when={view() === 'screener'}>
          <ScreenerView
            session={screener}
            favorites={favorites}
            favoriteKeys={favoriteKeys()}
            theme={theme()}
            timezone={timezone()}
            colorPreset={colorPreset()}
            onOpen={openFromScreener}
          />
        </Show>
      </div>

      <Show when={compact()}>
        <Show when={sheet()}>
          <div class="oc-backdrop" onClick={() => setSheet(null)} />
        </Show>
        <Show when={sheet() === 'menu'}>
          <div class="oc-menu-sheet" role="dialog" aria-label="메뉴">
            <div class="oc-sheet-head">
              <b>메뉴</b>
              <button type="button" aria-label="닫기" onClick={() => setSheet(null)}>×</button>
            </div>
            <Show when={view() === 'chart' && paneIndices().length > 1}>
              <div class="oc-sheet-label">보이는 차트 · 넓은 화면에서는 {paneIndices().length}분할 그대로입니다</div>
              <div class="oc-pane-picker">
                <For each={paneIndices()}>
                  {idx => (
                    <button
                      type="button"
                      classList={{ active: activePaneIdx() === idx }}
                      onClick={() => {
                        setWs(w => focusPane(w, idx))
                        setSheet(null)
                      }}
                    >
                      {idx + 1}. {ws().panes[idx].symbol.shortName ?? ws().panes[idx].symbol.ticker} {ws().panes[idx].period.text}
                    </button>
                  )}
                </For>
              </div>
            </Show>
            {layoutMenu()}
            <button type="button" class="oc-sheet-btn" onClick={toggleTheme}>
              {theme() === 'dark' ? '라이트 테마로' : '다크 테마로'}
            </button>
          </div>
        </Show>
        <nav class="oc-tabbar" aria-label="하단 메뉴">
          <button type="button" classList={{ active: view() === 'chart' && !sheet() }} onClick={() => { openChart(); setSheet(null) }}>차트</button>
          <button type="button" classList={{ active: sheet() === 'watch' }} onClick={() => openSheet('watch')}>관심종목</button>
          <button type="button" classList={{ active: sheet() === 'alerts' }} onClick={() => openSheet('alerts')}>
            알람{activeAlertCount() ? ` ${activeAlertCount()}` : ''}
          </button>
          <button type="button" classList={{ active: view() === 'screener' && !sheet() }} onClick={() => { openScreener(); setSheet(null) }}>스크리너</button>
          <button type="button" classList={{ active: sheet() === 'menu' }} onClick={() => openSheet('menu')}>메뉴</button>
        </nav>
      </Show>
    </div>
  )
}

export default TerminalApp
