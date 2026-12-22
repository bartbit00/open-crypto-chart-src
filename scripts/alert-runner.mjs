#!/usr/bin/env node
/**
 * GitHub Actions 등에서 5분마다 한 번 도는 알람 러너. 외부 패키지 없이 Node 20 이상에서 동작한다.
 * 동기화용 Gist의 알람을 읽어 시세와 비교하고, 발동하면 텔레그램으로 보낸다.
 * 공개 저장소의 Actions 로그는 누구나 보므로 종목·가격·토큰·Gist ID는 출력하지 않는다.
 */
import { pathToFileURL } from 'node:url'

export const BACKUP_FILE = 'open-crypto-chart-backup.json'
export const STATE_FILE = 'open-crypto-chart-alert-state.json'
const TIMEOUT_MS = 15_000
const OUTBOX_LIMIT = 20
const MAX_TEXT = 4000

// ---- 선 값 계산: src/alerts/lineValue.ts와 같은 식이어야 한다 (tests/alertRunner.test.ts가 교차 검증) ----

function lineValueAt (p1, p2, ts, options) {
  if (![p1.timestamp, p1.value, p2.timestamp, p2.value, ts].every(Number.isFinite)) return null
  if (p1.timestamp === p2.timestamp) return null
  const log = options.scale === 'log'
  if (log && (p1.value <= 0 || p2.value <= 0)) return null

  const [start, end] = p1.timestamp < p2.timestamp ? [p1, p2] : [p2, p1]
  if (options.extend !== 'both' && ts < start.timestamp) return null
  if (options.extend === 'none' && ts > end.timestamp) return null

  const ratio = (ts - start.timestamp) / (end.timestamp - start.timestamp)
  const from = log ? Math.log(start.value) : start.value
  const to = log ? Math.log(end.value) : end.value
  const at = from + (to - from) * ratio
  const value = log ? Math.exp(at) : at
  return Number.isFinite(value) && (!log || value > 0) ? value : null
}

function channelValuesAt (p1, p2, p3, ts, options) {
  const base = lineValueAt(p1, p2, ts, options)
  const anchor = lineValueAt(p1, p2, p3.timestamp, { extend: 'both', scale: options.scale })
  if (base === null || anchor === null || !Number.isFinite(p3.value)) return null
  const log = options.scale === 'log'
  if (log && p3.value <= 0) return null

  const ratio = p3.value / anchor
  const gap = p3.value - anchor
  const values = [base, log ? base * ratio : base + gap]
  if (options.mirrored) values.push(log ? base / ratio : base - gap)
  if (!values.every(Number.isFinite)) return null
  return { upper: Math.max(...values), lower: Math.min(...values) }
}

export function trendlinePriceAtRunner (spec, ts) {
  const [p1, p2, p3] = spec.points
  if (!p1 || !p2) return null
  if (!spec.channelBound) return lineValueAt(p1, p2, ts, spec)
  if (!p3) return null
  const channel = channelValuesAt(p1, p2, p3, ts, {
    extend: spec.extend,
    scale: spec.scale,
    mirrored: spec.drawingName === 'priceChannelLine'
  })
  return channel ? channel[spec.channelBound] : null
}

// ---- 판정 ----

/** 합성 종목(김프·갭)은 0 이하 값이 정상이다 */
const isPrice = (symbolKey, price) => Number.isFinite(price) && (price > 0 || symbolKey.startsWith('SYNTHETIC:'))

const signature = a => `${a.symbolKey}|${a.trendline ? JSON.stringify(a.trendline) : a.targetPrice}|${a.direction}`

const isWatched = a => a.status === 'active' && !a.detached

const isAlert = a => typeof a?.id === 'string' && typeof a.symbolKey === 'string' &&
  ['cross_up', 'cross_down', 'cross_any'].includes(a.direction) && Number.isFinite(a.targetPrice) &&
  (a.trendline === undefined || Array.isArray(a.trendline?.points))

/**
 * prevPrices에 없는 종목은 기준선만 잡는다. prevTimes(종목별 직전 조회 시각)를 주면
 * 추세선은 직전 가격을 그때의 선 값과 비교해, 선이 움직여 생긴 교차도 잡는다.
 */
