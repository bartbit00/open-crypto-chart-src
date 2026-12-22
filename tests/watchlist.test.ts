import { describe, expect, it } from 'vitest'
import {
  activeGroup, addSymbol, createGroup, deleteGroup, LEGACY_FAV_STORAGE_KEY, loadWatchlists, moveSymbol,
  removeSymbol, saveWatchlists
} from '../src/app/stores/watchlistStore'
import { createReviewQueue, neighborSymbol, reviewSymbol, stepReview } from '../src/app/stores/reviewQueue'

const memory = (init: Record<string, string> = {}) => {
  const data = new Map(Object.entries(init))
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => { data.set(k, v) }
  }
}
const nvda = { exchange: 'BINANCE_PERP', ticker: 'NVDAUSDT' }
const eth = { exchange: 'BYBIT_PERP', ticker: 'ETHUSDT' }
const sol = { exchange: 'UPBIT_KRW', ticker: 'KRW-SOL' }
const keys = (state: ReturnType<typeof loadWatchlists>) => activeGroup(state).items.map(i => i.key)

describe('watchlistStore', () => {
  it('이전 즐겨찾기를 옮기고 원본 키는 남긴다', () => {
    const raw = JSON.stringify(['BYBIT_PERP:ETHUSDT', 'SYNTHETIC:KIMP:BTC'])
    const storage = memory({ [LEGACY_FAV_STORAGE_KEY]: raw })
    expect(keys(loadWatchlists(storage))).toEqual(['BYBIT_PERP:ETHUSDT', 'SYNTHETIC:KIMP:BTC'])
    expect(storage.data.get(LEGACY_FAV_STORAGE_KEY)).toBe(raw)
  })

  it('저장값이 없을 때만 기본 목록, 빈 목록은 재로드해도 빈 채로', () => {
    expect(keys(loadWatchlists(memory())).length).toBeGreaterThan(0)
    expect(keys(loadWatchlists(memory({ [LEGACY_FAV_STORAGE_KEY]: '[]' })))).toEqual([])
    const storage = memory()
    let state = loadWatchlists(storage)
    for (const key of keys(state)) state = removeSymbol(state, key)
    saveWatchlists(state, storage)
    expect(keys(loadWatchlists(storage))).toEqual([])
  })

  it('검색 종목 추가·삭제·순서 이동, 묶음 관리', () => {
    let state = loadWatchlists(memory({ [LEGACY_FAV_STORAGE_KEY]: '[]' }))
    state = addSymbol(addSymbol(addSymbol(state, nvda), eth), eth)
    expect(keys(state)).toEqual(['BINANCE_PERP:NVDAUSDT', 'BYBIT_PERP:ETHUSDT'])
    state = moveSymbol(state, 'BYBIT_PERP:ETHUSDT', -1)
    expect(keys(state)[0]).toBe('BYBIT_PERP:ETHUSDT')
    state = removeSymbol(state, 'BYBIT_PERP:ETHUSDT')
    expect(keys(state)).toEqual(['BINANCE_PERP:NVDAUSDT'])
    state = createGroup(state, '원화', 'krw')
    expect(keys(addSymbol(state, sol))).toEqual(['UPBIT_KRW:KRW-SOL'])
    expect(deleteGroup(state, 'krw').activeGroupId).toBe('default')
    expect(deleteGroup(deleteGroup(state, 'krw'), 'default').groups).toHaveLength(1)
  })
})

describe('ReviewQueue', () => {
  it('이전/다음, 경계 정지, 원래 종목, 원본 변경 격리', () => {
    const list = [nvda, eth]
    let queue = createReviewQueue('watchlist', '관심종목', list, sol)!
    list.reverse()
    list.push(sol)
    expect(queue.items).toEqual([nvda, eth])
    expect(stepReview(queue, -1)).toBe(queue)
    queue = stepReview(queue, 1)
    expect(reviewSymbol(queue)).toBe(eth)
    expect(stepReview(queue, 1)).toBe(queue)
    expect(reviewSymbol(stepReview(queue, -1))).toBe(nvda)
    expect(queue.returnTo).toBe(sol)
    expect(createReviewQueue('watchlist', '', [], sol)).toBeNull()
  })

  it('복기 중이 아닐 때도 끝에서 멈춘다', () => {
    expect(neighborSymbol([nvda, eth], nvda, 1)).toBe(eth)
    expect(neighborSymbol([nvda, eth], eth, 1)).toBeNull()
    expect(neighborSymbol([nvda, eth], sol, -1)).toBe(eth)
  })
})
