// Turns what the user traced on the plan (client/src/trace/drawing.ts) into an
// IFC4 model: real MEP objects (IfcDuctSegment, IfcDuctFitting, IfcAirTerminal,
// IfcDamper, IfcUnitaryEquipment) joined by ports, grouped into one supply-air
// IfcDistributionSystem. Any BIM tool (Revit, ArchiCAD, BlenderBIM, Solibri...)
// then sees connected duct network, not just shapes.
//
// The plan is 2D, so heights come from `opts`: diffusers sit in the ceiling,
// ducts run in the ceiling void with their bottoms `clearanceMm` above it.

import {
  ahuCorners,
  DEFAULT_DIFFUSER_MM,
  FLEX_DIA_MM,
  flexTap,
  runSize,
  type Drawing,
  type Pt,
} from '../../../client/src/trace/drawing'
import { e, guid, i, r, s, STAR, StepWriter, t, type Ref, type Val } from './step'

export interface IfcOptions {
  projectName: string
  /** Finished ceiling height above floor (mm). */
  ceilingMm: number
  /** Gap between ceiling and duct bottom (mm). */
  clearanceMm: number
  /** Floor level elevation (mm). */
  storeyElevationMm: number
  storeyName: string
  systemName: string
  /** Fixed file timestamp, for reproducible output (tests). */
  timestamp?: string
}

export const DEFAULT_IFC_OPTIONS: IfcOptions = {
  projectName: 'DuctDesign export',
  ceilingMm: 2700,
  clearanceMm: 100,
  storeyElevationMm: 0,
  storeyName: 'Level 1',
  systemName: 'Supply air',
}

const DIFFUSER_DEPTH_MM = 60
const DAMPER_LENGTH_MM = 200
const AHU_HEIGHT_MM = 900
const SNAP_MM = 5

interface V3 { x: number; y: number; z: number }

export interface IfcResult {
  ifc: string
  stats: Record<string, number>
}

