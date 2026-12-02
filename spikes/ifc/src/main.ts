// IFC spike viewer: drawing → IFC (our writer) → That Open Engine (web-ifc + three.js).
import * as OBC from '@thatopen/components'
import * as THREE from 'three'
import workerUrl from '@thatopen/fragments/worker?url'
import { parseDrawing, type Drawing } from '../../../client/src/trace/drawing'
import { drawingToIfc } from './drawingToIfc'
import { sampleDrawing } from './sample'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { buildDuctModel, mergeGeometries, MATERIALS } from './ductModel'
import { bendGeometry, bendLength, type BendDef } from './fittings'

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const status = (msg: string) => ($('status').textContent = msg)

// ── Scene ───────────────────────────────────────────────────────────────────
const components = new OBC.Components()
const world = components.get(OBC.Worlds).create<OBC.SimpleScene, OBC.OrthoPerspectiveCamera, OBC.SimpleRenderer>()
world.scene = new OBC.SimpleScene(components)
world.scene.setup()
world.scene.three.background = new THREE.Color('#ffffff')
world.renderer = new OBC.SimpleRenderer(components, $('viewer'))
world.camera = new OBC.OrthoPerspectiveCamera(components)
components.init()
components.get(OBC.Grids).create(world)
// Soft studio reflections so galvanised steel reads as metal.
{
  const pmrem = new THREE.PMREMGenerator(world.renderer.three)
  world.scene.three.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
}

const fragments = components.get(OBC.FragmentsManager)
fragments.init(workerUrl)
world.camera.controls.addEventListener('rest', () => fragments.core.update(true))
fragments.list.onItemSet.add(({ value: model }) => {
  model.useCamera(world.camera.three)
  world.scene.three.add(model.object)
  fragments.core.update(true)
})

const ifcLoader = components.get(OBC.IfcLoader)
const ready = ifcLoader.setup({ autoSetWasm: false, wasm: { path: '/wasm/', absolute: true } })

// ── Loading ─────────────────────────────────────────────────────────────────
let lastIfc = ''
const DUCTS = 'ducts'

async function loadIfc(name: string, bytes: Uint8Array) {
  await ready
  if (fragments.list.has(name)) await fragments.core.disposeModel(name)
  const t0 = performance.now()
  const model = await ifcLoader.load(bytes, true, name)
  const ms = performance.now() - t0
  await fitTo(model.object)
  return ms
}

// See-through building so the ducts inside show.
let ghostBuilding = false
const GHOST = { color: new THREE.Color('#e8ecf0'), opacity: 0.3, transparent: true, renderedFaces: 1 } as any
async function ghost() {
  const b = fragments.list.get('building')
  if (ghostBuilding && b) await b.highlight(undefined, GHOST)
  fragments.core.update(true)
}

async function fitTo(obj: THREE.Object3D, k = 0.45) {
  // Fragments stream in; give the first batch a moment before measuring.
  await new Promise((r) => setTimeout(r, 150))
  const box = new THREE.Box3().setFromObject(obj)
  if (box.isEmpty()) return
  // Isometric-ish view from the south-east, looking down at the ceiling void.
  const c = box.getCenter(new THREE.Vector3()), r = box.getSize(new THREE.Vector3()).length()
  await world.camera.controls.setLookAt(c.x + r * k * 0.66, c.y + r * k * 0.78, c.z + r * k, c.x, c.y, c.z, false)
}

// ── Parametric layer: three.js ducts built straight from the drawing ──────
let parametric: THREE.Group | null = null
let lastDrawing: { d: Drawing; ceilingMm?: number } | null = null
const useParametric = () => $<HTMLInputElement>('parametric').checked
function clearParametric() {
  if (!parametric) return
  world.scene.three.remove(parametric)
  parametric.traverse((o) => (o as THREE.Mesh).geometry?.dispose())
  parametric = null
}
function showParametric() {
  clearParametric()
  const ifcDucts = fragments.list.get(DUCTS)
  if (ifcDucts) ifcDucts.object.visible = !useParametric()
  if (!useParametric() || !lastDrawing) return ''
  const { group, stats } = buildDuctModel(lastDrawing.d, { ceilingMm: lastDrawing.ceilingMm })
  parametric = group
  world.scene.three.add(group)
  fragments.core.update(true)
  return ` · parametric: ${stats.bends} bends, ${stats.triangles.toLocaleString()} tris in ${stats.ms.toFixed(0)} ms${stats.tightened ? ` (${stats.tightened} bends tightened to fit)` : ''}`
}
$<HTMLInputElement>('parametric').onchange = () => {
  const extra = showParametric()
  status(($('status').textContent ?? '').replace(/ · parametric:.*$/, '') + extra)
}

