// 거래소 추가: 어댑터 파일 1개를 만들고 아래에 등록 1줄을 더한다
import { binancePerpAdapter, binanceSpotAdapter } from './binance'
import { bitgetAdapter } from './bitget'
import { bithumbAdapter } from './bithumb'
import { bybitAdapter } from './bybit'
import { hyperliquidAdapter } from './hyperliquid'
import { okxAdapter } from './okx'
import { registerExchangeAdapter } from './registry'
import { upbitAdapter } from './upbit'

// 등록 순서가 카탈로그·스크리너의 표시 순서이자 저장 캐시의 거래소 번호다. 새 거래소는 맨 뒤에 붙인다
registerExchangeAdapter(binancePerpAdapter)
registerExchangeAdapter(binanceSpotAdapter)
registerExchangeAdapter(bybitAdapter)
registerExchangeAdapter(okxAdapter)
registerExchangeAdapter(upbitAdapter)
registerExchangeAdapter(bitgetAdapter)
registerExchangeAdapter(hyperliquidAdapter)
registerExchangeAdapter(bithumbAdapter)

export { exchangeLabel, getExchangeAdapter, listExchangeAdapters, registerExchangeAdapter, screenerExchanges } from './registry'
export type * from './types'
