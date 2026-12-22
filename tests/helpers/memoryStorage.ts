export class MemoryStorage implements Storage {
  private map = new Map<string, string>()
  /** 이 조건에 걸리는 쓰기는 용량 초과로 처리한다 */
  failOn: ((key: string, value: string) => boolean) | null = null

  get length (): number { return this.map.size }
  key (i: number): string | null { return Array.from(this.map.keys())[i] ?? null }
  getItem (key: string): string | null { return this.map.get(key) ?? null }
  setItem (key: string, value: string): void {
    if (this.failOn?.(key, value)) throw new Error('QuotaExceededError')
    this.map.set(key, value)
  }
  removeItem (key: string): void { this.map.delete(key) }
  clear (): void { this.map.clear() }
  dump (): Record<string, string> { return Object.fromEntries(this.map) }
}
