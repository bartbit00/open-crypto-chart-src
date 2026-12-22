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

import { KLineData, Styles, DeepPartial, Chart } from 'klinecharts'

export interface ExtendedKLineData extends KLineData {
  takerBuyVolume?: number
}

export interface SymbolInfo {
  ticker: string
  name?: string
  shortName?: string
  exchange?: string
  market?: string
  pricePrecision?: number
  volumePrecision?: number
  mintick?: number
  priceCurrency?: string
  type?: string
  logo?: string
  assetClass?: 'crypto' | 'tradfi' | 'fx' | 'commodity' | 'index' | 'synthetic'
  koName?: string
  aliases?: string[]
  quoteVolume24h?: number
  isPerpTradfi?: boolean
}

export interface SymbolSearchOptions {
  category?: string
  /** TradFi 서브그룹 (`us_stock`, `kr_asia`, `index_etf`, `commodity`, `fx`). 없거나 `all`이면 전체 */
  tradfiGroup?: string
}

export interface FavoriteControls {
  isFavorite: (symbol: SymbolInfo) => boolean
  toggle: (symbol: SymbolInfo) => void
}

export interface Period {
  multiplier: number
  timespan: string
  text: string
}

export type DatafeedSubscribeCallback = (data: ExtendedKLineData) => void

export interface SubscribeOptions {
  /** 실시간 연결이 끊겼다 복구되면 호출. 그 사이 놓친 봉을 다시 조회해야 한다 */
  onResync?: () => void
}

export interface Datafeed {
  searchSymbols (search?: string, options?: SymbolSearchOptions): Promise<SymbolInfo[]>
  getHistoryKLineData (symbol: SymbolInfo, period: Period, from: number, to: number): Promise<ExtendedKLineData[]>
  subscribe (symbol: SymbolInfo, period: Period, callback: DatafeedSubscribeCallback, opts?: SubscribeOptions): void
  unsubscribe (symbol: SymbolInfo, period: Period): void
}

export interface ReferralExchange {
  id: string
  name: string
  takerFeePct: number
  makerFeePct: number
  paybackPct: number
  referralCode?: string
  signupUrl?: string
  uidGuideUrl?: string
  note?: string
}

export interface BonusEventPreset {
  id: string
  exchange: string
  title: string
  depositUsdt: number
  bonusUsdt: number
  reqVolumeUsdt: number
  lossCoverPct: number
  takerFeePct: number
  paybackPct: number
  signupUrl?: string
}

export interface PriceAlertItem {
  id: string
  ticker: string
  exchange: string
  condition: 'above' | 'below'
  targetPrice: number
  note?: string
  triggered?: boolean
  createdAt: number
}

export interface ReferralPluginOptions {
  enabled?: boolean
  defaultMargin?: number
  defaultLeverage?: number
  defaultMonthlyTurnover?: number
  exchanges?: ReferralExchange[]
  eventPresets?: BonusEventPreset[]
  telegramWebhookUrl?: string
  onJoinClick?: (exchange: ReferralExchange) => void
  onCopyCode?: (exchange: ReferralExchange) => void
  onUidGuideClick?: (exchange: ReferralExchange) => void
}

export type ColorPreset = 'global' | 'korean'

export type PriceAxisType = 'normal' | 'percentage' | 'log'

export interface IndicatorState {
  name: string
  calcParams?: number[]
  visible?: boolean
}

export interface IndicatorStateSet {
  main: IndicatorState[]
  sub: IndicatorState[]
}

export interface CrosshairInput {
  timestamp: number
  price?: number
  sameSymbol?: boolean
}

export interface ChartWorkspaceState {
  symbol: SymbolInfo
  period: Period
  mainIndicators: string[]
  subIndicators: Record<string, string>
  theme: string
  indicatorState?: IndicatorStateSet
  yAxisType?: PriceAxisType
  candleType?: string
  timezone?: string
}

export interface ChartProOptions {
  container: string | HTMLElement
  styles?: DeepPartial<Styles>
  watermark?: string | Node
  theme?: string
  locale?: string
  drawingBarVisible?: boolean
  symbol: SymbolInfo
  period: Period
  periods?: Period[]
  timezone?: string
  mainIndicators?: string[]
  subIndicators?: string[]
  datafeed: Datafeed
  storageKey?: string
  referral?: ReferralPluginOptions
  toolbarExtraSlot?: (container: HTMLElement) => void
  /** 검색 모달의 관심종목 ★ 토글 */
  favorites?: FavoriteControls
  /** `[` `]` `Esc` 복기 단축키. 처리했으면 true */
  onReviewKey?: (action: 'prev' | 'next' | 'exit') => boolean
  onWorkspaceChange?: (state: ChartWorkspaceState) => void
  /** 패널 안에서 작도 도구바를 켜고 끌 때 호출 */
  onDrawingBarToggle?: (visible: boolean) => void
}

export interface ChartPro {
  setTheme(theme: string): void
  getTheme(): string
  setStyles(styles: DeepPartial<Styles>): void
  getStyles(): Styles
  setLocale(locale: string): void
  getLocale(): string
  setTimezone(timezone: string): void
  getTimezone(): string
  setSymbol(symbol: SymbolInfo): void
  getSymbol(): SymbolInfo
  setPeriod(period: Period): void
  getPeriod(): Period
  exportDrawings(): string
  importDrawings(json: string): number
  clearDrawings(): void
  getChart?(): Chart | null
  getIndicatorState?(): IndicatorStateSet
  applyIndicatorState?(state: IndicatorStateSet): void
  setYAxisType?(type: PriceAxisType): void
  setCandleType?(type: string): void
  setDrawingBarVisible?(visible: boolean): void
  setColorPreset?(preset: ColorPreset): void
  setCrosshair?(point: CrosshairInput | null): void
  onCrosshairChange?(callback: (point: CrosshairInput | null) => void): () => void
  reloadDrawings?(): void
  resize?(): void
}
