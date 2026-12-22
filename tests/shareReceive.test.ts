import { describe, expect, it, vi } from 'vitest'
import { loadDrawingsFromStorage, SavedDrawing, saveDrawingsToStorage } from '../src/storage/drawingStorage'
import { encodeSharedChartState, SharedChartPayload } from '../src/plugins/shareChartHelpers'
import {
  commitSharedDrawings,
  getDrawingBackupKey,
  inspectShareToken,
  mergeSharedDrawings
} from '../src/plugins/shareValidation'
import { MemoryStorage } from './helpers/memoryStorage'

const symbol = { ticker: 'BTCUSDT', exchange: 'BINANCE_PERP', pricePrecision: 1 }
const line = (id: string, value = 1): SavedDrawing => ({ id, name: 'horizontalStraightLine', points: [{ rawTimestamp: 1000, value }] })

const payload = (drawings: SavedDrawing[] = [line('s1')], extra: Partial<SharedChartPayload> = {}): SharedChartPayload => ({
  symbol,
  period: { multiplier: 4, timespan: 'hour', text: '4H' },
  mainIndicators: ['MA'],
  subIndicators: ['VOL'],
  drawings,
  ...extra
})

const raw = (data: unknown): string => {
  const bytes = new TextEncoder().encode(typeof data === 'string' ? data : JSON.stringify(data))
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return `u.${btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')}`
}
const wire = (over: Record<string, unknown> = {}) => ({
  v: 1,
  s: { ticker: 'BTCUSDT', exchange: 'BINANCE_PERP' },
  p: { multiplier: 4, timespan: 'hour', text: '4H' },
  mi: [],
  si: [],
  d: [],
  ...over
})

const reason = async (token: string): Promise<string> => {
  const result = await inspectShareToken(token)
  if (result.ok) throw new Error('통과하면 안 되는 링크')
  return result.reason
}

describe('공유 링크 검증', () => {
  it('정상 링크와 빈 작도 링크', async () => {
    const ok = await inspectShareToken(await encodeSharedChartState(payload()))
    expect(ok.ok && ok.payload.drawings).toHaveLength(1)
    const empty = await inspectShareToken(await encodeSharedChartState(payload([])))
    expect(empty.ok && empty.payload.drawings).toEqual([])
  })

  it('손상된 링크', async () => {
    for (const token of ['garbage', 'z.!!!', 'z.AAAA', raw('{nope'), raw('null'), raw('[]')]) {
      expect((await inspectShareToken(token)).ok).toBe(false)
    }
  })

  it('압축을 풀면 1MiB를 넘는 링크와 작도 200개 초과', async () => {
    const huge = await encodeSharedChartState(payload([{ ...line('a'), extendData: { text: 'x'.repeat(1_100_000) } }]))
    expect(huge.length).toBeLessThan(10_000)
    expect(await reason(huge)).toContain('1MiB')
    expect(await reason(raw('x'.repeat(1_100_000)))).toContain('1MiB')
    expect(await reason(raw(wire({ d: Array.from({ length: 201 }, (_, i) => line(`d${i}`)) })))).toContain('200')
  })

  it('비유한 좌표와 화이트리스트 밖의 값', async () => {
    const infinite = JSON.stringify(wire({ d: [line('a', 12345)] })).replace('12345', '1e999')
    expect(await reason(raw(infinite))).toContain('좌표')
    expect((await inspectShareToken(raw(wire({ d: [{ id: 'a', name: 'horizontalStraightLine', points: [{ rawTimestamp: 1, value: null }] }] })))).ok).toBe(false)
    expect(await reason(raw(wire({ v: 2 })))).toContain('버전')
    expect(await reason(raw(wire({ s: { ticker: '<img src=x>' } })))).toContain('종목')
    expect(await reason(raw(wire({ s: { ticker: 'BTCUSDT', exchange: 'EVIL' } })))).toContain('거래소')
    expect(await reason(raw(wire({ p: { multiplier: 1, timespan: 'tick' } })))).toContain('시간봉')
    expect(await reason(raw(wire({ mi: ['EVIL'] })))).toContain('지표')
    expect(await reason(raw(wire({ d: [{ ...line('a'), name: 'evilOverlay' }] })))).toContain('작도')
  })

  it('프로토타입 오염 키는 버리고 외부 문자열은 그대로 텍스트로 둔다', async () => {
    const data = JSON.stringify(wire({
      s: { ticker: 'BTCUSDT', shortName: '<img onerror=alert(1)>' },
      d: [{ ...line('a'), styles: { line: { color: '#fff' } } }]
    })).replace('"line":{', '"__proto__":{"polluted":true},"line":{')
    const result = await inspectShareToken(raw(data))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(Object.keys(result.payload.drawings[0].styles!)).toEqual(['line'])
    expect(result.payload.symbol.shortName).toBe('<img onerror=alert(1)>')
  })
})

describe('공유 작도 반영', () => {
  const seeded = () => {
    const storage = new MemoryStorage()
    saveDrawingsToStorage('p', symbol, [line('same', 1), line('mine', 2)], storage)
    return storage
  }

  it('승인 전(검사·미리보기·취소)에는 저장소가 바뀌지 않는다', async () => {
    const storage = seeded()
    const before = storage.dump()
    vi.stubGlobal('window', { localStorage: storage })
    vi.stubGlobal('localStorage', storage)
    try {
      await inspectShareToken(await encodeSharedChartState(payload([line('same', 99)])))
    } finally {
      vi.unstubAllGlobals()
    }
    expect(storage.dump()).toEqual(before)
  })

  it('병합은 id가 겹치면 새 id를 주고 기존 작도를 보존한다', () => {
    const storage = seeded()
    const result = commitSharedDrawings('merge', 'p', payload([line('same', 99), line('new', 3)]), storage)
    expect(result.ok).toBe(true)
    const saved = loadDrawingsFromStorage('p', symbol, storage)
    expect(saved.map(d => d.points[0].value)).toEqual([1, 2, 99, 3])
    expect(new Set(saved.map(d => d.id)).size).toBe(4)
    expect(saved[0]).toEqual(line('same', 1))
    // 같은 링크를 다시 병합해도 같은 내용은 늘지 않는다
    expect(mergeSharedDrawings([line('same', 1)], [line('same', 1)])).toHaveLength(1)
    expect(mergeSharedDrawings([], [line('d', 1), line('d', 2)]).map(d => d.id)[1]).not.toBe('d')
  })

  it('교체는 기존 작도를 백업한 뒤 바꾼다', () => {
    const storage = seeded()
    const result = commitSharedDrawings('replace', 'p', payload(), storage)
    expect(result.ok && result.before.map(d => d.id)).toEqual(['same', 'mine'])
    expect(loadDrawingsFromStorage('p', symbol, storage).map(d => d.id)).toEqual(['s1'])
    const backups = JSON.parse(storage.getItem(getDrawingBackupKey('p'))!)
    expect(JSON.parse(backups[0].raw).map((d: SavedDrawing) => d.id)).toEqual(['same', 'mine'])
  })

  it('백업에 실패하면 교체하지 않는다', () => {
    const storage = seeded()
    const before = storage.dump()
    storage.failOn = key => key === getDrawingBackupKey('p')
    expect(commitSharedDrawings('replace', 'p', payload(), storage).ok).toBe(false)
    expect(storage.dump()).toEqual(before)
  })
})
