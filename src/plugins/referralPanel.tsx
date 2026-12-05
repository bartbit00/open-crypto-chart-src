import { Component, For, Show, createMemo, createSignal } from 'solid-js'
import { PriceAlertItem, ReferralExchange, ReferralPluginOptions } from '../types'
import { DEFAULT_REFERRAL_EXCHANGES, calculatePayback } from './referralCalc'
import { DEFAULT_EVENT_PRESETS, calculateEventRealRoi } from './eventRoiCalc'

export { DEFAULT_REFERRAL_EXCHANGES, calculatePayback }
export type { PaybackCalcResult } from './referralCalc'

export interface ReferralPanelProps {
  options?: ReferralPluginOptions
  currentTicker: string
  currentExchange: string
  lastPrice?: number
  alerts: PriceAlertItem[]
  drawingCount: number
  onAddAlert: (condition: 'above' | 'below', targetPrice: number, note?: string) => void
  onDeleteAlert: (id: string) => void
  onExportDrawings: () => void
  onImportDrawings: (json: string) => void
  onClearDrawings: () => void
  onClose: () => void
}

const ReferralPanel: Component<ReferralPanelProps> = props => {
  const [activeTab, setActiveTab] = createSignal<'payback' | 'roi' | 'alerts'>('payback')

  // 탭 1: 페이백 계산 상태
  const [margin, setMargin] = createSignal(props.options?.defaultMargin ?? 10000)
  const [leverage, setLeverage] = createSignal(props.options?.defaultLeverage ?? 5)
  const [tradesPerMonth, setTradesPerMonth] = createSignal(props.options?.defaultMonthlyTurnover ?? 30)
  const [copiedId, setCopiedId] = createSignal('')
  const [importStatus, setImportStatus] = createSignal('')

  const exchanges = createMemo(() => {
    const custom = props.options?.exchanges
    return custom && custom.length > 0 ? custom : DEFAULT_REFERRAL_EXCHANGES
  })
  const [selectedId, setSelectedId] = createSignal(exchanges()[0]?.id ?? 'binance')
  const activeExchange = createMemo(() => exchanges().find(e => e.id === selectedId()) ?? exchanges()[0])
  const summary = createMemo(() => {
    const ex = activeExchange()
    if (!ex) return calculatePayback(0, 0, 0, 0, 0)
    return calculatePayback(margin(), leverage(), tradesPerMonth(), ex.takerFeePct, ex.paybackPct)
  })

  // 탭 2: 이벤트 실ROI 계산 상태
  const presets = createMemo(() => {
    const custom = props.options?.eventPresets
    return custom && custom.length > 0 ? custom : DEFAULT_EVENT_PRESETS
  })
  const [evDeposit, setEvDeposit] = createSignal(presets()[0].depositUsdt)
  const [evBonus, setEvBonus] = createSignal(presets()[0].bonusUsdt)
  const [evVolume, setEvVolume] = createSignal(presets()[0].reqVolumeUsdt)
  const [evCover, setEvCover] = createSignal(presets()[0].lossCoverPct)
  const [evTaker, setEvTaker] = createSignal(presets()[0].takerFeePct)
  const [evPayback, setEvPayback] = createSignal(presets()[0].paybackPct)

  const roiSummary = createMemo(() => calculateEventRealRoi({
    depositUsdt: evDeposit(),
    bonusUsdt: evBonus(),
    reqVolumeUsdt: evVolume(),
    lossCoverPct: evCover(),
    takerFeePct: evTaker(),
    paybackPct: evPayback()
  }))

  // 탭 3: 가격 알림 입력 상태
  const [alertCond, setAlertCond] = createSignal<'above' | 'below'>('above')
  const [alertPriceInput, setAlertPriceInput] = createSignal('')
  const [alertNoteInput, setAlertNoteInput] = createSignal('')

  const handleCopy = async (ex: ReferralExchange) => {
    if (ex.referralCode && typeof navigator !== 'undefined' && navigator.clipboard) {
      try {
        await navigator.clipboard.writeText(ex.referralCode)
        setCopiedId(ex.id)
        setTimeout(() => setCopiedId(''), 1500)
      } catch {
        // ignore
      }
    }
    props.options?.onCopyCode?.(ex)
  }

  let fileInputRef: HTMLInputElement | undefined

  return (
    <aside class="klinecharts-pro-referral-panel">
      <div class="panel-header">
        <div>
          <h3>셀퍼럴 · 실ROI · 알림</h3>
          <p class="sub">{props.currentTicker} ({props.currentExchange})</p>
        </div>
        <button type="button" class="close-btn" onClick={props.onClose} title="닫기">×</button>
      </div>

      <div class="panel-tabs">
        <button type="button" class={activeTab() === 'payback' ? 'active' : ''} onClick={() => setActiveTab('payback')}>페이백</button>
        <button type="button" class={activeTab() === 'roi' ? 'active' : ''} onClick={() => setActiveTab('roi')}>이벤트 실ROI</button>
        <button type="button" class={activeTab() === 'alerts' ? 'active' : ''} onClick={() => setActiveTab('alerts')}>
          알림·백업 ({props.alerts.filter(a => !a.triggered).length})
        </button>
      </div>

      <Show when={activeTab() === 'payback'}>
        <div class="panel-section">
          <div class="field-grid">
            <label>
              <span>증거금 (USDT)</span>
              <input type="number" min="0" step="100" value={margin()} onInput={e => setMargin(parseFloat(e.currentTarget.value) || 0)} />
            </label>
            <label>
              <span>레버리지 (배)</span>
              <input type="number" min="1" max="125" step="1" value={leverage()} onInput={e => setLeverage(parseFloat(e.currentTarget.value) || 0)} />
            </label>
            <label>
              <span>월 왕복 매매 (회)</span>
              <input type="number" min="0" step="1" value={tradesPerMonth()} onInput={e => setTradesPerMonth(parseFloat(e.currentTarget.value) || 0)} />
            </label>
          </div>
        </div>

        <div class="panel-section highlight-card">
          <div class="metric-row">
            <span>월 예상 거래대금 (왕복)</span>
            <strong>{Math.round(summary().monthlyVolume).toLocaleString()} USDT</strong>
          </div>
          <div class="metric-row">
            <span>기본 테이커 총수수료</span>
            <span>{summary().grossFee.toFixed(2)} USDT</span>
          </div>
          <div class="metric-row accent">
            <span>월 예상 페이백 환급</span>
            <strong>+{summary().paybackAmount.toFixed(2)} USDT</strong>
          </div>
          <div class="metric-row">
            <span>실효 수수료율 / 연 환급</span>
            <span>{summary().effectiveFeePct.toFixed(4)}% · +{Math.round(summary().yearlyPayback).toLocaleString()} USDT</span>
          </div>
        </div>

        <div class="panel-section">
          <div class="section-title">거래소별 페이백 · UID 연동 슬롯</div>
          <div class="exchange-list">
            <For each={exchanges()}>
              {ex => {
                const rowCalc = () => calculatePayback(margin(), leverage(), tradesPerMonth(), ex.takerFeePct, ex.paybackPct)
                const active = () => ex.id === activeExchange()?.id
                return (
                  <div class={`exchange-card ${active() ? 'active' : ''}`} onClick={() => setSelectedId(ex.id)}>
                    <div class="ex-top">
                      <span class="ex-name">{ex.name}</span>
                      <span class="ex-badge">페이백 {ex.paybackPct}%</span>
                    </div>
                    <div class="ex-meta">
                      테이커 {ex.takerFeePct}% · 월 환급 <b>+{rowCalc().paybackAmount.toFixed(1)} USDT</b>
                    </div>
                    <div class="ex-actions" onClick={e => e.stopPropagation()}>
                      <Show when={ex.referralCode}>
                        <button type="button" class="mini-btn" onClick={() => handleCopy(ex)}>
                          {copiedId() === ex.id ? '복사됨!' : `코드: ${ex.referralCode}`}
                        </button>
                      </Show>
                      <Show when={ex.signupUrl || props.options?.onJoinClick}>
                        <button
                          type="button"
                          class="mini-btn primary"
                          onClick={() => {
                            if (props.options?.onJoinClick) props.options.onJoinClick(ex)
                            else if (ex.signupUrl) window.open(ex.signupUrl, '_blank', 'noopener,noreferrer')
                          }}
                        >
                          가입/연결
                        </button>
                      </Show>
                      <Show when={ex.uidGuideUrl || props.options?.onUidGuideClick}>
                        <button
                          type="button"
                          class="mini-btn"
                          onClick={() => {
                            if (props.options?.onUidGuideClick) props.options.onUidGuideClick(ex)
                            else if (ex.uidGuideUrl) window.open(ex.uidGuideUrl, '_blank', 'noopener,noreferrer')
                          }}
                        >
                          UID 조회
                        </button>
                      </Show>
                    </div>
                  </div>
                )
              }}
            </For>
          </div>
        </div>
      </Show>

      <Show when={activeTab() === 'roi'}>
        <div class="panel-section">
          <div class="section-title">이벤트 프리셋 불러오기</div>
          <div class="preset-row">
            <For each={presets()}>
              {p => (
                <button
                  type="button"
                  class="mini-btn"
                  onClick={() => {
                    setEvDeposit(p.depositUsdt)
                    setEvBonus(p.bonusUsdt)
                    setEvVolume(p.reqVolumeUsdt)
                    setEvCover(p.lossCoverPct)
                    setEvTaker(p.takerFeePct)
                    setEvPayback(p.paybackPct)
                  }}
                >
                  {p.exchange}
                </button>
              )}
            </For>
          </div>
          <div class="field-grid two-col">
            <label>
              <span>예치금 (USDT)</span>
              <input type="number" value={evDeposit()} onInput={e => setEvDeposit(parseFloat(e.currentTarget.value) || 0)} />
            </label>
            <label>
              <span>보너스/증정금</span>
              <input type="number" value={evBonus()} onInput={e => setEvBonus(parseFloat(e.currentTarget.value) || 0)} />
            </label>
            <label>
              <span>요구 거래량 (USDT)</span>
              <input type="number" step="50000" value={evVolume()} onInput={e => setEvVolume(parseFloat(e.currentTarget.value) || 0)} />
            </label>
            <label>
              <span>손실공제율 (%)</span>
              <input type="number" min="0" max="100" value={evCover()} onInput={e => setEvCover(parseFloat(e.currentTarget.value) || 0)} />
            </label>
            <label>
              <span>테이커 수수료 (%)</span>
              <input type="number" step="0.005" value={evTaker()} onInput={e => setEvTaker(parseFloat(e.currentTarget.value) || 0)} />
            </label>
            <label>
              <span>페이백 환급률 (%)</span>
              <input type="number" min="0" max="100" value={evPayback()} onInput={e => setEvPayback(parseFloat(e.currentTarget.value) || 0)} />
            </label>
          </div>
        </div>

        <div class="panel-section highlight-card">
          <div class="metric-row">
            <span>예치 대비 거래량 배수</span>
            <strong>{roiSummary().volumeMultiple.toFixed(0)}배</strong>
          </div>
          <div class="metric-row">
            <span>실수수료 부담 (페이백 차감 후)</span>
            <span>{roiSummary().netFee.toFixed(2)} USDT (-{roiSummary().paybackFee.toFixed(1)} 환급)</span>
          </div>
          <div class="metric-row">
            <span>유효 보너스 가치 (손실공제 반영)</span>
            <span>{roiSummary().effectiveBonus.toFixed(2)} USDT</span>
          </div>
          <div class={`metric-row ${roiSummary().netProfit >= 0 ? 'accent' : 'negative'}`}>
            <span>예상 순수익 / 실ROI</span>
            <strong>{roiSummary().netProfit >= 0 ? '+' : ''}{roiSummary().netProfit.toFixed(2)} USDT ({roiSummary().realRoiPct.toFixed(1)}%)</strong>
          </div>
          <div class="metric-row">
            <span>손익분기 최대 거래량</span>
            <span>{Math.round(roiSummary().breakEvenVolume).toLocaleString()} USDT ({roiSummary().breakEvenMultiple.toFixed(0)}배)</span>
          </div>
        </div>
      </Show>

      <Show when={activeTab() === 'alerts'}>
        <div class="panel-section">
          <div class="section-title">빠른 가격 돌파 알림 ({props.lastPrice ? `현재가 ${props.lastPrice}` : '시세 대기'})</div>
          <Show when={props.lastPrice}>
            <div class="preset-row">
              <button
                type="button"
                class="mini-btn primary"
                onClick={() => props.onAddAlert('above', Number((props.lastPrice! * 1.01).toFixed(2)), '+1% 돌파')}
              >
                +1% 상향 ({(props.lastPrice! * 1.01).toFixed(2)})
              </button>
              <button
                type="button"
                class="mini-btn danger"
                onClick={() => props.onAddAlert('below', Number((props.lastPrice! * 0.99).toFixed(2)), '-1% 이탈')}
              >
                -1% 하향 ({(props.lastPrice! * 0.99).toFixed(2)})
              </button>
            </div>
          </Show>
          <div class="alert-form">
            <select value={alertCond()} onChange={e => setAlertCond(e.currentTarget.value as 'above' | 'below')}>
              <option value="above">이상 (돌파)</option>
              <option value="below">이하 (이탈)</option>
            </select>
            <input
              type="number"
              step="any"
              placeholder="목표 가격"
              value={alertPriceInput()}
              onInput={e => setAlertPriceInput(e.currentTarget.value)}
            />
            <input
              type="text"
              placeholder="메모(선택)"
              value={alertNoteInput()}
              onInput={e => setAlertNoteInput(e.currentTarget.value)}
            />
            <button
              type="button"
              class="mini-btn primary"
              onClick={() => {
                const px = parseFloat(alertPriceInput())
                if (!Number.isFinite(px) || px <= 0) return
                props.onAddAlert(alertCond(), px, alertNoteInput().trim() || undefined)
                setAlertPriceInput('')
                setAlertNoteInput('')
              }}
            >
              알림 등록
            </button>
          </div>
          <div class="alert-list">
            <For each={props.alerts}>
              {a => (
                <div class={`alert-row ${a.triggered ? 'triggered' : ''}`}>
                  <div>
                    <strong>{a.ticker}</strong> {a.condition === 'above' ? '≥' : '≤'} {a.targetPrice}
                    <Show when={a.note}><span> · {a.note}</span></Show>
                    <Show when={a.triggered}><span class="done-tag"> 발동됨</span></Show>
                  </div>
                  <button type="button" class="mini-btn danger" onClick={() => props.onDeleteAlert(a.id)}>삭제</button>
                </div>
              )}
            </For>
          </div>
        </div>

        <div class="panel-section">
          <div class="section-title">작도 백업 (현재 종목 {props.drawingCount}개)</div>
          <div class="drawing-actions">
            <button type="button" class="mini-btn" onClick={props.onExportDrawings}>JSON 저장</button>
            <button type="button" class="mini-btn" onClick={() => fileInputRef?.click()}>JSON 불러오기</button>
            <button type="button" class="mini-btn danger" onClick={props.onClearDrawings}>전체 삭제</button>
            <input
              ref={fileInputRef}
              type="file"
              accept="application/json,.json"
              style={{ display: 'none' }}
              onChange={async e => {
                const file = e.currentTarget.files?.[0]
                if (!file) return
                try {
                  const text = await file.text()
                  props.onImportDrawings(text)
                  setImportStatus('불러오기 완료')
                } catch {
                  setImportStatus('JSON 형식 오류')
                } finally {
                  e.currentTarget.value = ''
                  setTimeout(() => setImportStatus(''), 2000)
                }
              }}
            />
          </div>
          <Show when={importStatus()}>
            <p class="status-msg">{importStatus()}</p>
          </Show>
        </div>
      </Show>
    </aside>
  )
}

export default ReferralPanel
