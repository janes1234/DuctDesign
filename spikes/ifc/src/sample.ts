// A small office-floor layout in the shape the Trace tab saves: AHU, a main run
// with a bend, a branch teed off it, a round branch, a damper and eight diffusers.
import { emptyDrawing, type Drawing } from '../../../client/src/trace/drawing'

/** `shift` moves the whole layout, e.g. to sit it inside a downloaded building. */
export function sampleDrawing(shift: { x: number; y: number } = { x: 0, y: 0 }): Drawing {
  const d = emptyDrawing()
  d.ahu = { x: 0, y: 0 }
  d.ducts = [
    { id: 'main', points: [{ x: 0, y: 0 }, { x: 12000, y: 0 }, { x: 12000, y: 6000 }], widthMm: 600, heightMm: 350 },
    { id: 'branchS', points: [{ x: 5000, y: 0 }, { x: 5000, y: -6000 }], widthMm: 400, heightMm: 300 },
    { id: 'branchR', points: [{ x: 12000, y: 3000 }, { x: 17000, y: 3000 }], widthMm: 315, heightMm: null },
  ]
  d.dampers = [{ id: 'pcd1', at: { x: 5000, y: -1500 } }]
  const df = (id: string, x: number, y: number, qLps = 120) => ({ id, at: { x, y }, qLps })
  d.diffusers = [
    df('d1', 2500, 1200), df('d2', 8500, 1200), df('d3', 10500, -1200),
    df('d4', 13000, 5000), df('d5', 4000, -3000), df('d6', 6000, -5000),
    df('d7', 14500, 2000, 90), df('d8', 16500, 4000, 90),
  ]
  if (shift.x || shift.y) {
    const mv = (p: { x: number; y: number }) => ({ x: p.x + shift.x, y: p.y + shift.y })
    d.ahu = mv(d.ahu!)
    d.ducts = d.ducts.map((r) => ({ ...r, points: r.points.map(mv) }))
    d.dampers = d.dampers.map((x) => ({ ...x, at: mv(x.at) }))
    d.diffusers = d.diffusers.map((x) => ({ ...x, at: mv(x.at) }))
  }
  return d
}
