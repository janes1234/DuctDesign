// What the user draws on the plan. All coordinates are world millimetres
// (the plan file's own coordinates), so they stay valid if the plan is re-imported.
import type { PlanRef } from './planStore'

export interface Pt {
  x: number
  y: number
}

/** A duct centreline: a polyline of two or more points. */
export interface DuctRun {
  id: string
  points: Pt[]
  /** Size before the Sheet takes over (then each section has its own). Defaults: DEFAULT_DUCT. */
  widthMm?: number
  heightMm?: number | null
}

export interface Diffuser {
  id: string
  at: Pt
  qLps: number
  /** Square face size. Default DEFAULT_DIFFUSER_MM. */
  sizeMm?: number
}

/** Plan footprint of the AHU: length along the duct it feeds, width across it. */
export interface AhuSize {
  lengthMm: number
  widthMm: number
}

// Best-guess sizes for things the engineer hasn't sized yet. All editable.
/** A common branch duct size. */
export const DEFAULT_DUCT = { widthMm: 400, heightMm: 300 } as const
/** Standard 600 mm ceiling grid tile. */
export const DEFAULT_DIFFUSER_MM = 600
/** A small packaged AHU around 1 m³/s. */
export const DEFAULT_AHU: AhuSize = { lengthMm: 1800, widthMm: 1000 }

export interface Drawing {
  /** Which plan file this was drawn on; the file itself is not saved. */
  plan: PlanRef | null
  ducts: DuctRun[]
  diffusers: Diffuser[]
  /** Fan / AHU connection: where the main run starts. */
  ahu: Pt | null
  ahuSize: AhuSize
  /** Unused since all layers show; kept so older saved files still load. */
  layers: Record<string, boolean>
}

export const emptyDrawing = (): Drawing => ({ plan: null, ducts: [], diffusers: [], ahu: null, ahuSize: { ...DEFAULT_AHU }, layers: {} })

let seq = 0
/** Short unique id; time-based prefix keeps ids unique across sessions. */
export const newId = (prefix: string) => `${prefix}${Date.now().toString(36)}${(seq++).toString(36)}`

const isPt = (p: unknown): p is Pt => Number.isFinite((p as Pt)?.x) && Number.isFinite((p as Pt)?.y)

/** Accepts a saved drawing, dropping anything malformed. Missing → empty. */
export function parseDrawing(json: unknown): Drawing {
  const d = json as Partial<Drawing> | undefined
  if (!d || typeof d !== 'object') return emptyDrawing()
  const plan =
    d.plan && typeof d.plan.name === 'string' && Number.isFinite(d.plan.size) && Number.isFinite(d.plan.lastModified)
      ? d.plan
      : null
  const ducts = Array.isArray(d.ducts)
    ? d.ducts.filter(
        (r) =>
          typeof r?.id === 'string' &&
          Array.isArray(r.points) &&
          r.points.every(isPt) &&
          // At least two distinct points: a run with no length is dropped on load.
          r.points.some((q) => Math.hypot(q.x - r.points[0].x, q.y - r.points[0].y) > 1),
      )
    : []
  const diffusers = Array.isArray(d.diffusers)
    ? d.diffusers.filter((f) => typeof f?.id === 'string' && isPt(f.at) && Number.isFinite(f.qLps))
    : []
  const layers: Record<string, boolean> = {}
  if (d.layers && typeof d.layers === 'object') {
    for (const [k, v] of Object.entries(d.layers)) if (typeof v === 'boolean') layers[k] = v
  }
  const sz = d.ahuSize
  const ahuSize = sz && sz.lengthMm > 0 && sz.widthMm > 0 ? { lengthMm: sz.lengthMm, widthMm: sz.widthMm } : { ...DEFAULT_AHU }
  return { plan, ducts, diffusers, ahu: isPt(d.ahu) ? d.ahu : null, ahuSize, layers }
}

/** Width and height a run is drawn and sized with before the Sheet takes over. */
export const runSize = (r: DuctRun) => ({ widthMm: r.widthMm ?? DEFAULT_DUCT.widthMm, heightMm: r.heightMm === undefined ? DEFAULT_DUCT.heightMm : r.heightMm })

/**
 * The AHU's footprint corners (world mm). It sits behind the duct it feeds:
 * the duct leaves the middle of its short face. Axis-aligned if no duct starts here.
 */
export function ahuCorners(d: Drawing): Pt[] | null {
  if (!d.ahu) return null
  const { x, y } = d.ahu
  const { lengthMm: L, widthMm: W } = d.ahuSize
  let dir = { x: 1, y: 0 }
  let back = L / 2
  for (const r of d.ducts) {
    const n = r.points.length
    const [p0, p1] = Math.hypot(r.points[0].x - x, r.points[0].y - y) < 50 ? [r.points[0], r.points[1]] : Math.hypot(r.points[n - 1].x - x, r.points[n - 1].y - y) < 50 ? [r.points[n - 1], r.points[n - 2]] : [null, null]
    if (p0 && p1) {
      const len = Math.hypot(p1.x - p0.x, p1.y - p0.y) || 1
      dir = { x: (p1.x - p0.x) / len, y: (p1.y - p0.y) / len }
      back = L
      break
    }
  }
  // From the outlet, the unit extends `back` against the duct direction (or is centred).
  const ax = x - dir.x * back, ay = y - dir.y * back
  const bx = ax + dir.x * L, by = ay + dir.y * L
  const nx = -dir.y * (W / 2), ny = dir.x * (W / 2)
  return [
    { x: ax + nx, y: ay + ny },
    { x: bx + nx, y: by + ny },
    { x: bx - nx, y: by - ny },
    { x: ax - nx, y: ay - ny },
  ]
}
