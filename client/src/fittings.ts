// Fittings worked out from the drawing and the sizes: the typical coefficients of
// the Fantech manual (p.7). Used for every section in Auto mode, and as the first
// proposal for a new section in Custom mode.
import { TYPICAL_COEFFICIENTS as T, type TypicalFitting } from 'duct-engine'
import { totalCo, type EditorSection, type Fitting } from './model'

export const fitting = (k: TypicalFitting, count = 1): Fitting => ({ name: T[k].label, co: T[k].co, count })

/** Adds a fitting to a list, counting it in with an equal one (same name and Co). */
export function mergeFitting(list: Fitting[], add: Fitting): Fitting[] {
  const i = list.findIndex((f) => f.name === add.name && f.co === add.co)
  if (i < 0) return [...list, add]
  return list.map((f, j) => (j === i ? { ...f, count: f.count + add.count } : f))
}

/**
 * Length of a standard transition piece (mm). With it a size change has an angle:
 * the included angle of a transition that changes the larger side by Δ over this length.
 * 300 mm puts the manual's example on its fittings: 100 to 150 mm steps are < 30°, 250 mm is < 45°.
 */
export const TRANSITION_MM = 300

const REDUCERS = new Set<string>([T.reducerUnder30.label, T.reducerUnder45.label])

/** Included angle (degrees) of the transition between two sizes. */
export function transitionAngle(a: Pick<EditorSection, 'widthMm' | 'heightMm'>, b: Pick<EditorSection, 'widthMm' | 'heightMm'>): number {
  const d = Math.max(Math.abs(a.widthMm - b.widthMm), Math.abs((a.heightMm ?? a.widthMm) - (b.heightMm ?? b.widthMm)))
  return (2 * Math.atan(d / 2 / TRANSITION_MM) * 180) / Math.PI
}

/** The reducer (or enlarger: the manual uses the same coefficients) between two sizes; null if equal. */
export function reducerBetween(a: Pick<EditorSection, 'widthMm' | 'heightMm'>, b: Pick<EditorSection, 'widthMm' | 'heightMm'>): Fitting | null {
  const ang = transitionAngle(a, b)
  if (ang < 0.5) return null
  return fitting(ang <= 30 ? 'reducerUnder30' : 'reducerUnder45')
}

/**
 * Sets each section's reducer from its size against the section it carries straight on
 * from (source.after). At a tee the size change belongs to the tee, so no reducer there.
 * `only`: limit to these section ids (Custom mode: new sections only).
 */
export function withReducers(sections: EditorSection[], only?: Set<string>): EditorSection[] {
  const byId = new Map(sections.map((s) => [s.id, s]))
  return sections.map((s) => {
    if (only && !only.has(s.id)) return s
    const up = s.source?.after ? byId.get(s.source.after) : undefined
    const red = up ? reducerBetween(up, s) : null
    const kept = s.fittings.filter((f) => !REDUCERS.has(f.name))
    const had = s.fittings.find((f) => REDUCERS.has(f.name))
    if (!red && !had) return s
    if (red && had && had.name === red.name && had.co === red.co && had.count === 1) return s
    const fittings = red ? [...kept, red] : kept
    return { ...s, fittings, co: totalCo(fittings) }
  })
}

/**
 * A reducer never sits at a take-off: where the size changes at a node with a spigot,
 * the transition starts this far downstream of the spigot (mm). The take-off's static
 * pressure, the design target, is then read in the upstream (larger) duct, as calculated.
 */
export const TAKEOFF_CLEAR_MM = 150

/** Run length a section needs after a take-off for its reducer to fit clear of it (mm). */
export const REDUCER_RUN_MM = TAKEOFF_CLEAR_MM + TRANSITION_MM

type P = { x: number; y: number }

/** Splits a polyline at distance d along it: [head, tail]; tail is null if d is past the end. */
export function splitAt(pts: P[], d: number): [P[], P[] | null] {
  let left = d
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i]
    const l = Math.hypot(b.x - a.x, b.y - a.y)
    if (left < l) {
      const t = left / l
      const m = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }
      return [[...pts.slice(0, i), m], [m, ...pts.slice(i)]]
    }
    left -= l
  }
  return [pts, null]
}

/** True when this section's reducer would sit at the take-off ending the section it follows. */
export function reducerAtTakeOff(s: EditorSection, byId: Map<string, EditorSection>): boolean {
  const up = s.source?.after ? byId.get(s.source.after) : undefined
  return !!up && (up.spigotQLps > 0 || !!up.source?.diffuserIds.length) && !!reducerBetween(up, s)
}