async function showDrawing(d: Drawing, opts: Parameters<typeof drawingToIfc>[1] = {}) {
  closeGallery()
  lastDrawing = { d, ceilingMm: opts.ceilingMm }
  const t0 = performance.now()
  const { ifc, stats } = drawingToIfc(d, opts)
  const tExport = performance.now() - t0
  lastIfc = ifc
  const tLoad = await loadIfc(DUCTS, new TextEncoder().encode(ifc))
  status(`${stats.IFCAIRTERMINAL ?? 0} diffusers · ${stats.IFCDUCTSEGMENT ?? 0} segments · export ${tExport.toFixed(0)} ms · load ${tLoad.toFixed(0)} ms` + showParametric())
}

// ── Bend gallery: one parametric definition per bend, rebuilt live ───────
let gallery: THREE.Group | null = null
function closeGallery() {
  if (!gallery) return
  world.scene.three.remove(gallery)
  gallery.traverse((o) => (o as THREE.Mesh).geometry?.dispose())
  gallery = null
  for (const m of fragments.list.values()) m.object.visible = true
  if (parametric) parametric.visible = true
  const ifcDucts = fragments.list.get(DUCTS)
  if (ifcDucts && parametric) ifcDucts.object.visible = false
}
const G = { widthMm: 600, heightMm: 350, rOverW: 1.0, angleDeg: 90, round: false }
function buildGallery() {
  if (gallery) {
    world.scene.three.remove(gallery)
    gallery.traverse((o) => (o as THREE.Mesh).geometry?.dispose())
  }
  const t0 = performance.now()
  gallery = new THREE.Group()
  const section = { widthMm: G.widthMm, heightMm: G.round ? null : G.heightMm }
  // Row 1: the live bend, plus 45° / 30° at the same r/W. Row 2: r/W 0.5 → 2.0 at the live angle.
  const defs: { def: BendDef; x: number; z: number }[] = []
  const step = G.widthMm * 0.001 * (Math.max(G.rOverW, 2) + 0.5) * 1.6 + 0.4
  ;[G.angleDeg, 45, 30].forEach((a, i) => defs.push({ def: { kind: 'bend', section, rOverW: G.rOverW, angleDeg: a }, x: i * step, z: 0 }))
  ;[0.5, 0.75, 1.0, 1.5, 2.0].forEach((r, i) => defs.push({ def: { kind: 'bend', section, rOverW: r, angleDeg: G.angleDeg }, x: i * step, z: step }))
  const body: THREE.BufferGeometry[] = [], fl: THREE.BufferGeometry[] = []
  for (const { def, x, z } of defs) {
    const [b, f0, f1] = bendGeometry(def, new THREE.Vector3(x, 1, z))
    body.push(b)
    fl.push(f0, f1)
  }
  gallery.add(new THREE.Mesh(mergeGeometries(body), MATERIALS.fitting), new THREE.Mesh(mergeGeometries(fl), MATERIALS.flange))
  world.scene.three.add(gallery)
  const live = defs[0].def
  $('gstats').textContent = `${(performance.now() - t0).toFixed(1)} ms to build ${defs.length} bends · live bend centreline ${(bendLength(live) * 1000).toFixed(0)} mm`
}
function openGallery() {
  for (const m of fragments.list.values()) m.object.visible = false
  if (parametric) parametric.visible = false
  const row = (k: keyof typeof G, label: string, min: number, max: number, stepv: number) =>
    `<label class="row">${label}<input data-k="${k}" type="range" min="${min}" max="${max}" step="${stepv}" value="${G[k]}" /><output>${G[k]}</output></label>`
  $('info').innerHTML = `<h2>Bend gallery</h2>
    <p>Each bend is one definition: W, H, r/W, angle. Top row: the live angle, then 45° and 30°. Bottom row: r/W 0.5 · 0.75 · 1.0 · 1.5 · 2.0.</p>
    ${row('widthMm', 'W mm', 100, 1600, 25)}${row('heightMm', 'H mm', 100, 1000, 25)}${row('rOverW', 'r/W', 0.5, 2.5, 0.05)}${row('angleDeg', 'Angle °', 5, 180, 5)}
    <label class="row">Round<input id="ground" type="checkbox" ${G.round ? 'checked' : ''} /></label>
    <p id="gstats" style="font-family:'IBM Plex Mono',monospace;font-size:12px;color:#57606a"></p>`
  $('info').querySelectorAll<HTMLInputElement>('input[type=range]').forEach((inp) => {
    inp.oninput = () => {
      ;(G as any)[inp.dataset.k!] = Number(inp.value)
      inp.nextElementSibling!.textContent = inp.value
      buildGallery()
    }
  })
  $<HTMLInputElement>('ground').onchange = (ev) => {
    G.round = (ev.target as HTMLInputElement).checked
    buildGallery()
  }
  buildGallery()
  fitTo(gallery!, 0.5)
  status('Bend gallery')
}
$('gallery').onclick = () => openGallery()

