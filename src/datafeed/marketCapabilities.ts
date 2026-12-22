import { Period, SymbolInfo } from '../types'
import { getExchangeAdapter } from './exchanges/registry'
import { exchangeOf } from './marketKey'

export const UPBIT_CANDLE_UNITS = [1, 3, 5, 10, 15, 30, 60, 240]

export interface MarketCapability {
  /** 실시간 kline 스트림이 지원하는 분 단위 주기. null이면 차트의 모든 주기를 그대로 지원 */
  streamMinutes: number[] | null
  openInterest: boolean
  funding: boolean
  ws: {
    kind: 'kline' | 'upbit-shared' | 'composite'
    url?: string
    heartbeat?: { intervalMs: number, message: string }
    staleTimeoutMs?: number
  }
  rest: { maxLimit: number, queued: boolean }
}

type StaticExchange = 'BINANCE_PERP' | 'BINANCE_SPOT' | 'BYBIT_PERP' | 'OKX_PERP' | 'UPBIT_KRW' | 'SYNTHETIC'

// 이후 추가하는 거래소는 어댑터 파일에 capabilities를 둔다
export const MARKET_CAPABILITIES: Record<StaticExchange, MarketCapability> = {
  BINANCE_PERP: {
    streamMinutes: null,
    openInterest: true,
    funding: true,
    // 구 /ws 경로는 연결만 되고 시세가 오지 않아 /market/ws를 쓴다 (2026-12-22 실측)
    ws: { kind: 'kline', url: 'wss://fstream.binance.com/market/ws', staleTimeoutMs: 90_000 },
    rest: { maxLimit: 1000, queued: false }
  },
  BINANCE_SPOT: {
    streamMinutes: null,
    openInterest: false,
    funding: false,
    ws: { kind: 'kline', url: 'wss://stream.binance.com:9443/ws', staleTimeoutMs: 90_000 },
    rest: { maxLimit: 1000, queued: false }
  },
  BYBIT_PERP: {
    streamMinutes: null,
    openInterest: false,
    funding: true,
    ws: {
      kind: 'kline',
      url: 'wss://stream.bybit.com/v5/public/linear',
      heartbeat: { intervalMs: 20_000, message: '{"op":"ping"}' },
      staleTimeoutMs: 60_000
    },
    rest: { maxLimit: 1000, queued: false }
  },
  OKX_PERP: {
    streamMinutes: null,
    openInterest: false,
    funding: true,
    ws: {
      kind: 'kline',
      url: 'wss://ws.okx.com/ws/v5/business',
      heartbeat: { intervalMs: 25_000, message: 'ping' },
      staleTimeoutMs: 60_000
    },
    rest: { maxLimit: 300, queued: false }
  },
  UPBIT_KRW: {
    streamMinutes: UPBIT_CANDLE_UNITS,
    openInterest: false,
    funding: false,
    ws: {
      kind: 'upbit-shared',
      url: 'wss://api.upbit.com/websocket/v1',
      heartbeat: { intervalMs: 60_000, message: 'PING' },
      staleTimeoutMs: 150_000
    },
    rest: { maxLimit: 200, queued: true }
  },
  SYNTHETIC: {
    streamMinutes: null,
    openInterest: false,
    funding: false,
    ws: { kind: 'composite' },
    rest: { maxLimit: 500, queued: false }
  }
}

export function getMarketCapability (symbol: Pick<SymbolInfo, 'exchange'> & { ticker?: string }): MarketCapability {
  const exchange = exchangeOf(symbol)
  const adapter = getExchangeAdapter(exchange)
  return adapter?.capabilitiesOf?.(symbol.ticker ?? '') ?? adapter?.capabilities ??
    MARKET_CAPABILITIES[exchange as StaticExchange] ?? MARKET_CAPABILITIES.BINANCE_PERP
}

/** 업비트 candle 스트림의 분 단위. 지원하지 않는 주기면 null (ticker로 마지막 봉을 갱신) */
export function upbitCandleUnit (period: Period): number | null {
  if (period.timespan !== 'minute' && period.timespan !== 'hour') return null
  const minutes = period.timespan === 'hour' ? period.multiplier * 60 : period.multiplier
  return UPBIT_CANDLE_UNITS.includes(minutes) ? minutes : null
}
