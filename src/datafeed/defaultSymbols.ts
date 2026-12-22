import { SymbolInfo } from '../types'

export const DEFAULT_CRYPTO_SYMBOLS: SymbolInfo[] = [
  { ticker: 'BTCUSDT', shortName: 'BTCUSDT.P', name: '비트코인 무기한 선물 (Binance)', exchange: 'BINANCE_PERP', market: 'crypto', pricePrecision: 1, volumePrecision: 3, mintick: 0.1, priceCurrency: 'USDT', type: 'futures' },
  { ticker: 'ETHUSDT', shortName: 'ETHUSDT.P', name: '이더리움 무기한 선물 (Binance)', exchange: 'BINANCE_PERP', market: 'crypto', pricePrecision: 2, volumePrecision: 3, mintick: 0.01, priceCurrency: 'USDT', type: 'futures' },
  { ticker: 'SOLUSDT', shortName: 'SOLUSDT.P', name: '솔라나 무기한 선물 (Binance)', exchange: 'BINANCE_PERP', market: 'crypto', pricePrecision: 3, volumePrecision: 0, mintick: 0.001, priceCurrency: 'USDT', type: 'futures' },
  { ticker: 'XRPUSDT', shortName: 'XRPUSDT.P', name: '리플 무기한 선물 (Binance)', exchange: 'BINANCE_PERP', market: 'crypto', pricePrecision: 4, volumePrecision: 1, mintick: 0.0001, priceCurrency: 'USDT', type: 'futures' },
  { ticker: 'BNBUSDT', shortName: 'BNBUSDT.P', name: 'BNB 무기한 선물 (Binance)', exchange: 'BINANCE_PERP', market: 'crypto', pricePrecision: 2, volumePrecision: 2, mintick: 0.01, priceCurrency: 'USDT', type: 'futures' },
  { ticker: 'DOGEUSDT', shortName: 'DOGEUSDT.P', name: '도지코인 무기한 선물 (Binance)', exchange: 'BINANCE_PERP', market: 'crypto', pricePrecision: 5, volumePrecision: 0, mintick: 0.00001, priceCurrency: 'USDT', type: 'futures' },
  { ticker: 'SUIUSDT', shortName: 'SUIUSDT.P', name: '수이 무기한 선물 (Binance)', exchange: 'BINANCE_PERP', market: 'crypto', pricePrecision: 4, volumePrecision: 1, mintick: 0.0001, priceCurrency: 'USDT', type: 'futures' },
  // 합성 지표 차트 (더따리식 김프·갭·비율)
  { ticker: 'KIMP:BTC', shortName: '김프 BTC (%)', name: '업비트 vs 바이낸스 BTC 김치프리미엄', exchange: 'SYNTHETIC', market: 'synthetic', pricePrecision: 2, volumePrecision: 0, mintick: 0.01, priceCurrency: '%', type: 'synthetic' },
  { ticker: 'KIMP:ETH', shortName: '김프 ETH (%)', name: '업비트 vs 바이낸스 ETH 김치프리미엄', exchange: 'SYNTHETIC', market: 'synthetic', pricePrecision: 2, volumePrecision: 0, mintick: 0.01, priceCurrency: '%', type: 'synthetic' },
  { ticker: 'KIMP:XRP', shortName: '김프 XRP (%)', name: '업비트 vs 바이낸스 XRP 김치프리미엄', exchange: 'SYNTHETIC', market: 'synthetic', pricePrecision: 2, volumePrecision: 0, mintick: 0.01, priceCurrency: '%', type: 'synthetic' },
  { ticker: 'KIMP:SOL', shortName: '김프 SOL (%)', name: '업비트 vs 바이낸스 SOL 김치프리미엄', exchange: 'SYNTHETIC', market: 'synthetic', pricePrecision: 2, volumePrecision: 0, mintick: 0.01, priceCurrency: '%', type: 'synthetic' },
  { ticker: 'GAP:BTC_BYBIT_BINANCE', shortName: 'GAP BTC (bps)', name: '바이비트 vs 바이낸스 BTC 선물 갭 (bps)', exchange: 'SYNTHETIC', market: 'synthetic', pricePrecision: 2, volumePrecision: 0, mintick: 0.01, priceCurrency: 'bps', type: 'synthetic' },
  { ticker: 'RATIO:ETHBTC', shortName: 'ETH/BTC 비율', name: '이더리움/비트코인 선물 상대강도 비율', exchange: 'SYNTHETIC', market: 'synthetic', pricePrecision: 5, volumePrecision: 0, mintick: 0.00001, priceCurrency: 'RATIO', type: 'synthetic' },
  // 멀티 거래소
  { ticker: 'BTCUSDT', shortName: 'BTCUSDT (Bybit)', name: '비트코인 무기한 선물 (Bybit)', exchange: 'BYBIT_PERP', market: 'crypto', pricePrecision: 1, volumePrecision: 3, mintick: 0.1, priceCurrency: 'USDT', type: 'futures' },
  { ticker: 'ETHUSDT', shortName: 'ETHUSDT (Bybit)', name: '이더리움 무기한 선물 (Bybit)', exchange: 'BYBIT_PERP', market: 'crypto', pricePrecision: 2, volumePrecision: 2, mintick: 0.01, priceCurrency: 'USDT', type: 'futures' },
  { ticker: 'SOLUSDT', shortName: 'SOLUSDT (Bybit)', name: '솔라나 무기한 선물 (Bybit)', exchange: 'BYBIT_PERP', market: 'crypto', pricePrecision: 3, volumePrecision: 1, mintick: 0.001, priceCurrency: 'USDT', type: 'futures' },
  { ticker: 'BTC-USDT-SWAP', shortName: 'BTC-SWAP (OKX)', name: '비트코인 무기한 스왑 (OKX)', exchange: 'OKX_PERP', market: 'crypto', pricePrecision: 1, volumePrecision: 2, mintick: 0.1, priceCurrency: 'USDT', type: 'futures' },
  { ticker: 'ETH-USDT-SWAP', shortName: 'ETH-SWAP (OKX)', name: '이더리움 무기한 스왑 (OKX)', exchange: 'OKX_PERP', market: 'crypto', pricePrecision: 2, volumePrecision: 2, mintick: 0.01, priceCurrency: 'USDT', type: 'futures' },
  { ticker: 'KRW-BTC', shortName: 'KRW-BTC (Upbit)', name: '비트코인 원화 (업비트)', exchange: 'UPBIT_KRW', market: 'crypto', pricePrecision: 0, volumePrecision: 4, mintick: 1000, priceCurrency: 'KRW', type: 'spot' },
  { ticker: 'KRW-ETH', shortName: 'KRW-ETH (Upbit)', name: '이더리움 원화 (업비트)', exchange: 'UPBIT_KRW', market: 'crypto', pricePrecision: 0, volumePrecision: 4, mintick: 1000, priceCurrency: 'KRW', type: 'spot' },
  { ticker: 'KRW-XRP', shortName: 'KRW-XRP (Upbit)', name: '리플 원화 (업비트)', exchange: 'UPBIT_KRW', market: 'crypto', pricePrecision: 1, volumePrecision: 2, mintick: 1, priceCurrency: 'KRW', type: 'spot' },
  { ticker: 'KRW-SOL', shortName: 'KRW-SOL (Upbit)', name: '솔라나 원화 (업비트)', exchange: 'UPBIT_KRW', market: 'crypto', pricePrecision: 0, volumePrecision: 4, mintick: 50, priceCurrency: 'KRW', type: 'spot' },
  // 현물
  { ticker: 'BTCUSDT', shortName: 'BTCUSDT (현물)', name: '비트코인 현물 (Binance)', exchange: 'BINANCE_SPOT', market: 'crypto', pricePrecision: 2, volumePrecision: 5, mintick: 0.01, priceCurrency: 'USDT', type: 'spot' },
  { ticker: 'ETHUSDT', shortName: 'ETHUSDT (현물)', name: '이더리움 현물 (Binance)', exchange: 'BINANCE_SPOT', market: 'crypto', pricePrecision: 2, volumePrecision: 4, mintick: 0.01, priceCurrency: 'USDT', type: 'spot' },
  { ticker: 'BTCUSDT', shortName: 'BTCUSDT (Bitget)', name: '비트코인 무기한 선물 (Bitget)', exchange: 'BITGET', market: 'crypto', pricePrecision: 1, volumePrecision: 4, mintick: 0.1, priceCurrency: 'USDT', type: 'futures' },
  { ticker: 'ETHUSDT', shortName: 'ETHUSDT (Bitget)', name: '이더리움 무기한 선물 (Bitget)', exchange: 'BITGET', market: 'crypto', pricePrecision: 2, volumePrecision: 2, mintick: 0.01, priceCurrency: 'USDT', type: 'futures' },
  { ticker: 'BTC', shortName: 'BTC (Hyperliquid)', name: '비트코인 무기한 선물 (Hyperliquid)', exchange: 'HYPERLIQUID', market: 'crypto', pricePrecision: 0, volumePrecision: 5, mintick: 1, priceCurrency: 'USDC', type: 'futures' },
  { ticker: 'ETH', shortName: 'ETH (Hyperliquid)', name: '이더리움 무기한 선물 (Hyperliquid)', exchange: 'HYPERLIQUID', market: 'crypto', pricePrecision: 1, volumePrecision: 4, mintick: 0.1, priceCurrency: 'USDC', type: 'futures' },
  { ticker: 'KRW-BTC', shortName: 'KRW-BTC (빗썸)', name: '비트코인 원화 (빗썸)', exchange: 'BITHUMB', market: 'crypto', pricePrecision: 0, volumePrecision: 4, mintick: 1000, priceCurrency: 'KRW', type: 'spot' },
  { ticker: 'KRW-ETH', shortName: 'KRW-ETH (빗썸)', name: '이더리움 원화 (빗썸)', exchange: 'BITHUMB', market: 'crypto', pricePrecision: 0, volumePrecision: 4, mintick: 1000, priceCurrency: 'KRW', type: 'spot' }
]
