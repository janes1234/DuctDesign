// Outline of each duct band as drawn in a CAD duct layout: radiused elbows at bends,
// tapered transitions where the size changes, and flange lines across the duct at the
// ends of each fitting. World mm throughout, so it is worked out once per drawing.
import { TRANSITION_MM } from '../fittings'
import type { Pt } from './drawing'

export interface Band {
  pts: Pt[]
  widthMm: number
}

/** A point on a band's centreline: where it is, the way it runs, and its half width there. */
export interface Station {
  p: Pt
  /** Unit direction along the band. */
  d: Pt
  /** Half width (mm), already scaled for a mitred corner. */
  hw: number
}

export interface BandShape {
  stations: Station[]
  /** Whether each end is closed by a line across the duct (a free end), or open into the next band. */
  capStart: boolean
  capEnd: boolean
  /** Stations at which a flange line is drawn across the duct. */
  flanges: number[]
}

/** Centreline radius of an elbow as a multiple of the duct width (r/W = 1, the usual smooth elbow). */
const ELBOW_R = 1
/** Centreline radius of a straight-through Y's branch, as a multiple of its width. */
const BRANCH_R = 1.5
/** Below this turn (radians) two bands carry straight on. */
const STRAIGHT = (8 * Math.PI) / 180
/** Arc sampling step (radians). */
const ARC_STEP = Math.PI / 32
/** Two ends meet when within this distance (mm). */
const NEAR = 5

const sub = (a: Pt, b: Pt): Pt => ({ x: a.x - b.x, y: a.y - b.y })
const add = (a: Pt, b: Pt): Pt => ({ x: a.x + b.x, y: a.y + b.y })
const mul = (a: Pt, k: number): Pt => ({ x: a.x * k, y: a.y * k })
const len = (a: Pt) => Math.hypot(a.x, a.y)
const unit = (a: Pt): Pt => mul(a, 1 / (len(a) || 1))
const neg = (a: Pt): Pt => ({ x: -a.x, y: -a.y })
const left = (a: Pt): Pt => ({ x: -a.y, y: a.x })
const cross = (a: Pt, b: Pt) => a.x * b.y - a.y * b.x
const dot = (a: Pt, b: Pt) => a.x * b.x + a.y * b.y
const rot = (a: Pt, t: number): Pt => ({ x: a.x * Math.cos(t) - a.y * Math.sin(t), y: a.x * Math.sin(t) + a.y * Math.cos(t) })

/** Wall points of a station: the left and right sides of the duct. */
export function walls(s: Station): [Pt, Pt] {
  const n = mul(left(s.d), s.hw)
  return [add(s.p, n), sub(s.p, n)]
}

/**
 * Stations along an arc that starts at p heading d, turns by `turn` (signed, radians)
 * at centreline radius r. The first station is not included.
 */
function arc(p: Pt, d: Pt, turn: number, r: number, hw: number): Station[] {
  const s = Math.sign(turn)
  const c = add(p, mul(left(d), s * r))
  const steps = Math.max(1, Math.ceil(Math.abs(turn) / ARC_STEP))
  const out: Station[] = []
  for (let k = 1; k <= steps; k++) {
    const t = (turn * k) / steps
    out.push({ p: add(c, rot(sub(p, c), t)), d: rot(d, t), hw })
  }
  return out
}

/** One end of a band as it meets another: what fitting is drawn there. */
type EndFit =
  | { kind: 'free' }
  /** Ends on the side of another band (a tee), or among several: no fitting. */
  | { kind: 'plain'; reach: number }
  /** Carries on into one other band: a bend (turn ≠ 0) and/or a size change. */
  | { kind: 'pair'; turn: number; jointW: number; tangent: number }
  /** The inlet of a Y: the band stops where the legs begin, `back` before the joint. */
  | { kind: 'yIn'; back: number }
  /**
   * A leg of a Y, in flow order: the split station, then an elbow onto the leg's own line.
   * `inMain`: the branch of a straight-through Y; it starts inside the main, so no flange there,
   * and none at the end of its curve either when that line would cross into the main (`endFlange`).
   */
  | { kind: 'yLeg'; piece: Station[]; inMain?: boolean; endFlange?: boolean }

interface EndInfo {
  p: Pt
  /** Direction of the band arriving at the joint. */
  dIn: Pt
  /** Length of the band's end segment. */
  segLen: number
}

