import { rankSymbols } from '../search/symbolSearch'
import { matchesTradfiGroup } from '../search/tradfiGroups'
import { ScreenerQuery, ScreenerRow } from './types'

export const DEFAULT_QUERY: ScreenerQuery = {
  preset: null,
  search: '',
  exchanges: [],
  assetClass: 'all',
  minVolUsd: null,
  maxVolUsd: null,
  minChangePct: null,
  maxChangePct: null,
  minRangePos: null,
  maxRangePos: null,
  minFundingPct: null,
  maxFundingPct: null,
  minOiUsd: null,
  maxOiUsd: null,
  onlyFavorites: false,
  sortBy: 'quoteVolume24h',
  sortDir: 'desc',
  viewMode: 'table',
  gridSize: '3x2',
  gridTf: '1h',
  showEma: true
}

/** 범위 조건이 켜져 있으면 값이 없는(null) 종목은 뺀다 */
function inRange (value: number | null, min: number | null, max: number | null): boolean {
  if (min === null && max === null) return true
  if (value === null) return false
  return (min === null || value >= min) && (max === null || value <= max)
}

export function applyScreenerQuery (
  rows: ScreenerRow[],
  query: ScreenerQuery,
  favorites: ReadonlySet<string> = new Set()
): ScreenerRow[] {
  const search = query.search.trim()
  const matched = search ? new Set(rankSymbols(search, rows.map(r => r.symbol))) : null

  const filtered = rows.filter(r =>
    (!matched || matched.has(r.symbol)) &&
    (query.exchanges.length === 0 || (query.exchanges as string[]).includes(r.exchange)) &&
    (query.assetClass === 'all' || r.assetClass === query.assetClass) &&
    (query.assetClass !== 'tradfi' || matchesTradfiGroup(r.symbol, query.tradfiGroup)) &&
    (!query.onlyFavorites || favorites.has(r.marketKey)) &&
    inRange(r.quoteVolume24h, query.minVolUsd, query.maxVolUsd) &&
    inRange(r.change24hPct, query.minChangePct, query.maxChangePct) &&
    inRange(r.rangePos24h, query.minRangePos, query.maxRangePos) &&
    inRange(r.fundingRatePct, query.minFundingPct, query.maxFundingPct) &&
    inRange(r.openInterestUsd, query.minOiUsd, query.maxOiUsd)
  )

  const direction = query.sortDir === 'asc' ? 1 : -1
  return filtered.sort((a, b) => {
    const x = a[query.sortBy]
    const y = b[query.sortBy]
    // null은 정렬 방향과 무관하게 맨 아래
    if (x !== y) {
      if (x === null) return 1
      if (y === null) return -1
      return (x - y) * direction
    }
    return (b.quoteVolume24h - a.quoteVolume24h) || (a.marketKey < b.marketKey ? -1 : 1)
  })
}

const CSV_HEADER = [
  '거래소', '티커', '한글명', '자산', '가격', '24h 등락률(%)', '24h 거래대금(USD)',
  '24h 고가', '24h 저가', '24h 위치(%)', '펀딩비(%)', '미결제약정(USD)'
]

function csvText (value: string): string {
  // 스프레드시트가 수식으로 실행하지 않게 막는다
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

const csvNumber = (value: number | null): string => value === null ? '' : String(value)

export function buildScreenerCsv (rows: ScreenerRow[]): string {
  const lines = rows.map(r => [
    csvText(r.exchange),
    csvText(r.symbol.ticker),
    csvText(r.symbol.koName ?? ''),
    r.assetClass,
    csvNumber(r.price),
    csvNumber(r.change24hPct),
    csvNumber(r.quoteVolume24h),
    csvNumber(r.high24h),
    csvNumber(r.low24h),
    csvNumber(r.rangePos24h),
    csvNumber(r.fundingRatePct),
    csvNumber(r.openInterestUsd)
  ].join(','))
  return `﻿${[CSV_HEADER.join(','), ...lines].join('\r\n')}`
}

export function exportScreenerCsv (rows: ScreenerRow[]): void {
  const url = URL.createObjectURL(new Blob([buildScreenerCsv(rows)], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = `open-crypto-screener-${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')}.csv`
  a.click()
  URL.revokeObjectURL(url)
}
