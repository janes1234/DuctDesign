// Re-open an exported IFC with web-ifc (the engine the browser viewer uses),
// build every mesh, and time it. Also times export + load on a big synthetic floor.
import { readFileSync } from 'node:fs'
import * as WebIFC from 'web-ifc'
import { drawingToIfc } from '../src/drawingToIfc'
import { emptyDrawing } from '../../../client/src/trace/drawing'

const api = new WebIFC.IfcAPI()
await api.Init()

function load(label: string, bytes: Uint8Array) {
  const t0 = performance.now()
  const id = api.OpenModel(bytes)
  let meshes = 0, tris = 0
  api.StreamAllMeshes(id, (m) => {
    meshes++
    for (let k = 0; k < m.geometries.size(); k++) tris += api.GetGeometry(id, m.geometries.get(k).geometryExpressID).GetIndexDataSize() / 3
  })
  const ms = performance.now() - t0
  const n = (type: number) => api.GetLineIDsWithType(id, type).size()
  console.log(`${label}: ${(bytes.length / 1024).toFixed(0)} KB, ${meshes} meshes, ${tris} triangles, opened + meshed in ${ms.toFixed(0)} ms`)
  console.log(`  segments ${n(WebIFC.IFCDUCTSEGMENT)}, fittings ${n(WebIFC.IFCDUCTFITTING)}, terminals ${n(WebIFC.IFCAIRTERMINAL)}, port links ${n(WebIFC.IFCRELCONNECTSPORTS)}`)
  api.CloseModel(id)
}

load('sample', readFileSync(process.argv[2] ?? 'out/ductdesign.ifc'))

// Big floor: 40 branches × 50 diffusers = 2000 diffusers.
const d = emptyDrawing()
d.ahu = { x: 0, y: 0 }
d.ducts.push({ id: 'main', points: [{ x: 0, y: 0 }, { x: 40 * 3000, y: 0 }], widthMm: 1200, heightMm: 500 })
for (let b = 1; b <= 40; b++) {
  const x = b * 3000
  d.ducts.push({ id: `b${b}`, points: [{ x, y: 0 }, { x, y: 50 * 2400 }], widthMm: 500, heightMm: 300 })
  for (let k = 1; k <= 50; k++) d.diffusers.push({ id: `d${b}-${k}`, at: { x: x + 1000, y: k * 2400 - 600 }, qLps: 100 })
}
const t0 = performance.now()
const { ifc, stats } = drawingToIfc(d)
console.log(`\nbig floor export: ${stats.IFCAIRTERMINAL} diffusers, ${stats.entities} entities in ${(performance.now() - t0).toFixed(0)} ms`)
load('big floor', new TextEncoder().encode(ifc))
