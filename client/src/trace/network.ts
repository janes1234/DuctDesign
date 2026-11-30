// Network builder: turns the traced drawing into the engine's branches and
// sections. Pure function; runs on every drawing change, so it must stay fast
// (it is O(n²) in segments, fine for the hundreds a floor has).
//
// Rules (Fantech manual conventions):
// - The main run starts at the AHU and, at every tee, continues along the leg
//   with the most downstream airflow. Other legs become branches, numbered in
//   the order they are found.
// - A section ends where air leaves: at a diffuser or a tee. Its diffuser and
//   any branch leave at the END of the section, as the engine expects. A section
//   also ends where one drawn run ends and the next begins (a size change):
//   the engineer breaks the run there on purpose.
// - Lengths come from the drawing. Bends (turns over 20°) inside a section are
//   proposed as Bend fittings; sizes and fittings the engineer set are kept
//   across rebuilds by matching sections on their end points, then position.
import type { Branch } from 'duct-engine'
import type { EditorInput, EditorSection, Fitting } from '../model'
import { totalCo } from '../model'
import { DEFAULT_DUCT, runSize, type Drawing, type Pt } from './drawing'
import { closestOnSegment } from './snap'

/** Where a section came from on the drawing. Saved with the section. */
export interface SectionSource {
  /** Stable identity: rounded start and end points. */
  key: string
  /** The section's path in world mm. */
  points: Pt[]
  /** Duct runs the section lies on. */
  runIds: string[]
  /** Diffusers at the end of the section. */
  diffuserIds: string[]
}

export interface NetworkResult {
  /** Null when the drawing can't be turned into a system (see errors). */
  input: EditorInput | null
  errors: string[]
  warnings: string[]
  stats: { sections: number; branches: number; diffusers: number; totalLps: number }
}

const TOL = 5 // mm: points closer than this are the same point
const ATTACH = 600 // mm: a diffuser or the AHU must be this close to a duct
const BEND_DEG = 20

interface Node {
  x: number
  y: number
  q: number
  diffusers: string[]
  edges: number[]
}
interface Edge {
  a: number
  b: number
  len: number
  runId: string
}

const sectionId = (branchId: number, index: number) => `${branchId}.${String(index + 1).padStart(2, '0')}`
const r10 = (v: number) => Math.round(v / 10) * 10
const keyOf = (pts: Pt[]) => {
  const a = pts[0], b = pts[pts.length - 1]
  return `${r10(a.x)},${r10(a.y)}>${r10(b.x)},${r10(b.y)}`
}

