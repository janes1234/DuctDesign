// Parametric fitting geometry for three.js. One definition per fitting (the same
// numbers the loss-coefficient lookup uses, e.g. r/W and angle for a bend) drives
// the mesh. An OpenCascade export would read the same definitions.
//
// Units: millimetres in, metres out (three.js / That Open Engine use metres).
// Axes: three.js is Y-up; plan (x, y) maps to three (x, -z), so it lines up with
// the IFC model web-ifc loads (IFC is Z-up).
import * as THREE from 'three'

export interface Section {
  /** Rectangular: width across the plan (mm). Round: diameter (mm). */
  widthMm: number
  /** Rectangular: depth (mm). Null = round. */
  heightMm: number | null
}

/** A plan-view bend. r/W is the ASHRAE ratio: centreline radius ÷ width (in the plane of the turn). */
export interface BendDef {
  kind: 'bend'
  section: Section
  /** Centreline radius ÷ width. ASHRAE CR3-1 tables run 0.5–2.0; 0.5 is a sharp inner corner. */
  rOverW: number
  /** Turn angle, degrees (0–180). */
  angleDeg: number
}

/** Default proportions until the fabricator's standards arrive (ask Spoormaker). */
export const BEND_DEFAULTS = { rOverW: 1.0, flangeMm: 30, flangeDepthMm: 25 } as const

export const MM = 0.001
export const UP = new THREE.Vector3(0, 1, 0)
/** Plan point (mm) at height z (mm) → three.js metres. */
export const toThree = (x: number, y: number, z: number) => new THREE.Vector3(x * MM, z * MM, -y * MM)

/** A point on a swept path, with its direction of travel. Side = UP × tangent. */
export interface Frame {
  pos: THREE.Vector3
  tangent: THREE.Vector3
}

/** Closed 2D profile in (side, up) coordinates, metres. `smooth` = round (shared normals). */
interface Profile {
  pts: [number, number][]
  smooth: boolean
}

export function profileOf(s: Section, growMm = 0): Profile {
  if (s.heightMm == null) {
    const r = (s.widthMm / 2 + growMm) * MM
    const n = 32
    const pts: [number, number][] = []
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2
      pts.push([Math.cos(a) * r, Math.sin(a) * r])
    }
    return { pts, smooth: true }
  }
  const w = (s.widthMm / 2 + growMm) * MM, h = (s.heightMm / 2 + growMm) * MM
  return { pts: [[-w, -h], [w, -h], [w, h], [-w, h]], smooth: false }
}

/**
 * Sweep a closed profile along frames. Rectangles get hard edges (each face its
 * own vertices); circles get smooth normals. Open ends (it's a duct, not a solid).
 */
export function sweep(profile: Profile, frames: Frame[]): THREE.BufferGeometry {
  const pos: number[] = [], nor: number[] = [], idx: number[] = []
  const P = profile.pts, n = P.length
  const side = new THREE.Vector3()
  const place = (f: Frame, px: number, py: number, out: number[]) => {
    side.crossVectors(UP, f.tangent).normalize()
    out.push(f.pos.x + side.x * px + UP.x * py, f.pos.y + side.y * px + UP.y * py, f.pos.z + side.z * px + UP.z * py)
  }
  const dir = (f: Frame, nx: number, ny: number) => {
    side.crossVectors(UP, f.tangent).normalize()
    const v = side.clone().multiplyScalar(nx).addScaledVector(UP, ny).normalize()
    nor.push(v.x, v.y, v.z)
  }
  if (profile.smooth) {
    for (const f of frames)
      for (const [px, py] of P) {
        place(f, px, py, pos)
        dir(f, px, py)
      }
    for (let i = 0; i + 1 < frames.length; i++)
      for (let k = 0; k < n; k++) {
        const a = i * n + k, b = i * n + ((k + 1) % n), c = a + n, d = b + n
        idx.push(a, c, b, b, c, d)
      }
  } else {
    // One strip per face, so each face has its own flat normal.
    for (let k = 0; k < n; k++) {
      const [x0, y0] = P[k], [x1, y1] = P[(k + 1) % n]
      const ex = x1 - x0, ey = y1 - y0
      const nx = ey, ny = -ex // outward for counter-clockwise profiles
      const base = pos.length / 3
      for (const f of frames) {
        place(f, x0, y0, pos)
        place(f, x1, y1, pos)
        dir(f, nx, ny)
        dir(f, nx, ny)
      }
      for (let i = 0; i + 1 < frames.length; i++) {
        const a = base + i * 2, b = a + 1, c = a + 2, d = a + 3
        idx.push(a, c, b, b, c, d)
      }
    }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3))
  g.setIndex(idx)
  return g
}

/** Frames of a circular arc in the horizontal plane. */
export function arcFrames(center: THREE.Vector3, start: THREE.Vector3, sweepRad: number, maxStepDeg = 5): Frame[] {
  const r0 = start.clone().sub(center)
  const steps = Math.max(2, Math.ceil(Math.abs(sweepRad) / ((maxStepDeg * Math.PI) / 180)))
  const out: Frame[] = []
  for (let i = 0; i <= steps; i++) {
    const a = (sweepRad * i) / steps
    const r = r0.clone().applyAxisAngle(UP, a)
    const tangent = new THREE.Vector3().crossVectors(UP, r).normalize().multiplyScalar(Math.sign(sweepRad))
    out.push({ pos: center.clone().add(r), tangent })
  }
  return out
}

