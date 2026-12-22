import { AlertChannelLike } from './alertStore'

export const LEADER_LOCK = 'oc-alert-leader'
export const LEADER_LEASE_KEY = 'oc:alerts:leader'

export interface LockManagerLike {
  request: (name: string, options: { signal?: AbortSignal }, callback: () => Promise<void> | void) => Promise<unknown>
}

export interface LeaderElectorOptions {
  /** null이면 Web Locks 미지원으로 보고 localStorage 리스를 쓴다 */
  locks?: LockManagerLike | null
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null
  channelFactory?: (name: string) => AlertChannelLike | null
  windowTarget?: Pick<Window, 'addEventListener' | 'removeEventListener'> | null
  now?: () => number
  heartbeatMs?: number
  /** 숨은 탭의 타이머는 1분까지 늦어지므로 그보다 길게 둔다 */
  ttlMs?: number
  id?: string
}

export interface LeaderElector {
  /** 리더가 되면 onElected. 돌려준 함수로 후보에서 빠진다 */
  acquire: (onElected: () => void, onLost: () => void) => () => void
  isLeader: () => boolean
}

const defaultLocks = (): LockManagerLike | null =>
  typeof window !== 'undefined' && typeof navigator !== 'undefined' && (navigator as any).locks
    ? (navigator as any).locks as LockManagerLike
    : null

const defaultStorage = (): LeaderElectorOptions['storage'] => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

const defaultChannel = (name: string): AlertChannelLike | null =>
  typeof window !== 'undefined' && typeof BroadcastChannel === 'function'
    ? new BroadcastChannel(name) as unknown as AlertChannelLike
    : null

export function createLeaderElector (options: LeaderElectorOptions = {}): LeaderElector {
  const now = options.now ?? Date.now
  const heartbeatMs = options.heartbeatMs ?? 5000
  const ttlMs = options.ttlMs ?? 75_000
  const id = options.id ?? `tab_${Math.random().toString(36).slice(2)}`
  let check: () => boolean = () => false

  const acquireLease = (onElected: () => void, onLost: () => void): (() => void) => {
    const storage = options.storage !== undefined ? options.storage : defaultStorage()
    // 저장소조차 없으면 다른 탭과 겨룰 수 없어 혼자 리더가 된다
    if (!storage) {
      check = () => true
      onElected()
      return () => { check = () => false }
    }
    const target = options.windowTarget !== undefined
      ? options.windowTarget
      : (typeof window !== 'undefined' ? window : null)
    let channel: AlertChannelLike | null = null
    try {
      channel = (options.channelFactory ?? defaultChannel)(LEADER_LOCK)
    } catch {
      channel = null
    }
    let leading = false

    const holder = (): { id: string, expiresAt: number } | null => {
      try {
        const raw = storage.getItem(LEADER_LEASE_KEY)
        return raw ? JSON.parse(raw) : null
      } catch {
        return null
      }
    }

    const tick = (): void => {
      const current = holder()
      if (!current || current.id === id || !(current.expiresAt > now())) {
        try {
          storage.setItem(LEADER_LEASE_KEY, JSON.stringify({ id, expiresAt: now() + ttlMs }))
        } catch {
          // 저장 실패: 아래 확인에서 리더가 아니게 된다
        }
      }
      const mine = holder()?.id === id
      if (mine === leading) return
      leading = mine
      if (mine) onElected()
      else onLost()
    }

    const giveUp = (): void => {
      if (holder()?.id !== id) return
      storage.removeItem(LEADER_LEASE_KEY)
      try {
        channel?.postMessage({ type: 'released' })
      } catch {
        // 닫힌 채널
      }
    }

    // 값을 쓴 탭이 여럿이어도 마지막에 남은 id 하나만 리더로 인정한다
    check = () => holder()?.id === id
    if (channel) channel.onmessage = () => tick()
    target?.addEventListener('pagehide', giveUp)
    const timer = setInterval(tick, heartbeatMs)
    tick()

    return () => {
      clearInterval(timer)
      target?.removeEventListener('pagehide', giveUp)
      giveUp()
      channel?.close()
      leading = false
      check = () => false
    }
  }

  return {
    isLeader: () => check(),

    acquire (onElected, onLost) {
      const locks = options.locks !== undefined ? options.locks : defaultLocks()
      if (!locks) return acquireLease(onElected, onLost)

      const controller = new AbortController()
      let release: (() => void) | null = null
      let fallback: (() => void) | null = null
      let cancelled = false

      const useLease = (): void => {
        if (!cancelled) fallback = acquireLease(onElected, onLost)
      }

      try {
        locks.request(LEADER_LOCK, { signal: controller.signal }, () => {
          if (cancelled) return
          check = () => true
          onElected()
          return new Promise<void>(resolve => { release = resolve })
        }).catch(useLease)
      } catch {
        useLease()
      }

      return () => {
        cancelled = true
        check = () => false
        if (fallback) fallback()
        else if (release) release()
        else controller.abort()
      }
    }
  }
}
