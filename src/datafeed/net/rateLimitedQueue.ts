import { UPBIT_REST_COOLDOWN_MAX_MS, UPBIT_REST_MIN_GAP_MS, upbitRestLimiter } from './upbitSession'

export interface RateLimitedQueueOptions {
  minIntervalMs: number
  maxConcurrent?: number
  maxRetries?: number
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  /** 429 백오프의 첫 간격. 시도할 때마다 두 배 */
  backoffMs?: number
  maxBackoffMs?: number
  /** 지정하면 priority 0 이하 요청은 이만큼 뒤에 시작해, 곧이어 들어오는 화면 요청에 차례를 양보한다 */
  backgroundDelayMs?: number
  /** 탭·새로고침을 넘겨 공유하는 요청 한도 */
  limiter?: {
    nextAllowedAt: () => number
    hit: () => void
    backoff: (until: number) => void
  }
}

export interface RateLimitedQueue {
  /** 같은 key가 대기·진행 중이면 그 Promise를 공유한다. priority가 클수록 먼저 실행 */
  schedule<T>(key: string, task: () => Promise<T>, priority?: number): Promise<T>
  /** 대기 중에 skip이 true가 되면 요청 없이 null로 끝내고 간격도 소비하지 않는다 */
  schedule<T>(key: string, task: () => Promise<T>, priority: number | undefined, skip: () => boolean): Promise<T | null>
}

export class RateLimitError extends Error {
  status = 429

  /** false면 429인지 확실하지 않아 백오프를 저장하지 않는다 */
  persist: boolean
  retryAfterMs: number

  constructor (message = 'HTTP 429', options: { persist?: boolean, retryAfterMs?: number } = {}) {
    super(message)
    this.persist = options.persist ?? true
    this.retryAfterMs = options.retryAfterMs ?? 0
  }
}

const RECHECK_MS = 1000

interface Job {
  key: string
  task: () => Promise<unknown>
  priority: number
  seq: number
  attempts: number
  skip?: () => boolean
  resolve: (value: unknown) => void
  reject: (reason: unknown) => void
}

export function createRateLimitedQueue (options: RateLimitedQueueOptions): RateLimitedQueue {
  const {
    minIntervalMs,
    maxConcurrent = 1,
    maxRetries = 3,
    now = Date.now,
    sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)),
    backoffMs = minIntervalMs,
    maxBackoffMs = Infinity,
    backgroundDelayMs,
    limiter
  } = options

  const pending: Job[] = []
  const inflight = new Map<string, { promise: Promise<unknown>, job: Job }>()
  let running = 0
  let seq = 0
  let nextStartAt = 0
  let waiting = false

  const dropSkipped = (): void => {
    for (let i = pending.length - 1; i >= 0; i -= 1) {
      if (!pending[i].skip?.()) continue
      const [job] = pending.splice(i, 1)
      inflight.delete(job.key)
      job.resolve(null)
    }
  }

  const pump = (): void => {
    if (waiting || running >= maxConcurrent) return
    dropSkipped()
    if (pending.length === 0) return
    const wait = Math.max(nextStartAt, limiter?.nextAllowedAt() ?? 0) - now()
    if (wait > 0) {
      waiting = true
      // 긴 대기는 나눠 자며 다른 탭이 채운 캐시·한도를 다시 확인한다
      sleep(Math.min(wait, RECHECK_MS)).then(() => {
        waiting = false
        pump()
      })
      return
    }
    pending.sort((a, b) => (b.priority - a.priority) || (a.seq - b.seq))
    const job = pending.shift()!
    running += 1
    nextStartAt = now() + minIntervalMs
    limiter?.hit()
    run(job)
    pump()
  }

  const run = async (job: Job): Promise<void> => {
    try {
      const value = await job.task()
      inflight.delete(job.key)
      job.resolve(value)
    } catch (err) {
      const error = err as Partial<RateLimitError>
      const limited = error?.status === 429
      if (limited) {
        const step = backoffMs * Math.pow(2, Math.max(0, Math.min(job.attempts, maxRetries - 1)))
        const until = now() + Math.min(Math.max(step, error.retryAfterMs ?? 0), maxBackoffMs)
        nextStartAt = Math.max(nextStartAt, until)
        if (error.persist !== false) limiter?.backoff(until)
      }
      if (limited && job.attempts < maxRetries) {
        job.attempts += 1
        pending.push(job)
      } else {
        inflight.delete(job.key)
        job.reject(err)
      }
    } finally {
      running -= 1
      pump()
    }
  }

  function schedule<T> (key: string, task: () => Promise<T>, priority?: number): Promise<T>
  function schedule<T> (key: string, task: () => Promise<T>, priority: number | undefined, skip: () => boolean): Promise<T | null>
  function schedule<T> (key: string, task: () => Promise<T>, priority = 0, skip?: () => boolean): Promise<T | null> {
    const existing = inflight.get(key)
    if (existing) {
      existing.job.priority = Math.max(existing.job.priority, priority)
      // 건너뛸 수 없는 호출이 합류하면 null을 받지 않게 실제로 요청한다
      if (!skip) existing.job.skip = undefined
      return existing.promise as Promise<T | null>
    }
    let job!: Job
    const promise = new Promise<unknown>((resolve, reject) => {
      seq += 1
      job = { key, task, priority, seq, attempts: 0, skip, resolve, reject }
    })
    inflight.set(key, { promise, job })
    pending.push(job)
    if (backgroundDelayMs !== undefined && priority <= 0) setTimeout(pump, backgroundDelayMs)
    else pump()
    return promise as Promise<T | null>
  }

  return { schedule }
}

// 브라우저(Origin 헤더)에서의 업비트 REST는 초당 1회 · 분당 6회(limit-by-origin)
export const upbitQueue = createRateLimitedQueue({
  minIntervalMs: UPBIT_REST_MIN_GAP_MS,
  backoffMs: 3_000,
  maxBackoffMs: UPBIT_REST_COOLDOWN_MAX_MS,
  backgroundDelayMs: 50,
  limiter: upbitRestLimiter
})
