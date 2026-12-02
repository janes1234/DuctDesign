// Auto mode duct sizing: picks each section's width (height kept) so every take-off's
// static pressure lands in design ± tolerance, the way an engineer works the sheet:
// size, calculate, adjust the first take-off that is out, repeat.
//
// Limits (manual p.8 to 9) bound each width: friction ≤ 1 Pa/m and first-section
// velocity ≤ 8 m/s set the narrowest, velocity ≥ 2.5 m/s the widest.
// Same drawing in, same sizes out: it always starts from the same first guess.
import { DEFAULT_LIMITS, calculateSystem, circleAreaMm2, equivalentDiameterMm, frictionRatePaM, velocityMs, type SystemResult } from 'duct-engine'
import { REDUCER_RUN_MM, withReducers } from './fittings'
import type { EditorInput, EditorSection } from './model'

/** Sheet-metal width step (mm). */
export const SIZE_STEP_MM = 50
const MIN_W = 100
const MAX_W = 3000
/** First guess: the width giving about this friction rate (Pa/m). */
const START_FRICTION = 0.6
const MAX_ITER = 2000
/** Aim inside this share of the tolerance, so small later edits don't tip a take-off out. */
const AIM = 0.6

export interface AutoSizeResult {
  input: EditorInput
  /** Take-offs still outside the band when the limits stop the sizing. */
  unresolved: string[]
  /** What to do about them, in a sentence; null when all are in band. */
  note: string | null
}

