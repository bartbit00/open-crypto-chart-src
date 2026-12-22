import { describe, expect, it } from 'vitest'
import { KLineData } from 'klinecharts'
import { computeSqz4hSignals } from '../src/indicators/sqz4hGuide'
import { computeCisdAuditChecksum, computeCisdSweep } from '../src/indicators/cisdSweep'
import { computeCisdEntrySignals } from '../src/indicators/cisdEntry15m'
import { computeWyckoffStruct } from '../src/indicators/wyckoffEmaAtr'
import {
  exportDrawingsJson,
  parseImportedDrawingsJson,
  serializeOverlay,
  snapTimestampToBars,
  toOverlayCreate
} from '../src/storage/drawingStorage'
import {
  computeCvdSeries,
  computeSessionVwap,
  computeVolumeProfile
} from '../src/indicators/derivativesIndicators'
import { calculateEventRealRoi } from '../src/plugins/eventRoiCalc'
import { evaluatePriceAlerts } from '../src/plugins/priceAlert'
import { UndoStack } from '../src/storage/undoManager'
import {
  buildGapCandles,
  buildKimpCandles,
  sortAndDedupeBars
} from '../src/datafeed/MultiExchangeDatafeed'
import { calculatePayback, isPlaceholderReferralCode } from '../src/plugins/referralCalc'
import {
  buildInstantPositionPoints,
  clampMenuPosition,
  formatMenuPrice,
  inferAlertCondition
} from '../src/plugins/contextMenuHelpers'
import { getNormalizedKey, parseQuickPeriodInput } from '../src/plugins/shortcutHelpers'
import {
  buildShareUrl,
  decodeSharedChartState,
  encodeSharedChartState,
  extractShareTokenFromHash
} from '../src/plugins/shareChartHelpers'

function makeBars15m (count: number, baseTs = Date.UTC(2026, 8, 1, 0, 0, 0)): KLineData[] {
  const step = 15 * 60 * 1000
  const bars: KLineData[] = []
  for (let i = 0; i < count; i += 1) {
    const wave = Math.sin(i / 64) * 1500 + Math.cos(i / 35) * 400
    const prevWave = Math.sin((i - 1) / 64) * 1500 + Math.cos((i - 1) / 35) * 400
    const open = 60000 + prevWave
    const close = 60000 + wave
    const high = Math.max(open, close) + 80
    const low = Math.min(open, close) - 80
    bars.push({
      timestamp: baseTs + i * step,
      open,
      high,
      low,
      close,
      volume: 100 + (i % 20)
    })
  }
  return bars
}

describe('SQZ4H_GUIDE indicator math', () => {
  it('detects 4H squeeze sign flips and computes entry, stop, 1R, 3R, notional accurately', () => {
    const bars = makeBars15m(2000)
    const { rows, supported } = computeSqz4hSignals(bars, {
      acct: 10000,
      riskPct: 1,
      levCap: 5,
      minStopPct: 0.3,
      stopBars15: 80,
      holdBars15: 192,
      chartMinutes: 15,
      mintick: 0.1
    })

    expect(supported).toBe(true)
    const validSignals = rows
      .map((r, idx) => ({ r, idx }))
      .filter(item => item.r.valid)

    expect(validSignals.length).toBeGreaterThan(0)
    for (const { r, idx } of validSignals) {
      const expectedEntry = bars[idx].open * (1 + r.side * 0.0001)
      expect(r.entryPx).toBeCloseTo(expectedEntry, 8)
      const rd = r.side * (r.entryPx! - r.stopPx!)
      expect(rd).toBeGreaterThan(0)
      expect(r.tp1).toBeCloseTo(r.entryPx! + r.side * rd, 8)
      expect(r.tp3).toBeCloseTo(r.entryPx! + r.side * 3 * rd, 8)
      expect(r.notional).toBeLessThanOrEqual(50000 + 1e-6)
    }
  })

  it('skips flip signals when stop distance is below minStopPct', () => {
    const bars = makeBars15m(1600).map((b, i) => {
      // 극도로 변동폭이 작은 구간을 만들되 완만히 부호 전환 유도
      const base = 60000 + Math.sin(i / 64) * 5
      return {
        timestamp: b.timestamp,
        open: base,
        high: base + 1,
        low: base - 1,
        close: base + (Math.cos(i / 64) > 0 ? 0.2 : -0.2),
        volume: 10
      }
    })
    const { rows } = computeSqz4hSignals(bars, { minStopPct: 0.3, chartMinutes: 15, mintick: 0.1 })
    const skipped = rows.filter(r => r.skipped)
    const valid = rows.filter(r => r.valid)
    expect(skipped.length).toBeGreaterThan(0)
    expect(valid.length).toBe(0)
  })
})

