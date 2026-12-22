import { SavedDrawing } from '../storage/drawingStorage'
import { Period, SymbolInfo } from '../types'

export type ShareYAxisType = 'normal' | 'percentage' | 'log'

export interface SharedChartPayload {
  symbol: SymbolInfo
  period: Period
  mainIndicators: string[]
  subIndicators: string[]
  yAxisType?: ShareYAxisType
  drawings: SavedDrawing[]
}

const DEFAULT_PUBLIC_SHARE_BASE = 'https://bartbit00.github.io/crypto-chart/'

export const SHARE_MAX_BYTES = 1024 * 1024

export class ShareSizeError extends Error {
  constructor () {
    super('share payload too large')
    this.name = 'ShareSizeError'
  }
}

function bytesToBase64Url (bytes: Uint8Array): string {
  let binary = ''
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize)
    binary += String.fromCharCode(...slice)
  }
  const nodeBuf = (globalThis as any).Buffer
  const b64 = typeof btoa === 'function'
    ? btoa(binary)
    : nodeBuf.from(bytes).toString('base64')
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function base64UrlToBytes (token: string): Uint8Array {
  const normalized = token.replace(/-/g, '+').replace(/_/g, '/')
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4))
  const b64 = normalized + pad
  if (typeof atob === 'function') {
    const binary = atob(b64)
    const out = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i)
    }
    return out
  }
  const nodeBuf = (globalThis as any).Buffer
  return new Uint8Array(nodeBuf.from(b64, 'base64'))
}

async function runStreamTransform (bytes: Uint8Array, stream: any, maxBytes = Infinity): Promise<Uint8Array> {
  const writer = stream.writable.getWriter()
  const reader = stream.readable.getReader()

  const readAll = async (): Promise<Uint8Array> => {
    const chunks: Uint8Array[] = []
    let total = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (value) {
        chunks.push(value)
        total += value.byteLength
        if (total > maxBytes) {
          reader.cancel().catch(() => {})
          throw new ShareSizeError()
        }
      }
    }
    const merged = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      merged.set(chunk, offset)
      offset += chunk.byteLength
    }
    return merged
  }

  const writeAll = async (): Promise<void> => {
    await writer.write(bytes)
    await writer.close()
  }

  // 손상 데이터의 오류는 읽기 쪽에서도 나므로 쓰기 쪽 거부는 흘려보낸다
  writeAll().catch(() => {})
  return await readAll()
}

function compactDrawing (d: SavedDrawing): SavedDrawing {
  const compacted: SavedDrawing = {
    id: d.id,
    name: d.name,
    points: d.points
  }
  if (d.groupId && d.groupId !== 'drawing_tools') compacted.groupId = d.groupId
  if (d.lock) compacted.lock = true
  if (d.visible === false) compacted.visible = false
  if (d.mode && d.mode !== 'normal') compacted.mode = d.mode
  if (d.styles && Object.keys(d.styles).length > 0) compacted.styles = d.styles
  if (d.extendData !== undefined && d.extendData !== null) compacted.extendData = d.extendData
  return compacted
}

export async function encodeSharedChartState (payload: SharedChartPayload): Promise<string> {
  const cleanPayload = {
    v: 1,
    s: {
      ticker: payload.symbol.ticker,
      shortName: payload.symbol.shortName,
      name: payload.symbol.name,
      exchange: payload.symbol.exchange,
      pricePrecision: payload.symbol.pricePrecision,
      volumePrecision: payload.symbol.volumePrecision,
      mintick: payload.symbol.mintick,
      priceCurrency: payload.symbol.priceCurrency
    },
    p: payload.period,
    mi: payload.mainIndicators,
    si: payload.subIndicators,
    y: payload.yAxisType && payload.yAxisType !== 'normal' ? payload.yAxisType : undefined,
    d: (payload.drawings ?? []).map(compactDrawing)
  }

  const json = JSON.stringify(cleanPayload)
  const rawBytes = new TextEncoder().encode(json)

  try {
    if (typeof CompressionStream === 'function') {
      const compressed = await runStreamTransform(rawBytes, new CompressionStream('deflate-raw'))
      return `z.${bytesToBase64Url(compressed)}`
    }
  } catch {
    // fallback to uncompressed UTF-8 base64url
  }

  return `u.${bytesToBase64Url(rawBytes)}`
}