export function autoSize(input: EditorInput): AutoSizeResult {
  const calc = (sections: EditorSection[]): SystemResult | null => {
    try {
      return calculateSystem({ ...input, sections })
    } catch {
      return null
    }
  }
  const first = calc(input.sections)
  if (!first) return { input, unresolved: [], note: null }
  const g = input.globals
  const lim = DEFAULT_LIMITS
  const qOf = new Map(first.sections.map((r) => [r.id, r.qLps]))
  const mainFirst = input.sections.find((s) => s.branchId === 1)?.id

  const metrics = (q: number, w: number, h: number | null) => {
    const de = equivalentDiameterMm(w, h)
    return { v: velocityMs(q, circleAreaMm2(de)), f: frictionRatePaM(q, de, g.roughnessMm, g.airDensityKgM3) }
  }
  // Allowed widths and the first guess for each section.
  const lo = new Map<string, number>(), hi = new Map<string, number>()
  let sections = input.sections.map((s) => {
    const q = qOf.get(s.id) ?? 0
    const h = s.heightMm
    const tooSmall = (w: number) => {
      const m = metrics(q, w, h)
      return m.f > lim.maxFrictionRatePaM || (s.id === mainFirst && m.v > lim.maxFirstSectionVelocityMs)
    }
    let a = MIN_W
    while (a < MAX_W && tooSmall(a)) a += SIZE_STEP_MM
    let b = a
    while (b + SIZE_STEP_MM <= MAX_W && metrics(q, b + SIZE_STEP_MM, h).v >= lim.minVelocityMs) b += SIZE_STEP_MM
    let w = a
    while (w < b && metrics(q, w, h).f > START_FRICTION) w += SIZE_STEP_MM
    lo.set(s.id, a)
    hi.set(s.id, b)
    return w === s.widthMm ? s : { ...s, widthMm: w }
  })
  // A section too short to hold a reducer clear of the take-off before it keeps that
  // take-off's size: no size change there, so the sizer never moves it on its own.
  const takeOffAt = (s: EditorSection) => s.spigotQLps > 0 || !!s.source?.diffuserIds.length
  const tied = new Set(
    input.sections
      .filter((s) => {
        const up = s.source?.after ? input.sections.find((u) => u.id === s.source!.after) : undefined
        return !!up && takeOffAt(up) && s.lengthM * 1000 < REDUCER_RUN_MM && (up.heightMm ?? null) === (s.heightMm ?? null)
      })
      .map((s) => s.id),
  )
  const keepTied = (list: EditorSection[]): EditorSection[] => {
    const byId = new Map(list.map((s) => [s.id, s]))
    for (let pass = 0, changed = true; changed && pass < list.length; pass++) {
      changed = false
      for (const id of tied) {
        const s = byId.get(id)!
        const w = byId.get(s.source!.after!)!.widthMm
        if (s.widthMm === w) continue
        byId.set(id, { ...s, widthMm: w })
        changed = true
      }
    }
    return list.map((s) => byId.get(s.id)!)
  }
  sections = withReducers(keepTied(sections))

  // Walk order within each branch, and which sections have a take-off.
  const byBranch = new Map<number, EditorSection[]>()
  for (const s of sections) byBranch.set(s.branchId, [...(byBranch.get(s.branchId) ?? []), s])
  const parentOf = new Map(input.branches.map((b) => [b.id, b.parentSectionId]))
  const upstreamFree = (from: EditorSection, ps: Map<string, { hasTakeOff: boolean }>): EditorSection[] => {
    const out: EditorSection[] = []
    let sec: EditorSection | undefined = from
    let inclusive = false
    while (sec) {
      const list = byBranch.get(sec.branchId)!
      const at = list.findIndex((s) => s.id === sec!.id)
      for (let i = inclusive ? at : at - 1; i >= 0; i--) if (!ps.get(list[i].id)?.hasTakeOff) out.push(list[i])
      const parent = parentOf.get(sec.branchId)
      sec = parent ? sections.find((s) => s.id === parent) : undefined
      inclusive = true
    }
    return out
  }
  /**
   * Last step each take-off asked of each section, and the other widths then. Reversing
   * with nothing else changed means the band lies between two steps: stop there.
   */
  const lastMove = new Map<string, { dir: number; others: string }>()
  const othersOf = (id: string) => sections.map((s) => (s.id === id ? '' : s.widthMm)).join()
  /** Steps per section: a cap, for take-offs that pull one section opposite ways. */
  const moves = new Map<string, number>()
  const MAX_MOVES = 60
  const frozen = new Set<string>()
  let res = calc(sections)
  for (let iter = 0; res && iter < MAX_ITER; iter++) {
    const ps = new Map(res.sections.map((r) => [r.id, r]))
    const idx = new Map(sections.map((s, i) => [s.id, i]))
    let moved = false
    let froze = false
    for (const list of byBranch.values()) {
      // The first take-off in this branch that is out of band.
      const k = list.findIndex((s) => {
        const r = ps.get(s.id)!
        return r.hasTakeOff && !frozen.has(s.id) && Math.abs(r.staticPressurePa - g.designStaticPa) > g.toleranceTargetPa * AIM
      })
      if (k < 0) continue
      const want = ps.get(list[k].id)!.staticPressurePa > g.designStaticPa ? -1 : 1 // narrower lowers Ps
      // It moves itself, else the nearest section upstream without a take-off of its own,
      // in its branch and then back through the branches it leaves from.
      const candidates = [list[k], ...upstreamFree(list[k], ps)]
      let step = false
      for (const c of candidates) {
        if (tied.has(c.id)) continue
        const cur = sections[idx.get(c.id)!]
        const w = cur.widthMm + want * SIZE_STEP_MM
        if (w < lo.get(c.id)! || w > hi.get(c.id)! || (moves.get(c.id) ?? 0) >= MAX_MOVES) continue
        const ask = `${list[k].id}>${c.id}`
        const others = othersOf(c.id)
        const last = lastMove.get(ask)
        if (last && last.dir === -want && last.others === others) {
          // Back and forth: the band falls between two steps. Keep the closer side.
          frozen.add(list[k].id)
          froze = true
          break
        }
        sections[idx.get(c.id)!] = { ...cur, widthMm: w }
        lastMove.set(ask, { dir: want, others })
        moves.set(c.id, (moves.get(c.id) ?? 0) + 1)
        step = moved = true
        break
      }
      // Nothing can move the right way (limits): leave this take-off as it is.
      if (!step && !frozen.has(list[k].id)) {
        frozen.add(list[k].id)
        froze = true
      }
    }
    if (!moved) {
      if (froze) continue
      break
    }
    sections = withReducers(keepTied(sections))
    for (const [b, list] of byBranch) byBranch.set(b, list.map((s) => sections[idx.get(s.id)!]))
    res = calc(sections)
  }
  const out = res ? res.sections.filter((r) => r.hasTakeOff && Math.abs(r.staticPressurePa - g.designStaticPa) > g.toleranceTargetPa) : []
  const high = out.filter((r) => r.staticPressurePa > g.designStaticPa).length
  const note = !out.length
    ? null
    : high === out.length
      ? `${out.length} take-off${out.length > 1 ? 's stay' : ' stays'} above the band at the narrowest duct the friction limit allows: lower the start total pressure, or add a damper (P) upstream.`
      : high === 0
        ? `${out.length} take-off${out.length > 1 ? 's stay' : ' stays'} below the band at the widest duct the velocity limit allows: raise the start total pressure, or raise duct heights.`
        : `${out.length} take-offs can't all be put in band within the velocity and friction limits: try other duct heights, or a damper (P) where pressure is high.`
  return { input: { ...input, sections }, unresolved: out.map((r) => r.id), note }
}
