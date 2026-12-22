import type { AlertV2 } from '../src/alerts/alertStore'
import type { TrendlineSpec } from '../src/alerts/lineValue'

export const BACKUP_FILE: string
export const STATE_FILE: string
export const EXCHANGE_LABELS: Record<string, string>

export interface RunnerHit {
  alert: AlertV2
  target: number
  price: number
  up: boolean
}

export interface RunnerDeps {
  gistId: string
  gistToken: string
  botToken: string
  chatId: string
  fetchImpl?: typeof fetch
  now?: number
}

export function trendlinePriceAtRunner (spec: TrendlineSpec, ts: number): number | null
export function evaluateAlerts (
  alerts: AlertV2[],
  prices: Record<string, number>,
  prevPrices: Record<string, number>,
  now: number,
  prevTimes?: Record<string, number>
): { hits: RunnerHit[], updatedAlerts: AlertV2[], changed: boolean }
export function fetchMarketPrices (
  symbolKeys: string[],
  fetchImpl?: typeof fetch
): Promise<{ prices: Record<string, number>, failed: string[] }>
export function formatTelegramAlert (hit: RunnerHit): string
export function runAlertCycle (deps: RunnerDeps): Promise<{
  skipped?: 'no-backup'
  active: number
  hits: number
  sent: number
  pending: number
  failed: string[]
}>
export function main (
  env?: Record<string, string | undefined>,
  log?: (message: string) => void,
  fetchImpl?: typeof fetch
): Promise<number>