/** 압축만 풀어 원본 JSON을 돌려준다. 손상이면 throw, 토큰이 아니면 null */
export async function decodeShareJson (rawHashOrToken: string, maxBytes = SHARE_MAX_BYTES): Promise<unknown> {
  let token = rawHashOrToken.trim()
  if (token.startsWith('#')) token = token.slice(1)
  if (token.startsWith('share=')) token = token.slice(6)
  if (!token) return null
  if (token.length > maxBytes * 1.4) throw new ShareSizeError()

  let rawBytes: Uint8Array
  if (token.startsWith('z.')) {
    if (typeof DecompressionStream !== 'function') return null
    const compressed = base64UrlToBytes(token.slice(2))
    rawBytes = await runStreamTransform(compressed, new DecompressionStream('deflate-raw'), maxBytes)
  } else if (token.startsWith('u.')) {
    rawBytes = base64UrlToBytes(token.slice(2))
    if (rawBytes.byteLength > maxBytes) throw new ShareSizeError()
  } else {
    return null
  }

  return JSON.parse(new TextDecoder().decode(rawBytes))
}

export async function decodeSharedChartState (rawHashOrToken: string): Promise<SharedChartPayload | null> {
  try {
    const parsed = await decodeShareJson(rawHashOrToken) as any
    if (!parsed || typeof parsed !== 'object' || !parsed.s?.ticker || !parsed.p?.timespan) {
      return null
    }

    const symbol: SymbolInfo = {
      ticker: String(parsed.s.ticker),
      shortName: parsed.s.shortName,
      name: parsed.s.name,
      exchange: parsed.s.exchange,
      pricePrecision: typeof parsed.s.pricePrecision === 'number' ? parsed.s.pricePrecision : undefined,
      volumePrecision: typeof parsed.s.volumePrecision === 'number' ? parsed.s.volumePrecision : undefined,
      mintick: typeof parsed.s.mintick === 'number' ? parsed.s.mintick : undefined,
      priceCurrency: parsed.s.priceCurrency
    }

    const period: Period = {
      multiplier: Number(parsed.p.multiplier) || 15,
      timespan: String(parsed.p.timespan),
      text: String(parsed.p.text ?? `${parsed.p.multiplier}${parsed.p.timespan}`)
    }

    const drawings: SavedDrawing[] = Array.isArray(parsed.d)
      ? parsed.d.filter((item: any) =>
        item &&
        typeof item.name === 'string' &&
        Array.isArray(item.points) &&
        item.points.length > 0
      ).map((item: any, idx: number) => ({
        id: typeof item.id === 'string' && item.id ? item.id : `shared_ov_${Date.now()}_${idx}`,
        name: item.name,
        groupId: item.groupId ?? 'drawing_tools',
        lock: Boolean(item.lock),
        visible: item.visible !== false,
        mode: item.mode ?? 'normal',
        points: item.points,
        styles: item.styles,
        extendData: item.extendData
      }))
      : []

    const yAxisType: ShareYAxisType = parsed.y === 'log' || parsed.y === 'percentage' ? parsed.y : 'normal'

    return {
      symbol,
      period,
      mainIndicators: Array.isArray(parsed.mi) ? parsed.mi : [],
      subIndicators: Array.isArray(parsed.si) ? parsed.si : [],
      yAxisType,
      drawings
    }
  } catch {
    return null
  }
}

export function extractShareTokenFromHash (hash: string): string | null {
  if (!hash) return null
  const clean = hash.startsWith('#') ? hash.slice(1) : hash
  if (clean.startsWith('share=')) {
    const val = clean.slice(6).trim()
    return val.length > 0 ? val : null
  }
  const params = new URLSearchParams(clean)
  const share = params.get('share')
  return share && share.trim().length > 0 ? share.trim() : null
}

export function buildShareUrl (
  token: string,
  currentLocation?: { origin: string, pathname: string, hostname: string }
): string {
  const loc = currentLocation ?? (typeof window !== 'undefined' ? window.location : undefined)
  if (!loc || loc.hostname === '127.0.0.1' || loc.hostname === 'localhost') {
    return `${DEFAULT_PUBLIC_SHARE_BASE}#share=${token}`
  }
  return `${loc.origin}${loc.pathname}#share=${token}`
}
