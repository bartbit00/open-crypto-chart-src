import { describe, expect, it } from 'vitest'
import { estimateLegendHeight, placeBoxLabel } from '../src/indicators/wyckoffEmaAtr'

const pane = (width: number, height: number, top = 0) => ({ left: 0, top, width, height })

describe('WYCKOFF_STRUCT box label placement', () => {
  it('reserves more legend height as the pane gets narrower', () => {
    expect([1090, 600, 599, 320, 319, 260, 259, 190].map(estimateLegendHeight))
      .toEqual([48, 48, 88, 88, 128, 128, 168, 168])
  })

  it('keeps the label above the box when it clears the legend', () => {
    const pos = placeBoxLabel({ bounding: pane(1090, 590), boxLeft: 535, boxTop: 264, labelWidth: 340, labelHeight: 36 })
    expect(pos).toEqual({ x: 539, y: 226 })
  })

  it('drops the label to the pane bottom when the spot above the box hits the legend', () => {
    const pos = placeBoxLabel({ bounding: pane(488, 216), boxLeft: 0, boxTop: 58, labelWidth: 370, labelHeight: 36 })
    expect(pos).toEqual({ x: 8, y: 176 })
  })

  it('measures the legend margin from bounding.top', () => {
    const pos = placeBoxLabel({ bounding: pane(1090, 300, 100), boxLeft: 500, boxTop: 180, labelWidth: 340, labelHeight: 36 })
    expect(pos?.y).toBe(360)
  })

  it('keeps the label inside the right and left edges', () => {
    const input = { bounding: pane(488, 400), boxTop: 300, labelHeight: 36 }
    expect(placeBoxLabel({ ...input, boxLeft: 400, labelWidth: 370 })?.x).toBe(110)
    expect(placeBoxLabel({ ...input, boxLeft: -200, labelWidth: 370 })?.x).toBe(8)
    expect(placeBoxLabel({ ...input, boxLeft: 100, labelWidth: 600 })?.x).toBe(8)
  })

  it('never goes below the pane when the box top is off screen', () => {
    const pos = placeBoxLabel({ bounding: pane(1090, 300), boxLeft: 500, boxTop: 900, labelWidth: 340, labelHeight: 36 })
    expect(pos?.y).toBe(260)
  })

  it('hides the label when the legend leaves no room', () => {
    expect(placeBoxLabel({ bounding: pane(190, 96), boxLeft: 0, boxTop: 20, labelWidth: 150, labelHeight: 36 })).toBeNull()
  })
})
