import { IndicatorState, IndicatorStateSet } from '../types'

export const INDICATOR_TEMPLATES_KEY = 'oc:indicator-templates:v1'
export const MAX_INDICATOR_TEMPLATES = 10

export interface IndicatorTemplatePreset {
  id: string
  name: string
  state: IndicatorStateSet
}

type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem'>

const browserStorage = (): Storage | undefined => typeof localStorage === 'undefined' ? undefined : localStorage

function states (value: unknown): IndicatorState[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const out: IndicatorState[] = []
  for (const item of value as any[]) {
    if (typeof item?.name !== 'string' || !item.name || seen.has(item.name)) continue
    seen.add(item.name)
    const state: IndicatorState = { name: item.name }
    if (Array.isArray(item.calcParams) && item.calcParams.every((n: unknown) => Number.isFinite(n))) state.calcParams = [...item.calcParams]
    if (item.visible === false) state.visible = false
    out.push(state)
  }
  return out
}

/** 형식이 어긋난 항목은 버리고 개수 제한을 적용한다 */
export function normalizeIndicatorTemplates (raw: unknown): IndicatorTemplatePreset[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter(t => typeof t?.id === 'string' && typeof t.name === 'string' && t.name)
    .slice(0, MAX_INDICATOR_TEMPLATES)
    .map(t => ({ id: t.id, name: t.name, state: { main: states(t.state?.main), sub: states(t.state?.sub) } }))
}

export function loadIndicatorTemplates (storage: KeyValueStorage | undefined = browserStorage()): IndicatorTemplatePreset[] {
  try {
    return normalizeIndicatorTemplates(JSON.parse(storage?.getItem(INDICATOR_TEMPLATES_KEY) ?? '[]'))
  } catch {
    return []
  }
}

function write (list: IndicatorTemplatePreset[], storage: KeyValueStorage | undefined): boolean {
  if (!storage) return false
  try {
    storage.setItem(INDICATOR_TEMPLATES_KEY, JSON.stringify(list))
    return true
  } catch {
    return false
  }
}

/** 같은 이름은 덮어쓴다. 이름이 비었거나 가득 찼거나 저장에 실패하면 null */
export function saveIndicatorTemplate (
  name: string,
  state: IndicatorStateSet,
  storage: KeyValueStorage | undefined = browserStorage()
): IndicatorTemplatePreset[] | null {
  const trimmed = name.trim().slice(0, 40)
  if (!trimmed) return null
  const list = loadIndicatorTemplates(storage)
  const index = list.findIndex(t => t.name === trimmed)
  if (index < 0 && list.length >= MAX_INDICATOR_TEMPLATES) return null
  const entry: IndicatorTemplatePreset = {
    id: index >= 0 ? list[index].id : `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    name: trimmed,
    state: { main: states(state.main), sub: states(state.sub) }
  }
  const next = index >= 0 ? list.map((t, i) => i === index ? entry : t) : [...list, entry]
  return write(next, storage) ? next : null
}

export function deleteIndicatorTemplate (id: string, storage: KeyValueStorage | undefined = browserStorage()): IndicatorTemplatePreset[] {
  const next = loadIndicatorTemplates(storage).filter(t => t.id !== id)
  write(next, storage)
  return next
}
