import { baseAssetOf } from '../datafeed/exchanges/shared'
import type { SymbolInfo } from '../types'

export type TradfiSubgroup = 'us_stock' | 'kr_asia' | 'index_etf' | 'commodity' | 'fx'
export type TradfiGroup = 'all' | TradfiSubgroup

export const TRADFI_GROUPS: Array<{ id: TradfiGroup, label: string }> = [
  { id: 'all', label: '전체' },
  { id: 'us_stock', label: '미국주식' },
  { id: 'kr_asia', label: '한국·아시아' },
  { id: 'index_etf', label: '지수·ETF' },
  { id: 'commodity', label: '원자재' },
  { id: 'fx', label: '외환' }
]

const setOf = (list: string): ReadonlySet<string> => new Set(list.split(' '))

/** 지역이 자산 형태보다 우선한다. 한국·아시아 지수와 ETF도 여기 든다 */
const KR_ASIA = setOf(
  'SAMSUNG SAMSUNGEM SKHYNIX SKHY SKUU SKDD HYUNDAI LGELECTRONICS NAVER HANMI KODEX200 KR200 EWY KORU ' +
  'JP225 EWJ EWT EIDO KSTR KWEB YINN SONY KIOXIA MURATA SOFTBANK ' +
  'TSM TSMC UMC ASE FOXCONN MEDIATEK ' +
  'TENCENT XIAOMI BYD BABA JD BIDU PDD BILI LI NIO KUAISHOU MEITUAN MINIMAX POPMART ZHIPU ZHONGJI MEITU SENSETIME ' +
  'SMIC HUAHONG GIGADEV GIGADEVICE LAOPU ANTA YOFC WUXIBIO KBLAMINATES LENOVO SHEIN FUTU CXMT UNITREE MOONSHOT'
)

const INDEX_ETF = setOf(
  'US100 US500 QQQ TQQQ SQQQ SPY SPXL IVV IWM SOXL SOXS SOXX SMH DRAM TSLL NVDL NVD AMDL AMZU MSFU MSTU MUU MVLL ' +
  'INTW CONL BMNU SNXX DAMD ANDD ANUU SNDQ NCLD LYTE RAM BITO IBIT ZCSH BWET EWZ EWZS IGV GDX URNM XBI XLE ' +
  'XLF XLV XLI XLK XLP XLU KRE MAGS ARKK ARTY SHLD TLT TMF TBT TZA UVXY SPCH SSPC'
)

const COMMODITY = setOf('XAU XAG XPT XPD COPPER XCU CL BZ NATGAS NG USO H100')

const CURRENCY = '(USD|EUR|GBP|JPY|CHF|AUD|NZD|CAD|BRL|CNH|KRW|MXN|TRY)'
const FX_PAIR = new RegExp(`^${CURRENCY}${CURRENCY}$`)

/** Bybit는 코인과 겹치는 주식 티커에 STOCK을 붙인다 (AMDSTOCK → AMD) */
export const tradfiBaseOf = (symbol: Pick<SymbolInfo, 'exchange' | 'ticker'>): string =>
  baseAssetOf(symbol).replace(/(?<=.)STOCK$/, '')

export function tradfiGroupOf (symbol: Pick<SymbolInfo, 'exchange' | 'ticker'>): TradfiSubgroup {
  const base = tradfiBaseOf(symbol)
  // HK0700처럼 홍콩 종목 코드, CSOPSAMSUNG2L 같은 홍콩 상장 한국 종목 ETF
  if (KR_ASIA.has(base) || /^HK\d{4}$/.test(base) || /^CSOP(SAMSUNG|SKHYNIX)/.test(base)) return 'kr_asia'
  if (COMMODITY.has(base)) return 'commodity'
  if (FX_PAIR.test(base)) return 'fx'
  if (INDEX_ETF.has(base)) return 'index_etf'
  return 'us_stock'
}

export const matchesTradfiGroup = (symbol: SymbolInfo, group: TradfiGroup = 'all'): boolean =>
  group === 'all' || ((symbol.assetClass === 'tradfi' || symbol.isPerpTradfi === true) && tradfiGroupOf(symbol) === group)
