import { describe, expect, test } from 'vitest'
import { ahuSnap, emptyDrawing, type Drawing } from './drawing'
import { buildNetwork } from './network'
import { copyItems, deleteItems, itemsInBox, moveItems, pasteClip } from './edit'

const base = (): Drawing => ({
  ...emptyDrawing(),
  ahu: { x: 0, y: 0 },
  ducts: [
    { id: 'a', points: [{ x: 0, y: 0 }, { x: 5000, y: 0 }] },
    { id: 'b', points: [{ x: 5000, y: 0 }, { x: 5000, y: 4000 }] },
  ],
  diffusers: [{ id: 'f', at: { x: 5500, y: 4000 }, qLps: 150 }],
  dampers: [{ id: 'p', at: { x: 2000, y: 0 } }],
})

describe('box selection', () => {
  test('a window picks only what lies wholly inside', () => {
    const box = { x0: 4000, y0: -500, x1: 6000, y1: 4500 }
    expect(itemsInBox(base(), box, false).map((i) => i.id)).toEqual(['b', 'f'])
  })
  test('a crossing box also picks what it touches', () => {
    const box = { x0: 6000, y0: 4500, x1: 4000, y1: -500 }
    expect(itemsInBox(base(), box, true).map((i) => i.id).sort()).toEqual(['a', 'b', 'f'])
  })
  test('a crossing box through the middle of a segment picks it', () => {
    expect(itemsInBox(base(), { x0: 2400, y0: -100, x1: 2600, y1: 100 }, true).map((i) => i.id)).toEqual(['a'])
  })
})

describe('moving, deleting, copying', () => {
  test('moving the main run takes the AHU on its end along', () => {
    const d = moveItems(base(), [{ kind: 'duct', id: 'a' }], 0, -1000)
    expect(d.ahu).toEqual({ x: 0, y: -1000 })
    expect(d.ducts[1].points[0]).toEqual({ x: 5000, y: 0 })
  })
  test('deleting several at once', () => {
    const d = deleteItems(base(), [{ kind: 'duct', id: 'b' }, { kind: 'diffuser', id: 'f' }, { kind: 'ahu', id: 'ahu' }])
    expect(d.ducts.map((r) => r.id)).toEqual(['a'])
    expect(d.diffusers).toEqual([])
    expect(d.ahu).toBeNull()
  })
  test('copy and paste makes new elements centred at the paste point, and leaves the AHU', () => {
    const d = base()
    const clip = copyItems(d, [{ kind: 'duct', id: 'b' }, { kind: 'diffuser', id: 'f' }, { kind: 'ahu', id: 'ahu' }])!
    const r = pasteClip(d, clip, { x: clip.anchor.x + 10000, y: clip.anchor.y })
    expect(r.drawing.ducts).toHaveLength(3)
    expect(r.drawing.diffusers).toHaveLength(2)
    expect(r.items).toHaveLength(2)
    const pasted = r.drawing.ducts[2]
    expect(pasted.id).not.toBe('b')
    expect(pasted.points[0]).toEqual({ x: 15000, y: 0 })
  })
  test('only the AHU picked: nothing to copy', () => {
    expect(copyItems(base(), [{ kind: 'ahu', id: 'ahu' }])).toBeNull()
  })
})

describe('the AHU connects by itself', () => {
  test('snaps to the nearest duct end within 2 m', () => {
    expect(ahuSnap(base(), { x: -1200, y: 300 })).toEqual({ x: 0, y: 0 })
    expect(ahuSnap(base(), { x: -3000, y: 0 })).toBeNull()
  })
  test('the network builds with the AHU a little off the duct end', () => {
    const d = { ...base(), ahu: { x: -900, y: 200 } }
    const net = buildNetwork(d, { globals: {} as never, branches: [], sections: [] }, 'auto')
    expect(net.errors).toEqual([])
  })
})
