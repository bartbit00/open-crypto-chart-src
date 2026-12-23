/** node 환경에서 klinecharts와 포인터 제스처를 돌리기 위한 최소 DOM */

type Listener = { fn: (event: any) => void, capture: boolean }

export class FakeNode {
  parentNode: FakeNode | null = null
  childNodes: FakeNode[] = []
  style: Record<string, any> = {}
  attributes: Record<string, string> = {}
  listeners = new Map<string, Listener[]>()
  captured = new Set<number>()
  ownerDocument: any = null
  clientWidth = 800
  clientHeight = 600
  offsetWidth = 800
  offsetHeight = 600
  width = 0
  height = 0
  tabIndex = 0
  className = ''
  textContent = ''
  innerHTML = ''

  constructor (public tagName = 'div') {}

  get children () { return this.childNodes }
  get firstChild () { return this.childNodes[0] ?? null }

  appendChild (child: FakeNode) {
    child.parentNode = this
    this.childNodes.push(child)
    return child
  }

  insertBefore (child: FakeNode, before: FakeNode | null) {
    const index = before ? this.childNodes.indexOf(before) : -1
    child.parentNode = this
    if (index < 0) this.childNodes.push(child)
    else this.childNodes.splice(index, 0, child)
    return child
  }

  removeChild (child: FakeNode) {
    this.childNodes = this.childNodes.filter(node => node !== child)
    child.parentNode = null
    return child
  }

  contains (node: FakeNode | null): boolean {
    for (let current = node; current; current = current.parentNode) {
      if (current === this) return true
    }
    return false
  }

  setAttribute (name: string, value: string) { this.attributes[name] = value }
  getAttribute (name: string) { return this.attributes[name] ?? null }
  getBoundingClientRect () { return { left: 0, top: 0, width: this.clientWidth, height: this.clientHeight } }
  getContext () { return fakeContext() }
  setPointerCapture (id: number) { this.captured.add(id) }
  hasPointerCapture (id: number) { return this.captured.has(id) }
  releasePointerCapture (id: number) { this.captured.delete(id) }

  addEventListener (type: string, fn: (event: any) => void, options?: any) {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture)
    const list = this.listeners.get(type) ?? []
    if (!list.some(l => l.fn === fn && l.capture === capture)) list.push({ fn, capture })
    this.listeners.set(type, list)
  }

  removeEventListener (type: string, fn: (event: any) => void, options?: any) {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture)
    const list = (this.listeners.get(type) ?? []).filter(l => !(l.fn === fn && l.capture === capture))
    this.listeners.set(type, list)
  }

  listenerCount () {
    return [...this.listeners.values()].reduce((sum, list) => sum + list.length, 0)
  }
}

function fakeContext (): any {
  const state: Record<string | symbol, any> = {
    measureText: (text: string) => ({ width: String(text).length * 6 }),
    createLinearGradient: () => ({ addColorStop: () => {} })
  }
  return new Proxy(state, { get: (target, key) => key in target ? target[key] : () => {} })
}

export function createFakeDom () {
  const win: any = new FakeNode('window')
  const doc: any = new FakeNode('document')
  const frames = new Map<number, () => void>()
  let frameId = 0

  const createElement = (tag: string) => {
    const node = new FakeNode(tag)
    node.ownerDocument = doc
    return node
  }
  doc.parentNode = win
  doc.defaultView = win
  doc.createElement = createElement
  doc.documentElement = createElement('html')
  doc.body = createElement('body')
  doc.appendChild(doc.documentElement)
  doc.documentElement.appendChild(doc.body)

  Object.assign(win, {
    document: doc,
    devicePixelRatio: 1,
    navigator: { userAgent: 'node', platform: 'node' },
    matchMedia: () => ({ addListener: () => {}, removeListener: () => {} }),
    requestAnimationFrame: (fn: () => void) => { frames.set(++frameId, fn); return frameId },
    cancelAnimationFrame: (id: number) => { frames.delete(id) },
    setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
    clearTimeout: (id: any) => { clearTimeout(id) }
  })

  const flushFrames = () => {
    const queued = [...frames.values()]
    frames.clear()
    queued.forEach(fn => fn())
  }

  return { win, doc, createElement, flushFrames }
}

export function fire (target: FakeNode, type: string, props: Record<string, any> = {}) {
  const event: any = {
    type,
    target,
    timeStamp: 100000,
    cancelable: true,
    defaultPrevented: false,
    propagationStopped: false,
    preventDefault () { event.defaultPrevented = true },
    stopPropagation () { event.propagationStopped = true },
    ...props
  }
  const path: FakeNode[] = []
  for (let node: FakeNode | null = target; node; node = node.parentNode) path.push(node)
  const run = (node: FakeNode, phase: (capture: boolean) => boolean) => {
    for (const listener of [...(node.listeners.get(type) ?? [])]) {
      if (phase(listener.capture)) listener.fn(event)
    }
  }
  for (let i = path.length - 1; i > 0; i--) run(path[i], capture => capture)
  run(target, () => true)
  for (let i = 1; i < path.length; i++) run(path[i], capture => !capture)
  return event
}
