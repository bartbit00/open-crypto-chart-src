export interface RateLimitedQueueOptions {
  minIntervalMs: number
  maxConcurrent?: number
  maxRetries?: number
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

export interface RateLimitedQueue {
  /** 같은 key가 대기·진행 중이면 그 Promise를 공유한다. priority가 클수록 먼저 실행 */
  schedule<T>(key: string, task: () => Promise<T>, priority?: number): Promise<T>
}

export class RateLimitError extends Error {
  status = 429

  constructor (message = 'HTTP 429') {
    super(message)
  }
}

interface Job {
  key: string
  task: () => Promise<unknown>
  priority: number
  seq: number
  attempts: number
  resolve: (value: unknown) => void
  reject: (reason: unknown) => void
}

export function createRateLimitedQueue (options: RateLimitedQueueOptions): RateLimitedQueue {
  const {
    minIntervalMs,
    maxConcurrent = 1,
    maxRetries = 3,
    now = Date.now,
    sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
  } = options

  const pending: Job[] = []
  const inflight = new Map<string, { promise: Promise<unknown>, job: Job }>()
  let running = 0
  let seq = 0
  let nextStartAt = 0
  let waiting = false

  const pump = (): void => {
    if (waiting || running >= maxConcurrent || pending.length === 0) return
    const wait = nextStartAt - now()
    if (wait > 0) {
      waiting = true
      sleep(wait).then(() => {
        waiting = false
        pump()
      })
      return
    }
    pending.sort((a, b) => (b.priority - a.priority) || (a.seq - b.seq))
    const job = pending.shift()!
    running += 1
    nextStartAt = now() + minIntervalMs
    run(job)
    pump()
  }

  const run = async (job: Job): Promise<void> => {
    try {
      const value = await job.task()
      inflight.delete(job.key)
      job.resolve(value)
    } catch (err) {
      if ((err as { status?: number })?.status === 429 && job.attempts < maxRetries) {
        job.attempts += 1
        nextStartAt = Math.max(nextStartAt, now() + minIntervalMs * Math.pow(2, job.attempts - 1))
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

  return {
    schedule<T> (key: string, task: () => Promise<T>, priority = 0): Promise<T> {
      const existing = inflight.get(key)
      if (existing) {
        existing.job.priority = Math.max(existing.job.priority, priority)
        return existing.promise as Promise<T>
      }
      let job!: Job
      const promise = new Promise<unknown>((resolve, reject) => {
        seq += 1
        job = { key, task, priority, seq, attempts: 0, resolve, reject }
      })
      inflight.set(key, { promise, job })
      pending.push(job)
      pump()
      return promise as Promise<T>
    }
  }
}

// 브라우저(Origin 헤더)에서의 업비트 REST는 10초당 1회로 제한된다
export const upbitQueue = createRateLimitedQueue({ minIntervalMs: 10_500 })
