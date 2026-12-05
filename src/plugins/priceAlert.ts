import { PriceAlertItem } from '../types'

function getAlertStorageKey (storageKey?: string): string {
  const prefix = storageKey && storageKey.trim().length > 0 ? storageKey.trim() : 'open-crypto-chart'
  return `${prefix}:alerts`
}

export function loadPriceAlerts (storageKey?: string): PriceAlertItem[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return []
    const raw = window.localStorage.getItem(getAlertStorageKey(storageKey))
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

export function savePriceAlerts (storageKey: string | undefined, alerts: PriceAlertItem[]): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return
    window.localStorage.setItem(getAlertStorageKey(storageKey), JSON.stringify(alerts))
  } catch {
    // ignore
  }
}

export function evaluatePriceAlerts (
  alerts: PriceAlertItem[],
  ticker: string,
  exchange: string,
  lastPrice: number
): { triggered: PriceAlertItem[], nextAlerts: PriceAlertItem[] } {
  if (!Number.isFinite(lastPrice) || alerts.length === 0) {
    return { triggered: [], nextAlerts: alerts }
  }
  const cleanTicker = ticker.replace(/\.P$/i, '').toUpperCase()
  const triggered: PriceAlertItem[] = []
  const nextAlerts = alerts.map(a => {
    if (a.triggered) return a
    const alertTicker = a.ticker.replace(/\.P$/i, '').toUpperCase()
    if (alertTicker !== cleanTicker || (a.exchange && exchange && a.exchange !== exchange)) {
      return a
    }
    const hit = a.condition === 'above'
      ? lastPrice >= a.targetPrice
      : lastPrice <= a.targetPrice
    if (hit) {
      const updated = { ...a, triggered: true }
      triggered.push(updated)
      return updated
    }
    return a
  })
  return { triggered, nextAlerts }
}

export function playAlertBeep (): void {
  try {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext
    if (!AudioCtx) return
    const ctx = new AudioCtx()
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = 'sine'
    osc.frequency.setValueAtTime(880, ctx.currentTime)
    osc.frequency.setValueAtTime(1174.66, ctx.currentTime + 0.12)
    gain.gain.setValueAtTime(0.08, ctx.currentTime)
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35)
    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.start()
    osc.stop(ctx.currentTime + 0.35)
  } catch {
    // ignore audio policy restrictions
  }
}

export function sendBrowserAndWebhookAlert (
  alert: PriceAlertItem,
  lastPrice: number,
  telegramWebhookUrl?: string
): void {
  playAlertBeep()
  const dir = alert.condition === 'above' ? '상향 돌파' : '하향 이탈'
  const msg = `[${alert.ticker}] 목표가 ${alert.targetPrice} ${dir} (현재가 ${lastPrice})${alert.note ? ` · ${alert.note}` : ''}`

  try {
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      new Notification('코인 차트 가격 알림', { body: msg })
    }
  } catch {
    // ignore
  }

  if (telegramWebhookUrl && telegramWebhookUrl.startsWith('http')) {
    fetch(telegramWebhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: msg, alert, lastPrice })
    }).catch(() => {})
  }
}
