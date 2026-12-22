import type { UpbitTicker } from '../live/upbitLive'

// 탭·새로고침이 함께 쓰는 업비트 단기 상태. 저장소를 못 쓰면(SSR·Node·프라이빗 모드) 이 탭의 메모리만 쓴다
export const UPBIT_TICKER_CACHE_KEY = 'oc:upbit:tickers:v1'
export const UPBIT_REST_HITS_KEY = 'oc:upbit:restHits:v1'
export const UPBIT_REST_COOLDOWN_KEY = 'oc:upbit:restNextAt'
export const UPBIT_WS_COOLDOWN_KEY = 'oc:upbit:wsNextAt'
export const UPBIT_TICKER_TTL_MS = 18_000
export const UPBIT_REST_MIN_GAP_MS = 1_150
/** 분당 한도 60초에 여유 0.5초를 더한 값 */
export const UPBIT_REST_WINDOW_MS = 60_500
export const UPBIT_REST_WINDOW_LIMIT = 6
export const UPBIT_REST_COOLDOWN_MAX_MS = 15_000
export const UPBIT_WS_COOLDOWN_MAX_MS = 10_000

/** 저장에 실패한 키만 담는다 */
const memory = new Map<string, string>()

export const resetUpbitMemoryFallback = (): void => memory.clear()

function readItem (key: string): string | null {
  const fallback = memory.get(key)
  if (fallback !== undefined) return fallback
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function writeItem (key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
    memory.delete(key)
  } catch {
    memory.set(key, value)
  }
}

function removeItem (key: string): void {
  memory.delete(key)
  try {
    localStorage.removeItem(key)
  } catch {
    // ignore
  }
}

function readJson (key: string, fallback: string): unknown {
  try {
    return JSON.parse(readItem(key) ?? fallback)
  } catch {
    return null
  }
}

function readUntil (key: string, maxMs: number): number {
  const at = Number(readItem(key))
  const now = Date.now()
  return at > now ? Math.min(at, now + maxMs) : 0
}

const writeUntil = (key: string, at: number, maxMs: number): void => {
  writeItem(key, String(Math.min(at, Date.now() + maxMs)))
}

function readHits (now: number): number[] {
  const parsed = readJson(UPBIT_REST_HITS_KEY, '[]')
  if (!Array.isArray(parsed)) return []
  return parsed
    .filter((at): at is number => Number.isFinite(at) && at <= now && now - at < UPBIT_REST_WINDOW_MS)
    .sort((a, b) => a - b)
}

/** 업비트 REST 한도(초당 1회 · 분당 6회)와 429 백오프 */
export const upbitRestLimiter = {
  nextAllowedAt (): number {
    const hits = readHits(Date.now())
    return Math.max(
      hits.length > 0 ? hits[hits.length - 1] + UPBIT_REST_MIN_GAP_MS : 0,
      hits.length >= UPBIT_REST_WINDOW_LIMIT ? hits[hits.length - UPBIT_REST_WINDOW_LIMIT] + UPBIT_REST_WINDOW_MS : 0,
      readUntil(UPBIT_REST_COOLDOWN_KEY, UPBIT_REST_COOLDOWN_MAX_MS)
    )
  },
  hit (): void {
    const now = Date.now()
    writeItem(UPBIT_REST_HITS_KEY, JSON.stringify([...readHits(now), now]))
  },
  backoff (until: number): void {
    const current = readUntil(UPBIT_REST_COOLDOWN_KEY, UPBIT_REST_COOLDOWN_MAX_MS)
    writeUntil(UPBIT_REST_COOLDOWN_KEY, Math.max(current, until), UPBIT_REST_COOLDOWN_MAX_MS)
  }
}

export const upbitWsCooldown = {
  read: (): number => readUntil(UPBIT_WS_COOLDOWN_KEY, UPBIT_WS_COOLDOWN_MAX_MS),
  write: (at: number): void => writeUntil(UPBIT_WS_COOLDOWN_KEY, at, UPBIT_WS_COOLDOWN_MAX_MS),
  clear: (): void => removeItem(UPBIT_WS_COOLDOWN_KEY)
}

const isFresh = (ticker: UpbitTicker | undefined, now: number): boolean =>
  Number.isFinite(ticker?.price) && now - Number(ticker?.receivedAt) < UPBIT_TICKER_TTL_MS

function readTickers (): Record<string, UpbitTicker> {
  const parsed = readJson(UPBIT_TICKER_CACHE_KEY, '{}')
  return parsed && typeof parsed === 'object' ? parsed as Record<string, UpbitTicker> : {}
}

export function readCachedUpbitTicker (code: string): UpbitTicker | undefined {
  const ticker = readTickers()[code]
  return isFresh(ticker, Date.now()) ? { ...ticker, isSnapshot: true } : undefined
}

export function writeCachedUpbitTickers (rows: UpbitTicker[]): void {
  const now = Date.now()
  const next: Record<string, UpbitTicker> = {}
  for (const ticker of [...Object.values(readTickers()), ...rows]) {
    if (isFresh(ticker, now)) next[ticker.code] = ticker
  }
  writeItem(UPBIT_TICKER_CACHE_KEY, JSON.stringify(next))
}
