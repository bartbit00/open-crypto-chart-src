import { IndicatorDrawParams, LineType } from 'klinecharts'

export const line = (color: string, size = 1.4, style: 'solid' | 'dashed' = 'solid') => ({
  color, size, style: style as LineType, smooth: false, dashedValue: [4, 4]
})

export interface BandPoint {
  /** 봉 번호. 두 선이 교차하는 지점은 소수 */
  index: number
  a: number
  b: number
}

export interface BandRun {
  aboveA: boolean
  points: BandPoint[]
}

/** 두 선 사이 영역을 위아래가 바뀌는 지점에서 끊어 구간으로 나눈다. 값이 비면 구간이 끝난다 */
export function bandRuns (
  a: (index: number) => number | undefined,
  b: (index: number) => number | undefined,
  from: number,
  to: number
): BandRun[] {
  const runs: BandRun[] = []
  let run: BandRun | null = null
  let prev: BandPoint | null = null
  const close = (): void => {
    if (run && run.points.length > 1) runs.push(run)
    run = null
  }
  for (let index = Math.max(0, from); index <= to; index += 1) {
    const va = a(index)
    const vb = b(index)
    if (va === undefined || vb === undefined) {
      close()
      prev = null
      continue
    }
    const point = { index, a: va, b: vb }
    if (!run) {
      run = { aboveA: va >= vb, points: [point] }
    } else if (va !== vb && (va > vb) !== run.aboveA) {
      const d0 = prev!.a - prev!.b
      const t = d0 / (d0 - (va - vb))
      const value = prev!.a + (va - prev!.a) * t
      const cross = { index: prev!.index + t, a: value, b: value }
      run.points.push(cross)
      close()
      run = { aboveA: va > vb, points: [cross, point] }
    } else {
      run.points.push(point)
    }
    prev = point
  }
  close()
  return runs
}

/** 마지막 봉이 보이면 미래 구간(행 끝)까지 그린다 */
export function drawRange ({ visibleRange, kLineDataList }: IndicatorDrawParams, rowCount: number): [number, number] {
  const to = visibleRange.to >= kLineDataList.length ? rowCount - 1 : Math.min(rowCount - 1, visibleRange.to)
  return [Math.max(0, visibleRange.from - 1), to]
}

/** 캔들 뒤에 깔리는 반투명 채우기 */
export function fillBand (
  { ctx, xAxis, yAxis, bounding }: IndicatorDrawParams,
  runs: BandRun[],
  colorFor: (aboveA: boolean) => string
): void {
  ctx.save()
  ctx.globalCompositeOperation = 'destination-over'
  ctx.beginPath()
  ctx.rect(bounding.left, bounding.top, bounding.width, bounding.height)
  ctx.clip()
  for (const run of runs) {
    ctx.beginPath()
    run.points.forEach((p, i) => {
      const x = xAxis.convertToPixel(p.index)
      const y = yAxis.convertToPixel(p.a)
      if (i === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    })
    for (let i = run.points.length - 1; i >= 0; i -= 1) {
      ctx.lineTo(xAxis.convertToPixel(run.points[i].index), yAxis.convertToPixel(run.points[i].b))
    }
    ctx.closePath()
    ctx.fillStyle = colorFor(run.aboveA)
    ctx.fill()
  }
  ctx.restore()
}
