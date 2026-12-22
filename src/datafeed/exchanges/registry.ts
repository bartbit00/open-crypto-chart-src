import { registerMarketExchange } from '../marketKey'
import type { ExchangeAdapter } from './types'

// 순환 import를 피하려고 이 파일은 어댑터 구현을 가져오지 않는다
const adapters = new Map<string, ExchangeAdapter>()

/** 같은 id를 다시 등록하면 덮어쓴다. 돌려주는 함수는 이 등록만 되돌린다 */
export function registerExchangeAdapter (adapter: ExchangeAdapter): () => void {
  const { id } = adapter
  if (!/^[A-Z0-9_]{2,32}$/.test(id) || id === 'SYNTHETIC') throw new Error(`거래소 id가 올바르지 않습니다: ${id}`)
  const previous = adapters.get(id)
  adapters.set(id, adapter)
  const release = registerMarketExchange(id)
  return () => {
    if (adapters.get(id) !== adapter) return
    if (previous) {
      adapters.set(id, previous)
    } else {
      adapters.delete(id)
      release()
    }
  }
}

export function getExchangeAdapter (id: string): ExchangeAdapter | undefined {
  return adapters.get(id)
}

export function listExchangeAdapters (): ExchangeAdapter[] {
  return Array.from(adapters.values())
}

export const screenerExchanges = (): string[] => listExchangeAdapters().filter(a => a.screener).map(a => a.id)

export function exchangeLabel (exchange: string, ticker = ''): string {
  if (exchange === 'SYNTHETIC') return '합성'
  const adapter = adapters.get(exchange)
  return adapter?.labelOf?.(ticker) ?? adapter?.label ?? exchange
}