/** A flange: a short, slightly larger sleeve at a joint. */
export function flange(s: Section, at: Frame): THREE.BufferGeometry {
  const half = (BEND_DEFAULTS.flangeDepthMm / 2) * MM
  const a = { pos: at.pos.clone().addScaledVector(at.tangent, -half), tangent: at.tangent }
  const b = { pos: at.pos.clone().addScaledVector(at.tangent, half), tangent: at.tangent }
  return sweep(profileOf(s, BEND_DEFAULTS.flangeMm), [a, b])
}

/**
 * A bend placed at a plan corner. `inDir` is the direction of travel into the
 * corner, `outDir` out of it (both unit, plan mm space but only direction matters).
 * Returns the geometry, plus how far back along each leg the bend reaches
 * (the tangent length: straights must be trimmed by this).
 */
export function bendAtCorner(def: BendDef, corner: THREE.Vector3, inDir: THREE.Vector3, outDir: THREE.Vector3) {
  const R = def.rOverW * def.section.widthMm * MM
  const turn = inDir.angleTo(outDir) // deflection, 0..π
  const T = R * Math.tan(turn / 2)
  const start = corner.clone().addScaledVector(inDir, -T)
  const end = corner.clone().addScaledVector(outDir, T)
  // Centre is on the inside of the turn: left if turning left.
  const left = new THREE.Vector3().crossVectors(UP, inDir).normalize()
  const sign = Math.sign(new THREE.Vector3().crossVectors(inDir, outDir).y) || 1
  const center = start.clone().addScaledVector(left, R * sign)
  const frames = arcFrames(center, start, turn * sign)
  return { frames, tangentLength: T, start, end }
}

/** A bend on its own (for the gallery): starts at `origin` heading +x (plan). */
export function bendGeometry(def: BendDef, origin = new THREE.Vector3()): THREE.BufferGeometry[] {
  const inDir = new THREE.Vector3(1, 0, 0)
  const outDir = inDir.clone().applyAxisAngle(UP, (def.angleDeg * Math.PI) / 180)
  const R = def.rOverW * def.section.widthMm * MM
  const T = R * Math.tan((def.angleDeg * Math.PI) / 360)
  const corner = origin.clone().addScaledVector(inDir, T)
  const { frames } = bendAtCorner(def, corner, inDir, outDir)
  return [sweep(profileOf(def.section), frames), flange(def.section, frames[0]), flange(def.section, frames[frames.length - 1])]
}

/** Centreline length of a bend (m): what the friction calc should use. */
export const bendLength = (def: BendDef) => def.rOverW * def.section.widthMm * MM * ((def.angleDeg * Math.PI) / 180)

/**
 * Flexible duct from a tap on the main (`from`) down to a diffuser neck (`to`):
 * a quadratic curve in the vertical plane through both, with a little rise.
 * Swept directly (TubeGeometry's arc-length work is ~10× slower for 2000 flexes).
 */
export function flexGeometry(from: THREE.Vector3, to: THREE.Vector3, diaMm: number, segs = 12, radial = 10): THREE.BufferGeometry {
  const plan = to.clone().sub(from).setY(0)
  const side = plan.lengthSq() < 1e-9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3().crossVectors(UP, plan).normalize()
  // Control point: above the neck, level with the tap, so it leaves the duct sideways and drops in.
  const ctrl = new THREE.Vector3(to.x, Math.max(from.y, to.y), to.z)
  const r = (diaMm / 2) * MM
  const pos = new Float32Array((segs + 1) * radial * 3), nor = new Float32Array((segs + 1) * radial * 3)
  const p = new THREE.Vector3(), t = new THREE.Vector3(), up = new THREE.Vector3(), n = new THREE.Vector3()
  let o = 0
  for (let i = 0; i <= segs; i++) {
    const u = i / segs, a = (1 - u) * (1 - u), b = 2 * u * (1 - u), c = u * u
    p.set(a * from.x + b * ctrl.x + c * to.x, a * from.y + b * ctrl.y + c * to.y, a * from.z + b * ctrl.z + c * to.z)
    t.copy(ctrl).sub(from).multiplyScalar(2 * (1 - u)).addScaledVector(to.clone().sub(ctrl), 2 * u)
    if (t.lengthSq() < 1e-12) t.copy(to).sub(from)
    t.normalize()
    up.crossVectors(t, side).normalize()
    for (let k = 0; k < radial; k++) {
      const ang = (k / radial) * Math.PI * 2
      n.copy(side).multiplyScalar(Math.cos(ang)).addScaledVector(up, Math.sin(ang))
      pos[o] = p.x + n.x * r; nor[o++] = n.x
      pos[o] = p.y + n.y * r; nor[o++] = n.y
      pos[o] = p.z + n.z * r; nor[o++] = n.z
    }
  }
  const idx: number[] = []
  for (let i = 0; i < segs; i++)
    for (let k = 0; k < radial; k++) {
      const A = i * radial + k, B = i * radial + ((k + 1) % radial)
      idx.push(A, A + radial, B, B, A + radial, B + radial)
    }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3))
  g.setIndex(idx)
  return g
}
