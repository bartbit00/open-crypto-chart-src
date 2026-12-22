import type { DatafeedSubscribeCallback, ExtendedKLineData, Period, SymbolInfo } from '../../types'
import type { ScreenerRow } from '../../screener/types'
import type { HubTick } from '../live/tickerHub'
import type { MarketCapability } from '../marketCapabilities'

export type MarketType = 'futures' | 'spot' | 'krw'

export type FetchJson = (url: string, init?: RequestInit) => Promise<any>

export interface ExchangeHistoryRequest {
  symbol: SymbolInfo
  period: Period
  from: number
  to: number
  /** 호출 제한 큐를 쓰는 거래소용. 클수록 먼저 */
  priority: number
}

export interface ExchangeCatalogDeps {
  fetchJson: FetchJson
  /** 업비트는 호출 제한이 있어 별도 경로를 쓴다 */
  fetchUpbit: (url: string) => Promise<unknown>
}

export interface ExchangeQuote {
  lastPrice?: number
  change24hPct?: number
  quoteVolume24h?: number
  fundingRatePct?: number
  nextFundingTime?: number
}

export interface ScreenerContext {
  catalog: SymbolInfo[]
  fetchJson: FetchJson
  /** 실패해도 시세는 보여주고, 누락 항목으로 label을 알린다 */
  optional: (url: string, label: string) => Promise<any>
  fetchUsdKrw: () => Promise<number | null>
}

export interface ExchangeScreener {
  /** URL 조건(`ex=`)에 쓰는 이름 */
  code: string
  fetch: (context: ScreenerContext) => Promise<ScreenerRow[]>
  fetchMiniBars: (symbol: SymbolInfo, period: Period, limit: number, fetchJson: FetchJson) => Promise<ExtendedKLineData[]>
  /** 이 거래소 행이 보일 때 항상 알리는 주의 */
  note?: string
  /** 펀딩비로 거르거나 정렬할 때 알리는 주의 */
  fundingNote?: string
}

export interface ExchangeAdapter {
  /** MarketKey의 앞부분. 대문자·숫자·밑줄 */
  id: string
  label: string
  /** 한 거래소에 선물·현물이 섞여 있을 때 종목별 이름 */
  labelOf?: (ticker: string) => string
  /** 종목 검색 창의 배지. 없으면 label */
  badge?: (ticker: string) => string
  /** 검색 접두어 (`bitget:btc`) */
  searchKeys?: string[]
  /** 없으면 모두 선물 */
  marketType?: (ticker: string) => MarketType
  baseAsset?: (ticker: string) => string
  /** 카탈로그 종목의 짧은 이름과 이름 뒤에 붙는 설명 */
  describe?: (ticker: string) => { shortName: string, label: string }
  capabilities: MarketCapability
  capabilitiesOf?: (ticker: string) => MarketCapability
  fetchHistory: (request: ExchangeHistoryRequest) => Promise<ExtendedKLineData[]>
  subscribeKline: (symbol: SymbolInfo, period: Period, callback: DatafeedSubscribeCallback, onResync?: () => void) => () => void
  fetchCatalog?: (deps: ExchangeCatalogDeps) => Promise<SymbolInfo[]>
  /** 관심종목·알람용 시세. 티커는 MarketKey 표기(대문자)로 돌려준다 */
  fetchTickers?: (tickers: string[], fetchJson: FetchJson) => Promise<Array<[string, HubTick]>>
  fetchQuote?: (ticker: string, skipPrice: boolean) => Promise<ExchangeQuote>
  screener?: ExchangeScreener
}
