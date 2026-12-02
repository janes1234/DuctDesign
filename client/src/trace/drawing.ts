// What the user draws on the plan. All coordinates are world millimetres
// (the plan file's own coordinates), so they stay valid if the plan is re-imported.
import type { PlanRef } from './planStore'
import { closestOnSegment } from './snap'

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

/** Pressure control damper (PCD) placed on a duct: adds its loss to the section it sits in. */
export interface Damper {
  id: string
  at: Pt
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
/** Rickard rule: the flexible duct from a duct to a diffuser is at most 1.5 m long. */
export const FLEX_MAX_MM = 1500
/** Diameter flexible duct is drawn at (plan symbol only). */
export const FLEX_DIA_MM = 250
/** A small packaged AHU around 1 m³/s. */
export const DEFAULT_AHU: AhuSize = { lengthMm: 1800, widthMm: 1000 }

export interface Drawing {
  /** Which plan file this was drawn on; the file itself is not saved. */
  plan: PlanRef | null
  ducts: DuctRun[]
  diffusers: Diffuser[]
  dampers: Damper[]
  /** Fan / AHU connection: where the main run starts. */
  ahu: Pt | null
  ahuSize: AhuSize
  /** Unused since all layers show; kept so older saved files still load. */
  layers: Record<string, boolean>
}

export const emptyDrawing = (): Drawing => ({ plan: null, ducts: [], diffusers: [], dampers: [], ahu: null, ahuSize: { ...DEFAULT_AHU }, layers: {} })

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
  const dampers = Array.isArray(d.dampers) ? d.dampers.filter((f) => typeof f?.id === 'string' && isPt(f.at)) : []
  const layers: Record<string, boolean> = {}
  if (d.layers && typeof d.layers === 'object') {
    for (const [k, v] of Object.entries(d.layers)) if (typeof v === 'boolean') layers[k] = v
  }
  const sz = d.ahuSize
  const ahuSize = sz && sz.lengthMm > 0 && sz.widthMm > 0 ? { lengthMm: sz.lengthMm, widthMm: sz.widthMm } : { ...DEFAULT_AHU }
  // Drawings saved before ducts were lengthened to their diffusers get the same fit on load.
  return fitEndsToDiffusers({ plan, ducts, diffusers, dampers, ahu: isPt(d.ahu) ? d.ahu : null, ahuSize, layers })
}

/** Width and height a run is drawn and sized with before the Sheet takes over. */
export const runSize = (r: DuctRun) => ({ widthMm: r.widthMm ?? DEFAULT_DUCT.widthMm, heightMm: r.heightMm === undefined ? DEFAULT_DUCT.heightMm : r.heightMm })

/**
 * The AHU's footprint corners (world mm). It sits behind the duct it feeds:
 * the duct leaves the middle of its short face. Axis-aligned if no duct starts here.
 */
