import { Component, For, Show, createMemo, createSignal, onCleanup } from 'solid-js'
import { alertStore, AlertDirection, AlertFireLog, AlertRepeat, AlertV2, isValidAlertPrice } from '../../alerts/alertStore'
import { trendlinePriceAt } from '../../alerts/lineValue'
import { exchangeOf, toMarketKey } from '../../datafeed/marketKey'
import { catalogKeyMap } from '../../datafeed/symbolCatalog'
import { rankSymbols } from '../../search/symbolSearch'
import { SymbolInfo } from '../../types'
import TelegramSettings from './TelegramSettings'
import { exchangeLabel } from '../../datafeed/exchanges'

type Filter = 'active' | 'symbol' | 'history'

const DIRECTION_LABELS: Record<AlertDirection, string> = {
  cross_up: '위로 돌파',
  cross_down: '아래로 이탈',
  cross_any: '닿음(양방향)'
}

const STATUS_LABELS = { active: '', triggered: '발동됨', paused: '일시정지' }

const price = (value: number): string => value.toLocaleString(undefined, { maximumFractionDigits: 8 })

const stamp = (at: number): string => new Date(at).toLocaleString('ko-KR', {
  month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
})

const permissionState = (): string => typeof Notification === 'undefined' ? 'unsupported' : Notification.permission

export interface AlertPanelProps {
  alerts: AlertV2[]
  fires: AlertFireLog[]
  soundOn: boolean
  activeSymbol: SymbolInfo
  currentPrice?: number
  catalog: SymbolInfo[]
  onSelect: (symbol: SymbolInfo) => void
}

