import { MarketKey } from '../datafeed/marketKey'
import { createTickerHub, HubRows, TickerHub } from '../datafeed/live/tickerHub'
import { fetchLiveMarketSummary } from '../datafeed/MultiExchangeDatafeed'
import { playAlertBeep } from '../plugins/priceAlert'
import {
  AlertDirection,
  AlertFireLog,
  AlertStore,
  alertStore,
  AlertV2,
  isValidAlertPrice,
  TERMINAL_ALERT_PREFIX
} from './alertStore'
import { createLeaderElector, LeaderElector } from './leader'

/** 직전 가격이 없으면(최초 틱) 기준가만 잡고 울리지 않는다 */
export function evaluateCross (
  prevPrice: number | undefined,
  curPrice: number,
  target: number,
  direction: AlertDirection
): boolean {
  if (prevPrice === undefined || !Number.isFinite(prevPrice) || !Number.isFinite(curPrice)) return false
  const up = prevPrice < target && curPrice >= target
  const down = prevPrice > target && curPrice <= target
  if (direction === 'cross_up') return up
  if (direction === 'cross_down') return down
  return up || down
}

export function formatFireMessage (fire: AlertFireLog): string {
  const up = fire.direction === 'cross_up' || (fire.direction === 'cross_any' && fire.triggerPrice >= fire.targetPrice)
  return `[${fire.ticker}] 목표가 ${fire.targetPrice} ${up ? '상향 돌파' : '하향 이탈'} (현재가 ${fire.triggerPrice})${fire.note ? ` · ${fire.note}` : ''}`
}

export interface AlertNotifier {
  notify: (fires: AlertFireLog[]) => void
}

export interface AlertEngineOptions {
  store: AlertStore
  hub: Pick<TickerHub, 'watch'>
  elector: LeaderElector
  notifier?: AlertNotifier
  now?: () => number
}

interface Baseline {
  /** 종목·목표가·방향이 바뀌면 기준가를 새로 잡는다 */
  sig: string
  prev?: number
}

const signature = (a: AlertV2): string => `${a.symbolKey}|${a.targetPrice}|${a.direction}`

export function createAlertEngine (options: AlertEngineOptions) {
  const { store, hub, elector } = options
  const now = options.now ?? Date.now
  const baselines = new Map<string, Baseline>()
  const listeners = new Set<(fires: AlertFireLog[]) => void>()
  let webhookUrl: string | undefined
  let refs = 0
  let leading = false
  let watched = ''
  let unwatch: (() => void) | null = null
  let release: (() => void) | null = null
  let unsubscribe: (() => void) | null = null
  /** watch()가 안에서 바로 내보내는 값은 옛 캐시라 기준가로 쓰지 않는다 */
  let subscribing = false

  const defaultNotifier: AlertNotifier = {
    notify (fires) {
      if (store.isSoundOn()) playAlertBeep()
      for (const fire of fires) {
        const message = formatFireMessage(fire)
        try {
          if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
            new Notification('코인 차트 가격 알림', { body: message })
          }
        } catch {
          // 알림 생성이 막힌 환경
        }
        if (webhookUrl?.startsWith('http')) {
          fetch(webhookUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: message, alert: fire, lastPrice: fire.triggerPrice })
          }).catch(() => {})
        }
      }
    }
  }
  const notifier = options.notifier ?? defaultNotifier

  const handleRows = (rows: HubRows): void => {
    if (subscribing || !leading || !elector.isLeader()) return
    const hits: Array<{ id: string, price: number }> = []
    for (const alert of store.list()) {
      if (alert.status !== 'active') continue
      const tick = rows[alert.symbolKey as MarketKey]
      const base = baselines.get(alert.id)
      if (!tick || !base || base.sig !== signature(alert)) continue
      if (!isValidAlertPrice(alert.symbolKey, tick.price)) continue
      if (evaluateCross(base.prev, tick.price, alert.targetPrice, alert.direction)) {
        hits.push({ id: alert.id, price: tick.price })
      }
      base.prev = tick.price
    }
    if (hits.length === 0) return
    const fired = store.recordFires(hits, now())
    if (fired.length === 0) return
    notifier.notify(fired)
    listeners.forEach(listener => listener(fired))
  }

  const stopWatching = (): void => {
    unwatch?.()
    unwatch = null
    watched = ''
    baselines.clear()
  }

  const sync = (): void => {
    if (!leading) return
    const active = store.list().filter(a => a.status === 'active')
    const ids = new Set<string>()
    for (const alert of active) {
      ids.add(alert.id)
      const sig = signature(alert)
      if (baselines.get(alert.id)?.sig !== sig) baselines.set(alert.id, { sig })
    }
    for (const id of Array.from(baselines.keys())) if (!ids.has(id)) baselines.delete(id)

    const keys = Array.from(new Set(active.map(a => a.symbolKey))).sort()
    const next = keys.join(' ')
    if (next === watched) return
    watched = next
    // 새 구독을 먼저 걸어야 공용 소켓이 닫혔다 다시 열리지 않는다
    const previous = unwatch
    subscribing = true
    try {
      unwatch = keys.length > 0 ? hub.watch(keys as MarketKey[], handleRows) : null
    } finally {
      subscribing = false
    }
    previous?.()
  }

  const shutdown = (): void => {
    leading = false
    unsubscribe?.()
    unsubscribe = null
    release?.()
    release = null
    stopWatching()
  }

  return {
    /** 여러 패널이 불러도 엔진은 하나다. 마지막 정지 함수가 불리면 멈춘다 */
    start (): () => void {
      refs += 1
      if (refs === 1) {
        store.migrateV1(TERMINAL_ALERT_PREFIX)
        unsubscribe = store.subscribe(sync)
        release = elector.acquire(
          () => {
            leading = true
            sync()
          },
          () => {
            leading = false
            stopWatching()
          }
        )
      }
      let stopped = false
      return () => {
        if (stopped) return
        stopped = true
        refs -= 1
        if (refs === 0) shutdown()
      }
    },

    onFire (listener: (fires: AlertFireLog[]) => void): () => void {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },

    setWebhookUrl (url: string): void {
      webhookUrl = url
    }
  }
}

export type AlertEngine = ReturnType<typeof createAlertEngine>

// 리플레이 봉은 여기로 들어올 길이 없다. 실시간 시세 허브만 구독한다
export const alertEngine: AlertEngine = createAlertEngine({
  store: alertStore,
  elector: createLeaderElector(),
  hub: createTickerHub({
    // 탭이 뒤에 있어도 알람은 계속 확인해야 한다
    isHidden: () => false,
    syntheticPrice: async ticker => (await fetchLiveMarketSummary({ ticker, exchange: 'SYNTHETIC' })).lastPrice
  })
})