export function evaluateAlerts (alerts, prices, prevPrices, now, prevTimes = {}) {
  const hits = []
  const updatedAlerts = alerts.map(alert => {
    if (!isWatched(alert)) return alert
    const price = prices[alert.symbolKey]
    const prev = prevPrices[alert.symbolKey]
    if (!isPrice(alert.symbolKey, price) || !isPrice(alert.symbolKey, prev)) return alert
    const target = alert.trendline ? trendlinePriceAtRunner(alert.trendline, now) : alert.targetPrice
    if (target === null) return alert
    const prevTime = prevTimes[alert.symbolKey]
    const before = alert.trendline && prevTime !== undefined ? trendlinePriceAtRunner(alert.trendline, prevTime) : target
    if (before === null) return alert

    const up = prev < before && price >= target
    const down = prev > before && price <= target
    const crossed = alert.direction === 'cross_up' ? up : alert.direction === 'cross_down' ? down : up || down
    if (!crossed) return alert
    if (alert.repeat === 'every' && alert.lastFiredAt !== undefined && now - alert.lastFiredAt < alert.cooldownSec * 1000) return alert

    hits.push({ alert, target, price, up })
    return alert.repeat === 'once'
      ? { ...alert, status: 'triggered', triggeredAt: now, lastFiredAt: now }
      : { ...alert, lastFiredAt: now }
  })
  return { hits, updatedAlerts, changed: hits.length > 0 }
}

// ---- 시세 ----

async function request (fetchImpl, url, init = {}, as = 'json') {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    const res = await fetchImpl(url, { ...init, signal: controller.signal })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return as === 'text' ? await res.text() : await res.json()
  } finally {
    clearTimeout(timer)
  }
}

const toNumber = value => {
  const n = parseFloat(value)
  return Number.isFinite(n) ? n : undefined
}

/** [티커(대문자), 가격] 목록을 조회표로 만든다 */
const tableOf = (rows, key, value) => {
  if (!Array.isArray(rows)) throw new Error('응답 형식 오류')
  return new Map(rows.map(r => [String(r[key]).toUpperCase(), toNumber(r[value])]))
}

/** 업비트·빗썸은 없는 마켓이 하나라도 섞이면 전체가 실패해, 실패하면 하나씩 다시 묻는다 */
async function krwTickers (base, tickers, fetchImpl) {
  const rows = list => request(fetchImpl, `${base}/ticker?markets=${list.map(encodeURIComponent).join(',')}`)
  try {
    return tableOf(await rows(tickers), 'market', 'trade_price')
  } catch (error) {
    if (tickers.length === 1) throw error
    const each = await Promise.allSettled(tickers.map(t => rows([t])))
    const ok = each.flatMap(r => r.status === 'fulfilled' && Array.isArray(r.value) ? r.value : [])
    if (ok.length === 0) throw error
    return tableOf(ok, 'market', 'trade_price')
  }
}

const BITGET = 'https://api.bitget.com/api/v2'

async function binanceSpot (fetchImpl) {
  // data-api.binance.vision은 시세 전용 주소라 지역 제한이 덜하다
  try {
    return tableOf(await request(fetchImpl, 'https://data-api.binance.vision/api/v3/ticker/price'), 'symbol', 'price')
  } catch {
    return tableOf(await request(fetchImpl, 'https://api.binance.com/api/v3/ticker/price'), 'symbol', 'price')
  }
}

async function bitget (tickers, fetchImpl) {
  const out = new Map()
  if (tickers.some(t => !t.endsWith('.SPOT'))) {
    const json = await request(fetchImpl, `${BITGET}/mix/market/tickers?productType=USDT-FUTURES`)
    for (const [symbol, price] of tableOf(json?.data, 'symbol', 'lastPr')) out.set(symbol, price)
  }
  if (tickers.some(t => t.endsWith('.SPOT'))) {
    const json = await request(fetchImpl, `${BITGET}/spot/market/tickers`)
    for (const [symbol, price] of tableOf(json?.data, 'symbol', 'lastPr')) out.set(`${symbol}.SPOT`, price)
  }
  return out
}

async function hyperliquid (fetchImpl) {
  const json = await request(fetchImpl, 'https://api.hyperliquid.xyz/info', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'metaAndAssetCtxs' })
  })
  const universe = json?.[0]?.universe
  if (!Array.isArray(universe) || !Array.isArray(json[1])) throw new Error('응답 형식 오류')
  return new Map(universe.map((u, i) => [String(u.name).toUpperCase(), toNumber(json[1][i]?.markPx)]))
}