function endInfo(pts: Pt[], end: 0 | 1): EndInfo {
  const k = end ? pts.length - 1 : 0
  const p = pts[k], q = pts[end ? k - 1 : 1]
  return { p, dIn: unit(sub(p, q)), segLen: len(sub(p, q)) }
}

/** The elbow's tangent length for a turn at width w, or 0 for a mitred corner when there is no room. */
function tangentFor(turn: number, w: number, room: number): number {
  const a = Math.abs(turn)
  if (a < STRAIGHT) return 0
  const tan = Math.tan(a / 2)
  const want = ELBOW_R * w * tan
  if (want <= room) return want
  // No room for r/W = 1: a tighter elbow, down to an inner radius of zero, but never a square corner.
  // (Only a near reversal, which drawing does not allow, falls back to a mitre.)
  if (tan > 4) return 0
  return Math.max(room, (w / 2) * tan)
}

/**
 * Which end of each band the air comes in at: traced from the AHU through ends that
 * meet and branches off sides. Bands not reached run the way they were drawn.
 */
function inletEnds(bands: Band[], ahu: Pt | null): (0 | 1)[] {
  const inlet: (0 | 1)[] = bands.map(() => 0)
  const seen = bands.map(() => false)
  const near = (a: Pt, b: Pt) => len(sub(a, b)) <= NEAR
  const queue: number[] = []
  const reach = (j: number, end: 0 | 1) => {
    seen[j] = true
    inlet[j] = end
    queue.push(j)
  }
  if (ahu) bands.forEach((b, j) => {
    if (seen[j]) return
    if (near(b.pts[0], ahu)) reach(j, 0)
    else if (near(b.pts[b.pts.length - 1], ahu)) reach(j, 1)
  })
  while (queue.length) {
    const i = queue.shift()!
    const pts = bands[i].pts
    const out = inlet[i] ? pts[0] : pts[pts.length - 1]
    bands.forEach((b, j) => {
      if (seen[j]) return
      for (const e of [0, 1] as const) {
        const p = e ? b.pts[b.pts.length - 1] : b.pts[0]
        if (near(p, out) || (onSide(p, pts) && !near(p, inlet[i] ? pts[pts.length - 1] : pts[0]))) return reach(j, e)
      }
    })
  }
  return inlet
}

/**
 * A Y: one band's outlet end meets the inlet ends of exactly two others, both turning off
 * (neither carries straight on). Each leg keeps its own width: its outer wall runs on from
 * the inlet's wall, and an elbow (r/W = 1 where there is room) takes it onto its own line.
 */
function yFits(bands: Band[], inlet: (0 | 1)[]): Map<string, EndFit> {
  const out = new Map<string, EndFit>()
  const near = (a: Pt, b: Pt) => len(sub(a, b)) <= NEAR
  bands.forEach((b, i) => {
    const oe: 0 | 1 = inlet[i] ? 0 : 1
    const me = endInfo(b.pts, oe)
    const legs: { j: number; e: 0 | 1 }[] = []
    let other = false
    bands.forEach((o, j) => {
      if (j === i) return
      const e = ([0, 1] as const).find((k) => near(endInfo(o.pts, k).p, me.p))
      if (e === undefined) {
        if (onSide(me.p, o.pts)) other = true
      } else if (e === inlet[j]) legs.push({ j, e })
      else other = true
    })
    if (other || legs.length !== 2) return
    const Win = b.widthMm
    const P = me.p, dIn = me.dIn
    const geo = legs.map(({ j, e }) => {
      const info = endInfo(bands[j].pts, e)
      const dOut = neg(info.dIn)
      const turn = Math.atan2(cross(dIn, dOut), dot(dIn, dOut))
      return { j, e, info, turn, w: bands[j].widthMm }
    })
    if (geo.some((g) => Math.abs(g.turn) < STRAIGHT || Math.abs(g.turn) > (150 * Math.PI) / 180)) return
    const plan = geo.map((g) => ({ ...g, ...legPlan(P, dIn, Win, neg(g.info.dIn), g.info.segLen, g.w, me.segLen / 2) }))
    const xs = Math.min(0, ...plan.map((p) => p.x))
    out.set(`${i}:${oe}`, { kind: 'yIn', back: -xs })
    for (const p of plan) out.set(`${p.j}:${p.e}`, { kind: 'yLeg', piece: legPiece(p, xs) })
  })
  return out
}

