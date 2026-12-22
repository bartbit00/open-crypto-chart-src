import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  addLayoutPreset,
  applyLayoutPreset,
  applyPaneChange,
  builtinPresets,
  createDebouncedSaver,
  createDefaultWorkspace,
  deleteLayoutPreset,
  focusPane,
  LAYOUT_MODES,
  LAYOUT_PANE_COUNT,
  loadLayoutPresets,
  loadWorkspace,
  MAX_LAYOUT_PRESETS,
  renameLayoutPreset,
  saveLayoutPresets,
  saveWorkspace,
  setLayout,
  setSync,
  toggleMaximize,
  WORKSPACE_CORRUPT_KEY,
  WORKSPACE_V2_KEY
} from '../src/app/stores/workspaceStore'
import { buildColorStyles, COLOR_PRESETS } from '../src/plugins/colorPresets'
import { createBackup, parseBackup, restoreBackup } from '../src/storage/backup'
import { MemoryStorage } from './helpers/memoryStorage'

const PREFIX = 'open-crypto-chart-terminal'
const V1_KEY = `${PREFIX}:workspace`
const eth = { ticker: 'ETHUSDT', exchange: 'BINANCE_PERP', pricePrecision: 2 }
const h4 = { multiplier: 4, timespan: 'hour', text: '4H' }
const v1 = JSON.stringify({
  symbol: eth,
  period: h4,
  mainIndicators: ['MA', 'VRVP'],
  subIndicators: ['VOL', 'RSI'],
  theme: 'light'
})

afterEach(() => { vi.useRealTimers() })