const SOURCES = {
  BINANCE_PERP: async (_, f) => tableOf(await request(f, 'https://fapi.binance.com/fapi/v1/ticker/price'), 'symbol', 'price'),
  BINANCE_SPOT: (_, f) => binanceSpot(f),
  BYBIT_PERP: async (_, f) => tableOf(
    (await request(f, 'https://api.bybit.com/v5/market/tickers?category=linear'))?.result?.list, 'symbol', 'lastPrice'),
  OKX_PERP: async (_, f) => tableOf(
    (await request(f, 'https://www.okx.com/api/v5/market/tickers?instType=SWAP'))?.data, 'instId', 'last'),
  UPBIT_KRW: (tickers, f) => krwTickers('https://api.upbit.com/v1', tickers, f),
  BITHUMB: (tickers, f) => krwTickers('https://api.bithumb.com/v1', tickers, f),
  BITGET: bitget,
  HYPERLIQUID: (_, f) => hyperliquid(f)
}
const ALIASES = { BITGET_PERP: 'BITGET', HYPERLIQUID_PERP: 'HYPERLIQUID' }

export const EXCHANGE_LABELS = {
  BINANCE_PERP: 'Binance 선물',
  BINANCE_SPOT: 'Binance 현물',
  BYBIT_PERP: 'Bybit 선물',
  OKX_PERP: 'OKX 선물',
  UPBIT_KRW: '업비트',
  BITGET: 'Bitget',
  HYPERLIQUID: 'Hyperliquid',
  BITHUMB: '빗썸',
  SYNTHETIC: '합성',
  FX: '원·달러 환율'
}

const splitKey = key => {
  const sep = key.indexOf(':')
  return [key.slice(0, sep), key.slice(sep + 1)]
}

/** 합성 종목에 필요한 원본 시세. 식은 앱(MultiExchangeDatafeed)과 같다 */
function syntheticLegs (ticker) {
  if (ticker === 'KIMP:USDT') return { keys: ['UPBIT_KRW:KRW-USDT'], fx: true, value: (a, _, fx) => (a / fx - 1) * 100 }
  if (ticker.startsWith('KIMP:')) {
    const coin = ticker.slice(5)
    return {
      keys: [`UPBIT_KRW:KRW-${coin}`, `BINANCE_PERP:${coin}USDT`],
      fx: true,
      value: (a, b, fx) => (a / (b * fx) - 1) * 100
    }
  }
  if (ticker === 'GAP:BTC_BYBIT_BINANCE') {
    return { keys: ['BYBIT_PERP:BTCUSDT', 'BINANCE_PERP:BTCUSDT'], value: (a, b) => (a - b) / b * 10000 }
  }
  if (ticker === 'RATIO:ETHBTC') return { keys: ['BINANCE_PERP:ETHUSDT', 'BINANCE_PERP:BTCUSDT'], value: (a, b) => a / b }
  return null
}

/** 필요한 거래소만 조회한다. 한 곳이 실패해도 나머지는 돌려주고, 실패한 곳은 failed에 담는다 */
export async function fetchMarketPrices (symbolKeys, fetchImpl = fetch) {
  const wanted = new Map()
  const synthetic = []
  let needFx = false
  const want = key => {
    const [raw, ticker] = splitKey(key)
    const exchange = ALIASES[raw] ?? raw
    if (!SOURCES[exchange]) return
    if (!wanted.has(exchange)) wanted.set(exchange, new Set())
    wanted.get(exchange).add(ticker)
  }
  for (const key of symbolKeys) {
    const [exchange, ticker] = splitKey(key)
    if (exchange !== 'SYNTHETIC') {
      want(key)
      continue
    }
    const legs = syntheticLegs(ticker)
    if (!legs) continue
    synthetic.push({ key, legs })
    legs.keys.forEach(want)
    needFx ||= Boolean(legs.fx)
  }

  const tables = new Map()
  const failed = []
  let usdKrw
  await Promise.all([
    ...Array.from(wanted, async ([exchange, tickers]) => {
      try {
        tables.set(exchange, await SOURCES[exchange](Array.from(tickers), fetchImpl))
      } catch {
        failed.push(exchange)
      }
    }),
    (async () => {
      if (!needFx) return
      const rate = await request(fetchImpl, 'https://open.er-api.com/v6/latest/USD')
        .then(json => toNumber(json?.rates?.KRW), () => undefined)
      if (rate > 500) usdKrw = rate
      else failed.push('FX')
    })()
  ])

  const priceOf = key => {
    const [raw, ticker] = splitKey(key)
    return tables.get(ALIASES[raw] ?? raw)?.get(ticker)
  }
  const prices = {}
  for (const key of symbolKeys) {
    const price = priceOf(key)
    if (price !== undefined) prices[key] = price
  }
  for (const { key, legs } of synthetic) {
    const [a, b] = legs.keys.map(priceOf)
    if (a === undefined || (legs.keys.length > 1 && !(b > 0)) || (legs.fx && usdKrw === undefined)) continue
    prices[key] = legs.value(a, b, usdKrw)
  }
  return { prices, failed: failed.sort() }
}