/**
 * A leg leaving a duct of width `Win` (centreline through P, air running dIn) and turning
 * onto its own line: it takes the side of the duct it turns to (its outer wall runs on from
 * that wall) and an elbow, r/W = 1 where there is room, takes it onto the leg's line.
 * x: where the elbow starts, along dIn from P (negative: before P); `room`: how far back it may start.
 */
function legPlan(P: Pt, dIn: Pt, Win: number, legDir: Pt, legLen: number, w: number, room: number, rOverW = ELBOW_R) {
  const turn = Math.atan2(cross(dIn, legDir), dot(dIn, legDir))
  const th = Math.abs(turn), sg = Math.sign(turn)
  const m = (Win - w) / 2
  const at = (R: number) => {
    const x = (Math.cos(th) * (m + R * (1 - Math.cos(th)))) / Math.sin(th) - R * Math.sin(th)
    const u = dot(add(mul(dIn, x + R * Math.sin(th)), mul(left(dIn), sg * (m + R * (1 - Math.cos(th))))), legDir)
    return { R, x, u }
  }
  // r/W as asked, tightened to an inner radius of zero when the leg or the duct is short.
  let p = at(rOverW * w)
  const fits = (q: { x: number; u: number }) => -q.x <= room && q.u <= legLen / 2
  for (let R = rOverW * w; !fits(p) && R > w / 2; ) p = at((R = Math.max(w / 2, R - w / 8)))
  return { ...p, turn, offset: mul(left(dIn), sg * m), P, dIn, w }
}

/** The leg's stations in flow order, from `from` (along dIn from P) through its elbow. */
function legPiece(l: ReturnType<typeof legPlan>, from: number): Station[] {
  const start = add(l.P, add(l.offset, mul(l.dIn, from)))
  const piece: Station[] = [{ p: start, d: l.dIn, hw: l.w / 2 }]
  const a = add(l.P, add(l.offset, mul(l.dIn, l.x)))
  if (l.x - from > 1) piece.push({ p: a, d: l.dIn, hw: l.w / 2 })
  piece.push(...arc(a, l.dIn, l.turn, l.R, l.w / 2))
  return piece
}

/**
 * A straight-through Y: a branch leaves a main that carries straight on. The branch turns
 * off the main with an elbow from the main's side, like a Y with one leg straight.
 * The branch's inlet end is on the main's side, or at a joint where the main runs on
 * straight; the main's flow direction comes from the AHU trace.
 */
function teeFits(bands: Band[], inlet: (0 | 1)[]): Map<string, EndFit> {
  const out = new Map<string, EndFit>()
  const near = (a: Pt, b: Pt) => len(sub(a, b)) <= NEAR
  bands.forEach((b, i) => {
    const e = inlet[i]
    const me = endInfo(b.pts, e)
    const legDir = neg(me.dIn)
    // The main: a band passing alongside, or one arriving here that another carries straight on.
    let main: { dIn: Pt; w: number; room: number } | null = null
    bands.forEach((o, j) => {
      if (j === i || main) return
      const oe = ([0, 1] as const).find((k) => near(endInfo(o.pts, k).p, me.p))
      if (oe === undefined) {
        if (!onSide(me.p, o.pts)) return
        // Passing alongside: its segment here, in the way the air runs.
        for (let k = 0; k + 1 < o.pts.length; k++) {
          const a = o.pts[k], c = o.pts[k + 1]
          if (!onSide(me.p, [a, c])) continue
          const d = unit(inlet[j] ? sub(a, c) : sub(c, a))
          main = { dIn: d, w: o.widthMm, room: len(sub(me.p, inlet[j] ? c : a)) }
          return
        }
        return
      }
      // Arriving here (its outlet end), with another band carrying straight on from here.
      if (oe === inlet[j]) return
      const info = endInfo(o.pts, oe)
      const on = bands.some((q, k) => {
        if (k === i || k === j) return false
        const qe = ([0, 1] as const).find((z) => near(endInfo(q.pts, z).p, me.p))
        return qe !== undefined && qe === inlet[k] && dot(neg(endInfo(q.pts, qe).dIn), info.dIn) > Math.cos(STRAIGHT)
      })
      if (on) main = { dIn: info.dIn, w: o.widthMm, room: info.segLen }
    })
    if (!main) return
    const m = main as { dIn: Pt; w: number; room: number }
    const turn = Math.abs(Math.atan2(cross(m.dIn, legDir), dot(m.dIn, legDir)))
    if (turn < STRAIGHT || turn > (150 * Math.PI) / 180) return
    // A wider sweep than an elbow (r/W = 1.5: the curve as wide as the branch), so it reads as a Y.
    const l = legPlan(me.p, m.dIn, m.w, legDir, me.segLen, b.widthMm, m.room, BRANCH_R)
    const piece = legPiece(l, l.x)
    // The flange at the end of the curve, only if it lies clear of the main.
    const across = (q: Pt) => Math.abs(dot(sub(q, me.p), left(m.dIn)))
    const endFlange = walls(piece[piece.length - 1]).every((q) => across(q) >= m.w / 2 - 1)
    out.set(`${i}:${e}`, { kind: 'yLeg', piece, inMain: true, endFlange })
  })
  return out
}

