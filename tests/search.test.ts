import { describe, expect, it } from 'vitest'
import { baseAssetOf } from '../src/datafeed/symbolCatalog'
import { hangulToQwerty, qwertyToHangul, toChosung } from '../src/search/hangul'
import { rankSymbols } from '../src/search/symbolSearch'
import { resolveBracketAction } from '../src/plugins/shortcutHelpers'
import { SymbolInfo } from '../src/types'

const sym = (exchange: string, ticker: string, quoteVolume24h: number, extra: Partial<SymbolInfo> = {}): SymbolInfo =>
  ({ exchange, ticker, quoteVolume24h, assetClass: 'crypto', ...extra })
const tradfi: Partial<SymbolInfo> = { assetClass: 'tradfi', isPerpTradfi: true }

const symbols = [
  sym('BINANCE_PERP', 'BTCUSDT', 1000, { koName: '비트코인' }),
  sym('BINANCE_PERP', 'BCHUSDT', 10, { koName: '비트코인캐시' }),
  sym('BINANCE_PERP', 'ETHUSDT', 900, { koName: '이더리움' }),
  sym('BYBIT_PERP', 'ETHUSDT', 500),
  sym('BINANCE_PERP', 'SAMSUNGUSDT', 50, tradfi),
  sym('BINANCE_PERP', 'TSLAUSDT', 80, tradfi),
  sym('BINANCE_PERP', 'NVDAUSDT', 70, tradfi),
  sym('BINANCE_SPOT', 'NVDAUSDT', 5),
  sym('UPBIT_KRW', 'KRW-BTC', 0, { koName: '비트코인' })
]
const first = (query: string) => {
  const hit = rankSymbols(query, symbols)[0]
  return hit && `${hit.exchange}:${baseAssetOf(hit)}`
}

describe('한글 입력 변환', () => {
  it('두벌식과 영문 자판을 양방향으로 바꾼다', () => {
    expect(hangulToQwerty('ㅠㅅㅊ')).toBe('btc')
    expect(hangulToQwerty('ㄷㅅㅗ')).toBe('eth')
    expect(hangulToQwerty('ㅅㄴㅣㅁ')).toBe('tsla')
    expect(qwertyToHangul('qlxmzhdls')).toBe('비트코인')
    expect(qwertyToHangul('tkatjd')).toBe('삼성')
    expect(toChosung('비트코인')).toBe('ㅂㅌㅋㅇ')
  })
})

describe('rankSymbols', () => {
  it.each([
    ['ㅠㅅㅊ', 'BINANCE_PERP:BTC'],
    ['비트', 'BINANCE_PERP:BTC'],
    ['ㅂㅌㅋㅇ', 'BINANCE_PERP:BTC'],
    ['qlxm', 'BINANCE_PERP:BTC'],
    ['삼성', 'BINANCE_PERP:SAMSUNG'],
    ['테슬라', 'BINANCE_PERP:TSLA'],
    ['ㅅㄴㅣㅁ', 'BINANCE_PERP:TSLA'],
    ['bybit:eth', 'BYBIT_PERP:ETH'],
    ['tradfi:nvda', 'BINANCE_PERP:NVDA']
  ])('%s → %s', (query, expected) => {
    expect(first(query)).toBe(expected)
  })

  it('거래소 접두와 분류는 결과를 좁힌다', () => {
    expect(rankSymbols('bybit:eth', symbols)).toHaveLength(1)
    expect(rankSymbols('tradfi:nvda', symbols).every(s => s.isPerpTradfi)).toBe(true)
    expect(rankSymbols('btc', symbols, { category: 'krw' }).map(s => s.ticker)).toEqual(['KRW-BTC'])
  })
})

describe('[ ] 우선순위', () => {
  it('입력창·모달이 먼저, 다음이 바 리플레이, 마지막이 연속 복기', () => {
    expect(resolveBracketAction('[', { typing: true, replayActive: true })).toBeNull()
    expect(resolveBracketAction(']', { modalOpen: true, replayActive: true })).toBeNull()
    expect(resolveBracketAction('[', { replayActive: true })).toBe('bar-prev')
    expect(resolveBracketAction(']', {})).toBe('next')
  })
})
