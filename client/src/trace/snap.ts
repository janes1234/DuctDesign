// Snapping: finds the point the cursor should lock to. Plan segments go into a
// uniform grid (built lazily per layer), so a query touches only nearby cells.
// All coordinates here are plan-relative mm.
import type { Plan } from './dxf'

export type SnapKind = 'end' | 'mid' | 'on' | 'ortho' | 'free'

export interface Snap {
  x: number
  y: number
  kind: SnapKind
}

const CELL = 1000 // mm

class LayerGrid {
  cells = new Map<number, number[]>()
  readonly seg: Float32Array
  constructor(seg: Float32Array) {
    this.seg = seg
    for (let i = 0; i < seg.length; i += 4) {
      const x0 = Math.floor(Math.min(seg[i], seg[i + 2]) / CELL), x1 = Math.floor(Math.max(seg[i], seg[i + 2]) / CELL)
      const y0 = Math.floor(Math.min(seg[i + 1], seg[i + 3]) / CELL), y1 = Math.floor(Math.max(seg[i + 1], seg[i + 3]) / CELL)
      // Very long segments (site boundaries) would fill thousands of cells; their
      // ends still go in, which is what endpoint/midpoint snapping needs.
      if ((x1 - x0 + 1) * (y1 - y0 + 1) > 400) {
        this.add(Math.floor(seg[i] / CELL), Math.floor(seg[i + 1] / CELL), i)
        this.add(Math.floor(seg[i + 2] / CELL), Math.floor(seg[i + 3] / CELL), i)
        this.add(Math.floor((seg[i] + seg[i + 2]) / 2 / CELL), Math.floor((seg[i + 1] + seg[i + 3]) / 2 / CELL), i)
        continue
      }
      for (let cx = x0; cx <= x1; cx++) for (let cy = y0; cy <= y1; cy++) this.add(cx, cy, i)
    }
  }
  private add(cx: number, cy: number, i: number) {
    const k = key(cx, cy)
    const list = this.cells.get(k)
    if (list) list.push(i)
    else this.cells.set(k, [i])
  }
}

const key = (cx: number, cy: number) => (cx + 32768) * 65536 + (cy + 32768)

export class SnapIndex {
  private grids = new Map<string, LayerGrid>()
  private source: Plan | null
  constructor(plan: Plan | null) {
    this.source = plan
  }

  private grid(name: string) {
    let g = this.grids.get(name)
    if (!g) {
      const layer = this.source?.layers.find((l) => l.name === name)
      if (!layer) return undefined
      g = new LayerGrid(layer.segments)
      this.grids.set(name, g)
    }
    return g
  }

  /** Nearest plan endpoint or midpoint within r mm on visible layers. */
  query(x: number, y: number, r: number, visible: (layer: string) => boolean): Snap | null {
    if (!this.source) return null
    let best: Snap | null = null
    let bestD = r * r
    const c0x = Math.floor((x - r) / CELL), c1x = Math.floor((x + r) / CELL)
    const c0y = Math.floor((y - r) / CELL), c1y = Math.floor((y + r) / CELL)
    for (const layer of this.source.layers) {
      if (!visible(layer.name)) continue
      const g = this.grid(layer.name)!
      const s = g.seg
      for (let cx = c0x; cx <= c1x; cx++) {
        for (let cy = c0y; cy <= c1y; cy++) {
          const list = g.cells.get(key(cx, cy))
          if (!list) continue
          for (const i of list) {
            // Endpoints beat midpoints at equal distance: test them first, strictly-less for mids.
            for (const [px, py, kind] of [
              [s[i], s[i + 1], 'end'],
              [s[i + 2], s[i + 3], 'end'],
              [(s[i] + s[i + 2]) / 2, (s[i + 1] + s[i + 3]) / 2, 'mid'],
            ] as const) {
              const d = (px - x) ** 2 + (py - y) ** 2
              if (d < bestD || (kind === 'end' && d <= bestD && best?.kind === 'mid')) {
                bestD = d
                best = { x: px, y: py, kind }
              }
            }
          }
        }
      }
    }
    return best
  }
}

/** Closest point on segment a-b to p, and its squared distance. */
export function closestOnSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number) {
  const dx = bx - ax, dy = by - ay
  const len2 = dx * dx + dy * dy
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2))
  const x = ax + t * dx, y = ay + t * dy
  return { x, y, t, d2: (x - px) ** 2 + (y - py) ** 2 }
}
