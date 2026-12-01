import { describe, expect, test } from 'vitest'
import { emptyDrawing, segmentBlocked, type Drawing } from './drawing'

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
