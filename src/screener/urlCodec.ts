import { getExchangeAdapter, screenerExchanges } from '../datafeed/exchanges'
import { TRADFI_GROUPS } from '../search/tradfiGroups'
import { DEFAULT_QUERY } from './filter'
import { applyPreset, findPreset } from './presets'
import { ScreenerExchange, ScreenerQuery } from './types'

export const SCREENER_HASH = '#/screener'

export const isScreenerHash = (hash: string): boolean => /^#\/screener(\?|$)/.test(hash)

const exchangeCode = (exchange: ScreenerExchange): string | undefined => getExchangeAdapter(exchange)?.screener?.code

type NumberKey =
  'minVolUsd' | 'maxVolUsd' | 'minChangePct' | 'maxChangePct' | 'minRangePos' | 'maxRangePos' |
  'minFundingPct' | 'maxFundingPct' | 'minOiUsd' | 'maxOiUsd'

/** [URL 이름, 조건 키, 단위]. 금액은 백만 USD로 적는다 */
const NUMBERS: Array<[string, NumberKey, number]> = [
  ['minVol', 'minVolUsd', 1e6], ['maxVol', 'maxVolUsd', 1e6],
  ['minChg', 'minChangePct', 1], ['maxChg', 'maxChangePct', 1],
  ['minPos', 'minRangePos', 1], ['maxPos', 'maxRangePos', 1],
  ['minFr', 'minFundingPct', 1], ['maxFr', 'maxFundingPct', 1],
  ['minOi', 'minOiUsd', 1e6], ['maxOi', 'maxOiUsd', 1e6]
]

type ChoiceKey = 'assetClass' | 'tradfiGroup' | 'sortBy' | 'sortDir' | 'viewMode' | 'gridSize' | 'gridTf'

const CHOICES: Array<[string, ChoiceKey, string[]]> = [
  ['asset', 'assetClass', ['all', 'crypto', 'tradfi']],
  ['tg', 'tradfiGroup', TRADFI_GROUPS.map(g => g.id).filter(id => id !== 'all')],
  ['sort', 'sortBy', ['quoteVolume24h', 'change24hPct', 'price', 'rangePos24h', 'fundingRatePct', 'openInterestUsd']],
  ['dir', 'sortDir', ['desc', 'asc']],
  ['view', 'viewMode', ['table', 'grid']],
  ['grid', 'gridSize', ['2x2', '3x2', '3x3', '4x3']],
  ['tf', 'gridTf', ['1h', '4h', '1d']]
]

/** 프리셋(또는 기본값)과 다른 항목만 적는다. 지운 숫자 조건은 빈 값으로 남긴다 */
export function serializeScreenerQuery (query: ScreenerQuery): string {
  const preset = findPreset(query.preset)
  const base = preset ? applyPreset(DEFAULT_QUERY, preset.id) : DEFAULT_QUERY
  const params = new URLSearchParams()
  if (preset) params.set('preset', preset.id)
  if (query.search) params.set('q', query.search)
  if (query.exchanges.join() !== base.exchanges.join()) {
    params.set('ex', query.exchanges.map(exchangeCode).filter(Boolean).join(','))
  }
  for (const [name, key, unit] of NUMBERS) {
    const value = query[key]
    if (value !== base[key]) params.set(name, value === null ? '' : String(value / unit))
  }
  for (const [name, key] of CHOICES) {
    if (query[key] !== base[key] && query[key] !== undefined) params.set(name, query[key]!)
  }
  if (query.onlyFavorites !== base.onlyFavorites) params.set('fav', query.onlyFavorites ? '1' : '0')
  if (query.showEma !== base.showEma) params.set('ema', query.showEma ? '1' : '0')
  const text = params.toString()
  return text ? `${SCREENER_HASH}?${text}` : SCREENER_HASH
}

/** 스크리너 해시가 아니면 null. 알 수 없는 값은 무시한다 */
export function parseScreenerQuery (hash: string): ScreenerQuery | null {
  if (!isScreenerHash(hash)) return null
  const params = new URLSearchParams(hash.slice(SCREENER_HASH.length + 1))
  const preset = findPreset(params.get('preset'))
  const query: ScreenerQuery = preset
    ? applyPreset(DEFAULT_QUERY, preset.id)
    : { ...DEFAULT_QUERY, exchanges: [] }

  query.search = (params.get('q') ?? '').slice(0, 60)
  const exchanges = params.get('ex')
  if (exchanges !== null) {
    const codes = exchanges.split(',')
    query.exchanges = screenerExchanges().filter(e => codes.includes(exchangeCode(e)!))
  }
  for (const [name, key, unit] of NUMBERS) {
    const raw = params.get(name)
    if (raw === null) continue
    if (raw === '') {
      query[key] = null
      continue
    }
    const value = Number(raw)
    if (Number.isFinite(value)) query[key] = unit === 1 ? value : Math.round(value * unit)
  }
  for (const [name, key, allowed] of CHOICES) {
    const raw = params.get(name)
    if (raw !== null && allowed.includes(raw)) (query as any)[key] = raw
  }
  if (params.has('fav')) query.onlyFavorites = params.get('fav') === '1'
  if (params.has('ema')) query.showEma = params.get('ema') === '1'
  return query
}
