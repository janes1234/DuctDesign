// Minimal, fast DXF reader for floor plans. It keeps only geometry and layers:
// every curve becomes straight segments, every block reference is expanded,
// and the result is one Float32Array of segments per layer, in millimetres.
//
// Supported: LINE, LWPOLYLINE (with bulges), POLYLINE/VERTEX (2D), ARC, CIRCLE,
// ELLIPSE, SPLINE (control points or fit points), INSERT (nested, mirrored via
// extrusion 0,0,-1, arrays). Skipped: text, dimensions, hatches, images,
// paper-space entities. Pure functions, no DOM: runs in a worker or in Node.

export interface PlanLayer {
  name: string
  /** AutoCAD colour index from the layer table (unused by the renderer, kept for the layer list). */
  color: number
  /** Off or frozen in the drawing. */
  hiddenInFile: boolean
  /** Segments as x1,y1,x2,y2,... relative to Plan.origin, in mm. */
  segments: Float32Array
}

export interface Plan {
  /** World mm subtracted from every coordinate so float32 keeps sub-mm precision. */
  origin: { x: number; y: number }
  /** Bounds of all segments, relative to origin, in mm. */
  bounds: { minX: number; minY: number; maxX: number; maxY: number }
  layers: PlanLayer[]
  stats: { entities: number; segments: number; skipped: Record<string, number>; ms: number }
}

/** All group codes and values of the file, in order. Entities point into these by index. */
interface Tokens {
  codes: Int32Array
  vals: string[]
}
/** 2D affine transform: x' = a x + c y + e, y' = b x + d y + f */
type M = [number, number, number, number, number, number]

const mul = (p: M, q: M): M => [
  p[0] * q[0] + p[2] * q[1],
  p[1] * q[0] + p[3] * q[1],
  p[0] * q[2] + p[2] * q[3],
  p[1] * q[2] + p[3] * q[3],
  p[0] * q[4] + p[2] * q[5] + p[4],
  p[1] * q[4] + p[3] * q[5] + p[5],
]
/** Object coordinate system with extrusion (0,0,-1) is world mirrored in X. */
const MIRROR_X: M = [-1, 0, 0, 1, 0, 0]

/** $INSUNITS → mm. 0 (unitless) is taken as mm. */
const UNIT_MM: Record<number, number> = { 0: 1, 1: 25.4, 2: 304.8, 4: 1, 5: 10, 6: 1000 }

/** An entity's group codes are tokens [start, end). */
interface Entity {
  type: string
  layer: string
  start: number
  end: number
  /** POLYLINE only: its VERTEX entities. */
  vertices?: Entity[]
}

interface Block {
  baseX: number
  baseY: number
  entities: Entity[]
}

/**
 * Splits the text into group codes and values in one pass, without building a
 * line array or per-pair objects (the garbage collector was a third of parse time).
 */
function tokenize(text: string): Tokens {
  const len = text.length
  let cap = 1 << 16
  let codes = new Int32Array(cap)
  const vals: string[] = []
  let n = 0
  let i = 0
  while (i < len) {
    // Code line: an integer, possibly padded with spaces.
    let code = 0
    let neg = false
    while (i < len && text.charCodeAt(i) === 32) i++
    if (text.charCodeAt(i) === 45) {
      neg = true
      i++
    }
    let digits = 0
    for (let ch = text.charCodeAt(i); ch >= 48 && ch <= 57; ch = text.charCodeAt(++i)) {
      code = code * 10 + (ch - 48)
      digits++
    }
    while (i < len && text.charCodeAt(i) !== 10) i++
    i++
    if (!digits) break
    // Value line, trimmed.
    let a = i
    while (i < len && text.charCodeAt(i) !== 10) i++
    let b = i
    i++
    while (a < b && text.charCodeAt(a) <= 32) a++
    while (b > a && text.charCodeAt(b - 1) <= 32) b--
    if (n === cap) {
      cap *= 2
      const next = new Int32Array(cap)
      next.set(codes)
      codes = next
    }
    codes[n++] = neg ? -code : code
    vals.push(text.slice(a, b))
  }
  return { codes: codes.subarray(0, n), vals }
}

/** Groups pairs that follow a code-0 marker into entities, until `stop` is met. */
function readEntities(tk: Tokens, start: number, stop: (type: string) => boolean): [Entity[], number] {
  const { codes, vals } = tk
  const ents: Entity[] = []
  let i = start
  let poly: Entity | null = null
  while (i < codes.length) {
    const type = vals[i]
    if (stop(type)) break
    let layer = '0'
    i++
    const s = i
    while (i < codes.length && codes[i] !== 0) {
      if (codes[i] === 8) layer = vals[i]
      i++
    }
    const e: Entity = { type, layer, start: s, end: i }
    if (type === 'POLYLINE') {
      poly = e
      e.vertices = []
      ents.push(e)
    } else if (type === 'VERTEX' && poly) poly.vertices!.push(e)
    else if (type === 'SEQEND') poly = null
    else ents.push(e)
  }
  return [ents, i]
}