// Public Revit-exported sample (see samples/README.md). Building first, so the
// ducts are placed in its coordinates.
const DEMO_BUILDING = '/samples/Ifc4_Revit_ARC.ifc'
const DEMO_SHIFT = { x: -25200, y: -11000 }
$('demo').onclick = async () => {
  status('Downloading sample building…')
  const bytes = new Uint8Array(await (await fetch(DEMO_BUILDING)).arrayBuffer())
  status(`Loading sample building (${(bytes.length / 1e6).toFixed(1)} MB)…`)
  const tBuilding = await loadIfc('building', bytes)
  await showDrawing(sampleDrawing(DEMO_SHIFT), { ceilingMm: 2400 })
  ghostBuilding = true
  await ghost()
  await fitTo(fragments.list.get(DUCTS)!.object, 0.9)
  status(`Building ${(bytes.length / 1e6).toFixed(1)} MB in ${tBuilding.toFixed(0)} ms · ${$('status').textContent}`)
}

const readFile = (input: HTMLInputElement) => input.files?.[0]

$('sample').onclick = () => showDrawing(sampleDrawing())
$<HTMLInputElement>('project').onchange = async (ev) => {
  const f = readFile(ev.target as HTMLInputElement)
  if (!f) return
  const json = JSON.parse(await f.text())
  await showDrawing(parseDrawing(json.drawing ?? json))
}
$<HTMLInputElement>('building').onchange = async (ev) => {
  const f = readFile(ev.target as HTMLInputElement)
  if (!f) return
  status(`Loading ${f.name}…`)
  const ms = await loadIfc(f.name, new Uint8Array(await f.arrayBuffer()))
  status(`${f.name}: ${(f.size / 1e6).toFixed(1)} MB loaded in ${ms.toFixed(0)} ms`)
}
$('download').onclick = () => {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([lastIfc], { type: 'application/x-step' }))
  a.download = 'ductdesign.ifc'
  a.click()
}

// ── Picking: show the BIM data behind what was clicked ─────────────────────
const highlight = { color: new THREE.Color('#d97706'), opacity: 1, transparent: false, renderedFaces: 0 } as any
$('viewer').addEventListener('click', async (ev) => {
  if (gallery) return
  const canvas = world.renderer!.three.domElement
  // Ask every loaded model (ducts, building) and keep the nearest hit.
  let best: { model: any; localId: number; distance: number } | null = null
  for (const model of fragments.list.values()) {
    // Fragments raycast takes the mouse in client pixels.
    const hit = await model.raycast({ camera: world.camera.three, mouse: new THREE.Vector2(ev.clientX, ev.clientY), dom: canvas })
    if (hit && (!best || hit.distance < best.distance)) best = { model, localId: hit.localId, distance: hit.distance }
  }
  await fragments.resetHighlight()
  await ghost()
  if (!best) return
  await fragments.highlight(highlight, { [best.model.modelId]: new Set([best.localId]) })
  const [data] = await best.model.getItemsData([best.localId], {
    attributesDefault: true,
    relations: { IsDefinedBy: { attributes: true, relations: true }, DefinesOccurrence: { attributes: false, relations: false } },
    relationsDefault: { attributes: false, relations: false },
  })
  $('info').innerHTML = renderItem(data)
  fragments.core.update(true)
})

const val = (v: any) => (v && typeof v === 'object' && 'value' in v ? v.value : v)
function renderItem(data: any): string {
  const rows = (o: Record<string, any>) =>
    Object.entries(o)
      .filter(([k, v]) => !Array.isArray(v) && !['_localId', '_guid', '_category'].includes(k) && val(v) != null)
      .map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(String(val(v)))}</td></tr>`)
      .join('')
  let html = `<h2>${esc(String(val(data._category) ?? 'Item'))}</h2><table>${rows(data)}</table>`
  for (const pset of data.IsDefinedBy ?? []) {
    html += `<div class="pset">${esc(String(val(pset.Name)))}</div><table>`
    for (const p of pset.HasProperties ?? []) html += `<tr><td>${esc(String(val(p.Name)))}</td><td>${esc(fmt(val(p.NominalValue)))}</td></tr>`
    html += '</table>'
  }
  return html
}
const fmt = (v: unknown) => (typeof v === 'number' ? String(Math.round(v * 1000) / 1000) : String(v))
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)

showDrawing(sampleDrawing())
