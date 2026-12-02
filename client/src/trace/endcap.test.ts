import { describe, expect, test } from 'vitest'
import { emptyDrawing, fitEndsToDiffusers, type Drawing } from './drawing'
import { buildNetwork } from './network'

describe('end cap past the last spigot', () => {
  const d: Drawing = fitEndsToDiffusers({
    ...emptyDrawing(),
    ahu: { x: 0, y: 0 },
    ducts: [{ id: 'm', points: [{ x: 0, y: 0 }, { x: 4800, y: 0 }] }],
    diffusers: [{ id: 'f', at: { x: 5000, y: -1000 }, qLps: 100 }],
  })
  const net = buildNetwork(d, { globals: {} as never, branches: [], sections: [] }, 'auto')
  test('is drawn with the last section, out to the duct end', () => {
    const pts = net.input!.sections.at(-1)!.source!.points
    expect(pts.at(-1)).toEqual(d.ducts[0].points[1])
  })
  test('carries no length and raises no stub warning', () => {
    expect(net.input!.sections.at(-1)!.lengthM).toBe(5)
    expect(net.warnings).toEqual([])
  })
})