const AlertPanel: Component<AlertPanelProps> = props => {
  const [filter, setFilter] = createSignal<Filter>('active')
  const [permission, setPermission] = createSignal(permissionState())
  const [picked, setPicked] = createSignal<SymbolInfo | null>(null)
  const [query, setQuery] = createSignal('')
  const [targetInput, setTargetInput] = createSignal('')
  const [direction, setDirection] = createSignal<AlertDirection>('cross_any')
  const [repeat, setRepeat] = createSignal<AlertRepeat>('once')
  const [note, setNote] = createSignal('')
  const [error, setError] = createSignal('')
  const [now, setNow] = createSignal(Date.now())
  const clock = setInterval(() => setNow(Date.now()), 2000)
  onCleanup(() => clearInterval(clock))

  const formSymbol = createMemo(() => picked() ?? props.activeSymbol)
  const results = createMemo(() => query().trim() ? rankSymbols(query(), props.catalog).slice(0, 6) : [])
  const symbolMap = createMemo(() => catalogKeyMap(props.catalog))
  const activeKey = createMemo(() => toMarketKey(props.activeSymbol))

  const rows = createMemo(() => {
    if (filter() === 'active') return props.alerts.filter(a => a.status !== 'triggered')
    if (filter() === 'symbol') return props.alerts.filter(a => a.symbolKey === activeKey())
    return props.alerts.filter(a => a.status === 'triggered')
  })

  const symbolOf = (symbolKey: string, ticker: string): SymbolInfo =>
    symbolMap().get(symbolKey as ReturnType<typeof toMarketKey>) ??
    { ticker, exchange: symbolKey.slice(0, symbolKey.indexOf(':')) }

  const label = (symbolKey: string, ticker: string): string => symbolOf(symbolKey, ticker).shortName ?? ticker

  const lineText = (alert: AlertV2): string => {
    const value = trendlinePriceAt(alert.trendline!, now())
    if (value === null) return '지금 시각에는 선 가격 없음'
    const digits = symbolMap().get(alert.symbolKey as ReturnType<typeof toMarketKey>)?.pricePrecision
    return `현재 선 가격 ${value.toLocaleString(undefined, { maximumFractionDigits: digits ?? (Math.abs(value) >= 1 ? 4 : 8) })}`
  }

  const lineKind = (alert: AlertV2): string => {
    const line = alert.trendline!
    const bound = line.channelBound === 'upper' ? '채널 상단' : line.channelBound === 'lower' ? '채널 하단' : '추세선'
    return `${bound}${line.scale === 'log' ? ' · 로그' : ''}`
  }

  const requestPermission = () => {
    if (typeof Notification === 'undefined') return
    Notification.requestPermission().then(setPermission).catch(() => {})
  }

  const submit = (e: Event) => {
    e.preventDefault()
    const symbol = formSymbol()
    const target = parseFloat(targetInput())
    if (!isValidAlertPrice(toMarketKey(symbol), target)) {
      setError('목표가를 확인해 주세요')
      return
    }
    alertStore.addAlert({ symbol, direction: direction(), targetPrice: target, repeat: repeat(), note: note() })
    if (permissionState() === 'default') requestPermission()
    setError('')
    setTargetInput('')
    setNote('')
  }

  return (
    <div class="oc-alerts">
      <div class="al-head">
        <div class="al-row">
          <button type="button" disabled={permission() !== 'default'} onClick={requestPermission}>
            {permission() === 'granted'
              ? '브라우저 알림 허용됨'
              : permission() === 'denied'
                ? '알림 차단됨 (브라우저 설정에서 해제)'
                : permission() === 'unsupported' ? '알림 미지원 브라우저' : '브라우저 알림 허용'}
          </button>
          <button type="button" aria-pressed={props.soundOn} onClick={() => alertStore.setSoundOn(!props.soundOn)}>
            소리 {props.soundOn ? 'ON' : 'OFF'}
          </button>
        </div>
        <div class="al-limit">
          브라우저 창이 열려 있을 때만 울립니다 · 탭 절전 해제 권장
          <br />
          브라우저를 닫아도 받으려면 배치 메뉴의 GitHub 동기화 + GitHub Actions(무료 5분 주기)를 연결하세요
        </div>
        <TelegramSettings />
      </div>

      <form class="al-form" onSubmit={submit}>
        <div class="al-row">
          <b class="al-sym">{formSymbol().shortName ?? formSymbol().ticker}</b>
          <span class="al-muted">{exchangeLabel(exchangeOf(formSymbol()), formSymbol().ticker)}</span>
          <Show when={picked()}>
            <button type="button" onClick={() => setPicked(null)}>현재 종목</button>
          </Show>
        </div>
        <input name="alertSymbolSearch" aria-label="다른 종목 검색" placeholder="다른 종목 검색" value={query()} onInput={e => setQuery(e.currentTarget.value)} />
        <Show when={results().length > 0}>
          <div class="al-results">
            <For each={results()}>
              {s => (
                <button type="button" onClick={() => { setPicked(s); setQuery('') }}>
                  <span>{s.shortName ?? s.ticker}</span>
                  <span class="al-muted">{exchangeLabel(exchangeOf(s), s.ticker)}</span>
                </button>
              )}
            </For>
          </div>
        </Show>
        <input
          name="alertTargetPrice"
          type="number"
          step="any"
          aria-label="목표가"
          placeholder={!picked() && props.currentPrice !== undefined ? `목표가 (현재 ${price(props.currentPrice)})` : '목표가'}
          value={targetInput()}
          onInput={e => setTargetInput(e.currentTarget.value)}
        />
        <div class="al-row">
          <select name="alertDirection" aria-label="조건" value={direction()} onChange={e => setDirection(e.currentTarget.value as AlertDirection)}>
            <For each={Object.entries(DIRECTION_LABELS)}>
              {([value, text]) => <option value={value} selected={value === direction()}>{text}</option>}
            </For>
          </select>
          <select name="alertRepeat" aria-label="횟수" value={repeat()} onChange={e => setRepeat(e.currentTarget.value as AlertRepeat)}>
            <option value="once">한 번만</option>
            <option value="every">매번</option>
          </select>
        </div>
        <input name="alertNote" aria-label="메모" placeholder="메모 (선택)" maxLength={80} value={note()} onInput={e => setNote(e.currentTarget.value)} />
        <button type="submit" class="al-submit">알람 만들기</button>
        <Show when={error()}><div class="al-error">{error()}</div></Show>
      </form>

      <div class="al-filters">
        <button type="button" class={filter() === 'active' ? 'active' : ''} onClick={() => setFilter('active')}>활성</button>
        <button type="button" class={filter() === 'symbol' ? 'active' : ''} onClick={() => setFilter('symbol')}>현재 종목</button>
        <button type="button" class={filter() === 'history' ? 'active' : ''} onClick={() => setFilter('history')}>발동 기록</button>
      </div>

      <div class="al-list">
        <Show when={rows().length === 0 && (filter() !== 'history' || props.fires.length === 0)}>
          <div class="al-empty">{filter() === 'history' ? '발동 기록이 없습니다' : '알람이 없습니다'}</div>
        </Show>
        <For each={rows()}>
          {alert => (
            <div class={`al-item ${alert.status}`}>
              <div class="al-info">
                <button type="button" class="al-link" onClick={() => props.onSelect(symbolOf(alert.symbolKey, alert.ticker))}>
                  {label(alert.symbolKey, alert.ticker)}
                </button>
                <span class="al-muted"> {exchangeLabel(alert.exchange, alert.ticker)}</span>
                <div>
                  <span class={`al-badge ${alert.kind}`}>{alert.kind === 'trendline' ? lineKind(alert) : '가격'}</span>
                  {DIRECTION_LABELS[alert.direction]}{' '}
                  <b>{alert.kind === 'trendline' ? lineText(alert) : price(alert.targetPrice)}</b>
                </div>
                <Show when={alert.detached}>
                  <div class="al-detached">작도가 삭제되어 연결 해제 · 재개하면 마지막 좌표로 감시</div>
                </Show>
                <div class="al-muted">
                  {alert.repeat === 'every' ? '매번' : '한 번만'}
                  {STATUS_LABELS[alert.status] ? ` · ${STATUS_LABELS[alert.status]}` : ''}
                  {alert.note ? ` · ${alert.note}` : ''}
                </div>
              </div>
              <div class="al-actions">
                <button type="button" title="재무장" aria-label="재무장" onClick={() => alertStore.rearmAlert(alert.id)}>↻</button>
                <Show when={alert.status !== 'triggered'}>
                  <button type="button" onClick={() => alertStore.toggleAlert(alert.id)}>
                    {alert.status === 'paused' ? '재개' : '정지'}
                  </button>
                </Show>
                <button type="button" onClick={() => alertStore.removeAlert(alert.id)}>삭제</button>
              </div>
            </div>
          )}
        </For>
        <Show when={filter() === 'history'}>
          <For each={props.fires}>
            {fire => (
              <div class="al-item log">
                <div class="al-info">
                  <button type="button" class="al-link" onClick={() => props.onSelect(symbolOf(fire.symbolKey, fire.ticker))}>
                    {label(fire.symbolKey, fire.ticker)}
                  </button>
                  <span class="al-muted"> {stamp(fire.firedAt)}</span>
                  <div>{fire.kind === 'trendline' ? '선' : '목표'} {price(fire.targetPrice)} · 발동가 {price(fire.triggerPrice)}</div>
                  <Show when={fire.note}><div class="al-muted">{fire.note}</div></Show>
                </div>
              </div>
            )}
          </For>
        </Show>
      </div>
    </div>
  )
}

export default AlertPanel