/** Works out every band's outline from the bands and how their ends meet. */
export function bandShapes(bands: Band[], ahu: Pt | null = null): BandShape[] {
  const ends = bands.map((b) => [endInfo(b.pts, 0), endInfo(b.pts, 1)] as const)
  const near = (a: Pt, b: Pt) => len(sub(a, b)) <= NEAR
  const inlet = inletEnds(bands, ahu)
  const ys = yFits(bands, inlet)
  for (const [k, v] of teeFits(bands, inlet)) if (!ys.has(k)) ys.set(k, v)

  // Other band ends at the same point, and whether a band passes alongside.
  const fits: EndFit[][] = bands.map((b, i) =>
    ([0, 1] as const).map((end): EndFit => {
      const y = ys.get(`${i}:${end}`)
      if (y) return y
      const me = ends[i][end]
      const partners: { j: number; end: 0 | 1 }[] = []
      let side = false
      bands.forEach((o, j) => {
        if (j === i) return
        const e = ([0, 1] as const).find((oe) => near(me.p, ends[j][oe].p))
        if (e !== undefined) partners.push({ j, end: e })
        else if (onSide(me.p, o.pts)) side = true
      })
      if (!partners.length) return side ? { kind: 'plain', reach: 0 } : { kind: 'free' }
      // Out of the joint along the partner: the reverse of the partner's arrival.
      const outOf = (pt: { j: number; end: 0 | 1 }) => neg(ends[pt.j][pt.end].dIn)
      const turnTo = (pt: { j: number; end: 0 | 1 }) => {
        const o = outOf(pt)
        return Math.atan2(cross(me.dIn, o), dot(me.dIn, o))
      }
      let pick = partners.length === 1 && !side ? partners[0] : undefined
      if (!pick) {
        // Several at one point: carry straight on into the one in line; a branch just ends.
        pick = partners.find((pt) => Math.abs(turnTo(pt)) < STRAIGHT)
        if (!pick) {
          // A branch off a main that carries straight through the point ends at its centreline.
          const through = partners.some((a) => partners.some((c) => a !== c && dot(outOf(a), outOf(c)) < -Math.cos(STRAIGHT)))
          return { kind: 'plain', reach: side || through ? 0 : Math.max(...partners.map((pt) => bands[pt.j].widthMm / 2)) }
        }
      }
      const turn = turnTo(pick)
      const jointW = Math.max(b.widthMm, bands[pick.j].widthMm)
      const room = Math.min(me.segLen, ends[pick.j][pick.end].segLen) / 2
      return { kind: 'pair', turn: Math.abs(turn) < STRAIGHT ? 0 : turn, jointW, tangent: tangentFor(turn, jointW, room) }
    }),
  )

  return bands.map((b, i) => shapeOf(b, fits[i][0], fits[i][1]))
}

/** Whether p lies on a polyline's side (within NEAR of it). */
function onSide(p: Pt, pts: Pt[]): boolean {
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], ab = sub(pts[i + 1], a)
    const l2 = dot(ab, ab)
    const t = l2 ? Math.max(0, Math.min(1, dot(sub(p, a), ab) / l2)) : 0
    if (len(sub(add(a, mul(ab, t)), p)) <= NEAR) return true
  }
  return false
}

/**
 * The stations at one end of a band, running from inside the band to the joint:
 * the transition (if the band is the smaller one) and the band's half of the elbow.
 * Returns the stations and how far back from the joint the plain duct stops.
 */
