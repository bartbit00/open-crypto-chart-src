import { SymbolInfo } from '../../types'
import { toMarketKey } from '../../datafeed/marketKey'

export interface ReviewQueue {
  source: 'watchlist' | 'screener'
  label: string
  items: SymbolInfo[]
  index: number
  returnTo: SymbolInfo
}

export const REVIEW_LIMIT = 200

/** 고른 위치가 들어 있는 200개 묶음 (상위 200종 안에서 고르면 1–200위) */
export function reviewWindow (total: number, index: number): { start: number, end: number } {
  const start = Math.floor(Math.max(0, index) / REVIEW_LIMIT) * REVIEW_LIMIT
  return { start, end: Math.min(total, start + REVIEW_LIMIT) }
}

/** 시작 시점의 순서를 복사해 고정한다. 시작 위치를 주지 않으면 현재 종목이 있는 곳에서 시작 */
export function createReviewQueue (
  source: ReviewQueue['source'],
  label: string,
  symbols: SymbolInfo[],
  returnTo: SymbolInfo,
  startIndex?: number
): ReviewQueue | null {
  if (symbols.length === 0) return null
  const at = startIndex ?? symbols.findIndex(s => toMarketKey(s) === toMarketKey(returnTo))
  return { source, label, items: [...symbols], index: Math.min(symbols.length - 1, Math.max(0, at)), returnTo }
}

/** 끝에서는 정지한다 (같은 객체 반환) */
export function stepReview (queue: ReviewQueue, delta: -1 | 1): ReviewQueue {
  const index = Math.min(queue.items.length - 1, Math.max(0, queue.index + delta))
  return index === queue.index ? queue : { ...queue, index }
}

export const reviewSymbol = (queue: ReviewQueue): SymbolInfo => queue.items[queue.index]

/** 복기 중이 아닐 때 목록을 순회할 다음 종목. 끝이면 null */
export function neighborSymbol (symbols: SymbolInfo[], current: SymbolInfo, delta: -1 | 1): SymbolInfo | null {
  const at = symbols.findIndex(s => toMarketKey(s) === toMarketKey(current))
  if (at < 0) return symbols[delta === 1 ? 0 : symbols.length - 1] ?? null
  return symbols[at + delta] ?? null
}
