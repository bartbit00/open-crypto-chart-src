export class UndoStack<T> {
  private _past: T[] = []
  private _future: T[] = []
  private _current: T
  private _maxDepth: number

  constructor (initial: T, maxDepth = 30) {
    this._current = this._clone(initial)
    this._maxDepth = maxDepth
  }

  private _clone (val: T): T {
    return JSON.parse(JSON.stringify(val))
  }

  reset (initial: T): void {
    this._past = []
    this._future = []
    this._current = this._clone(initial)
  }

  push (next: T): void {
    const serializedNext = JSON.stringify(next)
    const serializedCurr = JSON.stringify(this._current)
    if (serializedNext === serializedCurr) return
    this._past.push(this._clone(this._current))
    if (this._past.length > this._maxDepth) {
      this._past.shift()
    }
    this._current = this._clone(next)
    this._future = []
  }

  undo (): T | null {
    if (this._past.length === 0) return null
    const prev = this._past.pop()!
    this._future.push(this._clone(this._current))
    this._current = this._clone(prev)
    return this._clone(this._current)
  }

  redo (): T | null {
    if (this._future.length === 0) return null
    const next = this._future.pop()!
    this._past.push(this._clone(this._current))
    this._current = this._clone(next)
    return this._clone(this._current)
  }

  current (): T {
    return this._clone(this._current)
  }

  /** 다른 패널·탭의 변경을 이력 전체에 반영할 때 쓴다 */
  map (transform: (value: T) => T): void {
    this._past = this._past.map(v => this._clone(transform(v)))
    this._future = this._future.map(v => this._clone(transform(v)))
    this._current = this._clone(transform(this._current))
  }

  canUndo (): boolean {
    return this._past.length > 0
  }

  canRedo (): boolean {
    return this._future.length > 0
  }
}
