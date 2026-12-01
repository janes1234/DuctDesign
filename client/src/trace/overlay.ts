// Paints the user's drawing over the plan on a 2D canvas: ducts in ink (3px),
// diffusers and the AHU as symbols, and everything being acted on in the accent.
import { DEFAULT_DIFFUSER_MM, FLEX_DIA_MM, ahuCorners, flexTap, runSize, type Drawing, type Pt } from './drawing'
import type { View } from './PlanRenderer'
import { bandShapes, walls, type BandShape } from './ductShape'
import { closestOnSegment, type Snap } from './snap'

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
export type Selection = { kind: 'duct' | 'diffuser' | 'damper' | 'ahu'; id: string } | { kind: 'section'; id: string; runId: string } | null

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

/** What the active tool would place at the cursor, drawn faint before the click. */
export type Ghost = { kind: 'diffuser'; at: Pt; sizeMm: number; q: number } | { kind: 'ahu'; at: Pt } | { kind: 'damper'; at: Pt; onDuct: boolean } | null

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
  /** Placement preview following the cursor. */
  ghost: Ghost
  /** The next segment of the duct being drawn would run over a duct. */
  draftBlocked?: boolean
  /** Every picked item (box, Ctrl+click), as `kind:id` keys. */
  picked?: Set<string>
  /** Selection box being dragged (screen px): right to left is a crossing box. */
  box?: { x0: number; y0: number; x1: number; y1: number } | null
}

/** Smallest size (px) a to-scale symbol is drawn at, so it stays visible zoomed out. */
const MIN_PX = 8