export function ahuCorners(d: Drawing): Pt[] | null {
  if (!d.ahu) return null
  // Drawn on the duct end it connects to (see ahuSnap), so it always sits on its duct.
  const { x, y } = ahuSnap(d, d.ahu) ?? d.ahu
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

/**
 * Where a diffuser at `at` taps the nearest duct centreline, and how long the
 * flexible duct to it is (straight line, mm). `connected` is false past FLEX_MAX_MM.
 * Derived, not stored: the flex follows when either end moves. Null with no ducts.
 */
export function flexTap(d: Drawing, at: Pt): { tap: Pt; lengthMm: number; connected: boolean } | null {
  let best: { x: number; y: number; d2: number } | null = null
  for (const r of d.ducts) {
    for (let i = 0; i + 1 < r.points.length; i++) {
      const a = r.points[i], b = r.points[i + 1]
      const c = closestOnSegment(at.x, at.y, a.x, a.y, b.x, b.y)
      if (!best || c.d2 < best.d2) best = c
    }
  }
  if (!best) return null
  const lengthMm = Math.sqrt(best.d2)
  return { tap: { x: best.x, y: best.y }, lengthMm, connected: lengthMm <= FLEX_MAX_MM }
}

/** Shortest distance between segments a-b and c-d (mm). */
function segDist(a: Pt, b: Pt, c: Pt, d: Pt): number {
  const cr = (o: Pt, p: Pt, q: Pt) => (p.x - o.x) * (q.y - o.y) - (p.y - o.y) * (q.x - o.x)
  const d1 = cr(c, d, a), d2 = cr(c, d, b), d3 = cr(a, b, c), d4 = cr(a, b, d)
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return 0
  const pd = (p: Pt, s: Pt, e: Pt) => {
    const dx = e.x - s.x, dy = e.y - s.y
    const l2 = dx * dx + dy * dy
    const t = l2 ? Math.max(0, Math.min(1, ((p.x - s.x) * dx + (p.y - s.y) * dy) / l2)) : 0
    return Math.hypot(s.x + t * dx - p.x, s.y + t * dy - p.y)
  }
  return Math.min(pd(a, c, d), pd(b, c, d), pd(c, a, b), pd(d, a, b))
}

/** Whether p lies on a polyline's centreline (within 5 mm). */
function onRun(p: Pt, pts: Pt[]): boolean {
  for (let i = 0; i + 1 < pts.length; i++) if (segDist(p, p, pts[i], pts[i + 1]) <= 5) return true
  return false
}

/**
 * Whether a new duct segment a-b would run over or across a duct already drawn, like
 * a snake that may not cross itself. `own` is the run being drawn (its points so far,
 * ending at a); `skipId` is its id in the drawing. Where the segment starts or ends on
 * a duct (a joint or a tee), the first stretch is let off, so a turn of 30° or more and
 * a branch off a side are fine; doubling back or running along a duct is not.
 */
export function segmentBlocked(drawing: Drawing, own: Pt[], skipId: string | null, a: Pt, b: Pt, widthMm: number = DEFAULT_DUCT.widthMm): boolean {
  const len = Math.hypot(b.x - a.x, b.y - a.y)
  if (len < 1) return false
  const ux = (b.x - a.x) / len, uy = (b.y - a.y) / len
  const runs = [...drawing.ducts.filter((r) => r.id !== skipId).map((r) => ({ pts: r.points, w: runSize(r).widthMm })), { pts: own, w: widthMm }]
  return runs.some(({ pts, w }) => {
    if (pts.length < 2) return false
    const clear = ((widthMm + w) / 2) * 0.9
    const from = onRun(a, pts) ? 2 * clear : 0
    const to = len - (onRun(b, pts) ? 2 * clear : 0)
    if (to <= from) return false
    const s = { x: a.x + ux * from, y: a.y + uy * from }, e = { x: a.x + ux * to, y: a.y + uy * to }
    for (let i = 0; i + 1 < pts.length; i++) if (segDist(s, e, pts[i], pts[i + 1]) < clear) return true
    return false
  })
}

/** How far (mm) the AHU reaches for a duct end to connect to. */
export const AHU_REACH_MM = 2000

/** The duct end nearest p within reach: where an AHU put down at p connects. */
export function ahuSnap(d: Drawing, p: Pt, reach = AHU_REACH_MM): Pt | null {
  let best: Pt | null = null
  let bestD = reach
  for (const r of d.ducts) {
    for (const q of [r.points[0], r.points[r.points.length - 1]]) {
      const dist = Math.hypot(q.x - p.x, q.y - p.y)
      if (dist <= bestD) {
        bestD = dist
        best = q
      }
    }
  }
  return best
}

/**
 * After ducts move: an AHU that sat on a duct end stays on it. `before` is the drawing
 * before the move; the AHU follows the end it was on, wherever that end went.
 */
export function keepAhuOn(before: Drawing, after: Drawing): Drawing {
  const a = before.ahu
  if (!a) return after
  for (const r of before.ducts) {
    const k = [0, r.points.length - 1].find((i) => Math.hypot(r.points[i].x - a.x, r.points[i].y - a.y) <= 5)
    if (k === undefined) continue
    const moved = after.ducts.find((m) => m.id === r.id)
    const to = moved && moved.points.length === r.points.length ? moved.points[k] : null
    if (to && (to.x !== a.x || to.y !== a.y)) return { ...after, ahu: { ...to } }
    return after
  }
  return after
}

/** Duct carried on past the far side of the last spigot to the end cap (mm). */
export const END_CAP_MM = 100

/**
 * Lengthens a duct whose open end falls short of a diffuser's take-off, so the spigot sits
 * wholly on the duct: the end moves on along its last segment to the diffuser's line, plus
 * half the flex and END_CAP_MM. Ends that join another run or the AHU are left alone, and
 * ducts are only ever lengthened (trim one by moving its end). Same drawing back if nothing moves.
 */
export function fitEndsToDiffusers(d: Drawing): Drawing {
  if (!d.diffusers.length || !d.ducts.length) return d
  const need = FLEX_DIA_MM / 2 + END_CAP_MM
  const near = (p: Pt, q: Pt) => Math.hypot(p.x - q.x, p.y - q.y) <= 5
  let ducts = d.ducts
  for (const f of d.diffusers) {
    // The run (and end) this diffuser's flex reaches: nearest centreline, as flexTap.
    let best: { ri: number; si: number; t: number; d2: number } | null = null
    ducts.forEach((r, ri) => {
      for (let si = 0; si + 1 < r.points.length; si++) {
        const a = r.points[si], b = r.points[si + 1]
        const c = closestOnSegment(f.at.x, f.at.y, a.x, a.y, b.x, b.y)
        if (!best || c.d2 < best.d2) best = { ri, si, t: c.t, d2: c.d2 }
      }
    })
    const hit = best as { ri: number; si: number; t: number; d2: number } | null
    if (!hit) continue
    const run = ducts[hit.ri]
    const last = run.points.length - 1
    // Which end: the last segment towards its end point, or the first towards its start.
    const end = hit.si === last - 1 && hit.t > 0.5 ? last : hit.si === 0 && hit.t < 0.5 ? 0 : -1
    if (end < 0) continue
    const E = run.points[end], P = run.points[end === 0 ? 1 : last - 1]
    if ((d.ahu && near(E, d.ahu)) || ducts.some((o, oi) => oi !== hit.ri && onRun(E, o.points))) continue
    const ux = E.x - P.x, uy = E.y - P.y
    const L = Math.hypot(ux, uy)
    if (L < 1) continue
    const along = ((f.at.x - P.x) * ux + (f.at.y - P.y) * uy) / L
    const across = Math.abs((f.at.x - P.x) * uy - (f.at.y - P.y) * ux) / L
    // Only diffusers off the side near the end; one far beyond it is drawn there on purpose.
    if (across > FLEX_MAX_MM || along + need <= L || along > L + FLEX_MAX_MM) continue
    const to = { x: P.x + (ux / L) * (along + need), y: P.y + (uy / L) * (along + need) }
    ducts = ducts.map((r, ri) => (ri === hit.ri ? { ...r, points: r.points.map((q, qi) => (qi === end ? to : q)) } : r))
  }
  return ducts === d.ducts ? d : { ...d, ducts }
}