export function buildNetwork(drawing: Drawing, prev: EditorInput): NetworkResult {
  const errors: string[] = []
  const warnings: string[] = []
  const empty = (): NetworkResult => ({ input: null, errors, warnings, stats: { sections: 0, branches: 0, diffusers: 0, totalLps: 0 } })

  if (!drawing.ducts.length) {
    errors.push('Draw the duct runs (D) on the plan.')
    return empty()
  }
  if (!drawing.ahu) {
    errors.push('Place the AHU (A) where the main run starts.')
    return empty()
  }

  // ---- segments and the points that split them ---------------------------
  // Zero-length pieces (a repeated point) carry no air and would confuse attaching.
  const segs = drawing.ducts.flatMap((run) =>
    run.points
      .slice(1)
      .map((b, i) => ({ a: run.points[i], b, runId: run.id, splits: [] as number[] }))
      .filter((sg) => Math.hypot(sg.b.x - sg.a.x, sg.b.y - sg.a.y) > TOL),
  )
  if (!segs.length) {
    errors.push('Draw the duct runs (D) on the plan.')
    return empty()
  }
  /** Nearest point on any segment, with the segment and parameter t. */
  const nearest = (p: Pt) => {
    let best: { si: number; t: number; x: number; y: number; d2: number } | null = null
    segs.forEach((s, si) => {
      const c = closestOnSegment(p.x, p.y, s.a.x, s.a.y, s.b.x, s.b.y)
      if (!best || c.d2 < best.d2) best = { si, t: c.t, x: c.x, y: c.y, d2: c.d2 }
    })
    return best as { si: number; t: number; x: number; y: number; d2: number } | null
  }
  const splitAt = (si: number, t: number) => {
    const s = segs[si]
    const len = Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y)
    if (t * len > TOL && (1 - t) * len > TOL) s.splits.push(t)
  }

  // Tees: a vertex of one run lying on another run's segment splits that segment.
  for (const run of drawing.ducts) {
    for (const p of run.points) {
      segs.forEach((s, si) => {
        if (s.runId === run.id && (s.a === p || s.b === p)) return
        const c = closestOnSegment(p.x, p.y, s.a.x, s.a.y, s.b.x, s.b.y)
        if (c.d2 <= TOL * TOL) splitAt(si, c.t)
      })
    }
  }

  // Diffusers and the AHU attach to the nearest duct.
  const attached: { at: Pt; q: number; id: string }[] = []
  let loose = 0
  for (const d of drawing.diffusers) {
    const n = nearest(d.at)
    if (!n || n.d2 > ATTACH * ATTACH) {
      loose++
      continue
    }
    splitAt(n.si, n.t)
    attached.push({ at: { x: n.x, y: n.y }, q: d.qLps, id: d.id })
  }
  if (loose) warnings.push(`${loose} diffuser${loose > 1 ? 's are' : ' is'} not on a duct and ${loose > 1 ? 'were' : 'was'} left out.`)
  const ahuHit = nearest(drawing.ahu)
  if (!ahuHit || ahuHit.d2 > ATTACH * ATTACH) {
    const away = ahuHit ? ` (the nearest duct is ${(Math.sqrt(ahuHit.d2) / 1000).toFixed(2)} m away)` : ''
    errors.push(`The AHU is not on a duct${away}. Move it onto the end of the main run.`)
    return empty()
  }
  splitAt(ahuHit.si, ahuHit.t)

  // ---- graph --------------------------------------------------------------
  const nodes: Node[] = []
  const edges: Edge[] = []
  const nodeAt = (x: number, y: number) => {
    for (let i = 0; i < nodes.length; i++) if ((nodes[i].x - x) ** 2 + (nodes[i].y - y) ** 2 <= TOL * TOL) return i
    nodes.push({ x, y, q: 0, diffusers: [], edges: [] })
    return nodes.length - 1
  }
  for (const s of segs) {
    const ts = [0, ...s.splits.sort((p, q) => p - q), 1]
    let prevNode = -1
    for (const t of ts) {
      const n = nodeAt(s.a.x + t * (s.b.x - s.a.x), s.a.y + t * (s.b.y - s.a.y))
      if (prevNode >= 0 && prevNode !== n) {
        const len = Math.hypot(nodes[n].x - nodes[prevNode].x, nodes[n].y - nodes[prevNode].y)
        edges.push({ a: prevNode, b: n, len, runId: s.runId })
        nodes[prevNode].edges.push(edges.length - 1)
        nodes[n].edges.push(edges.length - 1)
      }
      prevNode = n
    }
  }
  for (const d of attached) {
    const n = nodes[nodeAt(d.at.x, d.at.y)]
    n.q += d.q
    n.diffusers.push(d.id)
  }
  const root = nodeAt(ahuHit.x, ahuHit.y)
  if (nodes[root].edges.length !== 1) {
    errors.push('The AHU must be at the end of a duct run, not part-way along it.')
    return empty()
  }

  // ---- tree from the AHU: parents, loops, downstream flow ------------------
  const parentEdge = new Array<number>(nodes.length).fill(-1)
  const seen = new Array<boolean>(nodes.length).fill(false)
  const order: number[] = []
  const stack = [root]
  seen[root] = true
  const usedEdges = new Set<number>()
  while (stack.length) {
    const n = stack.pop()!
    order.push(n)
    for (const ei of nodes[n].edges) {
      if (ei === parentEdge[n]) continue
      const e = edges[ei]
      const m = e.a === n ? e.b : e.a
      if (seen[m]) {
        if (!usedEdges.has(ei)) {
          errors.push(`The ducts form a loop near X ${(nodes[m].x / 1000).toFixed(1)} Y ${(nodes[m].y / 1000).toFixed(1)} m. Supply networks must be trees.`)
          return empty()
        }
        continue
      }
      seen[m] = true
      parentEdge[m] = ei
      usedEdges.add(ei)
      stack.push(m)
    }
  }
  const unreached = edges.length - usedEdges.size
  if (unreached) warnings.push('Some duct runs are not connected to the AHU and were left out.')
  const flow = new Array<number>(nodes.length).fill(0)
  for (let i = order.length - 1; i >= 0; i--) {
    const n = order[i]
    flow[n] += nodes[n].q
    if (parentEdge[n] >= 0) {
      const e = edges[parentEdge[n]]
      flow[e.a === n ? e.b : e.a] += flow[n]
    }
  }
  if (flow[root] <= 0) {
    errors.push('Place diffusers (F) on the ducts: there is no airflow yet.')
    return empty()
  }
  const other = (ei: number, n: number) => (edges[ei].a === n ? edges[ei].b : edges[ei].a)
  const children = (n: number) => nodes[n].edges.filter((ei) => ei !== parentEdge[n] && parentEdge[other(ei, n)] === ei)

  // ---- walk branches into sections ----------------------------------------
  const prevGenerated = prev.sections.filter((s) => s.source)
  const prevByKey = new Map(prevGenerated.map((s) => [s.source!.key, s]))
  const prevById = new Map(prevGenerated.map((s) => [s.id, s]))
  const prevBranch = new Map(prev.branches.map((b) => [b.id, b]))
  const runById = new Map(drawing.ducts.map((r) => [r.id, r]))

  const branches: Branch[] = []
  const sections: EditorSection[] = []
  const queue: { id: number; node: number; edge: number; parent: string | null }[] = [{ id: 1, node: root, edge: nodes[root].edges[0], parent: null }]
  let nextBranch = 2
  let stubs = 0
  const dirOf = (from: number, to: number) => {
    const dx = nodes[to].x - nodes[from].x, dy = nodes[to].y - nodes[from].y
    const l = Math.hypot(dx, dy) || 1
    return { x: dx / l, y: dy / l }
  }

  while (queue.length) {
    const br = queue.shift()!
    branches.push({ id: br.id, parentSectionId: br.parent, branchCcb: prevBranch.get(br.id)?.branchCcb ?? null })
    let cur = br.node
    let ei = br.edge
    let pts: Pt[] = [{ x: nodes[cur].x, y: nodes[cur].y }]
    let len = 0
    let bends = 0
    let runIds = new Set<string>()
    let prevDir: { x: number; y: number } | null = null
    let index = 0
    let lastSize: { widthMm: number; heightMm: number | null } | null = null
    for (;;) {
      const nxt = other(ei, cur)
      const dir = dirOf(cur, nxt)
      if (prevDir && (Math.acos(Math.max(-1, Math.min(1, prevDir.x * dir.x + prevDir.y * dir.y))) * 180) / Math.PI > BEND_DEG) bends++
      prevDir = dir
      len += edges[ei].len
      runIds.add(edges[ei].runId)
      pts.push({ x: nodes[nxt].x, y: nodes[nxt].y })
      // Legs without any diffuser downstream are stubs: left out.
      const kids = children(nxt).filter((k) => {
        const live = flow[other(k, nxt)] > 0
        if (!live) stubs++
        return live
      })
      // Run-to-run joint (end of one drawn run, start of the next) = deliberate section break.
      const runBreak = kids.length === 1 && edges[kids[0]].runId !== edges[ei].runId
      if (nodes[nxt].q > 0 || kids.length !== 1 || runBreak) {
        const id = sectionId(br.id, index)
        const key = keyOf(pts)
        const match = prevByKey.get(key) ?? prevById.get(id)
        // Size: what the engineer set on this section before, else the size set on its run in
        // Trace, else carried on from upstream, else the default.
        const run = runById.get([...runIds][0])
        const size: { widthMm: number; heightMm: number | null } =
          match ??
          (run && run.widthMm !== undefined ? runSize(run) : null) ??
          lastSize ??
          (br.parent ? sections.find((s) => s.id === br.parent) : undefined) ??
          DEFAULT_DUCT
        const fittings: Fitting[] = match ? match.fittings : bends ? [{ name: 'Bend', co: 0.3, count: bends }] : []
        sections.push({
          id,
          branchId: br.id,
          spigotQLps: nodes[nxt].q,
          widthMm: size.widthMm,
          heightMm: size.heightMm,
          lengthM: Math.round(len) / 1000,
          co: totalCo(fittings),
          fittings,
          source: { key, points: pts, runIds: [...runIds], diffuserIds: nodes[nxt].diffusers },
        })
        lastSize = { widthMm: size.widthMm, heightMm: size.heightMm }
        if (!kids.length) break
        // Main continues along the most airflow; ties go to the straightest leg.
        const turn = (k: number) => {
          const d = dirOf(nxt, other(k, nxt))
          return -(d.x * dir.x + d.y * dir.y)
        }
        kids.sort((p, q) => flow[other(q, nxt)] - flow[other(p, nxt)] || turn(p) - turn(q))
        for (const k of kids.slice(1)) queue.push({ id: nextBranch++, node: nxt, edge: k, parent: id })
        ei = kids[0]
        pts = [{ x: nodes[nxt].x, y: nodes[nxt].y }]
        len = 0
        bends = 0
        runIds = new Set()
        prevDir = null
        index++
      } else ei = kids[0]
      cur = nxt
    }
  }
  if (stubs) warnings.push(`${stubs} duct leg${stubs > 1 ? 's have' : ' has'} no diffusers and ${stubs > 1 ? 'were' : 'was'} left out.`)

  return {
    input: { globals: prev.globals, branches, sections },
    errors,
    warnings,
    stats: { sections: sections.length, branches: branches.length, diffusers: attached.length, totalLps: flow[root] },
  }
}