export function paintOverlay(ctx: CanvasRenderingContext2D, w: number, h: number, dpr: number, s: OverlayState) {
  const { view, origin, palette: c } = s
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, w, h)
  const sx = (p: Pt) => (p.x - origin.x - view.cx) * view.scale + w / 2
  const sy = (p: Pt) => h / 2 - (p.y - origin.y - view.cy) * view.scale
  const isSel = (kind: string, id: string) => (s.selection?.kind === kind && s.selection.id === id) || !!s.picked?.has(`${kind}:${id}`)

  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'

  // Ducts to scale: a band as wide as the duct (W in plan), drawn as two edge lines
  // over a fill, like a CAD duct layout. Thin when zoomed far out.
  // Linked: each section at its own Sheet width; runs no section covers at the run's size.
  const covered = new Set(s.sections.flatMap((m) => m.runIds))
  const bands = splitAtJoints([
    ...s.drawing.ducts
      .filter((r) => !covered.has(r.id))
      .map((r) => ({ pts: r.points, widthMm: runSize(r).widthMm, edge: isSel('duct', r.id) ? c.accent : c.ink })),
    // A section shows picked when it is, or when a run under it is (box or Ctrl+click picks runs).
    ...s.sections.map((m) => ({ pts: m.points, widthMm: m.widthMm, edge: isSel('section', m.id) || (s.picked?.size ? m.runIds.some((r) => s.picked!.has(`duct:${r}`)) : false) ? c.accent : c.ink })),
  ])
  // Fittings (elbows, transitions, Ys) are worked out in world mm, once per drawing, not on every mouse move.
  if (!(shapeCache && shapeCache.drawing === s.drawing && shapeCache.sections === s.sections))
    shapeCache = { drawing: s.drawing, sections: s.sections, shapes: bandShapes(bands, s.drawing.ahu) }
  // Flexible duct from each diffuser to its tap on the nearest duct. Drawn under
  // the duct bands and diffuser faces, so only the visible run between them shows.
  const taps = new Map(s.drawing.diffusers.map((d) => [d.id, flexTap(s.drawing, d.at)]))
  for (const d of s.drawing.diffusers) {
    const f = taps.get(d.id)
    if (f?.connected && f.lengthMm > 1) flex(ctx, sx(f.tap), sy(f.tap), sx(d.at), sy(d.at), FLEX_DIA_MM * view.scale, c.inkMuted, c.surface)
  }
  // The preview diffuser's flex, here too so the duct band covers its start.
  const g = s.ghost
  const gTap = g?.kind === 'diffuser' ? flexTap(s.drawing, g.at) : null
  if (g?.kind === 'diffuser' && gTap?.connected && gTap.lengthMm > 1) {
    ctx.globalAlpha = 0.6
    flex(ctx, sx(gTap.tap), sy(gTap.tap), sx(g.at), sy(g.at), FLEX_DIA_MM * view.scale, c.accent, c.surface)
    ctx.globalAlpha = 1
  }

  const { shapes } = shapeCache!
  const scr = (p: Pt): Pt => ({ x: sx(p), y: sy(p) })
  ctx.lineJoin = 'round'
  ctx.lineCap = 'butt'
  // Each band's walls in screen space; the fill closes over the inner half of the wall
  // strokes, so where bands meet their fills merge into one shape with no seam.
  const outlines = shapes.map((sh) => {
    const L = sh.stations.map((st) => scr(walls(st)[0]))
    const R = sh.stations.map((st) => scr(walls(st)[1]))
    return { L, R }
  })
  const line = (pts: Pt[]) => pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)))
  // Pass 1: walls, and a line across each free end.
  bands.forEach((bd, i) => {
    const sh = shapes[i], { L, R } = outlines[i]
    const w = bd.widthMm * view.scale
    ctx.strokeStyle = bd.edge
    ctx.beginPath()
    if (w <= 5) {
      // Zoomed far out: just the centreline.
      line(sh.stations.map((st) => scr(st.p)))
      ctx.lineWidth = Math.max(2, w)
      ctx.stroke()
      return
    }
    line(L)
    line(R)
    if (sh.capStart) line([L[0], R[0]])
    if (sh.capEnd) line([L[L.length - 1], R[R.length - 1]])
    ctx.lineWidth = 2.5
    ctx.stroke()
  })
  // Pass 2: fills, each pushed 1 px into the band it meets so the joint leaves no hairline.
  ctx.fillStyle = c.surface
  bands.forEach((bd, i) => {
    if (bd.widthMm * view.scale <= 5) return
    const sh = shapes[i], { L, R } = outlines[i]
    const st = sh.stations
    const nudge = (k: number, sign: number, pts: Pt[]) => {
      const d = st[k].d
      return pts.map((p) => ({ x: p.x + d.x * sign, y: p.y - d.y * sign }))
    }
    const l = L.slice(), r = R.slice()
    if (!sh.capStart) [l[0], r[0]] = nudge(0, -1, [l[0], r[0]])
    if (!sh.capEnd) [l[l.length - 1], r[r.length - 1]] = nudge(st.length - 1, 1, [l[l.length - 1], r[r.length - 1]])
    ctx.beginPath()
    line(l)
    r.reverse().forEach((p) => ctx.lineTo(p.x, p.y))
    ctx.closePath()
    ctx.fill()
  })
  // Pass 3: flange lines across the duct at the ends of each elbow and transition.
  ctx.lineWidth = 1
  bands.forEach((bd, i) => {
    if (bd.widthMm * view.scale <= 12) return
    const { L, R } = outlines[i]
    ctx.strokeStyle = bd.edge
    ctx.beginPath()
    for (const k of shapes[i].flanges) line([L[k], R[k]])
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
  // Too far for flex: a dashed line to the nearest duct with the distance, in the warning colour.
  for (const d of s.drawing.diffusers) {
    const f = taps.get(d.id)
    if (!f || f.connected) continue
    tooFar(ctx, sx(f.tap), sy(f.tap), sx(d.at), sy(d.at), f.lengthMm, c)
  }
  for (const d of s.drawing.diffusers) {
    const x = sx(d.at), y = sy(d.at)
    const h = Math.max(MIN_PX, (d.sizeMm ?? DEFAULT_DIFFUSER_MM) * view.scale) / 2
    const f = taps.get(d.id)
    const col = isSel('diffuser', d.id) ? c.accent : f && !f.connected ? c.bad : c.ink
    diffuserSymbol(ctx, x, y, h, col, c.surface)
    label(ctx, `${d.qLps}`, x + h + 4, y, col, c.paper)
    const info = s.diffuserInfo.get(d.id)
    if (info) label(ctx, `${info.ps.toFixed(1)} Pa`, x + h + 4, y + 13, info.ok ? c.good : c.bad, c.paper)
  }

  // Dampers (PCD): a blade across the duct band with its pivot, labelled.
  const bandAt = (p: Pt) => {
    let best: { d2: number; w: number; ux: number; uy: number } | null = null
    for (const bd of bands) {
      for (let i = 0; i + 1 < bd.pts.length; i++) {
        const a = bd.pts[i], b = bd.pts[i + 1]
        const cl = closestOnSegment(p.x, p.y, a.x, a.y, b.x, b.y)
        if (best && cl.d2 >= best.d2) continue
        const l = Math.hypot(b.x - a.x, b.y - a.y) || 1
        best = { d2: cl.d2, w: bd.widthMm, ux: (b.x - a.x) / l, uy: (b.y - a.y) / l }
      }
    }
    return best ?? { d2: 0, w: 400, ux: 1, uy: 0 }
  }
  const damperSymbol = (p: Pt, col: string) => {
    const b = bandAt(p)
    const half = Math.max(7, (b.w * view.scale) / 2)
    const x = sx(p), y = sy(p)
    // Screen direction of the duct (y flips) and its normal.
    const ux = b.ux, uy = -b.uy
    const nx = -uy, ny = ux
    ctx.strokeStyle = col
    ctx.lineWidth = 2
    ctx.beginPath()
    // Blade: across the duct, tilted 30° off square.
    const t = Math.tan(Math.PI / 6)
    ctx.moveTo(x + (nx + ux * t) * half, y + (ny + uy * t) * half)
    ctx.lineTo(x - (nx + ux * t) * half, y - (ny + uy * t) * half)
    ctx.stroke()
    ctx.beginPath()
    ctx.arc(x, y, 3, 0, Math.PI * 2)
    ctx.fillStyle = col
    ctx.fill()
    label(ctx, 'PCD', x + nx * (half + 12) - 10, y + ny * (half + 12), col, c.paper)
  }
  for (const dm of s.drawing.dampers) damperSymbol(dm.at, isSel('damper', dm.id) ? c.accent : c.ink)

  // AHU to scale: its footprint behind the duct it feeds, labelled.
  const ahuSymbol = (corners: Pt[], at: Pt, col: string) => {
    const pts = corners.map((p) => ({ x: sx(p), y: sy(p) }))
    const span = Math.hypot(pts[0].x - pts[2].x, pts[0].y - pts[2].y)
    ctx.beginPath()
    if (span < MIN_PX) {
      const x = sx(at), y = sy(at)
      ctx.rect(x - MIN_PX / 2, y - MIN_PX / 2, MIN_PX, MIN_PX)
    } else pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)))
    ctx.closePath()
    const a = ctx.globalAlpha
    ctx.globalAlpha = a * 0.16
    ctx.fillStyle = col
    ctx.fill()
    ctx.globalAlpha = a
    ctx.strokeStyle = col
    ctx.lineWidth = 1.5
    ctx.stroke()
    const cx = pts.reduce((t, p) => t + p.x, 0) / 4, cy = pts.reduce((t, p) => t + p.y, 0) / 4
    ctx.textAlign = 'center'
    label(ctx, 'AHU', cx, span > 40 ? cy : cy - span / 2 - 9, col, c.paper)
    ctx.textAlign = 'start'
  }
  const corners = ahuCorners(s.drawing)
  if (corners) ahuSymbol(corners, s.drawing.ahu!, isSel('ahu', 'ahu') ? c.accent : c.ink)

  // Placement preview: what the next click puts down, faint, with its flex to the duct.
  if (g?.kind === 'diffuser') {
    const x = sx(g.at), y = sy(g.at)
    const f = gTap
    if (f && !f.connected) tooFar(ctx, sx(f.tap), sy(f.tap), x, y, f.lengthMm, c)
    const h = Math.max(MIN_PX, g.sizeMm * view.scale) / 2
    ctx.globalAlpha = 0.6
    diffuserSymbol(ctx, x, y, h, f && !f.connected ? c.bad : c.accent, c.surface)
    ctx.globalAlpha = 1
  } else if (g?.kind === 'damper') {
    ctx.globalAlpha = 0.6
    damperSymbol(g.at, g.onDuct ? c.accent : c.bad)
    ctx.globalAlpha = 1
  } else if (g?.kind === 'ahu') {
    const gc = ahuCorners({ ...s.drawing, ahu: g.at })
    ctx.globalAlpha = 0.6
    if (gc) ahuSymbol(gc, g.at, c.accent)
    ctx.globalAlpha = 1
  }

  // Duct being drawn: placed segments solid, rubber band to the cursor dashed.
  if (s.draft.length) {
    ctx.beginPath()
    s.draft.forEach((p, i) => (i ? ctx.lineTo(sx(p), sy(p)) : ctx.moveTo(sx(p), sy(p))))
    ctx.strokeStyle = c.accent
    ctx.lineWidth = 3
    ctx.stroke()
    if (s.cursor) rubberBand(ctx, sx(s.draft[s.draft.length - 1]), sy(s.draft[s.draft.length - 1]), s.cursor, view, w, h, s.draftBlocked ? c.bad : c.accent)
  }
  if (s.measureFrom && s.cursor) rubberBand(ctx, sx(s.measureFrom), sy(s.measureFrom), s.cursor, view, w, h, c.accent)

  // Selection box: left to right a window (solid, picks what is wholly inside),
  // right to left a crossing (dashed, picks anything it touches), as in AutoCAD.
  if (s.box) {
    const b = s.box
    const crossing = b.x1 < b.x0
    ctx.save()
    ctx.globalAlpha = 0.08
    ctx.fillStyle = c.accent
    ctx.fillRect(Math.min(b.x0, b.x1), Math.min(b.y0, b.y1), Math.abs(b.x1 - b.x0), Math.abs(b.y1 - b.y0))
    ctx.globalAlpha = 1
    ctx.setLineDash(crossing ? [6, 4] : [])
    ctx.strokeStyle = c.accent
    ctx.lineWidth = 1
    ctx.strokeRect(Math.min(b.x0, b.x1) + 0.5, Math.min(b.y0, b.y1) + 0.5, Math.abs(b.x1 - b.x0), Math.abs(b.y1 - b.y0))
    ctx.restore()
  }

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