function endPiece(info: EndInfo, fit: EndFit, w: number, room: number): { st: Station[]; trim: number; flanges: number[] } {
  const { p, dIn } = info
  if (fit.kind === 'free') return { st: [{ p, d: dIn, hw: w / 2 }], trim: 0, flanges: [] }
  if (fit.kind === 'plain') return { st: [{ p: add(p, mul(dIn, fit.reach)), d: dIn, hw: w / 2 }], trim: -fit.reach, flanges: [] }
  if (fit.kind === 'yIn') return { st: [{ p: sub(p, mul(dIn, fit.back)), d: dIn, hw: w / 2 }], trim: fit.back, flanges: [] }
  if (fit.kind === 'yLeg') {
    // The piece runs with the air, out of the joint: turned round to run towards it.
    const st = fit.piece.slice().reverse().map((s) => ({ p: s.p, d: neg(s.d), hw: s.hw }))
    return { st, trim: 0, flanges: fit.inMain ? (fit.endFlange ? [0] : []) : [0, st.length - 1] }
  }
  const t = fit.turn ? fit.tangent : 0
  const taper = fit.jointW > w ? Math.min(TRANSITION_MM, Math.max(0, room - t)) : 0
  const st: Station[] = []
  const flanges: number[] = []
  const T = sub(p, mul(dIn, t))
  if (taper > 0) {
    st.push({ p: sub(T, mul(dIn, taper)), d: dIn, hw: w / 2 })
    flanges.push(0)
  }
  st.push({ p: T, d: dIn, hw: fit.jointW / 2 })
  if (taper > 0 || t > 0) flanges.push(st.length - 1)
  if (fit.turn) {
    if (t > 0) st.push(...arc(T, dIn, fit.turn / 2, t / Math.tan(Math.abs(fit.turn) / 2), fit.jointW / 2))
    else {
      // Mitred corner: the band's wall runs to the bisector.
      const h = fit.turn / 2
      st[st.length - 1] = { p, d: rot(dIn, h), hw: fit.jointW / 2 / Math.cos(h) }
    }
  }
  return { st, trim: t + taper, flanges }
}

function shapeOf(b: Band, f0: EndFit, f1: EndFit): BandShape {
  const pts = b.pts
  const w = b.widthMm
  const n = pts.length
  const segs = pts.slice(1).map((q, k) => len(sub(q, pts[k])))

  // Room for the end fittings: half the end segment, as the other end or an elbow may need the rest.
  const e0 = endPiece(endInfo(pts, 0), f0, w, segs[0] / 2)
  const e1 = endPiece(endInfo(pts, 1), f1, w, segs[n - 2] / 2)

  const stations: Station[] = []
  const flanges: number[] = []
  // Start piece: built running towards the start, so reversed and turned round.
  e0.st
    .slice()
    .reverse()
    .forEach((s) => stations.push({ p: s.p, d: neg(s.d), hw: s.hw }))
  e0.flanges.forEach((k) => flanges.push(e0.st.length - 1 - k))

  // The run between: straight lengths and an elbow at each inner vertex.
  const dir = (k: number) => unit(sub(pts[k + 1], pts[k]))
  for (let k = 1; k < n - 1; k++) {
    const din = dir(k - 1), dout = dir(k)
    const turn = Math.atan2(cross(din, dout), dot(din, dout))
    if (Math.abs(turn) < 1e-3) continue
    const t = tangentFor(turn, w, Math.min(segs[k - 1], segs[k]) / 2)
    if (t > 0) {
      const T = sub(pts[k], mul(din, t))
      stations.push({ p: T, d: din, hw: w / 2 })
      flanges.push(stations.length - 1)
      stations.push(...arc(T, din, turn, t / Math.tan(Math.abs(turn) / 2), w / 2))
      flanges.push(stations.length - 1)
    } else {
      const h = turn / 2
      stations.push({ p: pts[k], d: rot(din, h), hw: w / 2 / Math.cos(h) })
    }
  }

  const base = stations.length
  e1.st.forEach((s) => stations.push(s))
  e1.flanges.forEach((k) => flanges.push(base + k))

  // Ends that open into another band have no line across them; a Y's inlet does (the legs cover it).
  const open = (f: EndFit) => f.kind === 'pair' || f.kind === 'yLeg'
  return { stations, capStart: !open(f0), capEnd: !open(f1), flanges }
}
