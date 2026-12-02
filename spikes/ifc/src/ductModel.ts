// Trace drawing → three.js ductwork, built straight from the drawing (no IFC in
// the loop). Corners become parametric bends (r/W from BEND_DEFAULTS); straights
// are trimmed by each bend's tangent length. Tees and dampers are still simple
// boxes; flex is a sagging tube to a diffuser plate.
import * as THREE from 'three'
import { ahuCorners, flexTap, runSize, DEFAULT_DIFFUSER_MM, FLEX_DIA_MM, type Drawing, type Pt } from '../../../client/src/trace/drawing'
import { BEND_DEFAULTS, MM, UP, bendAtCorner, flange, flexGeometry, profileOf, sweep, toThree, type BendDef, type Frame, type Section } from './fittings'

export interface ModelOptions {
  ceilingMm?: number
  clearanceMm?: number
  rOverW?: number
}

export interface ModelStats {
  bends: number
  tees: number
  straights: number
  diffusers: number
  /** Bends whose r/W had to be reduced to fit between neighbours. */
  tightened: number
  triangles: number
  ms: number
}

const SNAP = 5
const mat = (color: string, extra: Partial<THREE.MeshStandardMaterialParameters> = {}) =>
  new THREE.MeshStandardMaterial({ color, metalness: 0.55, roughness: 0.38, side: THREE.DoubleSide, ...extra })

export const MATERIALS = {
  duct: mat('#b9c0c7'),
  fitting: mat('#c9cfd5'),
  flange: mat('#8d959d'),
  flex: mat('#d8d8d2', { metalness: 0.1, roughness: 0.8 }),
  diffuser: mat('#f4f4f2', { metalness: 0.05, roughness: 0.6 }),
  damper: mat('#d97706', { metalness: 0.2 }),
  ahu: mat('#7d8790', { metalness: 0.3 }),
}

