import { IndicatorTemplate, getSupportedIndicators, registerIndicator } from 'klinecharts'

export interface IndicatorSettingField {
  labelKo: string
  labelEn: string
  /** template.calcParams의 같은 순번 기본값 */
  default: number
  precision?: number
  min?: number
}

export interface IndicatorPlugin<D = any> {
  template: IndicatorTemplate<D>
  labelKo: string
  labelEn: string
  pane: 'main' | 'sub'
  settingFields?: IndicatorSettingField[]
}

const NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,39}$/
const plugins = new Map<string, IndicatorPlugin>()

/**
 * 지표를 KLineChart에 등록하고 지표 창·설정 창·공유 링크에 노출한다. 차트를 만들기 전에 호출해야 저장된 배치가 복원된다
 */
export function registerIndicatorPlugin<D = any> (plugin: IndicatorPlugin<D>): void {
  const { template, pane, settingFields = [] } = plugin
  const name = template?.name
  if (typeof name !== 'string' || !NAME_PATTERN.test(name)) throw new Error('지표 이름은 영문자로 시작하는 영문·숫자·_ 40자 이내여야 합니다')
  if (typeof template.calc !== 'function') throw new Error(`${name}: template.calc 함수가 필요합니다`)
  if (pane !== 'main' && pane !== 'sub') throw new Error(`${name}: pane은 'main' 또는 'sub'입니다`)
  if (!plugins.has(name) && getSupportedIndicators().includes(name)) throw new Error(`${name}: 이미 있는 지표 이름입니다`)
  if (template.calcParams && settingFields.length > 0 && template.calcParams.length !== settingFields.length) {
    throw new Error(`${name}: calcParams와 settingFields의 개수가 다릅니다`)
  }
  const calcParams = template.calcParams ?? settingFields.map(f => f.default)
  registerIndicator<D>({ ...template, calcParams })
  plugins.set(name, plugin as IndicatorPlugin)
}

export const getIndicatorPlugin = (name: string): IndicatorPlugin | undefined => plugins.get(name)

export function listIndicatorPlugins (pane?: 'main' | 'sub'): IndicatorPlugin[] {
  const all = Array.from(plugins.values())
  return pane ? all.filter(p => p.pane === pane) : all
}

export function indicatorPluginLabel (name: string, locale: string): string | undefined {
  const plugin = plugins.get(name)
  if (!plugin) return undefined
  return locale === 'ko-KR' ? plugin.labelKo : plugin.labelEn
}