// Field readers. Set once per parse; parseDxf isn't re-entrant across awaits (it has none).
let TK: Tokens = { codes: new Int32Array(0), vals: [] }
type Span = { start: number; end: number }
const num = (e: Span, code: number, dflt = 0) => {
  for (let k = e.start; k < e.end; k++) if (TK.codes[k] === code) return parseFloat(TK.vals[k])
  return dflt
}
const nums = (e: Span, code: number) => {
  const r: number[] = []
  for (let k = e.start; k < e.end; k++) if (TK.codes[k] === code) r.push(parseFloat(TK.vals[k]))
  return r
}
const str = (e: Span, code: number) => {
  for (let k = e.start; k < e.end; k++) if (TK.codes[k] === code) return TK.vals[k]
  return ''
}
const mirrored = (e: Span) => num(e, 230, 1) < 0

/** Segments per arc: about one per 7.5°, at least 2, at most 64. */
const arcSteps = (sweep: number) => Math.min(64, Math.max(2, Math.ceil(Math.abs(sweep) / (Math.PI / 24))))

export function parseDxf(text: string): Plan {
  const t0 = performance.now()
  const tk = tokenize(text)
  TK = tk
  const { codes, vals } = tk
  const N = codes.length
  const isZero = (i: number, v: string) => codes[i] === 0 && vals[i] === v
  let insUnits = 0
  const layerInfo = new Map<string, { color: number; hidden: boolean }>()
  const blocks = new Map<string, Block>()
  let entities: Entity[] = []

  for (let i = 0; i < N; i++) {
    if (!isZero(i, 'SECTION')) continue
    const name = vals[i + 1]
    i += 2
    if (name === 'HEADER') {
      for (; i < N && !isZero(i, 'ENDSEC'); i++) {
        if (codes[i] === 9 && vals[i] === '$INSUNITS') insUnits = parseInt(vals[i + 1], 10)
      }
    } else if (name === 'TABLES') {
      for (; i < N && !isZero(i, 'ENDSEC'); i++) {
        if (isZero(i, 'LAYER')) {
          let lname = ''
          let color = 7
          let flags = 0
          for (i++; i < N && codes[i] !== 0; i++) {
            if (codes[i] === 2) lname = vals[i]
            else if (codes[i] === 62) color = parseInt(vals[i], 10)
            else if (codes[i] === 70) flags = parseInt(vals[i], 10)
          }
          i--
          // Negative colour = layer off; flag bit 1 = frozen.
          if (lname) layerInfo.set(lname, { color: Math.abs(color), hidden: color < 0 || (flags & 1) === 1 })
        }
      }
    } else if (name === 'BLOCKS') {
      while (i < N && !isZero(i, 'ENDSEC')) {
        if (isZero(i, 'BLOCK')) {
          const head: Span = { start: i + 1, end: i + 1 }
          for (i++; i < N && codes[i] !== 0; i++);
          head.end = i
          const [ents, next] = readEntities(tk, i, (t) => t === 'ENDBLK')
          blocks.set(str(head, 2), { baseX: num(head, 10), baseY: num(head, 20), entities: ents })
          i = next
          for (i++; i < N && codes[i] !== 0; i++);
        } else i++
      }
    } else if (name === 'ENTITIES') {
      const [ents, next] = readEntities(tk, i, (t) => t === 'ENDSEC')
      entities = ents
      i = next
    }
  }

  const unit = UNIT_MM[insUnits] ?? 1
  const base: M = [unit, 0, 0, unit, 0, 0]
  const out = new Map<string, number[]>()
  const skipped: Record<string, number> = {}
  let count = 0

  const seg = (layer: string, m: M, x1: number, y1: number, x2: number, y2: number) => {
    let arr = out.get(layer)
    if (!arr) out.set(layer, (arr = []))
    arr.push(m[0] * x1 + m[2] * y1 + m[4], m[1] * x1 + m[3] * y1 + m[5], m[0] * x2 + m[2] * y2 + m[4], m[1] * x2 + m[3] * y2 + m[5])
  }
  const polyline = (layer: string, m: M, xs: number[], ys: number[], closed: boolean) => {
    for (let k = 0; k + 1 < xs.length; k++) seg(layer, m, xs[k], ys[k], xs[k + 1], ys[k + 1])
    if (closed && xs.length > 2) seg(layer, m, xs[xs.length - 1], ys[ys.length - 1], xs[0], ys[0])
  }
  /** Appends points of an arc from a1 to a2 (radians, counter-clockwise) to xs/ys. */
  const arcPoints = (xs: number[], ys: number[], cx: number, cy: number, r: number, a1: number, a2: number) => {
    const n = arcSteps(a2 - a1)
    for (let k = 0; k <= n; k++) {
      const a = a1 + ((a2 - a1) * k) / n
      xs.push(cx + r * Math.cos(a))
      ys.push(cy + r * Math.sin(a))
    }
  }
  /** Polyline vertices with bulges → points, bulge arcs expanded. */
  const bulgePoints = (vx: number[], vy: number[], bulge: number[], closed: boolean) => {
    const xs: number[] = []
    const ys: number[] = []
    const n = vx.length
    const last = closed ? n : n - 1
    for (let k = 0; k < last; k++) {
      const x1 = vx[k], y1 = vy[k], x2 = vx[(k + 1) % n], y2 = vy[(k + 1) % n]
      const b = bulge[k] ?? 0
      if (Math.abs(b) < 1e-9) {
        if (xs.length === 0) {
          xs.push(x1)
          ys.push(y1)
        }
        xs.push(x2)
        ys.push(y2)
        continue
      }
      // Arc through both points with included angle 4·atan(b), centre on the chord's normal.
      const theta = 4 * Math.atan(b)
      const dx = x2 - x1, dy = y2 - y1
      const chord = Math.hypot(dx, dy)
      const r = chord / (2 * Math.sin(theta / 2))
      const h = r * Math.cos(theta / 2)
      const cx = (x1 + x2) / 2 - (h * dy) / chord
      const cy = (y1 + y2) / 2 + (h * dx) / chord
      const a1 = Math.atan2(y1 - cy, x1 - cx)
      arcPoints(xs, ys, cx, cy, Math.abs(r), a1, a1 + theta)
    }
    return [xs, ys] as const
  }

  const draw = (e: Entity, parent: M, insertLayer: string | null, depth: number) => {
    const P = e
    if (num(P, 67, 0) === 1) return // paper space
    // Entities on layer 0 inside a block take the layer of the block reference.
    const layer = e.layer === '0' && insertLayer ? insertLayer : e.layer
    const m = mirrored(P) ? mul(parent, MIRROR_X) : parent
    count++
    switch (e.type) {
      case 'LINE':
        seg(layer, parent, num(P, 10), num(P, 20), num(P, 11), num(P, 21))
        return
      case 'LWPOLYLINE': {
        // Bulges (42) belong to the vertex before them, so walk the pairs in order.
        const vx: number[] = [], vy: number[] = [], bulge: number[] = []
        for (let k = P.start; k < P.end; k++) {
          const c = codes[k]
          if (c === 10) {
            vx.push(parseFloat(vals[k]))
            bulge.push(0)
          } else if (c === 20) vy.push(parseFloat(vals[k]))
          else if (c === 42 && bulge.length) bulge[bulge.length - 1] = parseFloat(vals[k])
        }
        const closed = (num(P, 70, 0) & 1) === 1
        const [xs, ys] = bulgePoints(vx, vy, bulge, closed)
        polyline(layer, m, xs, ys, false)
        return
      }
      case 'POLYLINE': {
        const flags = num(P, 70, 0)
        if (flags & (16 | 64)) return // meshes
        const vs = e.vertices ?? []
        const [xs, ys] = bulgePoints(
          vs.map((v) => num(v, 10)),
          vs.map((v) => num(v, 20)),
          vs.map((v) => num(v, 42)),
          (flags & 1) === 1,
        )
        polyline(layer, m, xs, ys, false)
        return
      }
      case 'CIRCLE':
      case 'ARC': {
        const xs: number[] = [], ys: number[] = []
        const a1 = e.type === 'ARC' ? (num(P, 50) * Math.PI) / 180 : 0
        let a2 = e.type === 'ARC' ? (num(P, 51) * Math.PI) / 180 : 2 * Math.PI
        if (a2 <= a1) a2 += 2 * Math.PI
        arcPoints(xs, ys, num(P, 10), num(P, 20), num(P, 40), a1, a2)
        polyline(layer, m, xs, ys, false)
        return
      }
      case 'ELLIPSE': {
        // Centre and major-axis end are world coordinates (no OCS).
        const cx = num(P, 10), cy = num(P, 20), mx = num(P, 11), my = num(P, 21)
        const ratio = num(P, 40, 1)
        let t1 = num(P, 41, 0)
        let t2 = num(P, 42, 2 * Math.PI)
        if (t2 <= t1) t2 += 2 * Math.PI
        const flip = mirrored(P) ? -1 : 1
        const nx = -my * ratio * flip, ny = mx * ratio * flip
        const n = arcSteps(t2 - t1)
        const xs: number[] = [], ys: number[] = []
        for (let k = 0; k <= n; k++) {
          const t = t1 + ((t2 - t1) * k) / n
          xs.push(cx + mx * Math.cos(t) + nx * Math.sin(t))
          ys.push(cy + my * Math.cos(t) + ny * Math.sin(t))
        }
        polyline(layer, parent, xs, ys, false)
        return
      }
      case 'SPLINE': {
        const [xs, ys] = splinePoints(P)
        polyline(layer, parent, xs, ys, (num(P, 70, 0) & 1) === 1)
        return
      }
      case 'INSERT': {
        if (depth > 16) return
        const block = blocks.get(str(P, 2))
        if (!block) return
        const sx = num(P, 41, 1), sy = num(P, 42, 1)
        const rot = (num(P, 50, 0) * Math.PI) / 180
        const cols = Math.max(1, num(P, 70, 1)), rows = Math.max(1, num(P, 71, 1))
        const dc = num(P, 44, 0), dr = num(P, 45, 0)
        const cos = Math.cos(rot), sin = Math.sin(rot)
        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            // Array offsets are along the rotated axes.
            const ox = num(P, 10) + c * dc * cos - r * dr * sin
            const oy = num(P, 20) + c * dc * sin + r * dr * cos
            const local: M = [cos * sx, sin * sx, -sin * sy, cos * sy, ox, oy]
            const toBase: M = [1, 0, 0, 1, -block.baseX, -block.baseY]
            const t = mul(m, mul(local, toBase))
            for (const child of block.entities) draw(child, t, layer, depth + 1)
          }
        }
        count--
        return
      }
      default:
        count--
        skipped[e.type] = (skipped[e.type] ?? 0) + 1
    }
  }

  for (const e of entities) draw(e, base, null, 0)

  // Origin at the lower-left so float32 keeps precision on large site coordinates.
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const arr of out.values()) {
    for (let k = 0; k < arr.length; k += 2) {
      const x = arr[k], y = arr[k + 1]
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
  }
  if (!Number.isFinite(minX)) minX = minY = maxX = maxY = 0
  const layers: PlanLayer[] = []
  let total = 0
  for (const [name, arr] of out) {
    const f = new Float32Array(arr.length)
    for (let k = 0; k < arr.length; k += 2) {
      f[k] = arr[k] - minX
      f[k + 1] = arr[k + 1] - minY
    }
    total += arr.length / 4
    const info = layerInfo.get(name)
    layers.push({ name, color: info?.color ?? 7, hiddenInFile: info?.hidden ?? false, segments: f })
  }
  layers.sort((a, b) => a.name.localeCompare(b.name))

  return {
    origin: { x: minX, y: minY },
    bounds: { minX: 0, minY: 0, maxX: maxX - minX, maxY: maxY - minY },
    layers,
    stats: { entities: count, segments: total, skipped, ms: Math.round(performance.now() - t0) },
  }
}

