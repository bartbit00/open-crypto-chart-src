import { SymbolInfo } from '../../types'
import { toMarketKey } from '../../datafeed/marketKey'

export interface ReviewQueue {
  source: 'watchlist' | 'screener'
  label: string
  items: SymbolInfo[]
  index: number
  returnTo: SymbolInfo
}

/** 시작 시점의 순서를 복사해 고정한다. 현재 종목이 목록에 있으면 거기서 시작 */
export function createReviewQueue (
  source: ReviewQueue['source'],
  label: string,
  symbols: SymbolInfo[],
  returnTo: SymbolInfo
): ReviewQueue | null {
  if (symbols.length === 0) return null
  const at = symbols.findIndex(s => toMarketKey(s) === toMarketKey(returnTo))
  return { source, label, items: [...symbols], index: Math.max(0, at), returnTo }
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
