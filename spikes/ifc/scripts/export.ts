// Usage: npm run export -- [saved-project.json] [out.ifc]
// Without a file, exports the built-in sample drawing.
import { readFileSync, writeFileSync } from 'node:fs'
import { parseDrawing } from '../../../client/src/trace/drawing'
import { drawingToIfc } from '../src/drawingToIfc'
import { sampleDrawing } from '../src/sample'

const [input, out = 'out/ductdesign.ifc'] = process.argv.slice(2)
const drawing = input ? parseDrawing(JSON.parse(readFileSync(input, 'utf8')).drawing ?? JSON.parse(readFileSync(input, 'utf8'))) : sampleDrawing()
const t0 = performance.now()
const { ifc, stats } = drawingToIfc(drawing, { timestamp: '2026-12-01T00:00:00' })
const ms = performance.now() - t0
writeFileSync(out, ifc)
console.log(`Wrote ${out} (${(ifc.length / 1024).toFixed(1)} KB) in ${ms.toFixed(1)} ms`)
console.log(stats)
