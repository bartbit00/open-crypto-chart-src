import { MarketExchange, MarketKey } from '../datafeed/marketKey'
import type { TradfiSubgroup } from '../search/tradfiGroups'
import { SymbolInfo } from '../types'

/** 어댑터에 screener가 있는 거래소 */
export type ScreenerExchange = MarketExchange

export interface ScreenerRow {
  marketKey: MarketKey
  symbol: SymbolInfo
  exchange: MarketExchange
  assetClass: 'crypto' | 'tradfi'
  price: number
  change24hPct: number
  quoteVolume24h: number
  high24h: number | null
  low24h: number | null
  /** 0–100 (%) = (price - low) / (high - low) * 100 */
  rangePos24h: number | null
  /** 없으면 반드시 null (0으로 대체하지 않는다) */
  fundingRatePct: number | null
  /** 없으면 반드시 null (0으로 대체하지 않는다) */
  openInterestUsd: number | null
}

export interface ScreenerResult {
  rows: ScreenerRow[]
  fetchedAt: number
  /** 시세를 통째로 못 받은 거래소 */
  failed: ScreenerExchange[]
  /** 시세는 받았지만 빠진 부가 항목 */
  missing: string[]
}

export type ScreenerSortKey =
  'quoteVolume24h' | 'change24hPct' | 'price' | 'rangePos24h' | 'fundingRatePct' | 'openInterestUsd'

export type ScreenerSortDir = 'desc' | 'asc'
export type ScreenerViewMode = 'table' | 'grid'
export type ScreenerGridSize = '2x2' | '3x2' | '3x3' | '4x3'
export type ScreenerGridTf = '1h' | '4h' | '1d'
export type ScreenerAssetFilter = 'all' | 'crypto' | 'tradfi'

export interface ScreenerQuery {
  /** 적용 중인 프리셋. 필터를 직접 바꾸면 null */
  preset: string | null
  search: string
  /** 빈 배열 = 전체 */
  exchanges: ScreenerExchange[]
  assetClass: ScreenerAssetFilter
  /** 없으면 전체. assetClass가 tradfi일 때만 적용한다 */
  tradfiGroup?: TradfiSubgroup
  minVolUsd: number | null
  maxVolUsd: number | null
  minChangePct: number | null
  maxChangePct: number | null
  minRangePos: number | null
  maxRangePos: number | null
  minFundingPct: number | null
  maxFundingPct: number | null
  minOiUsd: number | null
  maxOiUsd: number | null
  onlyFavorites: boolean
  sortBy: ScreenerSortKey
  sortDir: ScreenerSortDir
  viewMode: ScreenerViewMode
  gridSize: ScreenerGridSize
  gridTf: ScreenerGridTf
  showEma: boolean
}
