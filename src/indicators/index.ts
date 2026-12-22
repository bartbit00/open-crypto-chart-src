import { registerIndicator } from 'klinecharts'
import sqz4hGuide from './sqz4hGuide'
import cisdSweep from './cisdSweep'
import cisdEntry15m from './cisdEntry15m'
import wyckoffStruct from './wyckoffEmaAtr'
import {
  cvdSubIndicator,
  fundingHistIndicator,
  oiHistIndicator,
  sessionVwapIndicator,
  vrvpIndicator
} from './derivativesIndicators'
import { registerCoreIndicators } from './core'
import { compareIndicator } from './compareOverlay'

export const CUSTOM_COIN_INDICATORS = [
  'SQZ4H_GUIDE',
  'CISD_SWEEP',
  'CISD_ENTRY',
  'WYCKOFF_STRUCT',
  'VRVP',
  'SESSION_VWAP'
] as const

export const DERIVATIVE_SUB_INDICATORS = [
  'CVD_SUB',
  'OI_HIST',
  'FUNDING_HIST'
] as const

export function registerCustomIndicators (): void {
  registerIndicator(sqz4hGuide)
  registerIndicator(cisdSweep)
  registerIndicator(cisdEntry15m)
  registerIndicator(wyckoffStruct)
  registerIndicator(vrvpIndicator)
  registerIndicator(sessionVwapIndicator)
  registerIndicator(cvdSubIndicator)
  registerIndicator(oiHistIndicator)
  registerIndicator(fundingHistIndicator)
  registerIndicator(compareIndicator)
  registerCoreIndicators()
}

export { CORE_INDICATORS } from './core'

export {
  sqz4hGuide,
  cisdSweep,
  cisdEntry15m,
  wyckoffStruct,
  vrvpIndicator,
  sessionVwapIndicator,
  cvdSubIndicator,
  oiHistIndicator,
  fundingHistIndicator
}