/** Diffuser face: a square with the supply cross. Screen px, half-size h. */
function diffuserSymbol(ctx: CanvasRenderingContext2D, x: number, y: number, h: number, col: string, surface: string) {
  ctx.fillStyle = surface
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
}

/**
 * Flexible duct between two screen points, `dia` px across: a band with wavy
 * (corrugated) edges and ribs across it, so it reads apart from rigid duct.
 * Too small to show as a band: a single wavy line.
 */
function flex(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number, dia: number, col: string, surface: string) {
  const len = Math.hypot(x1 - x0, y1 - y0)
  if (len < 1) return
  const ux = (x1 - x0) / len, uy = (y1 - y0) / len
  const nx = -uy, ny = ux
  const at = (t: number, off: number) => [x0 + ux * t + nx * off, y0 + uy * t + ny * off] as const
  ctx.save()
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.strokeStyle = col
  if (dia < 6) {
    // Zoomed out: one wavy line, wave fixed in px so it stays readable.
    const step = 1.5, wl = 6, amp = 1.6
    ctx.beginPath()
    for (let t = 0; t <= len; t += step) {
      const [x, y] = at(t, amp * Math.sin((t / wl) * Math.PI * 2))
      if (t) ctx.lineTo(x, y)
      else ctx.moveTo(x, y)
    }
    ctx.lineTo(x1, y1)
    ctx.lineWidth = 1.25
    ctx.stroke()
    ctx.restore()
    return
  }
  const r = dia / 2
  // Fill
  ctx.beginPath()
  ctx.moveTo(x0, y0)
  ctx.lineTo(x1, y1)
  ctx.strokeStyle = surface
  ctx.lineWidth = dia
  ctx.lineCap = 'butt'
  ctx.stroke()
  ctx.strokeStyle = col
  ctx.lineCap = 'round'
  // Corrugations: one rib per pitch, edges bulge between ribs.
  const pitch = Math.max(4, Math.min(dia * 0.4, 14))
  const amp = Math.min(r * 0.18, 2.5)
  ctx.lineWidth = 1.1
  for (const side of [1, -1]) {
    ctx.beginPath()
    for (let t = 0; t <= len; t += 1.5) {
      const bulge = amp * Math.abs(Math.sin((t / pitch) * Math.PI))
      const [x, y] = at(t, side * (r - amp + bulge))
      if (t) ctx.lineTo(x, y)
      else ctx.moveTo(x, y)
    }
    ctx.stroke()
  }
  ctx.beginPath()
  for (let t = pitch; t < len; t += pitch) {
    const [ax, ay] = at(t, r - amp)
    const [bx, by] = at(t, -(r - amp))
    ctx.moveTo(ax, ay)
    ctx.lineTo(bx, by)
  }
  ctx.globalAlpha *= 0.55
  ctx.lineWidth = 0.8
  ctx.stroke()
  ctx.restore()
}