describe('워크스페이스 v2', () => {
  it('v1을 값 손실 없이 옮기고 원본 키는 그대로 둔다', () => {
    const storage = new MemoryStorage()
    storage.setItem(V1_KEY, v1)
    const ws = loadWorkspace(PREFIX, storage)
    expect(ws.version).toBe(2)
    expect(ws.theme).toBe('light')
    expect(ws.panes).toHaveLength(8)
    expect(ws.panes[0]).toMatchObject({
      symbol: eth,
      period: h4,
      mainIndicators: [{ name: 'MA' }, { name: 'VRVP' }],
      subIndicators: [{ name: 'VOL' }, { name: 'RSI' }]
    })
    expect(ws.panes[7].symbol).toEqual(eth)
    saveWorkspace(ws, storage)
    expect(storage.getItem(V1_KEY)).toBe(v1)
    expect(loadWorkspace(PREFIX, storage)).toEqual(ws)
  })

  it('깨진 v2는 원문을 남기고 v1 또는 기본값으로 복구한다', () => {
    const storage = new MemoryStorage()
    storage.setItem(WORKSPACE_V2_KEY, '{broken')
    expect(loadWorkspace(PREFIX, storage)).toEqual(createDefaultWorkspace())
    expect(storage.getItem(WORKSPACE_CORRUPT_KEY)).toBe('{broken')
    storage.setItem(V1_KEY, v1)
    expect(loadWorkspace(PREFIX, storage).panes[0].symbol).toEqual(eth)
    storage.setItem(V1_KEY, 'nope')
    expect(loadWorkspace(PREFIX, storage)).toEqual(createDefaultWorkspace())
  })

  it('잘못된 필드는 그 칸만 기본값으로 채운다', () => {
    const storage = new MemoryStorage()
    storage.setItem(WORKSPACE_V2_KEY, JSON.stringify({
      version: 2,
      layout: '99',
      activePane: 50,
      maximizedPane: 3,
      panes: [{ symbol: eth, period: { multiplier: -1, timespan: 'x' }, yAxisType: 'weird' }]
    }))
    const ws = loadWorkspace(PREFIX, storage)
    expect(ws.layout).toBe('1')
    expect(ws.activePane).toBe(0)
    expect(ws.maximizedPane).toBeNull()
    expect(ws.panes[0]).toMatchObject({ symbol: eth, period: { text: '15m' }, yAxisType: 'normal' })
    expect(ws.panes).toHaveLength(8)
  })

  it('용량 초과는 예외 없이 false', () => {
    const storage = new MemoryStorage()
    storage.failOn = () => true
    expect(saveWorkspace(createDefaultWorkspace(), storage)).toBe(false)
  })

  it('저장은 300ms 디바운스되어 마지막 값만 쓴다', () => {
    vi.useFakeTimers()
    const written: number[] = []
    const saver = createDebouncedSaver<number>(v => written.push(v))
    saver.schedule(1)
    vi.advanceTimersByTime(200)
    saver.schedule(2)
    vi.advanceTimersByTime(299)
    expect(written).toEqual([])
    vi.advanceTimersByTime(1)
    expect(written).toEqual([2])
    saver.schedule(3)
    saver.cancel()
    saver.flush()
    expect(written).toEqual([2])
  })

  it('7종 분할의 패널 수와 분할 축소 시 활성·최대화 보정', () => {
    expect(LAYOUT_MODES.map(m => LAYOUT_PANE_COUNT[m])).toEqual([1, 2, 2, 3, 4, 6, 8])
    let ws = toggleMaximize(setLayout(createDefaultWorkspace(), '8'), 7)
    expect(ws).toMatchObject({ activePane: 7, maximizedPane: 7 })
    for (const mode of ['6', '4', '3', '2h', '2v'] as const) {
      const next = setLayout(ws, mode)
      expect(next.activePane).toBeLessThan(LAYOUT_PANE_COUNT[mode])
      expect(next.maximizedPane).toBeNull()
    }
    ws = setLayout(ws, '1')
    expect(ws).toMatchObject({ activePane: 0, maximizedPane: null })
    expect(toggleMaximize(ws, 0).maximizedPane).toBeNull()
    const max = toggleMaximize(setLayout(ws, '4'), 1)
    expect(focusPane(max, 2)).toMatchObject({ activePane: 2, maximizedPane: 2 })
    expect(toggleMaximize(max, 1).maximizedPane).toBeNull()
  })

  it('종목·주기 동기화는 설정한 항목만 다른 패널에 퍼진다', () => {
    const base = createDefaultWorkspace()
    const next = { ...base.panes[1], symbol: eth, period: h4 }
    const synced = applyPaneChange(base, 1, next, { symbol: true, period: true })
    expect(synced.panes.every(p => p.symbol.ticker === 'ETHUSDT')).toBe(true)
    expect(synced.panes[0].period.text).toBe('15m')
    const on = setSync({ ...synced, activePane: 1 }, 'period', true)
    expect(on.panes.every(p => p.period.text === '4H')).toBe(true)
  })

  it('배치는 8개까지 저장·불러오기·이름 변경·삭제', () => {
    const storage = new MemoryStorage()
    const ws = setLayout(createDefaultWorkspace(), '6')
    ws.panes[5] = { ...ws.panes[5], symbol: eth, mainIndicators: [{ name: 'MA', calcParams: [7, 25] }], yAxisType: 'log' }
    let list = loadLayoutPresets(storage)
    for (let i = 0; i < MAX_LAYOUT_PRESETS; i += 1) list = addLayoutPreset(list, `배치 ${i}`, ws, `id${i}`)!
    expect(addLayoutPreset(list, '아홉 번째', ws)).toBeNull()
    expect(addLayoutPreset([], '   ', ws)).toBeNull()
    saveLayoutPresets(list, storage)

    const loaded = loadLayoutPresets(storage)
    expect(loaded).toHaveLength(8)
    const applied = applyLayoutPreset(createDefaultWorkspace(), loaded[0])
    expect(applied.layout).toBe('6')
    expect(applied.panes[5]).toEqual(ws.panes[5])
    expect(renameLayoutPreset(loaded, 'id0', '새 이름')[0].name).toBe('새 이름')
    expect(deleteLayoutPreset(loaded, 'id0')).toHaveLength(7)
  })

  it('기본 배치 3종', () => {
    const ws = createDefaultWorkspace()
    ws.panes[0] = { ...ws.panes[0], symbol: eth }
    const [mtf, market, focus] = builtinPresets(ws)
    expect(mtf.panes.slice(0, 4).map(p => p.period.text)).toEqual(['15m', '1H', '4H', '1D'])
    expect(mtf.panes[3].symbol).toEqual(eth)
    expect(market.panes.slice(0, 4).map(p => p.symbol.ticker)).toEqual(['BTCUSDT', 'ETHUSDT', 'KIMP:BTC', 'RATIO:ETHBTC'])
    expect(market.sync.symbol).toBe(false)
    expect(focus.layout).toBe('1')
    expect(focus.panes[0].symbol).toEqual(eth)
  })

  it('색 프리셋은 글로벌 초록/빨강, 한국식 빨강/파랑', () => {
    expect(buildColorStyles('global').candle.bar).toMatchObject({ upColor: '#10B981', downColor: '#EF4444' })
    expect(buildColorStyles('korean').candle.bar).toMatchObject({ upColor: '#E11D48', downColor: '#2563EB' })
    expect(buildColorStyles('korean').indicator.bars[0].upColor).toBe('rgba(225, 29, 72, 0.7)')
    const used = Object.values(COLOR_PRESETS).flatMap(p => [p.up, p.down]).map(c => c.toUpperCase())
    for (const banned of ['#2962FF', '#089981', '#F23645']) expect(used).not.toContain(banned)
  })
})