describe('CISD_SWEEP and CISD_ENTRY logic', () => {
  it('classifies 2+ opposite candles as CISD and 1 candle as OB, respects sweep filter & checksum', () => {
    const t0 = Date.UTC(2026, 9, 20, 0, 0, 0)
    const step = 5 * 60 * 1000
    const bars: KLineData[] = []
    for (let i = 0; i < 30; i += 1) {
      bars.push({
        timestamp: t0 + i * step,
        open: 100,
        high: 102,
        low: 98,
        close: 101, // bull
        volume: 10
      })
    }
    // 20봉 최저가(98) 스윕 + 음봉 2연속 -> CISD bull
    bars.push({ timestamp: t0 + 30 * step, open: 100, high: 100.5, low: 95, close: 97, volume: 15 })
    bars.push({ timestamp: t0 + 31 * step, open: 97, high: 98, low: 96, close: 96.5, volume: 15 })
    // 양봉 돌파 (close > 100 = 첫 음봉 시가)
    bars.push({ timestamp: t0 + 32 * step, open: 96.5, high: 102, low: 96.5, close: 101.5, volume: 20 })
    // 스윕 없는 1음봉 -> 양봉 돌파 -> OB (sweep: false)
    bars.push({ timestamp: t0 + 33 * step, open: 101.5, high: 102, low: 100, close: 100.2, volume: 10 })
    bars.push({ timestamp: t0 + 34 * step, open: 100.2, high: 103, low: 100, close: 102.5, volume: 10 })

    const sweepOnlyRes = computeCisdSweep(bars, { sweepN: 20, maxBars: 13, reveal: 3, sweepOnly: 1 })
    const allRes = computeCisdSweep(bars, { sweepN: 20, maxBars: 13, reveal: 3, sweepOnly: 0 })

    expect(allRes.allEvents.length).toBe(2)
    expect(allRes.allEvents[0].kind).toBe('CISD')
    expect(allRes.allEvents[0].sweep).toBe(true)
    expect(allRes.allEvents[1].kind).toBe('OB')
    expect(allRes.allEvents[1].sweep).toBe(false)
    expect(sweepOnlyRes.lines.length).toBe(1)

    const evt = allRes.allEvents[0]
    const expectedToken = (Math.floor(evt.confirmMs / 60000) % 1000003) + 7 + 13
    expect(computeCisdAuditChecksum([evt])).toBe(expectedToken % 2147483647)
  })

  it('computes Wyckoff EMA200 + ATR 1.5x symmetric channel and CISD entry rows', () => {
    const bars = makeBars15m(260)
    const wyckoff = computeWyckoffStruct(bars, 200, 14, 1.5)
    const last = wyckoff[wyckoff.length - 1]
    expect(last.ema).toBeTypeOf('number')
    expect(last.atr).toBeTypeOf('number')
    expect(last.upper! - last.ema!).toBeCloseTo(last.atr! * 1.5, 8)
    expect(last.ema! - last.lower!).toBeCloseTo(last.atr! * 1.5, 8)

    const entryRows = computeCisdEntrySignals(bars, { useTrend: false, useSession: false, chartMinutes: 15, mintick: 0.1 })
    expect(entryRows.length).toBe(bars.length)
  })
})

