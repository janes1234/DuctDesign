// Editing a set of drawing elements at once: what is picked, moving, deleting,
// copying and pasting it, and picking by a box. Pure functions over the Drawing.
import { keepAhuOn, newId, type Drawing, type DuctRun, type Pt } from './drawing'

/** One picked element of the drawing. Sections stand for their duct runs. */
export interface Item {
  kind: 'duct' | 'diffuser' | 'damper' | 'ahu'
  id: string
}

export const itemKey = (i: Item) => `${i.kind}:${i.id}`

/** Picked items with duplicates dropped, first occurrence kept. */
export function uniqueItems(items: Item[]): Item[] {
  const seen = new Set<string>()
  return items.filter((i) => !seen.has(itemKey(i)) && seen.add(itemKey(i)))
}

/** Items that still exist in the drawing. */
export function liveItems(d: Drawing, items: Item[]): Item[] {
  return items.filter((i) =>
    i.kind === 'duct' ? d.ducts.some((r) => r.id === i.id)
    : i.kind === 'diffuser' ? d.diffusers.some((f) => f.id === i.id)
    : i.kind === 'damper' ? d.dampers.some((f) => f.id === i.id)
    : !!d.ahu,
  )
}

/** Moves the items by (dx, dy) mm. An AHU on a moved duct's end moves with it. */
export function moveItems(d: Drawing, items: Item[], dx: number, dy: number): Drawing {
  const has = new Set(items.map(itemKey))
  const mv = (p: Pt) => ({ x: p.x + dx, y: p.y + dy })
  const next: Drawing = {
    ...d,
    ducts: d.ducts.map((r) => (has.has(`duct:${r.id}`) ? { ...r, points: r.points.map(mv) } : r)),
    diffusers: d.diffusers.map((f) => (has.has(`diffuser:${f.id}`) ? { ...f, at: mv(f.at) } : f)),
    dampers: d.dampers.map((f) => (has.has(`damper:${f.id}`) ? { ...f, at: mv(f.at) } : f)),
    ahu: d.ahu && has.has('ahu:ahu') ? mv(d.ahu) : d.ahu,
  }
  return has.has('ahu:ahu') ? next : keepAhuOn(d, next)
}

export function deleteItems(d: Drawing, items: Item[]): Drawing {
  const has = new Set(items.map(itemKey))
  return {
    ...d,
    ducts: d.ducts.filter((r) => !has.has(`duct:${r.id}`)),
    diffusers: d.diffusers.filter((f) => !has.has(`diffuser:${f.id}`)),
    dampers: d.dampers.filter((f) => !has.has(`damper:${f.id}`)),
    ahu: has.has('ahu:ahu') ? null : d.ahu,
  }
}

/** What Ctrl+C holds: copies of the elements, and the point they were copied relative to. */
export interface Clip {
  ducts: DuctRun[]
  diffusers: Drawing['diffusers']
  dampers: Drawing['dampers']
  anchor: Pt
}

/** Copies the items. The AHU is not copied: a system has one. Null if nothing copyable. */
export function copyItems(d: Drawing, items: Item[], anchor?: Pt): Clip | null {
  const has = new Set(items.map(itemKey))
  const clip = {
    ducts: d.ducts.filter((r) => has.has(`duct:${r.id}`)),
    diffusers: d.diffusers.filter((f) => has.has(`diffuser:${f.id}`)),
    dampers: d.dampers.filter((f) => has.has(`damper:${f.id}`)),
  }
  const pts = [...clip.ducts.flatMap((r) => r.points), ...clip.diffusers.map((f) => f.at), ...clip.dampers.map((f) => f.at)]
  if (!pts.length) return null
  // Copied relative to the cursor if given, else the middle of what was copied.
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y)
  const mid = { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 }
  return { ...clip, anchor: anchor ?? mid }
}

/** Pastes a clip with its anchor at `at`: new ids, and the pasted items to pick. */
export function pasteClip(d: Drawing, clip: Clip, at: Pt): { drawing: Drawing; items: Item[] } {
  const dx = at.x - clip.anchor.x, dy = at.y - clip.anchor.y
  const mv = (p: Pt) => ({ x: p.x + dx, y: p.y + dy })
  const ducts = clip.ducts.map((r) => ({ ...r, id: newId('d'), points: r.points.map(mv) }))
  const diffusers = clip.diffusers.map((f) => ({ ...f, id: newId('f'), at: mv(f.at) }))
  const dampers = clip.dampers.map((f) => ({ ...f, id: newId('p'), at: mv(f.at) }))
  return {
    drawing: { ...d, ducts: [...d.ducts, ...ducts], diffusers: [...d.diffusers, ...diffusers], dampers: [...d.dampers, ...dampers] },
    items: [
      ...ducts.map((r) => ({ kind: 'duct' as const, id: r.id })),
      ...diffusers.map((f) => ({ kind: 'diffuser' as const, id: f.id })),
      ...dampers.map((f) => ({ kind: 'damper' as const, id: f.id })),
    ],
  }
}

/** An axis-aligned box in world mm. */
export interface Box {
  x0: number
  y0: number
  x1: number
  y1: number
}

/**
 * Items picked by a box, the AutoCAD way. Window (dragged left to right): only what lies
 * wholly inside. Crossing (right to left): anything inside or touching the box.
 */
export function itemsInBox(d: Drawing, box: Box, crossing: boolean): Item[] {
  const b = { x0: Math.min(box.x0, box.x1), x1: Math.max(box.x0, box.x1), y0: Math.min(box.y0, box.y1), y1: Math.max(box.y0, box.y1) }
  const inside = (p: Pt) => p.x >= b.x0 && p.x <= b.x1 && p.y >= b.y0 && p.y <= b.y1
  const out: Item[] = []
  for (const r of d.ducts) {
    const hit = crossing ? r.points.some(inside) || r.points.some((p, i) => i > 0 && segmentHitsBox(r.points[i - 1], p, b)) : r.points.every(inside)
    if (hit) out.push({ kind: 'duct', id: r.id })
  }
  for (const f of d.diffusers) if (inside(f.at)) out.push({ kind: 'diffuser', id: f.id })
  for (const f of d.dampers) if (inside(f.at)) out.push({ kind: 'damper', id: f.id })
  if (d.ahu && inside(d.ahu)) out.push({ kind: 'ahu', id: 'ahu' })
  return out
}

/** Whether segment a-b crosses the box (Liang–Barsky clip). */
function segmentHitsBox(a: Pt, b: Pt, box: Box): boolean {
  let t0 = 0, t1 = 1
  const dx = b.x - a.x, dy = b.y - a.y
  const clip = (p: number, q: number) => {
    if (p === 0) return q >= 0
    const r = q / p
    if (p < 0) {
      if (r > t1) return false
      if (r > t0) t0 = r
    } else {
      if (r < t0) return false
      if (r < t1) t1 = r
    }
    return true
  }
  return clip(-dx, a.x - box.x0) && clip(dx, box.x1 - a.x) && clip(-dy, a.y - box.y0) && clip(dy, box.y1 - a.y) && t0 <= t1
}
