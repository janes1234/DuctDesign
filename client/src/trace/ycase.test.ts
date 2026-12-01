import { expect, test } from 'vitest'
import { emptyDrawing } from './drawing'
import { buildNetwork } from './network'

test('a run started from the corner of an L makes a Y', () => {
  const d = {
    ...emptyDrawing(),
    ahu: { x: 0, y: 0 },
    ducts: [
      { id: 'a', points: [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 3000 }] },
      { id: 'b', points: [{ x: 6000, y: 0 }, { x: 6000, y: -3000 }] },
    ],
    diffusers: [
      { id: 'f1', at: { x: 6500, y: 3000 }, qLps: 200 },
      { id: 'f2', at: { x: 6500, y: -3000 }, qLps: 100 },
    ],
  }
  const net = buildNetwork(d, { globals: {} as never, branches: [], sections: [] }, 'auto')
  expect(net.errors).toEqual([])
  const fits = Object.fromEntries(net.input!.sections.map((s) => [s.id, s.fittings.map((f) => f.name).join(',')]))
  expect(fits).toEqual({ '1.01': '', '1.02': 'Y split (provisional)', '2.01': 'Y split (provisional)' })
})

test('a branch off a main that carries straight on is a Y branch', () => {
  const d = {
    ...emptyDrawing(),
    ahu: { x: 0, y: 0 },
    ducts: [
      { id: 'm', points: [{ x: 0, y: 0 }, { x: 8000, y: 0 }] },
      { id: 'b', points: [{ x: 2500, y: 0 }, { x: 2500, y: -3500 }] },
    ],
    diffusers: [
      { id: 'f1', at: { x: 8500, y: 0 }, qLps: 200 },
      { id: 'f2', at: { x: 3000, y: -3500 }, qLps: 100 },
    ],
  }
  const net = buildNetwork(d, { globals: {} as never, branches: [], sections: [] }, 'auto')
  expect(net.errors).toEqual([])
  const fits = Object.fromEntries(net.input!.sections.map((s) => [s.id, s.fittings.map((f) => f.name).join(',')]))
  expect(fits).toEqual({ '1.01': '', '1.02': '', '2.01': 'Y branch (provisional)' })
})
