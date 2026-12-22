import { registerIndicatorPlugin } from '../../plugins/indicatorPlugin'
import atr from './atr'
import donchian from './donchian'
import ichimoku from './ichimoku'
import keltner from './keltner'
import stochRsi from './stochRsi'
import superTrend from './supertrend'

export const CORE_INDICATORS = ['ICHIMOKU', 'SUPERTREND', 'DONCHIAN', 'KELTNER', 'STOCH_RSI', 'ATR_STD'] as const

export function registerCoreIndicators (): void {
  registerIndicatorPlugin(ichimoku)
  registerIndicatorPlugin(superTrend)
  registerIndicatorPlugin(donchian)
  registerIndicatorPlugin(keltner)
  registerIndicatorPlugin(stochRsi)
  registerIndicatorPlugin(atr)
}
