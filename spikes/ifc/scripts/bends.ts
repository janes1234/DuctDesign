// Checks the parametric bends and times the three.js build (no browser needed).
import * as THREE from 'three'
import { bendGeometry, bendLength, bendAtCorner, MM, type BendDef } from '../src/fittings'
import { buildDuctModel } from '../src/ductModel'
import { sampleDrawing } from '../src/sample'
import { emptyDrawing } from '../../../client/src/trace/drawing'

let fail = 0
const ok = (c: boolean, msg: string) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${msg}`); if (!c) fail++ }
const near = (a: number, b: number, tol = 1e-4) => Math.abs(a - b) <= tol

// 90° rect bend 600 wide, r/W 1: centreline radius 0.6 m.
const def: BendDef = { kind: 'bend', section: { widthMm: 600, heightMm: 350 }, rOverW: 1, angleDeg: 90 }
const corner = new THREE.Vector3(0, 0, 0)
const { frames, tangentLength, start, end } = bendAtCorner(def, corner, new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, -1))
ok(near(tangentLength, 0.6), `90° tangent length = R (${tangentLength.toFixed(4)} m)`)
ok(frames[0].pos.distanceTo(start) < 1e-6 && frames.at(-1)!.pos.distanceTo(end) < 1e-6, 'arc runs start → end')
ok(near(frames.at(-1)!.tangent.z, -1), 'leaves heading the out direction')
let arc = 0
for (let i = 1; i < frames.length; i++) arc += frames[i].pos.distanceTo(frames[i - 1].pos)
ok(near(arc, bendLength(def), 2e-3), `centreline length ${arc.toFixed(4)} ≈ πR/2 ${bendLength(def).toFixed(4)}`)

// Right turn and a 45°.
const r = bendAtCorner(def, corner, new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, 1))
ok(near(r.end.z, 0.6) && near(r.frames.at(-1)!.tangent.z, 1), 'right turn goes the right way')
const b45 = bendAtCorner({ ...def, angleDeg: 45 }, corner, new THREE.Vector3(1, 0, 0), new THREE.Vector3(Math.SQRT1_2, 0, -Math.SQRT1_2))
ok(near(b45.tangentLength, 0.6 * Math.tan(Math.PI / 8)), '45° tangent length = R·tan(22.5°)')

// Rect cross-section stays 600 × 350 along the arc.
const [g] = bendGeometry(def)
g.computeBoundingBox()
const bb = g.boundingBox!
ok(near(bb.max.y - bb.min.y, 0.35), `bend height 350 mm (${((bb.max.y - bb.min.y) / MM).toFixed(1)})`)
ok(near(bb.max.x - bb.min.x, 0.9, 1e-3), `90° r/W 1 outer reach R + W/2 = 900 mm (${((bb.max.x - bb.min.x) / MM).toFixed(1)})`)

// Round bend.
const [gr] = bendGeometry({ kind: 'bend', section: { widthMm: 315, heightMm: null }, rOverW: 1.5, angleDeg: 90 })
gr.computeBoundingBox()
ok(near(gr.boundingBox!.max.y - gr.boundingBox!.min.y, 0.315, 1e-3), 'round bend diameter 315 mm')

// Sample layout: the main's corner is a bend, the straights meet it.
const s = buildDuctModel(sampleDrawing())
console.log('sample:', s.stats)
ok(s.stats.bends === 1 && s.stats.tees === 2, 'sample has 1 bend and 2 tees')

// Big floor: 40 branches, each with a bend at its far end; the main's end turns into the last branch (41st bend).
const d = emptyDrawing()
d.ahu = { x: 0, y: 0 }
d.ducts.push({ id: 'main', points: [{ x: 0, y: 0 }, { x: 40 * 3000, y: 0 }], widthMm: 1200, heightMm: 500 })
for (let b = 1; b <= 40; b++) {
  const x = b * 3000
  d.ducts.push({ id: `b${b}`, points: [{ x, y: 0 }, { x, y: 50 * 2400 }, { x: x + 1500, y: 50 * 2400 + 1500 }], widthMm: 500, heightMm: 300 })
  for (let k = 1; k <= 50; k++) d.diffusers.push({ id: `d${b}-${k}`, at: { x: x + 1000, y: k * 2400 - 600 }, qLps: 100 })
}
const big = buildDuctModel(d)
console.log('big floor:', big.stats)
ok(big.stats.bends === 41 && big.stats.diffusers === 2000, 'big floor: 41 bends, 2000 diffusers')
process.exit(fail ? 1 : 0)