/** Spline → points: B-spline from control points and knots (de Boor), or fit points as a polyline. */
function splinePoints(P: Span): readonly [number[], number[]] {
  const degree = num(P, 71, 3)
  const knots = nums(P, 40)
  const cx = nums(P, 10), cy = nums(P, 20)
  const weights = nums(P, 41)
  if (cx.length < 2 || knots.length !== cx.length + degree + 1) {
    const fx = nums(P, 11), fy = nums(P, 21)
    return fx.length >= 2 ? [fx, fy] : [cx, cy]
  }
  const w = weights.length === cx.length ? weights : null
  const lo = knots[degree], hi = knots[knots.length - degree - 1]
  const n = Math.min(64, Math.max(8, cx.length * 4))
  const xs: number[] = [], ys: number[] = []
  for (let s = 0; s <= n; s++) {
    const t = lo + ((hi - lo) * s) / n
    // Knot span k with knots[k] <= t < knots[k+1], clamped for t = hi.
    let k = degree
    while (k < knots.length - degree - 2 && t >= knots[k + 1]) k++
    const dx: number[] = [], dy: number[] = [], dw: number[] = []
    for (let j = 0; j <= degree; j++) {
      const i = k - degree + j
      const wi = w ? w[i] : 1
      dx.push(cx[i] * wi)
      dy.push(cy[i] * wi)
      dw.push(wi)
    }
    for (let r = 1; r <= degree; r++) {
      for (let j = degree; j >= r; j--) {
        const i = k - degree + j
        const den = knots[i + degree - r + 1] - knots[i]
        const a = den === 0 ? 0 : (t - knots[i]) / den
        dx[j] = (1 - a) * dx[j - 1] + a * dx[j]
        dy[j] = (1 - a) * dy[j - 1] + a * dy[j]
        dw[j] = (1 - a) * dw[j - 1] + a * dw[j]
      }
    }
    xs.push(dx[degree] / dw[degree])
    ys.push(dy[degree] / dw[degree])
  }
  return [xs, ys]
}
