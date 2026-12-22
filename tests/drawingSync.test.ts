import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadDrawingsFromStorage, SavedDrawing } from '../src/storage/drawingStorage'
import {
  ChannelLike,
  commitDrawingChanges,
  createDrawingHub,
  createDrawingSubscriber,
  DrawingHub,
  drawingChangeFor,
  mergeDrawingLists
} from '../src/storage/drawingSync'
import { UndoStack } from '../src/storage/undoManager'
import { MemoryStorage } from './helpers/memoryStorage'

const btc = { ticker: 'BTCUSDT', exchange: 'BINANCE_PERP' }
const eth = { ticker: 'ETHUSDT', exchange: 'BINANCE_PERP' }
const line = (id: string, value = 1): SavedDrawing => ({ id, name: 'horizontalStraightLine', points: [{ rawTimestamp: 1000, value }] })
const ids = (list: SavedDrawing[]) => list.map(d => d.id)

afterEach(() => { vi.useRealTimers() })

/** 탭마다 채널 객체가 따로 있고, 자기 메시지는 받지 않는 BroadcastChannel 대역 */
function fakeBus () {
  const channels = new Set<ChannelLike>()
  return (): ChannelLike => {
    const channel: ChannelLike = {
      onmessage: null,
      postMessage: data => {
        for (const other of channels) {
          if (other !== channel) other.onmessage?.({ data: structuredClone(data) })
        }
      },
      close: () => { channels.delete(channel) }
    }
    channels.add(channel)
    return channel
  }
}

function subscriber (hub: DrawingHub, originId: string, symbol = btc) {
  const state = { reloads: 0, busy: false }
  const sub = createDrawingSubscriber(hub, {
    originId,
    storageKey: () => drawingChangeFor('p', symbol, originId).storageKey,
    isBusy: () => state.busy,
    reload: () => { state.reloads += 1 }
  })
  return { state, sub }
}

const hub = () => createDrawingHub({ channelFactory: () => null, storageTarget: null, remoteDelayMs: 0 })

describe('drawingSync', () => {
  it('자기 발신과 다른 종목은 무시하고 같은 종목만 다시 읽는다', () => {
    const h = hub()
    const a = subscriber(h, 'a')
    const b = subscriber(h, 'b')
    const c = subscriber(h, 'c', eth)
    h.publish(drawingChangeFor('p', btc, 'a'))
    expect([a.state.reloads, b.state.reloads, c.state.reloads]).toEqual([0, 1, 0])
    b.sub.dispose()
    h.publish(drawingChangeFor('p', btc, 'a'))
    expect(b.state.reloads).toBe(1)
  })

  it('작도 중에는 미뤘다가 끝난 뒤 한 번만 반영한다', () => {
    const h = hub()
    const b = subscriber(h, 'b')
    b.state.busy = true
    h.publish(drawingChangeFor('p', btc, 'a'))
    h.publish(drawingChangeFor('p', btc, 'a'))
    b.sub.flush()
    expect(b.state.reloads).toBe(0)
    b.state.busy = false
    b.sub.flush()
    b.sub.flush()
    expect(b.state.reloads).toBe(1)
  })

  it('BroadcastChannel로 다른 탭에 전달하고 되돌려 보내지 않는다', () => {
    const open = fakeBus()
    const tab1 = createDrawingHub({ channelFactory: open, storageTarget: null, remoteDelayMs: 0 })
    const tab2 = createDrawingHub({ channelFactory: open, storageTarget: null, remoteDelayMs: 0 })
    const local = subscriber(tab1, 'x')
    const remote = subscriber(tab2, 'y')
    tab1.publish(drawingChangeFor('p', btc, 'x'))
    expect([local.state.reloads, remote.state.reloads]).toEqual([0, 1])
    tab2.close()
    tab1.publish(drawingChangeFor('p', btc, 'x'))
    expect(remote.state.reloads).toBe(1)
  })

  it('다른 탭 메시지는 저장소 반영을 기다린 뒤 전달한다', () => {
    vi.useFakeTimers()
    const open = fakeBus()
    const tab1 = createDrawingHub({ channelFactory: open, storageTarget: null })
    const tab2 = createDrawingHub({ channelFactory: open, storageTarget: null })
    const remote = subscriber(tab2, 'y')
    tab1.publish(drawingChangeFor('p', btc, 'x'))
    expect(remote.state.reloads).toBe(0)
    vi.advanceTimersByTime(30)
    expect(remote.state.reloads).toBe(1)
  })

  it('BroadcastChannel이 없으면 storage 이벤트로 대신한다', () => {
    const target = new EventTarget()
    const h = createDrawingHub({ channelFactory: () => null, storageTarget: target as any, remoteDelayMs: 0 })
    const s = subscriber(h, 'a')
    target.dispatchEvent(Object.assign(new Event('storage'), { key: drawingChangeFor('p', btc, 'z').storageKey }))
    target.dispatchEvent(Object.assign(new Event('storage'), { key: 'oc:watchlists:v1' }))
    expect(s.state.reloads).toBe(1)
  })
})

describe('같은 종목 다중 패널 덮어쓰기 방지 (D5)', () => {
  const pane = (storage: MemoryStorage) => {
    let base = loadDrawingsFromStorage('p', btc, storage)
    let chart = [...base]
    return {
      get chart () { return chart },
      save (next: SavedDrawing[]) {
        chart = next
        commitDrawingChanges('p', btc, base, chart, storage)
        base = chart
      }
    }
  }

  it('서로를 다시 읽기 전에 저장해도 둘 다 남는다', () => {
    const storage = new MemoryStorage()
    const a = pane(storage)
    const b = pane(storage)
    a.save([line('a1')])
    b.save([line('b1')])
    expect(ids(loadDrawingsFromStorage('p', btc, storage))).toEqual(['a1', 'b1'])
    a.save([line('a1'), line('a2')])
    expect(ids(loadDrawingsFromStorage('p', btc, storage)).sort()).toEqual(['a1', 'a2', 'b1'])
  })

  it('다른 패널의 삭제·수정을 낡은 화면이 되살리거나 되돌리지 않는다', () => {
    const storage = new MemoryStorage()
    pane(storage).save([line('x'), line('y')])
    const a = pane(storage)
    const b = pane(storage)
    a.save([line('y', 9)])
    b.save([line('x'), line('y'), line('z')])
    expect(loadDrawingsFromStorage('p', btc, storage)).toEqual([line('y', 9), line('z')])
  })

  it('이 패널에서 지우거나 고친 것은 반영한다', () => {
    const base = [line('x'), line('y')]
    expect(mergeDrawingLists(base, base, [line('y', 3)])).toEqual([line('y', 3)])
    // 저장 형식의 기본값 생략은 변경으로 보지 않는다
    const explicit = { ...line('x'), lock: false, visible: true, groupId: 'drawing_tools', mode: 'normal' as any }
    expect(mergeDrawingLists([line('x')], [line('x', 5)], [explicit])).toEqual([line('x', 5)])
  })

  it('원격 변경을 이력에 반영해 실행 취소가 남의 작도를 지우지 않는다', () => {
    const stack = new UndoStack<SavedDrawing[]>([])
    stack.push([line('mine1')])
    const before = [line('mine1')]
    const stored = [line('mine1'), line('theirs')]
    stack.map(entry => mergeDrawingLists(before, stored, entry))
    stack.push([...stored, line('mine2')])
    expect(ids(stack.undo()!)).toEqual(['mine1', 'theirs'])
    expect(ids(stack.undo()!)).toEqual(['theirs'])
  })
})