/** A diffuser past the flex limit: dashed line to the nearest duct, labelled with the distance. */
function tooFar(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number, mm: number, c: Palette) {
  ctx.beginPath()
  ctx.moveTo(x0, y0)
  ctx.lineTo(x1, y1)
  ctx.setLineDash([5, 4])
  ctx.strokeStyle = c.bad
  ctx.lineWidth = 1.25
  ctx.stroke()
  ctx.setLineDash([])
  ctx.textAlign = 'center'
  label(ctx, `${(mm / 1000).toFixed(2)} m`, (x0 + x1) / 2, (y0 + y1) / 2, c.bad, c.paper)
  ctx.textAlign = 'start'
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

/**
 * Splits a band at a corner where another band starts or ends, so the corner is a joint:
 * a duct started from the corner of an L makes a Y there, not a tee into the L.
 */
function splitAtJoints<B extends { pts: Pt[] }>(bands: B[]): B[] {
  const ends = bands.flatMap((b, i) => [{ i, p: b.pts[0] }, { i, p: b.pts[b.pts.length - 1] }])
  return bands.flatMap((b, i) => {
    const cut = b.pts.map((q, k) => k > 0 && k < b.pts.length - 1 && ends.some((e) => e.i !== i && Math.hypot(e.p.x - q.x, e.p.y - q.y) <= 5))
    if (!cut.some(Boolean)) return [b]
    const out: B[] = []
    let from = 0
    cut.forEach((c, k) => {
      if (!c) return
      out.push({ ...b, pts: b.pts.slice(from, k + 1) })
      from = k
    })
    out.push({ ...b, pts: b.pts.slice(from) })
    return out
  })
}

/** Band outlines with their fittings, for the last drawing painted. */
let shapeCache: { drawing: Drawing; sections: SectionMark[]; shapes: BandShape[] } | null = null

/** Text with a paper-coloured halo so it reads over plan linework. */
function label(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color: string, halo: string) {
  ctx.lineWidth = 3
  ctx.strokeStyle = halo
  ctx.strokeText(text, x, y)
  ctx.fillStyle = color
  ctx.fillText(text, x, y)
}
