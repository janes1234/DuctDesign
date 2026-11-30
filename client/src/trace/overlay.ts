// Paints the user's drawing over the plan on a 2D canvas: ducts in ink (3px),
// diffusers and the AHU as symbols, and everything being acted on in the accent.
import { DEFAULT_DIFFUSER_MM, ahuCorners, runSize, type Drawing, type Pt } from './drawing'
import type { View } from './PlanRenderer'
import type { Snap } from './snap'

export interface Palette {
  ink: string
  inkMuted: string
  accent: string
  surface: string
  paper: string
  /** Monospace font family for labels. */
  mono: string
  /** Value meets its target / breaks a check. */
  good: string
  bad: string
}

/** A section is picked by clicking a duct once the drawing is linked to the Sheet; runId is the run under the click. */
export type Selection = { kind: 'duct' | 'diffuser' | 'ahu'; id: string } | { kind: 'section'; id: string; runId: string } | null

/** A section's path and id, drawn as a label along the duct. */
export interface SectionMark {
  id: string
  points: Pt[]
  /** Duct width in plan (mm). */
  widthMm: number
  /** Duct runs the section lies on. */
  runIds: string[]
}

/** Result shown beside a diffuser: Ps and whether it is in band. */
export interface DiffuserInfo {
  ps: number
  ok: boolean
}

export interface OverlayState {
  view: View
  /** World mm subtracted to get plan-relative coordinates. */
  origin: Pt
  drawing: Drawing
  selection: Selection
  /** Points of the duct being drawn (world mm). */
  draft: Pt[]
  /** Measure tool: first point (world mm). */
  measureFrom: Pt | null
  /** Where the next click lands, if the cursor is over the canvas. */
  cursor: Snap | null
  palette: Palette
  /** Sections built from the drawing (only when linked). */
  sections: SectionMark[]
  diffuserInfo: Map<string, DiffuserInfo>
}

/** Smallest size (px) a to-scale symbol is drawn at, so it stays visible zoomed out. */
const MIN_PX = 8