export function buildDuctModel(d: Drawing, opts: ModelOptions = {}): { group: THREE.Group; stats: ModelStats } {
  const t0 = performance.now()
  const ceiling = opts.ceilingMm ?? 2700, clear = opts.clearanceMm ?? 100
  const rOverW = opts.rOverW ?? BEND_DEFAULTS.rOverW
  const zOf = (s: Section) => ceiling + clear + (s.heightMm ?? s.widthMm) / 2
  const stats: ModelStats = { bends: 0, tees: 0, straights: 0, diffusers: 0, tightened: 0, triangles: 0, ms: 0 }
  const geo: Record<keyof typeof MATERIALS, THREE.BufferGeometry[]> = { duct: [], fitting: [], flange: [], flex: [], diffuser: [], damper: [], ahu: [] }

  // ── Graph: nodes at run vertices and wherever something joins part-way ───
  interface Node { p: Pt; edges: number[]; damper?: boolean }
  interface Edge { a: number; b: number; s: Section; trimA: number; trimB: number }
  const nodes: Node[] = [], edges: Edge[] = []
  const grid = new Map<string, number[]>()
  const nodeAt = (p: Pt) => {
    const cx = Math.floor(p.x / SNAP), cy = Math.floor(p.y / SNAP)
    for (let gx = cx - 1; gx <= cx + 1; gx++)
      for (let gy = cy - 1; gy <= cy + 1; gy++)
        for (const k of grid.get(`${gx},${gy}`) ?? []) if (Math.abs(nodes[k].p.x - p.x) <= SNAP && Math.abs(nodes[k].p.y - p.y) <= SNAP) return k
    nodes.push({ p: { ...p }, edges: [] })
    const key = `${cx},${cy}`
    grid.set(key, [...(grid.get(key) ?? []), nodes.length - 1])
    return nodes.length - 1
  }
  const splitters: Pt[] = []
  for (const r of d.ducts) splitters.push(r.points[0], r.points[r.points.length - 1])
  for (const dm of d.dampers) splitters.push(dm.at)
  const taps = d.diffusers.map((df) => ({ df, ft: flexTap(d, df.at) })).filter((t) => t.ft?.connected)
  for (const t of taps) splitters.push(t.ft!.tap)

  for (const run of d.ducts) {
    const { widthMm, heightMm } = runSize(run)
    const s: Section = { widthMm, heightMm }
    for (let k = 0; k + 1 < run.points.length; k++) {
      const a = run.points[k], b = run.points[k + 1]
      const L = Math.hypot(b.x - a.x, b.y - a.y)
      if (L < SNAP) continue
      const ux = (b.x - a.x) / L, uy = (b.y - a.y) / L
      const cuts = splitters
        .map((p) => ({ p, t: (p.x - a.x) * ux + (p.y - a.y) * uy, off: Math.abs((p.x - a.x) * uy - (p.y - a.y) * ux) }))
        .filter((c) => c.off <= SNAP && c.t > SNAP && c.t < L - SNAP)
        .sort((x, y) => x.t - y.t)
      const pts = [a, ...cuts.map((c) => ({ x: a.x + ux * c.t, y: a.y + uy * c.t })), b]
      for (let i = 0; i + 1 < pts.length; i++) {
        const na = nodeAt(pts[i]), nb = nodeAt(pts[i + 1])
        if (na === nb) continue
        edges.push({ a: na, b: nb, s, trimA: 0, trimB: 0 })
        nodes[na].edges.push(edges.length - 1)
        nodes[nb].edges.push(edges.length - 1)
      }
    }
  }
  for (const dm of d.dampers) nodes[nodeAt(dm.at)].damper = true

  const P = (n: number, s: Section) => toThree(nodes[n].p.x, nodes[n].p.y, zOf(s))
  const away = (n: number, e: Edge) => {
    const o = e.a === n ? e.b : e.a
    return P(o, e.s).sub(P(n, e.s)).setY(0).normalize()
  }
  const lenOf = (e: Edge) => Math.hypot(nodes[e.a].p.x - nodes[e.b].p.x, nodes[e.a].p.y - nodes[e.b].p.y) * MM
  const setTrim = (n: number, e: Edge, t: number) => (e.a === n ? (e.trimA = t) : (e.trimB = t))

  // ── Nodes: bends (parametric), tees (box), dampers ───────────────────────
  for (let n = 0; n < nodes.length; n++) {
    const node = nodes[n]
    if (node.edges.length === 2) {
      const [e0, e1] = node.edges.map((i) => edges[i])
      const v0 = away(n, e0), v1 = away(n, e1)
      const straight = v0.dot(v1) < -0.999
      if (!straight) {
        const inDir = v0.clone().negate(), outDir = v1
        const s = e0.s.widthMm >= e1.s.widthMm ? e0.s : e1.s
        // Keep the bend within half of each neighbouring straight.
        const turn = inDir.angleTo(outDir)
        const maxT = Math.min(lenOf(e0), lenOf(e1)) / 2
        let r = rOverW
        const Tfor = (rw: number) => rw * s.widthMm * MM * Math.tan(turn / 2)
        if (Tfor(r) > maxT) {
          r = Math.max(0.5, maxT / (s.widthMm * MM * Math.tan(turn / 2)))
          stats.tightened++
        }
        const def: BendDef = { kind: 'bend', section: s, rOverW: r, angleDeg: (turn * 180) / Math.PI }
        const { frames, tangentLength } = bendAtCorner(def, P(n, s), inDir, outDir)
        geo.fitting.push(sweep(profileOf(s), frames))
        geo.flange.push(flange(s, frames[0]), flange(s, frames[frames.length - 1]))
        setTrim(n, e0, tangentLength)
        setTrim(n, e1, tangentLength)
        stats.bends++
      }
    } else if (node.edges.length >= 3) {
      // Tee: placeholder box until tee/wye shapes are parametric too.
      const es = node.edges.map((i) => edges[i])
      const big = es.reduce((m, e) => (e.s.widthMm > m.s.widthMm ? e : m), es[0]).s
      const size = big.widthMm * MM, h = (big.heightMm ?? big.widthMm) * MM
      const box = new THREE.BoxGeometry(size, h, size)
      const c = P(n, big)
      box.translate(c.x, c.y, c.z)
      geo.fitting.push(box)
      for (const e of es) setTrim(n, e, size / 2)
      stats.tees++
    }
    if (node.damper && node.edges.length) {
      const e = edges[node.edges[0]]
      const dir = away(n, e)
      const f: Frame = { pos: P(n, e.s), tangent: dir }
      const ring = sweep(profileOf(e.s, 40), [
        { pos: f.pos.clone().addScaledVector(dir, -0.1), tangent: dir },
        { pos: f.pos.clone().addScaledVector(dir, 0.1), tangent: dir },
      ])
      geo.damper.push(ring)
    }
  }

  // ── Straights, trimmed back from fittings ────────────────────────────────
  for (const e of edges) {
    const A = P(e.a, e.s), B = P(e.b, e.s)
    const dir = B.clone().sub(A).normalize()
    const a = A.addScaledVector(dir, e.trimA), b = B.addScaledVector(dir, -e.trimB)
    if (b.clone().sub(a).dot(dir) <= 0.001) continue
    geo.duct.push(sweep(profileOf(e.s), [{ pos: a, tangent: dir }, { pos: b, tangent: dir }]))
    stats.straights++
  }

  // ── Diffusers + flex: plate in the ceiling, flex sagging up to the tap ───
  for (const { df, ft } of taps) {
    const size = (df.sizeMm ?? DEFAULT_DIFFUSER_MM) * MM
    const plate = new THREE.BoxGeometry(size, 0.04, size)
    const at = toThree(df.at.x, df.at.y, ceiling)
    plate.translate(at.x, at.y - 0.02, at.z)
    geo.diffuser.push(plate)
    const tap = toThree(ft!.tap.x, ft!.tap.y, ceiling + clear + 150)
    geo.flex.push(flexGeometry(tap, at, FLEX_DIA_MM))
    stats.diffusers++
  }

  // ── AHU ──────────────────────────────────────────────────────────────────
  const corners = ahuCorners(d)
  if (corners) {
    const xs = corners.map((c) => c.x), ys = corners.map((c) => c.y)
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys)
    const h = 0.9
    const box = new THREE.BoxGeometry((x1 - x0) * MM, h, (y1 - y0) * MM)
    const c = toThree((x0 + x1) / 2, (y0 + y1) / 2, ceiling + clear)
    box.translate(c.x, c.y + h / 2, c.z)
    geo.ahu.push(box)
  }

  // One mesh per material: few draw calls, so big floors stay fast.
  const group = new THREE.Group()
  group.name = 'parametric-ducts'
  for (const [k, list] of Object.entries(geo) as [keyof typeof MATERIALS, THREE.BufferGeometry[]][]) {
    if (!list.length) continue
    const merged = mergeGeometries(list)
    stats.triangles += (merged.index ? merged.index.count : merged.attributes.position.count) / 3
    const mesh = new THREE.Mesh(merged, MATERIALS[k])
    mesh.name = k
    group.add(mesh)
  }
  stats.ms = performance.now() - t0
  return { group, stats }
}

/** Minimal merge (position + normal + index), so no addon import is needed. */
export function mergeGeometries(list: THREE.BufferGeometry[]): THREE.BufferGeometry {
  let nv = 0, ni = 0
  const prepared = list.map((g) => {
    const gg = g.index ? g : g.setIndex([...Array(g.attributes.position.count).keys()])
    if (!gg.attributes.normal) gg.computeVertexNormals()
    nv += gg.attributes.position.count
    ni += gg.index!.count
    return gg
  })
  const pos = new Float32Array(nv * 3), nor = new Float32Array(nv * 3), idx = new Uint32Array(ni)
  let vo = 0, io = 0
  for (const g of prepared) {
    pos.set(g.attributes.position.array as ArrayLike<number>, vo * 3)
    nor.set(g.attributes.normal.array as ArrayLike<number>, vo * 3)
    const src = g.index!.array
    for (let k = 0; k < src.length; k++) idx[io + k] = src[k] + vo
    vo += g.attributes.position.count
    io += src.length
    g.dispose()
  }
  const out = new THREE.BufferGeometry()
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3))
  out.setIndex(new THREE.BufferAttribute(idx, 1))
  return out
}

export { UP }