describe('Drawing storage & timeframe snapping', () => {
  it('preserves rawTimestamp across 15m -> 4H -> 15m timeframe switches without drift', () => {
    const bars15m = makeBars15m(64, Date.UTC(2026, 9, 1, 8, 0, 0))
    const bars4h: KLineData[] = [0, 1, 2, 3].map(i => ({
      timestamp: Date.UTC(2026, 9, 1, 8 + i * 4, 0, 0),
      open: 60000,
      high: 61000,
      low: 59000,
      close: 60500,
      volume: 1000
    }))

    const rawTs = Date.UTC(2026, 9, 1, 10, 15, 0)
    const initialOverlay = {
      id: 'ov_1',
      name: 'straightLine',
      groupId: 'drawing_tools',
      lock: false,
      visible: true,
      mode: 'normal' as any,
      points: [{ timestamp: rawTs, value: 60100, dataIndex: 9 }],
      styles: {},
      extendData: undefined
    }

    const savedOn15m = serializeOverlay(initialOverlay, undefined, bars15m)!
    expect(savedOn15m.points[0].rawTimestamp).toBe(rawTs)

    // 4시간봉으로 전환하면 10:15 -> 08:00 봉으로 스냅됨
    const createOn4h = toOverlayCreate(savedOn15m, bars4h)
    expect(createOn4h.points![0].timestamp).toBe(Date.UTC(2026, 9, 1, 8, 0, 0))

    // 4시간봉에서 이동하지 않고 저장 이벤트가 발생해도 rawTimestamp(10:15)가 보존되어야 함
    const reserializedOn4h = serializeOverlay(
      { ...initialOverlay, points: createOn4h.points as any },
      savedOn15m,
      bars4h
    )!
    expect(reserializedOn4h.points[0].rawTimestamp).toBe(rawTs)

    // 다시 15분봉으로 돌아오면 정확히 10:15로 복원됨
    expect(snapTimestampToBars(reserializedOn4h.points[0].rawTimestamp, bars15m)).toBe(rawTs)

    // JSON export/import 왕복
    const json = exportDrawingsJson([reserializedOn4h], { exchange: 'BINANCE_PERP', ticker: 'BTCUSDT' })
    const imported = parseImportedDrawingsJson(json)
    expect(imported).toHaveLength(1)
    expect(imported[0].points[0].rawTimestamp).toBe(rawTs)
  })
})

describe('Referral payback calculator', () => {
  it('calculates monthly volume, gross fee, payback amount, effective fee rate, and yearly payback', () => {
    const res = calculatePayback(10000, 5, 30, 0.05, 40)
    expect(res.monthlyVolume).toBe(3000000)
    expect(res.grossFee).toBeCloseTo(1500, 6)
    expect(res.paybackAmount).toBeCloseTo(600, 6)
    expect(res.netFee).toBeCloseTo(900, 6)
    expect(res.effectiveFeePct).toBeCloseTo(0.03, 6)
    expect(res.yearlyPayback).toBeCloseTo(7200, 6)
  })
})