export function drawingToIfc(d: Drawing, options: Partial<IfcOptions> = {}): IfcResult {
  const o = { ...DEFAULT_IFC_OPTIONS, ...options }
  const w = new StepWriter()
  const stats: Record<string, number> = {}
  const count = (k: string) => (stats[k] = (stats[k] ?? 0) + 1)

  // ── Shared geometry helpers ───────────────────────────────────────────────
  const pt3 = (p: V3) => w.add('IFCCARTESIANPOINT', [r(p.x), r(p.y), r(p.z)])
  const dir3 = (p: V3) => w.add('IFCDIRECTION', [r(p.x), r(p.y), r(p.z)])
  const origin = pt3({ x: 0, y: 0, z: 0 })
  const zAxis = dir3({ x: 0, y: 0, z: 1 })
  const xAxis = dir3({ x: 1, y: 0, z: 0 })
  const worldAxes = w.add('IFCAXIS2PLACEMENT3D', origin, zAxis, xAxis)

  const ctx = w.add('IFCGEOMETRICREPRESENTATIONCONTEXT', null, s('Model'), i(3), r(1e-5), worldAxes, null)
  const body = w.add('IFCGEOMETRICREPRESENTATIONSUBCONTEXT', s('Body'), s('Model'), STAR, STAR, STAR, STAR, ctx, null, e('MODEL_VIEW'), null)

  // Lengths in mm (what the plan uses); everything else SI.
  const units = w.add('IFCUNITASSIGNMENT', [
    w.add('IFCSIUNIT', STAR, e('LENGTHUNIT'), e('MILLI'), e('METRE')),
    w.add('IFCSIUNIT', STAR, e('AREAUNIT'), null, e('SQUARE_METRE')),
    w.add('IFCSIUNIT', STAR, e('VOLUMEUNIT'), null, e('CUBIC_METRE')),
    w.add('IFCSIUNIT', STAR, e('PLANEANGLEUNIT'), null, e('RADIAN')),
    w.add('IFCSIUNIT', STAR, e('PRESSUREUNIT'), null, e('PASCAL')),
    w.add('IFCSIUNIT', STAR, e('TIMEUNIT'), null, e('SECOND')),
  ])

  // ── Spatial structure: project › site › building › storey ─────────────────
  const project = w.add('IFCPROJECT', guid('project'), null, s(o.projectName), null, null, null, null, [ctx], units)
  const sitePl = w.add('IFCLOCALPLACEMENT', null, worldAxes)
  const site = w.add('IFCSITE', guid('site'), null, s('Site'), null, null, sitePl, null, null, e('ELEMENT'), null, null, null, null, null)
  const bldPl = w.add('IFCLOCALPLACEMENT', sitePl, worldAxes)
  const building = w.add('IFCBUILDING', guid('building'), null, s('Building'), null, null, bldPl, null, null, e('ELEMENT'), null, null, null)
  const storeyPl = w.add('IFCLOCALPLACEMENT', bldPl, w.add('IFCAXIS2PLACEMENT3D', pt3({ x: 0, y: 0, z: o.storeyElevationMm }), null, null))
  const storey = w.add('IFCBUILDINGSTOREY', guid('storey'), null, s(o.storeyName), null, null, storeyPl, null, null, e('ELEMENT'), r(o.storeyElevationMm))
  w.add('IFCRELAGGREGATES', guid('agg-project'), null, null, null, project, [site])
  w.add('IFCRELAGGREGATES', guid('agg-site'), null, null, null, site, [building])
  w.add('IFCRELAGGREGATES', guid('agg-building'), null, null, null, building, [storey])

  const elements: Ref[] = []
  /** Our stable id for each element, for GlobalIds of things hanging off it. */
  const keyOf = new Map<Ref, string>()

  // ── Element builders ──────────────────────────────────────────────────────

  /** Local placement at `at`, local Z along `axis`, local X along `ref`. */
  const placement = (at: V3, axis: V3, ref: V3) =>
    w.add('IFCLOCALPLACEMENT', storeyPl, w.add('IFCAXIS2PLACEMENT3D', pt3(at), dir3(axis), dir3(ref)))

  // One surface style per kind of element, so every viewer shows the same colours.
  const styles = new Map<string, Ref>()
  const style = (name: string, rgb: [number, number, number]) => {
    const colour = w.add('IFCCOLOURRGB', null, r(rgb[0]), r(rgb[1]), r(rgb[2]))
    const shading = w.add('IFCSURFACESTYLESHADING', colour, r(0))
    styles.set(name, w.add('IFCSURFACESTYLE', s(name), e('BOTH'), [shading]))
  }
  style('Duct', [0.55, 0.64, 0.74])
  style('Flex', [0.85, 0.85, 0.8])
  style('Fitting', [0.36, 0.46, 0.58])
  style('Terminal', [0.95, 0.95, 0.95])
  style('Damper', [0.85, 0.47, 0.02])
  style('Equipment', [0.2, 0.5, 0.35])

  /** Body shape: a profile in local XY extruded `depth` along local +Z, coloured by `look`. */
  const extrusion = (profile: Ref, depth: number, look = 'Duct') => {
    const solid = w.add('IFCEXTRUDEDAREASOLID', profile, null, zAxis, r(depth))
    w.add('IFCSTYLEDITEM', solid, [styles.get(look)!], null)
    return w.add('IFCPRODUCTDEFINITIONSHAPE', null, null, [
      w.add('IFCSHAPEREPRESENTATION', body, s('Body'), s('SweptSolid'), [solid]),
    ])
  }
  // Profiles are centred on their own origin. IFC4 lets Position be omitted, but web-ifc wants it.
  const profilePos = w.add('IFCAXIS2PLACEMENT2D', w.add('IFCCARTESIANPOINT', [r(0), r(0)]), null)
  const rect = (xDim: number, yDim: number) => w.add('IFCRECTANGLEPROFILEDEF', e('AREA'), null, profilePos, r(xDim), r(yDim))
  const circle = (dia: number) => w.add('IFCCIRCLEPROFILEDEF', e('AREA'), null, profilePos, r(dia / 2))
  /** Duct cross-section; local X is "up", so X = height, Y = width. Round when height is null. */
  const section = (width: number, height: number | null) => (height === null ? circle(width) : rect(height, width))

  const element = (type: string, key: string, name: string, pl: Ref, shape: Ref, predefined: string) => {
    const ref = w.add(type, guid(key), null, s(name), null, null, pl, shape, s(key), e(predefined))
    elements.push(ref)
    keyOf.set(ref, key)
    count(type)
    return ref
  }

  const psets: { obj: Ref; name: string; props: [string, Val][] }[] = []
  const pset = (obj: Ref, name: string, props: [string, Val][]) => psets.push({ obj, name, props })

  // Ports: every element gets one per connection; then connected pairwise.
  const portsOf = new Map<Ref, Ref[]>()
  const port = (owner: Ref, key: string, at: V3, flow: 'SOURCE' | 'SINK') => {
    const pl = placement(at, { x: 0, y: 0, z: 1 }, { x: 1, y: 0, z: 0 })
    const p = w.add('IFCDISTRIBUTIONPORT', guid(key), null, s(key), null, null, pl, null, e(flow), e('DUCT'), e('VENTILATION'))
    portsOf.set(owner, [...(portsOf.get(owner) ?? []), p])
    count('IFCDISTRIBUTIONPORT')
    return p
  }
  const connect = (a: Ref, b: Ref, key: string) => {
    w.add('IFCRELCONNECTSPORTS', guid(key), null, null, null, a, b, null)
    count('IFCRELCONNECTSPORTS')
  }

  // ── Build the duct network graph from the drawing ─────────────────────────
  // Nodes: run vertices, plus points where something attaches part-way along
  // a run (a branch start, a diffuser's flex tap, a damper). Edges: the
  // straight stretches between them. Each edge becomes one IfcDuctSegment;
  // each node a fitting (bend / tee), a damper, or a plain joint.

  const zOf = (height: number | null, width: number) =>
    o.ceilingMm + o.clearanceMm + (height ?? width) / 2 // bottom-of-duct aligned

  interface Edge { id: string; a: number; b: number; width: number; height: number | null; runId: string }
  interface Node { p: Pt; edges: number[]; damper?: string; ahu?: boolean; taps: string[] }
  const nodes: Node[] = []
  const edges: Edge[] = []
  // Grid of SNAP_MM cells so lookups stay O(1) on big floors.
  const nodeGrid = new Map<string, number[]>()
  const cell = (x: number, y: number) => `${Math.floor(x / SNAP_MM)},${Math.floor(y / SNAP_MM)}`
  const nodeAt = (p: Pt): number => {
    const cx = Math.floor(p.x / SNAP_MM), cy = Math.floor(p.y / SNAP_MM)
    for (let gx = cx - 1; gx <= cx + 1; gx++)
      for (let gy = cy - 1; gy <= cy + 1; gy++)
        for (const k of nodeGrid.get(`${gx},${gy}`) ?? []) if (Math.hypot(nodes[k].p.x - p.x, nodes[k].p.y - p.y) <= SNAP_MM) return k
    nodes.push({ p: { ...p }, edges: [], taps: [] })
    const key = cell(p.x, p.y)
    nodeGrid.set(key, [...(nodeGrid.get(key) ?? []), nodes.length - 1])
    return nodes.length - 1
  }

  // Points that split runs part-way along.
  const splitters: Pt[] = []
  for (const run of d.ducts) splitters.push(run.points[0], run.points[run.points.length - 1])
  const taps = new Map<string, { tap: Pt; lengthMm: number }>()
  for (const df of d.diffusers) {
    const ft = flexTap(d, df.at)
    if (ft?.connected) {
      taps.set(df.id, ft)
      splitters.push(ft.tap)
    }
  }
  for (const dm of d.dampers) splitters.push(dm.at)
  const BUCKET_MM = 2000
  const buckets = new Map<string, Pt[]>()
  for (const p of splitters) {
    const k = `${Math.floor(p.x / BUCKET_MM)},${Math.floor(p.y / BUCKET_MM)}`
    buckets.set(k, [...(buckets.get(k) ?? []), p])
  }
  const splittersNear = (a: Pt, b: Pt): Pt[] => {
    const out: Pt[] = []
    const x0 = Math.floor((Math.min(a.x, b.x) - SNAP_MM) / BUCKET_MM), x1 = Math.floor((Math.max(a.x, b.x) + SNAP_MM) / BUCKET_MM)
    const y0 = Math.floor((Math.min(a.y, b.y) - SNAP_MM) / BUCKET_MM), y1 = Math.floor((Math.max(a.y, b.y) + SNAP_MM) / BUCKET_MM)
    for (let gx = x0; gx <= x1; gx++) for (let gy = y0; gy <= y1; gy++) out.push(...(buckets.get(`${gx},${gy}`) ?? []))
    return out
  }

  for (const run of d.ducts) {
    const { widthMm, heightMm } = runSize(run)
    let seg = 0
    for (let k = 0; k + 1 < run.points.length; k++) {
      const a = run.points[k], b = run.points[k + 1]
      const len = Math.hypot(b.x - a.x, b.y - a.y)
      if (len < SNAP_MM) continue
      // Distances along a→b of every splitter lying on it (excluding its ends).
      const cuts = splittersNear(a, b)
        .map((p) => {
          const tt = ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / (len * len)
          const off = Math.hypot(a.x + tt * (b.x - a.x) - p.x, a.y + tt * (b.y - a.y) - p.y)
          return { tt, off }
        })
        .filter((c) => c.off <= SNAP_MM && c.tt * len > SNAP_MM && (1 - c.tt) * len > SNAP_MM)
        .map((c) => c.tt)
        .sort((x, y) => x - y)
      const stops = [0, ...cuts, 1].map((tt) => ({ x: a.x + tt * (b.x - a.x), y: a.y + tt * (b.y - a.y) }))
      for (let m = 0; m + 1 < stops.length; m++) {
        const na = nodeAt(stops[m]), nb = nodeAt(stops[m + 1])
        if (na === nb) continue
        const ei = edges.length
        edges.push({ id: `${run.id}-s${seg++}`, a: na, b: nb, width: widthMm, height: heightMm, runId: run.id })
        nodes[na].edges.push(ei)
        nodes[nb].edges.push(ei)
      }
    }
  }
  for (const dm of d.dampers) nodes[nodeAt(dm.at)].damper = dm.id
  for (const [id, ft] of taps) nodes[nodeAt(ft.tap)].taps.push(id)

  // AHU outlet: the run end nearest the AHU marker.
  let ahuNode = -1
  if (d.ahu) {
    let best = Infinity
    nodes.forEach((n, k) => {
      const dd = Math.hypot(n.p.x - d.ahu!.x, n.p.y - d.ahu!.y)
      if (n.edges.length === 1 && dd < best) [best, ahuNode] = [dd, k]
    })
    if (ahuNode >= 0 && best < 2000) nodes[ahuNode].ahu = true
    else ahuNode = -1
  }

  // ── Node kinds and how far each touching segment is trimmed back ─────────
  const dirFrom = (n: number, ei: number): Pt => {
    const ed = edges[ei]
    const other = nodes[ed.a === n ? ed.b : ed.a].p, p = nodes[n].p
    const len = Math.hypot(other.x - p.x, other.y - p.y)
    return { x: (other.x - p.x) / len, y: (other.y - p.y) / len }
  }
  type Kind = 'end' | 'joint' | 'bend' | 'tee' | 'damper' | 'ahu'
  const kindOf = (n: number): Kind => {
    const nd = nodes[n]
    if (nd.ahu) return 'ahu'
    if (nd.damper && nd.edges.length === 2) return 'damper'
    const deg = nd.edges.length + nd.taps.length
    if (deg >= 3) return 'tee'
    if (nd.edges.length === 2 && nd.taps.length === 0) {
      const [u, v] = nd.edges.map((ei) => dirFrom(n, ei))
      const straight = u.x * v.x + u.y * v.y < -0.999
      const same = edges[nd.edges[0]].width === edges[nd.edges[1]].width && edges[nd.edges[0]].height === edges[nd.edges[1]].height
      return straight && same ? 'joint' : 'bend'
    }
    return nd.edges.length === 1 && nd.taps.length === 1 ? 'tee' : 'end'
  }
  const kinds = nodes.map((_, k) => kindOf(k))
  const fitSize = (n: number) => Math.max(...nodes[n].edges.map((ei) => edges[ei].width))
  const fitHeight = (n: number) => Math.max(...nodes[n].edges.map((ei) => edges[ei].height ?? edges[ei].width))
  const trim = (n: number) => {
    switch (kinds[n]) {
      case 'bend':
      case 'tee':
        return fitSize(n) / 2
      case 'damper':
        return DAMPER_LENGTH_MM / 2
      default:
        return 0
    }
  }

  // ── Segments ──────────────────────────────────────────────────────────────
  // Port at each end of each segment, keyed by (edge, node) so nodes can find them.
  const segPort = new Map<string, Ref>()
  for (const [ei, ed] of edges.entries()) {
    const pa = nodes[ed.a].p, pb = nodes[ed.b].p
    const len = Math.hypot(pb.x - pa.x, pb.y - pa.y)
    const u = { x: (pb.x - pa.x) / len, y: (pb.y - pa.y) / len, z: 0 }
    const ta = trim(ed.a), tb = trim(ed.b)
    const depth = len - ta - tb
    if (depth <= 1) continue // swallowed by its fittings
    const z = zOf(ed.height, ed.width)
    const start = { x: pa.x + u.x * ta, y: pa.y + u.y * ta, z }
    const end = { x: pb.x - u.x * tb, y: pb.y - u.y * tb, z }
    const size = ed.height === null ? `Ø${ed.width}` : `${ed.width}x${ed.height}`
    const seg = element(
      'IFCDUCTSEGMENT', ed.id, `Duct ${size}`,
      placement(start, u, { x: 0, y: 0, z: 1 }),
      extrusion(section(ed.width, ed.height), depth),
      'RIGIDSEGMENT',
    )
    segPort.set(`${ei}@${ed.a}`, port(seg, `${ed.id}-in`, start, 'SINK'))
    segPort.set(`${ei}@${ed.b}`, port(seg, `${ed.id}-out`, end, 'SOURCE'))
    pset(seg, 'Pset_DuctSegmentOccurrence', [['InteriorRoughnessCoefficient', t('IFCPOSITIVELENGTHMEASURE', r(0.15))]])
    pset(seg, 'DuctDesign_Section', [
      ['Shape', t('IFCLABEL', s(ed.height === null ? 'Round' : 'Rectangular'))],
      ['WidthOrDiameter', t('IFCPOSITIVELENGTHMEASURE', r(ed.width))],
      ...(ed.height === null ? [] : [['Height', t('IFCPOSITIVELENGTHMEASURE', r(ed.height))] as [string, Val]]),
      ['Length', t('IFCPOSITIVELENGTHMEASURE', r(depth))],
      ['RunId', t('IFCIDENTIFIER', s(ed.runId))],
    ])
  }

  // ── Diffusers and their flexible ducts ───────────────────────────────────
  const flexPortAtTap = new Map<string, Ref>()
  for (const df of d.diffusers) {
    const size = df.sizeMm ?? DEFAULT_DIFFUSER_MM
    const top = { x: df.at.x, y: df.at.y, z: o.ceilingMm }
    const term = element(
      'IFCAIRTERMINAL', df.id, `Diffuser ${size}x${size}`,
      placement({ x: df.at.x, y: df.at.y, z: o.ceilingMm - DIFFUSER_DEPTH_MM }, { x: 0, y: 0, z: 1 }, { x: 1, y: 0, z: 0 }),
      extrusion(rect(size, size), DIFFUSER_DEPTH_MM, 'Terminal'),
      'DIFFUSER',
    )
    const tport = port(term, `${df.id}-in`, top, 'SINK')
    pset(term, 'Pset_AirTerminalOccurrence', [['AirFlowRate', t('IFCVOLUMETRICFLOWRATEMEASURE', r(df.qLps / 1000))]])
    pset(term, 'DuctDesign_Terminal', [['DesignFlow_Lps', t('IFCREAL', r(df.qLps))]])

    const ft = taps.get(df.id)
    if (!ft) continue
    // Flex from the diffuser neck up to the side of the duct it taps.
    const n = nodeAt(ft.tap)
    const host = edges[nodes[n].edges[0]]
    const hz = zOf(host.height, host.width)
    const tapPt = { x: ft.tap.x, y: ft.tap.y, z: hz }
    const v = { x: tapPt.x - top.x, y: tapPt.y - top.y, z: tapPt.z - top.z }
    const L = Math.hypot(v.x, v.y, v.z)
    const u = { x: v.x / L, y: v.y / L, z: v.z / L }
    // Any vector not parallel to u, for the profile orientation.
    const ref = Math.abs(u.z) < 0.9 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 }
    const flex = element(
      'IFCDUCTSEGMENT', `${df.id}-flex`, `Flex Ø${FLEX_DIA_MM}`,
      placement(top, u, ref),
      extrusion(circle(FLEX_DIA_MM), L, 'Flex'),
      'FLEXIBLESEGMENT',
    )
    connect(port(flex, `${df.id}-flex-out`, top, 'SOURCE'), tport, `${df.id}-c-term`)
    flexPortAtTap.set(df.id, port(flex, `${df.id}-flex-in`, tapPt, 'SINK'))
    pset(flex, 'DuctDesign_Section', [
      ['Shape', t('IFCLABEL', s('Flexible'))],
      ['WidthOrDiameter', t('IFCPOSITIVELENGTHMEASURE', r(FLEX_DIA_MM))],
      ['Length', t('IFCPOSITIVELENGTHMEASURE', r(L))],
    ])
  }

  // ── Fittings, dampers, AHU at the nodes ───────────────────────────────────
  for (const [n, nd] of nodes.entries()) {
    const kind = kinds[n]
    const ports = nd.edges.map((ei) => segPort.get(`${ei}@${n}`)).filter((p): p is Ref => !!p)
    const tapPorts = nd.taps.map((id) => flexPortAtTap.get(id)).filter((p): p is Ref => !!p)
    const d0 = nd.edges.length ? dirFrom(n, nd.edges[0]) : { x: 1, y: 0 }
    const z = nd.edges.length ? zOf(edges[nd.edges[0]].height, edges[nd.edges[0]].width) : o.ceilingMm
    const at = { x: nd.p.x, y: nd.p.y, z }

    if (kind === 'joint' && ports.length === 2) {
      connect(ports[0], ports[1], `node${n}-joint`)
      continue
    }
    if (kind === 'bend' || kind === 'tee') {
      const size = fitSize(n), h = fitHeight(n)
      const name = kind === 'bend' ? 'Bend' : tapPorts.length && nd.edges.length <= 2 ? 'Spigot take-off' : 'Tee'
      // A box the size of the biggest duct meeting here, centred on the node.
      const fit = element(
        'IFCDUCTFITTING', `node-${Math.round(nd.p.x)}-${Math.round(nd.p.y)}`, `${name} ${size}x${h}`,
        placement({ x: at.x, y: at.y, z: z - h / 2 }, { x: 0, y: 0, z: 1 }, { x: d0.x, y: d0.y, z: 0 }),
        extrusion(rect(size, size), h, 'Fitting'),
        kind === 'bend' ? 'BEND' : 'JUNCTION',
      )
      ports.forEach((p, k) => connect(port(fit, `node${n}-p${k}`, at, k === 0 ? 'SINK' : 'SOURCE'), p, `node${n}-c${k}`))
      tapPorts.forEach((p, k) => connect(port(fit, `node${n}-t${k}`, at, 'SOURCE'), p, `node${n}-ct${k}`))
      continue
    }
    if (kind === 'damper') {
      const ed = edges[nd.edges[0]]
      const dmp = element(
        'IFCDAMPER', nd.damper!, `PCD ${ed.width}x${ed.height ?? ed.width}`,
        placement({ x: at.x - d0.x * DAMPER_LENGTH_MM / 2, y: at.y - d0.y * DAMPER_LENGTH_MM / 2, z }, { x: d0.x, y: d0.y, z: 0 }, { x: 0, y: 0, z: 1 }),
        extrusion(section(ed.width + 40, ed.height === null ? null : ed.height + 40), DAMPER_LENGTH_MM, 'Damper'),
        'BALANCINGDAMPER',
      )
      ports.forEach((p, k) => connect(port(dmp, `${nd.damper}-p${k}`, at, k === 0 ? 'SINK' : 'SOURCE'), p, `${nd.damper}-c${k}`))
      tapPorts.forEach((p, k) => connect(port(dmp, `${nd.damper}-t${k}`, at, 'SOURCE'), p, `${nd.damper}-ct${k}`))
      continue
    }
    if (kind === 'ahu') {
      const corners = ahuCorners(d)
      if (!corners) continue
      const cx = corners.reduce((a, c) => a + c.x, 0) / 4, cy = corners.reduce((a, c) => a + c.y, 0) / 4
      const ax = { x: corners[1].x - corners[0].x, y: corners[1].y - corners[0].y }
      const len = Math.hypot(ax.x, ax.y)
      const ahu = element(
        'IFCUNITARYEQUIPMENT', 'ahu', 'AHU',
        placement({ x: cx, y: cy, z: z - AHU_HEIGHT_MM / 2 }, { x: 0, y: 0, z: 1 }, { x: ax.x / len, y: ax.y / len, z: 0 }),
        extrusion(rect(d.ahuSize.lengthMm, d.ahuSize.widthMm), AHU_HEIGHT_MM, 'Equipment'),
        'AIRHANDLER',
      )
      if (ports[0]) connect(port(ahu, 'ahu-out', at, 'SOURCE'), ports[0], 'ahu-c')
    }
  }

  // ── Relationships: ports nested in their elements, containment, system ───
  for (const [owner, ps] of portsOf) w.add('IFCRELNESTS', guid(`nest-${keyOf.get(owner)}`), null, null, null, owner, ps)
  if (elements.length) {
    w.add('IFCRELCONTAINEDINSPATIALSTRUCTURE', guid('contained'), null, null, null, elements, storey)
    const sys = w.add('IFCDISTRIBUTIONSYSTEM', guid('system'), null, s(o.systemName), null, null, null, e('VENTILATION'))
    w.add('IFCRELASSIGNSTOGROUP', guid('system-members'), null, null, null, elements, null, sys)
    w.add('IFCRELSERVICESBUILDINGS', guid('system-serves'), null, null, null, sys, [building])
  }
  for (const p of psets) {
    const key = `${keyOf.get(p.obj)}-${p.name}`
    const props = p.props.map(([name, v]) => w.add('IFCPROPERTYSINGLEVALUE', s(name), null, v, null))
    const set = w.add('IFCPROPERTYSET', guid(`pset-${key}`), null, s(p.name), null, props)
    w.add('IFCRELDEFINESBYPROPERTIES', guid(`pset-rel-${key}`), null, null, null, [p.obj], set)
  }

  stats.entities = w.count
  return {
    ifc: w.toString({ name: `${o.projectName}.ifc`, schema: 'IFC4', app: 'DuctDesign IFC spike', timestamp: o.timestamp }),
    stats,
  }
}