describe('전체 백업', () => {
  const drawing = (id: string, value = 1) => ({ id, name: 'horizontalStraightLine', points: [{ rawTimestamp: 1000, value }] })

  const seed = (): MemoryStorage => {
    const storage = new MemoryStorage()
    const ws = setLayout(createDefaultWorkspace(), '4')
    saveWorkspace(ws, storage)
    saveLayoutPresets(addLayoutPreset([], '내 배치', ws, 'a')!, storage)
    storage.setItem('oc:watchlists:v1', JSON.stringify({ version: 1, activeGroupId: 'g', groups: [{ id: 'g', name: '묶음', items: [{ key: 'BINANCE_PERP:ETHUSDT', symbol: eth, addedAt: 1 }] }] }))
    storage.setItem(`${PREFIX}:alerts`, JSON.stringify([{ id: 'al1', ticker: 'BTCUSDT', exchange: 'BINANCE_PERP', condition: 'above', targetPrice: 1, createdAt: 1 }]))
    storage.setItem(`${PREFIX}:drawings:BINANCE_PERP:BTCUSDT`, JSON.stringify([{ ...drawing('a'), extendData: { text: '긴 메모 '.repeat(600) } }]))
    storage.setItem(`${PREFIX}:drawings:SYNTHETIC:KIMP:BTC`, JSON.stringify([drawing('b')]))
    return storage
  }

  it('빈 저장소로 왕복해도 같은 내용', () => {
    const source = seed()
    const backup = createBackup(PREFIX, source)
    const target = new MemoryStorage()
    restoreBackup(parseBackup(JSON.stringify(backup)), PREFIX, target)
    expect({ ...createBackup(PREFIX, target), exportedAt: '' }).toEqual({ ...backup, exportedAt: '' })
    expect(Object.keys(backup.drawings)).toEqual(['BINANCE_PERP:BTCUSDT', 'SYNTHETIC:KIMP:BTC'])
  })

  it('복원은 기존 작도·알람을 지우지 않고 같은 id만 백업 값으로 바꾼다', () => {
    const backup = parseBackup(JSON.stringify(createBackup(PREFIX, seed())))
    const target = new MemoryStorage()
    const key = `${PREFIX}:drawings:SYNTHETIC:KIMP:BTC`
    target.setItem(key, JSON.stringify([drawing('mine', 5), drawing('b', 9)]))
    restoreBackup(backup, PREFIX, target)
    expect(JSON.parse(target.getItem(key)!)).toEqual([drawing('mine', 5), drawing('b', 1)])
  })

  it('잘못된 파일은 거부한다', () => {
    const good = createBackup(PREFIX, seed())
    expect(() => parseBackup('nope')).toThrow()
    expect(() => parseBackup(JSON.stringify({ ...good, app: 'x' }))).toThrow()
    expect(() => parseBackup(JSON.stringify({ ...good, drawings: { 'NOPE:X': [] } }))).toThrow()
    expect(() => parseBackup(JSON.stringify({ ...good, alerts: [{}] }))).toThrow()
    expect(() => parseBackup(JSON.stringify({ ...good, watchlists: { version: 9 } }))).toThrow()
  })

  it('저장 도중 용량이 차면 모두 되돌린다', () => {
    const backup = createBackup(PREFIX, seed())
    const target = new MemoryStorage()
    target.setItem('oc:layouts:v1', '[]')
    target.setItem(`${PREFIX}:alerts`, '[]')
    const before = target.dump()
    let failed = false
    target.failOn = key => {
      if (failed || !key.includes('KIMP')) return false
      failed = true
      return true
    }
    expect(() => restoreBackup(backup, PREFIX, target)).toThrow()
    const after = target.dump()
    delete after['oc:backup:pre-restore']
    expect(after).toEqual(before)
  })
})