// ---- 알림 ----

const short = value => String(Number(value.toPrecision(8)))

export function formatTelegramAlert (hit) {
  const { alert, target, price, up } = hit
  const [raw, ticker] = splitKey(alert.symbolKey)
  const line = alert.trendline ? '추세선' : '목표가'
  return [
    `[알람] ${ticker} ${up ? '상향 돌파' : '하향 이탈'}`,
    `거래소: ${EXCHANGE_LABELS[ALIASES[raw] ?? raw] ?? raw}`,
    `${line}: ${short(target)}`,
    `현재가: ${short(price)}`,
    ...(alert.note ? [`메모: ${alert.note}`] : [])
  ].join('\n').slice(0, MAX_TEXT)
}

async function sendTelegram (fetchImpl, botToken, chatId, text) {
  try {
    await request(fetchImpl, `https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: 'POST',
      body: new URLSearchParams({ chat_id: chatId, text })
    })
    return true
  } catch {
    // 오류에는 토큰이 든 주소가 섞일 수 있어 버린다
    return false
  }
}

// ---- Gist ----

const parseJson = text => {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

async function readGist (fetchImpl, url, headers) {
  const gist = await request(fetchImpl, url, { headers })
  const read = async name => {
    const file = gist?.files?.[name]
    if (!file) return null
    const text = file.truncated && file.raw_url ? await request(fetchImpl, file.raw_url, {}, 'text') : file.content
    return parseJson(text)
  }
  return { hasBackup: Boolean(gist?.files?.[BACKUP_FILE]), read }
}

/** 발동 기록만 최신 백업에 옮긴다. 그사이 사용자가 고친 알람은 건드리지 않는다 */
function applyFired (latest, hits, updated) {
  const fired = new Map(hits.map(h => [h.alert.id, { before: h.alert, after: updated.get(h.alert.id) }]))
  return latest.map(alert => {
    const change = fired.get(alert?.id)
    if (!change || alert.status !== 'active' || signature(alert) !== signature(change.before)) return alert
    const { status, triggeredAt, lastFiredAt } = change.after
    return { ...alert, status, lastFiredAt, ...(triggeredAt === undefined ? {} : { triggeredAt }) }
  })
}

export async function runAlertCycle (deps) {
  const { gistId, gistToken, botToken, chatId } = deps
  const fetchImpl = deps.fetchImpl ?? fetch
  const now = deps.now ?? Date.now()
  if (!/^[A-Za-z0-9]{1,64}$/.test(gistId)) throw new Error('ALERT_GIST_ID 형식이 올바르지 않습니다')
  const url = `https://api.github.com/gists/${gistId}`
  const headers = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${gistToken}`,
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'open-crypto-alert-runner'
  }

  const gist = await readGist(fetchImpl, url, headers)
  if (!gist.hasBackup) return { skipped: 'no-backup' }
  const backup = await gist.read(BACKUP_FILE)
  if (!backup || backup.app !== 'open-crypto-chart') throw new Error('백업 파일을 읽을 수 없습니다')
  const state = await gist.read(STATE_FILE) ?? {}

  const active = (Array.isArray(backup.alertsV2) ? backup.alertsV2 : []).filter(a => isAlert(a) && isWatched(a))
  const keys = Array.from(new Set(active.map(a => a.symbolKey)))
  const { prices, failed } = await fetchMarketPrices(keys, fetchImpl)

  // 새로 만들었거나 옮겼거나 다시 켠 알람은 이번에 기준선만 잡는다
  const known = active.filter(a => state.watching?.[a.id] === signature(a))
  const result = evaluateAlerts(known, prices, state.lastPrices ?? {}, now, state.lastPriceAt ?? {})
  const updated = new Map(result.updatedAlerts.map(a => [a.id, a]))

  const nextState = { version: 1, checkedAt: now, lastPrices: {}, lastPriceAt: {}, watching: {}, failed, outbox: [] }
  for (const key of keys) {
    const fresh = prices[key] !== undefined
    const price = fresh ? prices[key] : state.lastPrices?.[key]
    if (price === undefined) continue
    nextState.lastPrices[key] = price
    nextState.lastPriceAt[key] = fresh ? now : state.lastPriceAt?.[key]
  }
  for (const alert of active) {
    const sig = signature(alert)
    // 이번 시세 없이 새 알람을 등록하면 알람이 생기기 전 가격이 기준이 되어 버린다
    if (prices[alert.symbolKey] === undefined && state.watching?.[alert.id] !== sig) continue
    if ((updated.get(alert.id) ?? alert).status === 'active') nextState.watching[alert.id] = sig
  }

  const newlyFailed = failed.filter(x => !(state.failed ?? []).includes(x))
  const messages = [
    ...(Array.isArray(state.outbox) ? state.outbox : []),
    ...result.hits.map(formatTelegramAlert),
    ...(newlyFailed.length > 0
      ? [`[알람 러너] ${newlyFailed.map(x => EXCHANGE_LABELS[x] ?? x).join(', ')} 시세를 가져오지 못했습니다. 복구될 때까지 관련 알람은 감시되지 않습니다.`]
      : [])
  ]
  let sent = 0
  for (const text of messages) {
    if (await sendTelegram(fetchImpl, botToken, chatId, text)) sent += 1
    else nextState.outbox.push(text.startsWith('[지연 전송]') ? text : `[지연 전송] ${text}`)
  }
  nextState.outbox = nextState.outbox.slice(-OUTBOX_LIMIT)

  const files = { [STATE_FILE]: { content: JSON.stringify(nextState) } }
  if (result.changed) {
    // 전송하는 사이 브라우저가 올렸을 수 있어 최신 백업에 반영한다
    const latest = await (await readGist(fetchImpl, url, headers)).read(BACKUP_FILE)
    if (latest && Array.isArray(latest.alertsV2)) {
      latest.alertsV2 = applyFired(latest.alertsV2, result.hits, updated)
      files[BACKUP_FILE] = { content: JSON.stringify(latest) }
    }
  }
  await request(fetchImpl, url, {
    method: 'PATCH',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ files })
  })

  return { active: active.length, hits: result.hits.length, sent, pending: nextState.outbox.length, failed }
}

export async function main (env = process.env, log = console.log, fetchImpl = fetch) {
  const names = ['ALERT_GIST_ID', 'ALERT_GIST_TOKEN', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID']
  const missing = names.filter(name => !env[name]?.trim())
  if (missing.length > 0) {
    log(`알람 러너 설정이 없어 건너뜁니다 (미설정: ${missing.join(', ')})`)
    return 0
  }
  const [gistId, gistToken, botToken, chatId] = names.map(name => env[name].trim())
  try {
    const result = await runAlertCycle({ gistId, gistToken, botToken, chatId, fetchImpl })
    if (result.skipped) {
      log('Gist에 백업 파일이 없습니다. 앱에서 클라우드 저장(Push)을 먼저 해 주세요')
      return 0
    }
    log(`감시 ${result.active}건 · 발동 ${result.hits}건 · 전송 ${result.sent}건 · 재전송 대기 ${result.pending}건`)
    if (result.failed.length > 0) log(`::warning::시세 조회 실패: ${result.failed.join(', ')}`)
    return 0
  } catch (error) {
    log(`알람 러너 실패: ${error instanceof Error ? error.message : '알 수 없는 오류'}`)
    return 1
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(await main())
}
