import { describe, expect, it } from 'vitest'
import {
  buildCatalog, CatalogDeps, enrichSymbols, normalizeBinanceExchangeInfo, normalizeBybitInstruments,
  normalizeOkxInstruments, normalizeUpbitMarkets, packCatalog, unpackCatalog
} from '../src/datafeed/symbolCatalog'
import { DEFAULT_CRYPTO_SYMBOLS } from '../src/datafeed/defaultSymbols'

const filters = [{ filterType: 'PRICE_FILTER', tickSize: '0.10' }, { filterType: 'LOT_SIZE', stepSize: '0.001' }]
const contract = (symbol: string, contractType: string, status = 'TRADING') =>
  ({ symbol, contractType, status, quoteAsset: 'USDT', filters })
const perp = { symbols: [contract('BTCUSDT', 'PERPETUAL'), contract('TSLAUSDT', 'TRADIFI_PERPETUAL'), contract('BTCUSDT_261225', 'CURRENT_QUARTER'), contract('OLDUSDT', 'PERPETUAL', 'SETTLING')] }
const spot = { symbols: [{ symbol: 'BTCUSDT', status: 'TRADING', quoteAsset: 'USDT', filters }, { symbol: 'ETHBTC', status: 'TRADING', quoteAsset: 'BTC', filters }] }
const bybit = [{ symbol: 'NVDAUSDT', status: 'Trading', contractType: 'LinearPerpetual', symbolType: 'stock', quoteCoin: 'USDT', priceFilter: { tickSize: '0.01' }, lotSizeFilter: { qtyStep: '0.01' } }]
const okx = { data: [{ instId: 'BTC-USDT-SWAP', state: 'live', instCategory: '1', tickSz: '0.1', lotSz: '0.01' }] }
const upbit = [{ market: 'KRW-BTC', korean_name: '비트코인' }, { market: 'BTC-ETH', korean_name: '이더리움' }]

const deps = (broken: string[] = []): CatalogDeps => {
  const respond = async (url: string): Promise<unknown> => {
    if (broken.some(part => url.includes(part))) throw new Error('down')
    if (url.includes('fapi') && url.includes('exchangeInfo')) return perp
    if (url.includes('api.binance') && url.includes('exchangeInfo')) return spot
    if (url.includes('instruments-info')) {
      return url.includes('cursor=')
        ? { result: { list: [], nextPageCursor: '' } }
        : { result: { list: bybit, nextPageCursor: 'next' } }
    }
    if (url.includes('public/instruments')) return okx
    if (url.includes('market/all')) return upbit
    return null
  }
  return { fetchJson: respond, fetchUpbit: respond }
}

describe('거래소 응답 정규화', () => {
  it('Binance 선물은 TRADIFI_PERPETUAL을 포함하고 분기물·정지 종목은 뺀다', () => {
    const list = normalizeBinanceExchangeInfo(perp, 'BINANCE_PERP')
    expect(list.map(s => s.ticker)).toEqual(['BTCUSDT', 'TSLAUSDT'])
    expect(list[1]).toMatchObject({ assetClass: 'tradfi', isPerpTradfi: true, pricePrecision: 1, volumePrecision: 3 })
    expect(list[0].isPerpTradfi).toBeUndefined()
    expect(normalizeBinanceExchangeInfo(spot, 'BINANCE_SPOT').map(s => s.ticker)).toEqual(['BTCUSDT'])
  })

  it('Bybit·OKX·Upbit', () => {
    expect(normalizeBybitInstruments(bybit)[0]).toMatchObject({ exchange: 'BYBIT_PERP', isPerpTradfi: true })
    expect(normalizeOkxInstruments(okx)[0]).toMatchObject({ exchange: 'OKX_PERP', assetClass: 'crypto', priceCurrency: 'USDT' })
    expect(normalizeUpbitMarkets(upbit)).toMatchObject([{ ticker: 'KRW-BTC', koName: '비트코인' }])
  })

  it('업비트 한글명을 타 거래소에 붙이고 원화 정밀도를 보정한다', () => {
    const list = enrichSymbols([...normalizeBinanceExchangeInfo(perp, 'BINANCE_PERP'), ...normalizeUpbitMarkets(upbit)])
    expect(list.find(s => s.ticker === 'BTCUSDT')!.koName).toBe('비트코인')
    expect(list.find(s => s.ticker === 'KRW-BTC')!.pricePrecision).toBe(0)
    expect(list.find(s => s.ticker === 'BTCUSDT')!.name).toBe('비트코인 무기한 선물 (Binance)')
    expect(unpackCatalog(packCatalog(list)).slice(0, list.length)).toEqual(list)
  })

  it('축약 저장에서 복원해도 주요 필드가 같다', () => {
    const list = normalizeBinanceExchangeInfo(perp, 'BINANCE_PERP', new Map([['TSLAUSDT', 123]]))
    expect(unpackCatalog(packCatalog(list)).slice(0, list.length)).toEqual(list)
  })
})

describe('buildCatalog', () => {
  it('전부 성공', async () => {
    const { symbols, failed } = await buildCatalog(deps())
    expect(failed).toEqual([])
    expect(symbols.some(s => s.ticker === 'TSLAUSDT')).toBe(true)
  })

  it('한 거래소가 실패해도 나머지는 반영한다', async () => {
    const { symbols, failed } = await buildCatalog(deps(['okx.com']))
    expect(failed).toEqual(['OKX_PERP'])
    expect(symbols.some(s => s.ticker === 'NVDAUSDT' && s.exchange === 'BYBIT_PERP')).toBe(true)
    expect(symbols.filter(s => s.exchange === 'OKX_PERP')).toHaveLength(DEFAULT_CRYPTO_SYMBOLS.filter(s => s.exchange === 'OKX_PERP').length)
  })

  it('전부 실패하면 기본 목록', async () => {
    const { symbols, failed } = await buildCatalog(deps(['http']))
    expect(failed).toHaveLength(5)
    expect(symbols).toBe(DEFAULT_CRYPTO_SYMBOLS)
  })
})
