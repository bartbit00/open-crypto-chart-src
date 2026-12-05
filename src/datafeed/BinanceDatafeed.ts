import MultiExchangeDatafeed, {
  DEFAULT_CRYPTO_SYMBOLS,
  getCachedFundingHistory,
  getCachedHtfBars,
  getCachedOpenInterest,
  getHtfCacheKey,
  periodToMs,
  setCachedHtfBars,
  toBinanceInterval
} from './MultiExchangeDatafeed'

export type BinanceMarket = 'BINANCE_PERP' | 'BINANCE_SPOT'

export {
  DEFAULT_CRYPTO_SYMBOLS,
  getCachedFundingHistory,
  getCachedHtfBars,
  getCachedOpenInterest,
  getHtfCacheKey,
  periodToMs,
  setCachedHtfBars,
  toBinanceInterval
}

export default class BinanceDatafeed extends MultiExchangeDatafeed {}
