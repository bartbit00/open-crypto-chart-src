import { getSupportedIndicators } from 'klinecharts'
import { describe, expect, it } from 'vitest'
import { CORE_INDICATORS, registerCustomIndicators } from '../src/indicators'
import { getIndicatorPlugin, indicatorPluginLabel, listIndicatorPlugins, registerIndicatorPlugin } from '../src/plugins/indicatorPlugin'
import { validateSharePayload } from '../src/plugins/shareValidation'
import {
  INDICATOR_TEMPLATES_KEY, MAX_INDICATOR_TEMPLATES,
  deleteIndicatorTemplate, loadIndicatorTemplates, saveIndicatorTemplate
} from '../src/storage/indicatorTemplates'
import { MemoryStorage } from './helpers/memoryStorage'

registerCustomIndicators()

const plugin = (name: string) => ({
  pane: 'sub' as const,
  labelKo: '내 지표',
  labelEn: 'Mine',
  settingFields: [{ labelKo: '기간', labelEn: 'Period', default: 7 }],
  template: { name, calc: () => [] }
})

const share = (mi: string[]) => validateSharePayload({
  v: 1, s: { ticker: 'BTCUSDT', exchange: 'BINANCE_PERP' }, p: { multiplier: 1, timespan: 'hour' }, mi, si: [], d: []
})

describe('지표 플러그인', () => {
  it('핵심 지표 6종이 기본 파라미터로 등록되고, 두 번 등록해도 늘지 않는다', () => {
    registerCustomIndicators()
    expect(listIndicatorPlugins().map(p => p.template.name)).toEqual([...CORE_INDICATORS])
    const defaults = Object.fromEntries(listIndicatorPlugins().map(p => [p.template.name, p.settingFields!.map(f => f.default)]))
    expect(defaults).toEqual({
      ICHIMOKU: [9, 26, 52, 26], SUPERTREND: [10, 3], DONCHIAN: [20], KELTNER: [20, 10, 2], STOCH_RSI: [14, 14, 3, 3], ATR_STD: [14]
    })
    expect(listIndicatorPlugins('sub').map(p => p.template.name)).toEqual(['STOCH_RSI', 'ATR_STD'])
  })

  it('사용자 지표를 등록하면 목록·라벨·공유 검증에 나타난다', () => {
    expect(share(['MY_IND']).ok).toBe(false)
    registerIndicatorPlugin(plugin('MY_IND'))
    expect(getSupportedIndicators()).toContain('MY_IND')
    expect(getIndicatorPlugin('MY_IND')?.pane).toBe('sub')
    expect(indicatorPluginLabel('MY_IND', 'ko-KR')).toBe('내 지표')
    expect(indicatorPluginLabel('MY_IND', 'en-US')).toBe('Mine')
    expect(share(['MY_IND', 'ICHIMOKU']).ok).toBe(true)
  })

  it('기존 지표 이름·잘못된 이름·파라미터 개수 불일치는 거절', () => {
    expect(() => registerIndicatorPlugin(plugin('MA'))).toThrow()
    expect(() => registerIndicatorPlugin(plugin('CVD_SUB'))).toThrow()
    expect(() => registerIndicatorPlugin(plugin('1bad name'))).toThrow()
    expect(() => registerIndicatorPlugin({ ...plugin('OTHER'), template: { name: 'OTHER', calcParams: [1, 2], calc: () => [] } })).toThrow()
  })
})

describe('지표 묶음 저장', () => {
  const state = { main: [{ name: 'ICHIMOKU', calcParams: [9, 26, 52, 26] }], sub: [{ name: 'ATR_STD', calcParams: [14], visible: false }] }

  it('저장·같은 이름 덮어쓰기·삭제', () => {
    const storage = new MemoryStorage()
    const first = saveIndicatorTemplate(' 추세 ', state, storage)!
    expect(first[0]).toMatchObject({ name: '추세', state })
    const second = saveIndicatorTemplate('추세', { main: [], sub: [] }, storage)!
    expect(second).toHaveLength(1)
    expect(second[0].id).toBe(first[0].id)
    expect(deleteIndicatorTemplate(first[0].id, storage)).toEqual([])
  })

  it('빈 이름·초과·손상 데이터', () => {
    const storage = new MemoryStorage()
    expect(saveIndicatorTemplate('  ', state, storage)).toBeNull()
    for (let i = 0; i < MAX_INDICATOR_TEMPLATES; i += 1) saveIndicatorTemplate(`t${i}`, state, storage)
    expect(saveIndicatorTemplate('하나 더', state, storage)).toBeNull()
    storage.setItem(INDICATOR_TEMPLATES_KEY, '{bad')
    expect(loadIndicatorTemplates(storage)).toEqual([])
  })
})