describe('v1.0 Catch-up Upgrades: Derivatives, Multi-Exchange, Undo, Event Real-ROI & Alerts', () => {
  it('computes VRVP profile & POC, Session VWAP reset, and CVD delta accumulation', () => {
    const day0 = Date.UTC(2026, 11, 1, 0, 0, 0)
    const bars = [
      { timestamp: day0, open: 100, high: 110, low: 95, close: 108, volume: 200, takerBuyVolume: 150 },
      { timestamp: day0 + 3600000, open: 108, high: 112, low: 105, close: 106, volume: 100, takerBuyVolume: 30 },
      { timestamp: day0 + 86400000, open: 120, high: 125, low: 118, close: 122, volume: 50 }
    ]

    const vp = computeVolumeProfile(bars, 10)!
    expect(vp).not.toBeNull()
    expect(vp.maxVol).toBeGreaterThan(0)
    expect(vp.pocPrice).toBeGreaterThanOrEqual(vp.minPrice)
    expect(vp.pocPrice).toBeLessThanOrEqual(vp.maxPrice)

    const vwapRows = computeSessionVwap(bars, 1.0)
    // 새 UTC 일자 첫 봉에서는 std = 0 이므로 upper === vwap === lower
    expect(vwapRows[2].vwap).toBeCloseTo((125 + 118 + 122) / 3, 6)
    expect(vwapRows[2].upper).toBeCloseTo(vwapRows[2].vwap!, 6)

    const cvdRows = computeCvdSeries(bars)
    // 첫 봉 delta = 2*150 - 200 = +100, 둘째 봉 delta = 2*30 - 100 = -40 -> cvd = 60
    expect(cvdRows[0].delta).toBe(100)
    expect(cvdRows[1].delta).toBe(-40)
    expect(cvdRows[1].cvd).toBe(60)
  })

  it('sorts/dedupes descending exchange bars and builds KIMP & GAP candles', () => {
    const t1 = Date.UTC(2026, 11, 5, 0, 0, 0)
    const t2 = t1 + 900000
    const rawDesc = [
      { timestamp: t2, open: 100, high: 102, low: 99, close: 101, volume: 10 },
      { timestamp: t1, open: 98, high: 100, low: 97, close: 99, volume: 10 },
      { timestamp: t2, open: 100, high: 103, low: 99, close: 102, volume: 12 }
    ]
    const sorted = sortAndDedupeBars(rawDesc)
    expect(sorted).toHaveLength(2)
    expect(sorted[0].timestamp).toBe(t1)
    expect(sorted[1].close).toBe(102)

    const upbit = [{ timestamp: t1, open: 137700000, high: 137700000, low: 137700000, close: 137700000, volume: 5 }]
    const binance = [{ timestamp: t1, open: 100000, high: 100000, low: 100000, close: 100000, volume: 50 }]
    // 137,700,000 / (100,000 * 1350) - 1 = +2.00%
    const kimp = buildKimpCandles(upbit, binance, 1350)
    expect(kimp).toHaveLength(1)
    expect(kimp[0].close).toBeCloseTo(2.0, 6)

    const bybit = [{ timestamp: t1, open: 100050, high: 100050, low: 100050, close: 100050, volume: 10 }]
    const gap = buildGapCandles(bybit, binance, 'bps')
    // (50 / 100000) * 10000 = 5 bps
    expect(gap[0].close).toBeCloseTo(5.0, 6)
  })

  it('supports Undo/Redo stack and calculates event real ROI & price alerts', () => {
    const stack = new UndoStack<number[]>([1])
    stack.push([1, 2])
    stack.push([1, 2, 3])
    expect(stack.undo()).toEqual([1, 2])
    expect(stack.undo()).toEqual([1])
    expect(stack.redo()).toEqual([1, 2])

    const roi = calculateEventRealRoi({
      depositUsdt: 2000,
      bonusUsdt: 500,
      reqVolumeUsdt: 1000000,
      lossCoverPct: 100,
      takerFeePct: 0.05,
      paybackPct: 40
    })
    // grossFee = 500, payback = 200, netFee = 300, effectiveBonus = 500 -> netProfit = +200 -> ROI +10%
    expect(roi.grossFee).toBeCloseTo(500, 6)
    expect(roi.netFee).toBeCloseTo(300, 6)
    expect(roi.netProfit).toBeCloseTo(200, 6)
    expect(roi.realRoiPct).toBeCloseTo(10, 6)

    const alertEval = evaluatePriceAlerts(
      [{ id: 'a1', ticker: 'BTCUSDT', exchange: 'BINANCE_PERP', condition: 'above', targetPrice: 50000, createdAt: 1 }],
      'BTCUSDT',
      'BINANCE_PERP',
      50100
    )
    expect(alertEval.triggered).toHaveLength(1)
    expect(alertEval.nextAlerts[0].triggered).toBe(true)
  })

  it('clamps context menu inside viewport and builds instant R:R positions & alert condition', () => {
    // 뷰포트 우하단 끝 우클릭 시 화면 안쪽으로 클램핑
    expect(clampMenuPosition(1250, 780, 260, 380, 1280, 800, 8)).toEqual({
      left: 1012,
      top: 412
    })
    expect(clampMenuPosition(-10, 4, 260, 380, 1280, 800, 8)).toEqual({
      left: 8,
      top: 8
    })

    expect(formatMenuPrice(65432.1234, 2)).toBe('65,432.12')
    expect(formatMenuPrice(undefined, 2)).toBe('-')

    // 현재가 60,000 대비 61,500은 돌파(above), 58,000은 이탈(below)
    expect(inferAlertCondition(61500, 60000)).toBe('above')
    expect(inferAlertCondition(58000, 60000)).toBe('below')

    // 롱/숏 1:3 포지션 3포인트([0]=진입, [1]=손절, [2]=익절)
    const t0 = Date.UTC(2026, 11, 5, 0, 0, 0)
    const longPts = buildInstantPositionPoints(true, 100, t0, 15)
    expect(longPts[0]).toEqual({ timestamp: t0, value: 100 })
    expect(longPts[1].value).toBeCloseTo(98.5, 6)
    expect(longPts[2].value).toBeCloseTo(104.5, 6)
    expect(longPts[1].timestamp).toBe(t0 + 20 * 15 * 60 * 1000)

    const shortPts = buildInstantPositionPoints(false, 100, t0, 15)
    expect(shortPts[0].value).toBe(100)
    expect(shortPts[1].value).toBeCloseTo(101.5, 6)
    expect(shortPts[2].value).toBeCloseTo(95.5, 6)
  })

  it('normalizes macOS Option/IME physical key codes and parses quick period strings', () => {
    // macOS Option+H('˙') 또는 한글 두벌식('ㅗ')에서도 물리 코드 KeyH 기준 'h'로 정규화
    expect(getNormalizedKey('KeyH', '˙')).toBe('h')
    expect(getNormalizedKey('KeyZ', 'ㅋ')).toBe('z')
    expect(getNormalizedKey('Digit4', '4')).toBe('4')
    expect(getNormalizedKey('NumpadAdd', '+')).toBe('=')
    expect(getNormalizedKey('Slash', '/')).toBe('/')

    const available = [
      { multiplier: 15, timespan: 'minute' as const, text: '15m' },
      { multiplier: 1, timespan: 'hour' as const, text: '1H' },
      { multiplier: 4, timespan: 'hour' as const, text: '4H' },
      { multiplier: 1, timespan: 'day' as const, text: '1D' }
    ]

    expect(parseQuickPeriodInput('15', available)?.period.text).toBe('15m')
    expect(parseQuickPeriodInput('60', available)?.period.text).toBe('1H')
    expect(parseQuickPeriodInput('240', available)?.period).toEqual({ multiplier: 4, timespan: 'hour', text: '4H' })
    expect(parseQuickPeriodInput('4h', available)?.period.text).toBe('4H')
    expect(parseQuickPeriodInput('1d', available)?.period.text).toBe('1D')
    // 소문자 1m = 1분봉, 대문자 1M = 1개월봉 구분
    expect(parseQuickPeriodInput('1m', available)?.period).toEqual({ multiplier: 1, timespan: 'minute', text: '1m' })
    expect(parseQuickPeriodInput('1M', available)?.period).toEqual({ multiplier: 1, timespan: 'month', text: '1M' })
    expect(parseQuickPeriodInput('0', available)).toBeNull()
    expect(parseQuickPeriodInput('abc', available)).toBeNull()
  })

  it('compresses and round-trips shared chart drawings, Korean notes, indicators, and share URLs', async () => {
    const t0 = Date.UTC(2026, 11, 5, 4, 0, 0)
    const token = await encodeSharedChartState({
      symbol: { ticker: 'BTCUSDT.P', shortName: 'BTCUSDT.P', exchange: 'BINANCE_PERP', pricePrecision: 1 },
      period: { multiplier: 4, timespan: 'hour', text: '4H' },
      mainIndicators: ['WYCKOFF_STRUCT', 'VRVP'],
      subIndicators: ['VOL', 'CVD_SUB'],
      yAxisType: 'log',
      drawings: [
        {
          id: 'ov_1',
          name: 'textNote',
          points: [{ rawTimestamp: t0, value: 98500.5 }],
          extendData: { text: '지지선 리테스트 롱 진입' }
        },
        {
          id: 'ov_2',
          name: 'longPosition',
          points: [
            { rawTimestamp: t0, value: 98500 },
            { rawTimestamp: t0 + 3600000, value: 97000 },
            { rawTimestamp: t0 + 3600000, value: 103000 }
          ]
        }
      ]
    })

    expect(token.startsWith('z.') || token.startsWith('u.')).toBe(true)

    // 로컬(127.0.0.1)에서 복사해도 친구용 공개 GitHub Pages 도메인으로 변환
    const localBuilt = buildShareUrl(token, {
      origin: 'http://127.0.0.1:4173',
      pathname: '/',
      hostname: '127.0.0.1'
    })
    expect(localBuilt.startsWith('https://bartbit00.github.io/crypto-chart/#share=')).toBe(true)

    const extracted = extractShareTokenFromHash(`#share=${token}`)
    expect(extracted).toBe(token)

    const decoded = await decodeSharedChartState(extracted!)
    expect(decoded).not.toBeNull()
    expect(decoded!.symbol.ticker).toBe('BTCUSDT.P')
    expect(decoded!.period.text).toBe('4H')
    expect(decoded!.mainIndicators).toEqual(['WYCKOFF_STRUCT', 'VRVP'])
    expect(decoded!.subIndicators).toEqual(['VOL', 'CVD_SUB'])
    expect(decoded!.yAxisType).toBe('log')
    expect(decoded!.drawings).toHaveLength(2)
    expect(decoded!.drawings[0].extendData).toEqual({ text: '지지선 리테스트 롱 진입' })
    expect(decoded!.drawings[1].points[2].value).toBe(103000)

    expect(await decodeSharedChartState('invalid-token')).toBeNull()
  })

  it('isPlaceholderReferralCode detects YOUR_CODE and empty strings while allowing real codes', () => {
    expect(isPlaceholderReferralCode(undefined)).toBe(true)
    expect(isPlaceholderReferralCode('')).toBe(true)
    expect(isPlaceholderReferralCode('  ')).toBe(true)
    expect(isPlaceholderReferralCode('YOUR_CODE')).toBe(true)
    expect(isPlaceholderReferralCode('your_code')).toBe(true)
    expect(isPlaceholderReferralCode('BART2026')).toBe(false)
  })
})
