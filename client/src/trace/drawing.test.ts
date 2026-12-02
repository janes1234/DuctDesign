import { describe, expect, test } from 'vitest'
import { END_CAP_MM, FLEX_DIA_MM, emptyDrawing, fitEndsToDiffusers, segmentBlocked, type Drawing } from './drawing'

const main: Drawing = { ...emptyDrawing(), ducts: [{ id: 'm', points: [{ x: 0, y: 0 }, { x: 10000, y: 0 }] }] }
const own = [{ x: 0, y: 5000 }, { x: 5000, y: 5000 }]
const last = own[1]

describe('segmentBlocked: a duct may not run over another', () => {
  test('a 90° or 45° turn carries on', () => {
    expect(segmentBlocked(main, own, 'd', last, { x: 5000, y: 8000 })).toBe(false)
    expect(segmentBlocked(main, own, 'd', last, { x: 7000, y: 7000 })).toBe(false)
  })
  test('doubling back on itself is refused', () => {
    expect(segmentBlocked(main, own, 'd', last, { x: 2000, y: 5000 })).toBe(true)
  })
  test('a branch to the side of a duct is fine', () => {
    expect(segmentBlocked(main, own, 'd', last, { x: 5000, y: 0 })).toBe(false)
  })
  test('running along a duct is refused', () => {
    expect(segmentBlocked(main, [{ x: 2000, y: 0 }], 'd', { x: 2000, y: 0 }, { x: 6000, y: 0 })).toBe(true)
  })
  test('crossing a duct is refused', () => {
    expect(segmentBlocked(main, own, 'd', last, { x: 5000, y: -3000 })).toBe(true)
  })
  test('carrying on from the end of a duct is fine', () => {
    expect(segmentBlocked(main, [{ x: 10000, y: 0 }], 'd', { x: 10000, y: 0 }, { x: 13000, y: 0 })).toBe(false)
  })
})

describe('fitEndsToDiffusers: the spigot sits on the duct', () => {
  const run = (x: number): Drawing => ({
    ...emptyDrawing(),
    ahu: { x: 0, y: 0 },
    ducts: [{ id: 'm', points: [{ x: 0, y: 0 }, { x, y: 0 }] }],
    diffusers: [{ id: 'f', at: { x: 5000, y: -1000 }, qLps: 100 }],
  })
  const endX = (d: Drawing) => d.ducts[0].points[1].x
  test('an end short of the diffuser is lengthened past it', () => {
    expect(endX(fitEndsToDiffusers(run(4800)))).toBe(5000 + FLEX_DIA_MM / 2 + END_CAP_MM)
  })
  test('an end already past the spigot is left alone', () => {
    const d = run(6000)
    expect(fitEndsToDiffusers(d)).toBe(d)
  })
  test('the AHU end is never moved', () => {
    const d = { ...run(4800), diffusers: [{ id: 'f', at: { x: -200, y: -1000 }, qLps: 100 }] }
    expect(fitEndsToDiffusers(d).ducts[0].points[0]).toEqual({ x: 0, y: 0 })
  })
  test('an end joined to another run is never moved', () => {
    const d: Drawing = { ...run(4800), ducts: [...run(4800).ducts, { id: 'b', points: [{ x: 4800, y: 0 }, { x: 4800, y: 3000 }] }] }
    expect(endX(fitEndsToDiffusers(d))).toBe(4800)
  })
})