export function paintOverlay(ctx: CanvasRenderingContext2D, w: number, h: number, dpr: number, s: OverlayState) {
  const { view, origin, palette: c } = s
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, w, h)
  const sx = (p: Pt) => (p.x - origin.x - view.cx) * view.scale + w / 2
  const sy = (p: Pt) => h / 2 - (p.y - origin.y - view.cy) * view.scale
  const isSel = (kind: string, id: string) => s.selection?.kind === kind && s.selection.id === id

  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'

  // Ducts to scale: a band as wide as the duct (W in plan), drawn as two edge lines
  // over a fill, like a CAD duct layout. Thin when zoomed far out.
  // Linked: each section at its own Sheet width; runs no section covers at the run's size.
  const covered = new Set(s.sections.flatMap((m) => m.runIds))
  const bands: { pts: Pt[]; widthMm: number; edge: string }[] = [
    ...s.drawing.ducts
      .filter((r) => !covered.has(r.id))
      .map((r) => ({ pts: r.points, widthMm: runSize(r).widthMm, edge: isSel('duct', r.id) ? c.accent : c.ink })),
    ...s.sections.map((m) => ({ pts: m.points, widthMm: m.widthMm, edge: isSel('section', m.id) ? c.accent : c.ink })),
  ]
  // Joints. End-to-end (an L or a size change): both ends extend by half the other band's
  // width, so the outer corner is filled; the fill stops 1.25 px short so the outer wall
  // lines stay. Tee (an end on the side of another band): no extension; the main's fill
  // covers the branch's lines inside it and the branch's fill opens the main's near wall.
  const edgeMm = 1.25 / view.scale
  const extended = (margin: number) =>
    bands.map((bd, i) => {
      const pts = bd.pts.slice()
      const extend = (end: 0 | 1) => {
        const k = end ? pts.length - 1 : 0
        const p = pts[k], q = pts[end ? k - 1 : 1]
        let reach = 0
        bands.forEach((other, j) => {
          if (j !== i && touches(p, other.pts) === 'end') reach = Math.max(reach, other.widthMm / 2 - margin)
        })
        if (reach <= 0) return
        const len = Math.hypot(p.x - q.x, p.y - q.y) || 1
        pts[k] = { x: p.x + ((p.x - q.x) / len) * reach, y: p.y + ((p.y - q.y) / len) * reach }
      }
      extend(0)
      extend(1)
      return pts
    })
  // Recomputed only when the drawing, sections or zoom change, not on every mouse move.
  const fresh = !(
    jointCache &&
    jointCache.drawing === s.drawing &&
    jointCache.sections === s.sections &&
    jointCache.selection === s.selection &&
    jointCache.scale === view.scale
  )
  if (fresh) jointCache = { drawing: s.drawing, sections: s.sections, selection: s.selection, scale: view.scale, outline: extended(0), fill: extended(edgeMm) }
  const { outline, fill } = jointCache!
  const trace = (pts: Pt[]) => {
    ctx.beginPath()
    pts.forEach((p, i) => (i ? ctx.lineTo(sx(p), sy(p)) : ctx.moveTo(sx(p), sy(p))))
  }
  ctx.lineJoin = 'miter'
  ctx.lineCap = 'butt'
  // Pass 1: every outline; pass 2: every fill. Overlaps merge into one clean shape.
  bands.forEach((bd, i) => {
    trace(outline[i])
    ctx.strokeStyle = bd.edge
    ctx.lineWidth = Math.max(2, bd.widthMm * view.scale)
    ctx.stroke()
  })
  ctx.strokeStyle = c.surface
  bands.forEach((bd, i) => {
    const w = bd.widthMm * view.scale
    if (w <= 5) return
    trace(fill[i])
    ctx.lineWidth = w - 2.5
    ctx.stroke()
  })
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'

  // Section ids at the middle of each section's path, when there is room.
  ctx.font = `11px ${c.mono}`
  ctx.textBaseline = 'middle'
  for (const sec of s.sections) {
    const mid = midpoint(sec.points)
    if (!mid || mid.len * view.scale < 60) continue
    const sel = s.selection?.kind === 'section' && s.selection.id === sec.id
    label(ctx, sec.id, sx(mid.p) + 6, sy(mid.p) - 9, sel ? c.accent : c.inkMuted, c.paper)
  }

  // Diffusers to scale: the face (square, with the supply cross), airflow and Ps beside it.
  for (const d of s.drawing.diffusers) {
    const x = sx(d.at), y = sy(d.at)
    const h = Math.max(MIN_PX, (d.sizeMm ?? DEFAULT_DIFFUSER_MM) * view.scale) / 2
    const col = isSel('diffuser', d.id) ? c.accent : c.ink
    ctx.fillStyle = c.surface
    ctx.fillRect(x - h, y - h, h * 2, h * 2)
    ctx.strokeStyle = col
    ctx.lineWidth = 1.5
    ctx.strokeRect(x - h, y - h, h * 2, h * 2)
    ctx.beginPath()
    ctx.moveTo(x - h, y - h)
    ctx.lineTo(x + h, y + h)
    ctx.moveTo(x + h, y - h)
    ctx.lineTo(x - h, y + h)
    ctx.stroke()
    label(ctx, `${d.qLps}`, x + h + 4, y, col, c.paper)
    const info = s.diffuserInfo.get(d.id)
    if (info) label(ctx, `${info.ps.toFixed(1)} Pa`, x + h + 4, y + 13, info.ok ? c.good : c.bad, c.paper)
  }

  // AHU to scale: its footprint behind the duct it feeds, labelled.
  const corners = ahuCorners(s.drawing)
  if (corners) {
    const col = s.selection?.kind === 'ahu' ? c.accent : c.ink
    const pts = corners.map((p) => ({ x: sx(p), y: sy(p) }))
    const span = Math.hypot(pts[0].x - pts[2].x, pts[0].y - pts[2].y)
    ctx.beginPath()
    if (span < MIN_PX) {
      const x = sx(s.drawing.ahu!), y = sy(s.drawing.ahu!)
      ctx.rect(x - MIN_PX / 2, y - MIN_PX / 2, MIN_PX, MIN_PX)
    } else pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)))
    ctx.closePath()
    ctx.globalAlpha = 0.16
    ctx.fillStyle = col
    ctx.fill()
    ctx.globalAlpha = 1
    ctx.strokeStyle = col
    ctx.lineWidth = 1.5
    ctx.stroke()
    const cx = pts.reduce((t, p) => t + p.x, 0) / 4, cy = pts.reduce((t, p) => t + p.y, 0) / 4
    ctx.textAlign = 'center'
    label(ctx, 'AHU', cx, span > 40 ? cy : cy - span / 2 - 9, col, c.paper)
    ctx.textAlign = 'start'
  }

  // Duct being drawn: placed segments solid, rubber band to the cursor dashed.
  if (s.draft.length) {
    ctx.beginPath()
    s.draft.forEach((p, i) => (i ? ctx.lineTo(sx(p), sy(p)) : ctx.moveTo(sx(p), sy(p))))
    ctx.strokeStyle = c.accent
    ctx.lineWidth = 3
    ctx.stroke()
    if (s.cursor) rubberBand(ctx, sx(s.draft[s.draft.length - 1]), sy(s.draft[s.draft.length - 1]), s.cursor, view, w, h, c.accent)
  }
  if (s.measureFrom && s.cursor) rubberBand(ctx, sx(s.measureFrom), sy(s.measureFrom), s.cursor, view, w, h, c.accent)

  // Snap marker (AutoCAD shapes: square = endpoint, triangle = midpoint, hourglass = on line).
  if (s.cursor && s.cursor.kind !== 'free' && s.cursor.kind !== 'ortho') {
    const x = (s.cursor.x - view.cx) * view.scale + w / 2
    const y = h / 2 - (s.cursor.y - view.cy) * view.scale
    ctx.strokeStyle = c.accent
    ctx.lineWidth = 1.5
    ctx.beginPath()
    if (s.cursor.kind === 'end') ctx.rect(x - 5, y - 5, 10, 10)
    else if (s.cursor.kind === 'mid') {
      ctx.moveTo(x, y - 6)
      ctx.lineTo(x + 6, y + 5)
      ctx.lineTo(x - 6, y + 5)
      ctx.closePath()
    } else {
      ctx.moveTo(x - 5, y - 5)
      ctx.lineTo(x + 5, y - 5)
      ctx.lineTo(x - 5, y + 5)
      ctx.lineTo(x + 5, y + 5)
      ctx.closePath()
    }
    ctx.stroke()
  }
}

/** Cursor snap is plan-relative; the rubber band starts at a screen point. */
function rubberBand(ctx: CanvasRenderingContext2D, x0: number, y0: number, to: Snap, view: View, w: number, h: number, color: string) {
  ctx.beginPath()
  ctx.moveTo(x0, y0)
  ctx.lineTo((to.x - view.cx) * view.scale + w / 2, h / 2 - (to.y - view.cy) * view.scale)
  ctx.setLineDash([6, 4])
  ctx.strokeStyle = color
  ctx.lineWidth = 1.5
  ctx.stroke()
  ctx.setLineDash([])
}

/** Point halfway along a polyline, and the polyline's length (world mm). */
function midpoint(pts: Pt[]): { p: Pt; len: number } | null {
  let len = 0
  for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y)
  if (!len) return null
  let half = len / 2
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i]
    const l = Math.hypot(b.x - a.x, b.y - a.y)
    if (half <= l) return { p: { x: a.x + ((b.x - a.x) * half) / l, y: a.y + ((b.y - a.y) * half) / l }, len }
    half -= l
  }
  return { p: pts[pts.length - 1], len }
}

/** Band outlines with joints extended, for the last drawing painted. */
let jointCache: { drawing: Drawing; sections: SectionMark[]; selection: Selection; scale: number; outline: Pt[][]; fill: Pt[][] } | null = null

/** How p meets a polyline (within 5 mm): at one of its ends, along its side, or not. */
function touches(p: Pt, pts: Pt[]): 'end' | 'side' | null {
  const near = (q: Pt) => Math.hypot(q.x - p.x, q.y - p.y) <= 5
  if (near(pts[0]) || near(pts[pts.length - 1])) return 'end'
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], b = pts[i + 1]
    const dx = b.x - a.x, dy = b.y - a.y
    const l2 = dx * dx + dy * dy
    const t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0
    if (Math.hypot(a.x + t * dx - p.x, a.y + t * dy - p.y) <= 5) return 'side'
  }
  return null
}

/** Text with a paper-coloured halo so it reads over plan linework. */
function label(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color: string, halo: string) {
  ctx.lineWidth = 3
  ctx.strokeStyle = halo
  ctx.strokeText(text, x, y)
  ctx.fillStyle = color
  ctx.fillText(text, x, y)
}
