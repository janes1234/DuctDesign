// The Trace tab: import a floor plan (DXF), then draw duct runs, diffusers and
// the AHU on it. Modelled on AutoCAD: one-key tools, object snaps, ortho, typed
// lengths, Esc cancels, Enter commits.
//
// Speed rules: pointer movement never re-renders React. Cursor, snapping, the
// rubber band and the HUD go through refs and one requestAnimationFrame paint.
// The plan is drawn by WebGL and only redrawn when the view or layers change.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { SystemResult } from 'duct-engine'
import type { Plan } from './dxf'
import { PlanRenderer, hexToRgba, type View } from './PlanRenderer'
import { SnapIndex, closestOnSegment, type Snap } from './snap'
import { paintOverlay, type DiffuserInfo, type Palette, type SectionMark, type Selection } from './overlay'
import { cachedPlan, loadPlan, memoryPlan, planRef } from './planStore'
import { DEFAULT_DIFFUSER_MM, ahuCorners, newId, runSize, type Drawing, type Pt } from './drawing'
import type { NetworkResult } from './network'
import { NumberInput } from '../components/NumberInput'
import { FittingsEditor } from '../components/FittingsEditor'
import { LoadingScreen } from '../components/LoadingScreen'
import { setFittings, updateSection, type EditorInput } from '../model'
import './TraceView.css'

type Tool = 'select' | 'duct' | 'diffuser' | 'ahu' | 'measure'

const TOOLS: { id: Tool; key: string; label: string; icon: string; about: string }[] = [
  {
    id: 'select',
    key: 'V',
    label: 'Select',
    icon: 'M5 3l10 6-4.5 1.5L13 16l-2 1-2.5-5.5L5 14z',
    about: 'Pick a duct section, diffuser or the AHU to edit it. Drag it, or nudge with the arrow keys (100 mm, Shift 1 m); Delete removes it.',
  },
  {
    id: 'duct',
    key: 'D',
    label: 'Duct run',
    icon: 'M3 15h6V7h8',
    about: 'Click along the duct centreline; Enter finishes. Start a new run where the size changes.',
  },
  {
    id: 'diffuser',
    key: 'F',
    label: 'Diffuser',
    icon: 'M4 4h12v12H4zM4 4l12 12M16 4L4 16',
    about: 'Click on a duct to place one. Type the airflow in l/s first to change it.',
  },
  {
    id: 'ahu',
    key: 'A',
    label: 'AHU / fan start',
    icon: 'M5 5h10v10H5z',
    about: 'Click the end of the duct the air comes from. The main run starts here.',
  },
  {
    id: 'measure',
    key: 'M',
    label: 'Measure',
    icon: 'M3 13L13 3l4 4L7 17zM6 10l2 2M9 7l2 2M12 4l1 1',
    about: 'Click two points to measure the distance between them.',
  },
]
const FIT_ICON = 'M3 7V3h4M13 3h4v4M17 13v4h-4M7 17H3v-4'
const RAIL_KEY = 'duct-design:rail-open'
/** Movement (px) before a press on a selected object becomes a drag. */
const DRAG_PX = 3
const TOOL_BY_KEY = new Map(TOOLS.map((t) => [t.key.toLowerCase(), t.id]))

const HINTS: Record<Tool, string> = {
  select: 'Click a duct, diffuser or the AHU to select it · drag or arrow keys to move it (Shift: 1 m) · Delete removes it · right-drag to move around',
  duct: 'Click to start a duct run · end a run and start a new one where the duct size changes',
  diffuser: 'Click on a duct to place a diffuser · type l/s then Enter to set the airflow',
  ahu: 'Click where the main run starts (AHU / fan connection)',
  measure: 'Click two points to measure',
}

const SNAP_PX = 10
const MIN_SCALE = 0.0005 // px per mm
const MAX_SCALE = 20

interface Props {
  /** False while another tab is showing: the view stays mounted but ignores the keyboard. */
  active: boolean
  drawing: Drawing
  onChange: (d: Drawing) => void
  /** The Sheet's system, for section labels, results and editing sizes on the plan. */
  input: EditorInput
  result: SystemResult | null
  /** True when the Sheet's sections are built from this drawing. */
  linked: boolean
  network: NetworkResult
  onInputChange: (input: EditorInput) => void
  /** Build the Sheet from the drawing (first time). */
  onLink: () => void
  /** Section selected in either tab (shared with the Sheet). */
  selectedSection: string | null
  onSelectSection: (id: string | null) => void
}


const fmtM = (mm: number) => (mm / 1000).toFixed(2)

/** Point inside a convex or simple polygon (ray casting). */
function insidePoly(p: Pt, poly: Pt[]) {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j]
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside
  }
  return inside
}
const isTyping = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)

function readPalette(): Palette {
  const cs = getComputedStyle(document.documentElement)
  const v = (n: string) => cs.getPropertyValue(n).trim()
  return {
    ink: v('--ink'),
    inkMuted: v('--ink-muted'),
    accent: v('--accent'),
    surface: v('--surface'),
    paper: v('--paper'),
    mono: v('--font-mono') || 'monospace',
    good: v('--stamp'),
    bad: v('--redline'),
  }
}

export function TraceView({ active, drawing, onChange, input, result, linked, network, onInputChange, onLink, selectedSection, onSelectSection }: Props) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const planCanvas = useRef<HTMLCanvasElement>(null)
  const overlayCanvas = useRef<HTMLCanvasElement>(null)
  const hudRef = useRef<HTMLDivElement>(null)
  const coordsRef = useRef<HTMLSpanElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  // A plan already in memory shows on the first frame: switching tabs is instant.
  const [plan, setPlan] = useState<Plan | null>(() => memoryPlan(drawing.plan))
  const [dragOver, setDragOver] = useState(false)
  const [fittingsOpen, setFittingsOpen] = useState(false)
  const [railOpen, setRailOpen] = useState(() => localStorage.getItem(RAIL_KEY) === 'true')
  useEffect(() => localStorage.setItem(RAIL_KEY, String(railOpen)), [railOpen])
  const [load, setLoad] = useState<{ state: 'idle' | 'loading' | 'error' | 'missing'; msg?: string }>({ state: 'idle' })
  const [tool, setTool] = useState<Tool>('select')
  // Ducts, diffusers and the AHU are selected here; sections are selected in App so both tabs agree.
  const [localSelection, setSelection] = useState<Selection>(null)
  /** Duct run last clicked on a section: what "Delete duct run" removes. */
  const [lastRun, setLastRun] = useState<string | null>(null)
  const [ortho, setOrtho] = useState(true)
  const [snapOn, setSnapOn] = useState(true)
  const [typed, setTyped] = useState('')
  const [lastQ, setLastQ] = useState(150)
  const [draftCount, setDraftCount] = useState(0)
  const [message, setMessage] = useState<string | null>(null)
  // Checked once up front; a page without WebGL shows a message instead of the plan.
  const [webglError] = useState<string | null>(() =>
    document.createElement('canvas').getContext('webgl') ? null : 'WebGL is not available in this browser.',
  )

  // Mutable state read by event handlers and the paint loop.
  const view = useRef<View>({ cx: 0, cy: 0, scale: 0.02 })
  const draft = useRef<Pt[]>([])
  /** Id of the run being drawn, once it has two points (it is saved from then on). */
  const draftRun = useRef<string | null>(null)
  const measureFrom = useRef<Pt | null>(null)
  const cursor = useRef<Snap | null>(null)
  const cursorPx = useRef<{ x: number; y: number } | null>(null)
  const renderer = useRef<PlanRenderer | null>(null)
  const palette = useRef<Palette>(readPalette())
  const frame = useRef(0)
  const planDirty = useRef(true)
  const panning = useRef<{ x: number; y: number } | null>(null)
  /** Dragging a selected object (Select tool): starts after DRAG_PX of movement. */
  const dragging = useRef<{
    target: { kind: 'diffuser' | 'ahu' | 'run'; id: string }
    grab: Pt
    base: Drawing
    startPx: { x: number; y: number }
    started: boolean
  } | null>(null)
  const spaceDown = useRef(false)
  /** A fit asked for while the view was hidden (zero size); done when it becomes visible. */
  const pendingFit = useRef(false)
  const shiftDown = useRef(false)
  const undoStack = useRef<Drawing[]>([])
  const redoStack = useRef<Drawing[]>([])

  const origin = useMemo<Pt>(() => plan?.origin ?? { x: 0, y: 0 }, [plan])
  const snapIndex = useMemo(() => new SnapIndex(plan), [plan])
  // Every layer shows, except those switched off or frozen in the drawing file itself.
  const visibleSet = useMemo(() => new Set((plan?.layers ?? []).filter((l) => !l.hiddenInFile).map((l) => l.name)), [plan])

  const selection = useMemo<Selection>(() => {
    if (!selectedSection) return localSelection
    const src = input.sections.find((s) => s.id === selectedSection)?.source
    if (!src) return localSelection
    const runId = lastRun && src.runIds.includes(lastRun) ? lastRun : src.runIds[0]
    return { kind: 'section', id: selectedSection, runId }
  }, [selectedSection, localSelection, input.sections, lastRun])

  // Linked to the Sheet: section paths for labels and picking, Ps beside each diffuser.
  const sectionMarks = useMemo<SectionMark[]>(
    () =>
      linked
        ? input.sections.filter((s) => s.source).map((s) => ({ id: s.id, points: s.source!.points, widthMm: s.widthMm, runIds: s.source!.runIds }))
        : [],
    [linked, input.sections],
  )
  const diffuserInfo = useMemo(() => {
    const map = new Map<string, DiffuserInfo>()
    if (!linked || !result) return map
    const byId = new Map(result.sections.map((r) => [r.id, r]))
    for (const s of input.sections) {
      const r = byId.get(s.id)
      if (!r || !s.source) continue
      for (const id of s.source.diffuserIds) map.set(id, { ps: r.staticPressurePa, ok: r.psInBand })
    }
    return map
  }, [linked, result, input.sections])

  // Everything handlers need, refreshed after every render so they never go stale.
  // A layout effect declared first runs before the effects below and before paint.
  const live = useRef({ active, drawing, onChange, tool, selection, ortho, snapOn, typed, lastQ, origin, snapIndex, visibleSet, plan, sectionMarks, diffuserInfo, linked, onSelectSection })
  useLayoutEffect(() => {
    live.current = { active, drawing, onChange, tool, selection, ortho, snapOn, typed, lastQ, origin, snapIndex, visibleSet, plan, sectionMarks, diffuserInfo, linked, onSelectSection }
  })

  // ---- painting -----------------------------------------------------------

  /** The small label next to the cursor: length and angle while drawing, l/s for diffusers. */
  function paintHud() {
    const hud = hudRef.current
    if (!hud) return
    const L = live.current
    const c = cursor.current, px = cursorPx.current
    const from = draft.current.length ? draft.current[draft.current.length - 1] : measureFrom.current
    let text = ''
    if (c && px && from) {
      const dx = c.x + L.origin.x - from.x, dy = c.y + L.origin.y - from.y
      const ang = ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360
      text = L.typed ? `${L.typed} m ⏎` : `${fmtM(Math.hypot(dx, dy))} m  ${ang.toFixed(0)}°`
    } else if (c && px && L.tool === 'diffuser') {
      text = `${L.typed || L.lastQ} l/s${L.typed ? ' ⏎' : ''}`
    }
    hud.textContent = text
    hud.style.visibility = text ? 'visible' : 'hidden'
    if (px) hud.style.transform = `translate(${px.x + 16}px, ${px.y + 16}px)`
  }

  const paint = useCallback(() => {
    frame.current = 0
    const wrap = wrapRef.current, oc = overlayCanvas.current
    if (!wrap || !oc) return
    const w = wrap.clientWidth, h = wrap.clientHeight
    const dpr = window.devicePixelRatio || 1
    const L = live.current
    if (planDirty.current && renderer.current) {
      renderer.current.resize(w, h, dpr)
      renderer.current.draw(view.current, (n) => L.visibleSet.has(n), hexToRgba(palette.current.inkMuted, 0.85))
      planDirty.current = false
    }
    const W = Math.round(w * dpr), H = Math.round(h * dpr)
    if (oc.width !== W || oc.height !== H) {
      oc.width = W
      oc.height = H
    }
    paintOverlay(oc.getContext('2d')!, w, h, dpr, {
      view: view.current,
      origin: L.origin,
      drawing: L.drawing,
      selection: L.selection,
      draft: draft.current,
      measureFrom: measureFrom.current,
      cursor: cursor.current,
      palette: palette.current,
      sections: L.sectionMarks,
      diffuserInfo: L.diffuserInfo,
    })
    paintHud()
  }, [])

  /** Schedules one paint on the next frame; `plan` also redraws the WebGL layer. */
  const invalidate = useCallback(
    (planToo = false) => {
      if (planToo) planDirty.current = true
      if (!frame.current) frame.current = requestAnimationFrame(paint)
    },
    [paint],
  )

  // ---- renderer setup, resize, theme --------------------------------------

  useLayoutEffect(() => {
    try {
      renderer.current = new PlanRenderer(planCanvas.current!)
      renderer.current.setPlan(live.current.plan)
    } catch (e) {
      console.error('Plan renderer failed to start', e)
    }
    const ro = new ResizeObserver(() => invalidate(true))
    ro.observe(wrapRef.current!)
    const onTheme = () => {
      palette.current = readPalette()
      invalidate(true)
    }
    const mo = new MutationObserver(onTheme)
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    const mq = matchMedia('(prefers-color-scheme: dark)')
    mq.addEventListener('change', onTheme)
    return () => {
      ro.disconnect()
      mo.disconnect()
      mq.removeEventListener('change', onTheme)
      cancelAnimationFrame(frame.current)
      frame.current = 0
      renderer.current?.dispose()
      renderer.current = null
    }
  }, [invalidate])

  // Upload a newly loaded plan to the GPU once.
  useEffect(() => {
    renderer.current?.setPlan(plan)
    invalidate(true)
  }, [plan, invalidate])

  // Repaint when React-owned inputs to the picture change.
  useEffect(() => invalidate(true), [visibleSet, invalidate])
  useEffect(() => invalidate(), [drawing, selection, typed, lastQ, tool, sectionMarks, diffuserInfo, invalidate])

  // ---- view ---------------------------------------------------------------

  const fitExtents = useCallback(() => {
    const wrap = wrapRef.current
    if (!wrap) return
    const L = live.current
    let b = L.plan?.bounds
    if (!b) {
      const pts = [...L.drawing.ducts.flatMap((r) => r.points), ...L.drawing.diffusers.map((d) => d.at), ...(L.drawing.ahu ? [L.drawing.ahu] : [])]
      if (!pts.length) return
      const xs = pts.map((p) => p.x - L.origin.x), ys = pts.map((p) => p.y - L.origin.y)
      b = { minX: Math.min(...xs) - 2000, minY: Math.min(...ys) - 2000, maxX: Math.max(...xs) + 2000, maxY: Math.max(...ys) + 2000 }
    }
    const w = wrap.clientWidth, h = wrap.clientHeight
    if (!w || !h) {
      pendingFit.current = true
      return
    }
    pendingFit.current = false
    const scale = Math.min(w / Math.max(1, b.maxX - b.minX), h / Math.max(1, b.maxY - b.minY)) * 0.92
    view.current = { cx: (b.minX + b.maxX) / 2, cy: (b.minY + b.maxY) / 2, scale: Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale)) }
    invalidate(true)
  }, [invalidate])

  // Finish a fit that was asked for while the view was hidden.
  useEffect(() => {
    const ro = new ResizeObserver(() => {
      if (pendingFit.current) fitExtents()
    })
    ro.observe(wrapRef.current!)
    return () => ro.disconnect()
  }, [fitExtents])

  const toRel = (px: number, py: number): Pt => {
    const wrap = wrapRef.current!
    const v = view.current
    return { x: v.cx + (px - wrap.clientWidth / 2) / v.scale, y: v.cy - (py - wrap.clientHeight / 2) / v.scale }
  }

  // ---- plan loading -------------------------------------------------------

  const importFile = useCallback(
    async (file: File) => {
      if (!/\.dxf$/i.test(file.name)) {
        setLoad({
          state: 'error',
          msg: /\.dwg$/i.test(file.name)
            ? `${file.name} is a DWG. Save it as DXF first (AutoCAD: SAVEAS → DXF, or the free ODA File Converter).`
            : `${file.name} is not a DXF file.`,
        })
        return
      }
      setLoad({ state: 'loading', msg: `Reading ${file.name}…` })
      try {
        const p = await loadPlan(file)
        setPlan(p)
        setLoad({ state: 'idle' })
        const L = live.current
        L.onChange({ ...L.drawing, plan: planRef(file) })
        requestAnimationFrame(fitExtents)
      } catch (e) {
        setLoad({ state: 'error', msg: (e as Error).message })
      }
    },
    [fitExtents],
  )

  // On opening the tab: restore the plan from the browser cache if this drawing has one.
  useEffect(() => {
    const ref = live.current.drawing.plan
    if (!ref || live.current.plan) {
      requestAnimationFrame(fitExtents)
      return
    }
    let cancelled = false
    setLoad({ state: 'loading', msg: `Opening ${ref.name}…` })
    cachedPlan(ref).then((p) => {
      if (cancelled) return
      if (p) {
        setPlan(p)
        setLoad({ state: 'idle' })
        requestAnimationFrame(fitExtents)
      } else setLoad({ state: 'missing', msg: `Import ${ref.name} again to see the plan under this drawing.` })
    })
    return () => {
      cancelled = true
    }
  }, [fitExtents])

  // ---- editing ------------------------------------------------------------

  const commit = useCallback((next: Drawing) => {
    undoStack.current.push(live.current.drawing)
    if (undoStack.current.length > 200) undoStack.current.shift()
    redoStack.current = []
    live.current.onChange(next)
  }, [])

  /**
   * Adds a point to the run being drawn. The run is saved from its second point
   * on, and every point is its own undo step: Ctrl+Z takes back one segment.
   */
  const addDraftPoint = useCallback(
    (p: Pt) => {
      const last = draft.current[draft.current.length - 1]
      if (last && Math.hypot(last.x - p.x, last.y - p.y) < 1) return // double-click lands twice
      const pts = [...draft.current, p]
      draft.current = pts
      setDraftCount(pts.length)
      if (pts.length < 2) return
      const d = live.current.drawing
      if (!draftRun.current) {
        draftRun.current = newId('d')
        commit({ ...d, ducts: [...d.ducts, { id: draftRun.current, points: pts }] })
      } else {
        const id = draftRun.current
        commit({ ...d, ducts: d.ducts.map((r) => (r.id === id ? { ...r, points: pts } : r)) })
      }
    },
    [commit],
  )

  /** Ends the run being drawn. Its points are already saved, one undo step each. */
  const finishRun = useCallback(() => {
    draft.current = []
    draftRun.current = null
    setDraftCount(0)
    invalidate()
  }, [invalidate])

  /** After undo/redo while drawing: carry on from the run as it now is. */
  const syncDraft = useCallback(() => {
    const id = draftRun.current
    if (!id && draft.current.length !== 1) return
    const run = id ? live.current.drawing.ducts.find((r) => r.id === id) : undefined
    if (run) draft.current = run.points
    else {
      // Undone past the second point: keep drawing from the first.
      draft.current = draft.current.slice(0, 1)
      draftRun.current = null
    }
    setDraftCount(draft.current.length)
    invalidate()
  }, [invalidate])

  const deleteSelection = useCallback(() => {
    const { selection: sel, drawing: d } = live.current
    if (!sel) return
    if (sel.kind === 'duct') commit({ ...d, ducts: d.ducts.filter((r) => r.id !== sel.id) })
    // A selected section stands for the duct run that was clicked.
    if (sel.kind === 'section') commit({ ...d, ducts: d.ducts.filter((r) => r.id !== sel.runId) })
    if (sel.kind === 'diffuser') commit({ ...d, diffusers: d.diffusers.filter((f) => f.id !== sel.id) })
    if (sel.kind === 'ahu') commit({ ...d, ahu: null })
    setSelection(null)
    live.current.onSelectSection(null)
  }, [commit])

  /** Moves the selected object; a burst of nudges to the same object is one undo step. */
  const lastNudge = useRef<{ key: string; t: number } | null>(null)
  const nudge = useCallback(
    (dx: number, dy: number) => {
      const { selection: sel, drawing: d } = live.current
      if (!sel) return
      const mv = (p: Pt) => ({ x: p.x + dx, y: p.y + dy })
      const runId = sel.kind === 'section' ? sel.runId : sel.kind === 'duct' ? sel.id : null
      const next: Drawing =
        sel.kind === 'diffuser'
          ? { ...d, diffusers: d.diffusers.map((f) => (f.id === sel.id ? { ...f, at: mv(f.at) } : f)) }
          : sel.kind === 'ahu'
            ? { ...d, ahu: d.ahu && mv(d.ahu) }
            : { ...d, ducts: d.ducts.map((r) => (r.id === runId ? { ...r, points: r.points.map(mv) } : r)) }
      const key = `${sel.kind}:${runId ?? sel.id}`
      const now = performance.now()
      if (lastNudge.current?.key === key && now - lastNudge.current.t < 800) live.current.onChange(next)
      else commit(next)
      lastNudge.current = { key, t: now }
    },
    [commit],
  )

  const undo = useCallback(() => {
    const prev = undoStack.current.pop()
    if (!prev) return
    redoStack.current.push(live.current.drawing)
    live.current.onChange(prev)
    live.current.drawing = prev
    setSelection(null)
    syncDraft()
  }, [syncDraft])

  const redo = useCallback(() => {
    const next = redoStack.current.pop()
    if (!next) return
    undoStack.current.push(live.current.drawing)
    live.current.onChange(next)
    live.current.drawing = next
    syncDraft()
  }, [syncDraft])

  const switchTool = useCallback(
    (t: Tool) => {
      if (draft.current.length) finishRun()
      measureFrom.current = null
      setTyped('')
      setMessage(null)
      setTool(t)
      if (t !== 'select') setSelection(null)
    },
    [finishRun],
  )

  // ---- cursor and snapping ------------------------------------------------

  /** Where a click at (px, py) lands: object snap, then ortho, then free. */
  /** What snapping should ignore: the object being dragged. */
  type Skip = { ahu?: boolean; runId?: string }
  const resolveCursor = useCallback((px: number, py: number, skip: Skip = {}): Snap => {
    const L = live.current
    const p = toRel(px, py)
    const tol = SNAP_PX / view.current.scale
    if (L.snapOn) {
      // The user's own points first: they are what new ducts connect to.
      let best: Snap | null = null
      let bestD = tol * tol
      const consider = (q: Pt, kind: Snap['kind']) => {
        const x = q.x - L.origin.x, y = q.y - L.origin.y
        const d = (x - p.x) ** 2 + (y - p.y) ** 2
        if (d < bestD) {
          bestD = d
          best = { x, y, kind }
        }
      }
      for (const r of L.drawing.ducts) if (r.id !== skip.runId) for (const q of r.points) consider(q, 'end')
      for (const q of draft.current) consider(q, 'end')
      if (L.drawing.ahu && !skip.ahu) consider(L.drawing.ahu, 'end')
      if (best) return best
      const fromPlan = L.snapIndex.query(p.x, p.y, tol, (n) => L.visibleSet.has(n))
      if (fromPlan) return fromPlan
      // On a duct: for tees and for placing diffusers.
      let on: Snap | null = null
      let onD = tol * tol
      for (const r of L.drawing.ducts) {
        if (r.id === skip.runId) continue
        for (let i = 0; i + 1 < r.points.length; i++) {
          const a = r.points[i], b = r.points[i + 1]
          const c = closestOnSegment(p.x, p.y, a.x - L.origin.x, a.y - L.origin.y, b.x - L.origin.x, b.y - L.origin.y)
          if (c.d2 < onD) {
            onD = c.d2
            on = { x: c.x, y: c.y, kind: 'on' }
          }
        }
      }
      if (on) return on
    }
    // Ortho (Shift flips it) relative to the last point.
    const from = draft.current.length ? draft.current[draft.current.length - 1] : measureFrom.current
    if (from && L.ortho !== shiftDown.current) {
      const fx = from.x - L.origin.x, fy = from.y - L.origin.y
      return Math.abs(p.x - fx) >= Math.abs(p.y - fy) ? { x: p.x, y: fy, kind: 'ortho' } : { x: fx, y: p.y, kind: 'ortho' }
    }
    return { ...p, kind: 'free' }
  }, [])

  const updateCursor = useCallback(
    (px: number, py: number) => {
      cursorPx.current = { x: px, y: py }
      cursor.current = resolveCursor(px, py)
      const o = live.current.origin
      if (coordsRef.current) {
        const c = cursor.current
        coordsRef.current.textContent = `X ${fmtM(c.x + o.x)}  Y ${fmtM(c.y + o.y)} m`
      }
      invalidate()
    },
    [resolveCursor, invalidate],
  )

  /** Picks the drawing element under a screen point. */
  const hitTest = (px: number, py: number): Selection => {
    const L = live.current
    const p = toRel(px, py)
    const tol = 8 / view.current.scale
    // Hits follow real sizes: anywhere on a diffuser face, the AHU footprint or a duct band.
    const w = { x: p.x + L.origin.x, y: p.y + L.origin.y }
    const diff = L.drawing.diffusers.find((d) => {
      const h = Math.max(6 / view.current.scale, (d.sizeMm ?? DEFAULT_DIFFUSER_MM) / 2)
      return Math.abs(d.at.x - w.x) <= h && Math.abs(d.at.y - w.y) <= h
    })
    if (diff) return { kind: 'diffuser', id: diff.id }
    const ahu = ahuCorners(L.drawing)
    if (ahu && (insidePoly(w, ahu) || Math.hypot(L.drawing.ahu!.x - w.x, L.drawing.ahu!.y - w.y) <= tol)) return { kind: 'ahu', id: 'ahu' }
    for (const r of L.drawing.ducts) {
      const secW = L.sectionMarks.find((m) => m.runIds.includes(r.id))?.widthMm
      const t = Math.max(tol, (secW ?? runSize(r).widthMm) / 2)
      for (let i = 0; i + 1 < r.points.length; i++) {
        const a = r.points[i], b = r.points[i + 1]
        if (closestOnSegment(p.x, p.y, a.x - L.origin.x, a.y - L.origin.y, b.x - L.origin.x, b.y - L.origin.y).d2 <= t * t) {
          // Linked: the click picks the section under it (sizes are edited per section).
          const sec = L.linked ? sectionAt(p, t) : null
          return sec ? { kind: 'section', id: sec, runId: r.id } : { kind: 'duct', id: r.id }
        }
      }
    }
    return null
  }

  /** Id of the section whose path passes within tol of p (plan-relative mm). */
  const sectionAt = (p: Pt, tol: number): string | null => {
    const L = live.current
    for (const m of L.sectionMarks) {
      const t = Math.max(tol, m.widthMm / 2)
      for (let i = 0; i + 1 < m.points.length; i++) {
        const a = m.points[i], b = m.points[i + 1]
        if (closestOnSegment(p.x, p.y, a.x - L.origin.x, a.y - L.origin.y, b.x - L.origin.x, b.y - L.origin.y).d2 <= t * t) return m.id
      }
    }
    return null
  }

  // ---- pointer ------------------------------------------------------------

  useEffect(() => {
    const el = overlayCanvas.current!
    const local = (e: { clientX: number; clientY: number }) => {
      const r = el.getBoundingClientRect()
      return { x: e.clientX - r.left, y: e.clientY - r.top }
    }

    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const { x, y } = local(e)
      const before = toRel(x, y)
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY
      const v = view.current
      v.scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, v.scale * Math.exp(-dy * 0.0015)))
      // Keep the point under the cursor fixed.
      const wrap = wrapRef.current!
      v.cx = before.x - (x - wrap.clientWidth / 2) / v.scale
      v.cy = before.y + (y - wrap.clientHeight / 2) / v.scale
      updateCursor(x, y)
      invalidate(true)
    }

    const onDown = (e: PointerEvent) => {
      const { x, y } = local(e)
      // Right, middle or Space+left drag moves the view; left is only ever a click.
      if (e.button === 2 || e.button === 1 || (e.button === 0 && spaceDown.current)) {
        e.preventDefault()
        panning.current = { x, y }
        el.setPointerCapture(e.pointerId)
        el.dataset.panning = 'true'
        return
      }
      if (e.button !== 0) return
      click(x, y, e.pointerId)
    }

    /** What a left click does, by tool. */
    const click = (x: number, y: number, pointerId: number) => {
      const L = live.current
      const c = resolveCursor(x, y)
      const world = { x: c.x + L.origin.x, y: c.y + L.origin.y }
      setMessage(null)
      switch (L.tool) {
        case 'select': {
          const hit = hitTest(x, y)
          if (hit?.kind === 'section') setLastRun(hit.runId)
          setSelection(hit?.kind === 'section' ? null : hit)
          L.onSelectSection(hit?.kind === 'section' ? hit.id : null)
          if (hit) {
            // Press on an object: a drag (past DRAG_PX) moves it.
            const target =
              hit.kind === 'diffuser' ? { kind: 'diffuser' as const, id: hit.id }
              : hit.kind === 'ahu' ? { kind: 'ahu' as const, id: 'ahu' }
              : { kind: 'run' as const, id: hit.kind === 'section' ? hit.runId : hit.id }
            const raw = toRel(x, y)
            dragging.current = { target, grab: { x: raw.x + L.origin.x, y: raw.y + L.origin.y }, base: L.drawing, startPx: { x, y }, started: false }
            el.setPointerCapture(pointerId)
          }
          break
        }
        case 'duct':
          addDraftPoint(world)
          setTyped('')
          break
        case 'diffuser': {
          const q = L.typed ? Number(L.typed) : L.lastQ
          if (!(q > 0)) break
          commit({ ...L.drawing, diffusers: [...L.drawing.diffusers, { id: newId('f'), at: world, qLps: q }] })
          if (L.typed) {
            setLastQ(q)
            setTyped('')
          }
          break
        }
        case 'ahu':
          commit({ ...L.drawing, ahu: world })
          setTool('select')
          setSelection({ kind: 'ahu', id: 'ahu' })
          break
        case 'measure':
          if (!measureFrom.current) measureFrom.current = world
          else {
            const d = Math.hypot(world.x - measureFrom.current.x, world.y - measureFrom.current.y)
            setMessage(`Distance ${fmtM(d)} m`)
            measureFrom.current = null
          }
          break
      }
      updateCursor(x, y)
    }

    const onMove = (e: PointerEvent) => {
      const { x, y } = local(e)
      const d = dragging.current
      if (d) {
        if (!d.started && Math.hypot(x - d.startPx.x, y - d.startPx.y) > DRAG_PX) {
          d.started = true
          // The whole drag is one undo step.
          undoStack.current.push(d.base)
          redoStack.current = []
        }
        if (d.started) {
          const L = live.current
          const skip = d.target.kind === 'ahu' ? { ahu: true } : d.target.kind === 'run' ? { runId: d.target.id } : {}
          const c = resolveCursor(x, y, skip)
          const to = { x: c.x + L.origin.x, y: c.y + L.origin.y }
          const b = d.base
          // Diffuser and AHU go to the snapped point; a run moves by the grab point's offset.
          const next: Drawing =
            d.target.kind === 'diffuser'
              ? { ...b, diffusers: b.diffusers.map((f) => (f.id === d.target.id ? { ...f, at: to } : f)) }
              : d.target.kind === 'ahu'
                ? { ...b, ahu: to }
                : {
                    ...b,
                    ducts: b.ducts.map((r) =>
                      r.id === d.target.id ? { ...r, points: r.points.map((q) => ({ x: q.x + to.x - d.grab.x, y: q.y + to.y - d.grab.y })) } : r,
                    ),
                  }
          L.onChange(next)
          cursorPx.current = { x, y }
          cursor.current = c
          invalidate()
          return
        }
      }
      // Select tool: show a move cursor over anything draggable.
      if (live.current.tool === 'select' && !panning.current) el.dataset.hover = hitTest(x, y) ? 'move' : ''
      if (panning.current) {
        const v = view.current
        v.cx -= (x - panning.current.x) / v.scale
        v.cy += (y - panning.current.y) / v.scale
        panning.current = { x, y }
        invalidate(true)
      }
      updateCursor(x, y)
    }

    const onUp = (e: PointerEvent) => {
      if (dragging.current) {
        dragging.current = null
        if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId)
      }
      if (panning.current) {
        panning.current = null
        if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId)
        delete el.dataset.panning
      }
    }

    const onLeave = () => {
      cursor.current = null
      cursorPx.current = null
      if (coordsRef.current) coordsRef.current.textContent = ''
      invalidate()
    }

    const onDbl = () => {
      if (live.current.tool === 'duct') finishRun()
    }

    el.addEventListener('wheel', onWheel, { passive: false })
    el.addEventListener('pointerdown', onDown)
    el.addEventListener('pointermove', onMove)
    el.addEventListener('pointerup', onUp)
    el.addEventListener('pointerleave', onLeave)
    el.addEventListener('dblclick', onDbl)
    const noMenu = (e: Event) => e.preventDefault()
    el.addEventListener('contextmenu', noMenu)
    return () => {
      el.removeEventListener('wheel', onWheel)
      el.removeEventListener('pointerdown', onDown)
      el.removeEventListener('pointermove', onMove)
      el.removeEventListener('pointerup', onUp)
      el.removeEventListener('pointerleave', onLeave)
      el.removeEventListener('dblclick', onDbl)
      el.removeEventListener('contextmenu', noMenu)
    }
    // toRel/hitTest only read refs, so they are safe to capture once.
  }, [addDraftPoint, commit, finishRun, invalidate, resolveCursor, updateCursor])

  // ---- keyboard -----------------------------------------------------------

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!live.current.active) return
      if (e.key === 'Shift') {
        shiftDown.current = e.type === 'keydown'
        if (cursorPx.current) updateCursor(cursorPx.current.x, cursorPx.current.y)
      }
      if (e.code === 'Space' && !isTyping(e.target)) {
        spaceDown.current = e.type === 'keydown'
        overlayCanvas.current!.dataset.space = spaceDown.current ? 'true' : ''
        e.preventDefault()
      }
      if (e.type !== 'keydown' || isTyping(e.target)) return
      const L = live.current
      const mod = e.ctrlKey || e.metaKey

      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        return e.shiftKey ? redo() : undo()
      }
      if (mod && e.key.toLowerCase() === 'y') return (e.preventDefault(), redo())
      if (mod) return

      // Typed value: a length (duct, measure) or an airflow (diffuser).
      const typing = L.tool === 'diffuser' || draft.current.length > 0
      if (typing && /^[0-9.]$/.test(e.key)) {
        if (e.key === '.' && L.typed.includes('.')) return
        setTyped(L.typed + e.key)
        return
      }

      switch (e.key) {
        case 'Escape':
          if (L.typed) setTyped('')
          else if (draft.current.length) finishRun()
          else if (measureFrom.current) {
            measureFrom.current = null
            invalidate()
          } else {
            setTool('select')
            setSelection(null)
          }
          return
        case 'Enter':
          if (L.typed && draft.current.length && cursor.current) {
            // Place the next point at the typed length along the cursor direction.
            const last = draft.current[draft.current.length - 1]
            const cx = cursor.current.x + L.origin.x, cy = cursor.current.y + L.origin.y
            let dx = cx - last.x, dy = cy - last.y
            const len = Math.hypot(dx, dy) || 1
            if (Math.hypot(dx, dy) === 0) dx = 1
            dx /= len
            dy /= len
            const mm = Number(L.typed) * 1000
            if (mm > 0) addDraftPoint({ x: last.x + dx * mm, y: last.y + dy * mm })
            setTyped('')
          } else if (L.typed && L.tool === 'diffuser') {
            const q = Number(L.typed)
            if (q > 0) setLastQ(q)
            setTyped('')
          } else if (draft.current.length) finishRun()
          return
        case 'Backspace':
          if (L.typed) setTyped(L.typed.slice(0, -1))
          else if (draftRun.current) undo() // one segment back, same as Ctrl+Z
          else if (draft.current.length) finishRun() // only the first point: drop it
          else deleteSelection()
          return
        case 'Delete':
          deleteSelection()
          return
        case 'F8':
          e.preventDefault()
          setOrtho((o) => !o)
          return
        case 'F3':
          e.preventDefault()
          setSnapOn((s) => !s)
          return
        case 'Home':
          fitExtents()
          return
      }
      // Arrow keys nudge the selection: 100 mm, or 1 m with Shift (world y points up).
      if (e.key.startsWith('Arrow') && L.selection && !draft.current.length) {
        e.preventDefault()
        const step = e.shiftKey ? 1000 : 100
        const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0
        const dy = e.key === 'ArrowUp' ? step : e.key === 'ArrowDown' ? -step : 0
        nudge(dx, dy)
        return
      }
      const t = TOOL_BY_KEY.get(e.key.toLowerCase())
      if (t) switchTool(t)
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('keyup', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('keyup', onKey)
    }
  }, [addDraftPoint, deleteSelection, finishRun, fitExtents, invalidate, nudge, redo, switchTool, undo, updateCursor])

  // ---- panels -------------------------------------------------------------

  const selected =
    selection?.kind === 'duct'
      ? drawing.ducts.find((r) => r.id === selection.id)
      : selection?.kind === 'diffuser'
        ? drawing.diffusers.find((f) => f.id === selection.id)
        : null
  const selSection = selection?.kind === 'section' ? input.sections.find((s) => s.id === selection.id) : undefined
  const selResult = selSection ? result?.sections.find((r) => r.id === selSection.id) : undefined
  const runLength = (pts: Pt[]) => pts.slice(1).reduce((s, p, i) => s + Math.hypot(p.x - pts[i].x, p.y - pts[i].y), 0)
  const setSize = (patch: { widthMm?: number; heightMm?: number | null }) =>
    selSection && onInputChange(updateSection(input, selSection.id, patch))
  const failed = result?.flags.length ?? 0

  const hint =
    message ??
    (tool === 'duct' && draftCount > 0
      ? 'Click the next point · type a length in m + Enter · Enter or double-click finishes · Backspace removes a point'
      : HINTS[tool])

  return (
    <div className="trace">
      <aside className="rail" aria-label="Tools">
        {/* One toggle, always in this spot: its arrow flips to show expand vs collapse. */}
        <button
          className="tool rail-toggle"
          aria-expanded={railOpen}
          title={railOpen ? 'Collapse tool descriptions' : 'Show what each tool does'}
          onClick={() => setRailOpen((o) => !o)}
        >
          <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden>
            <path d="M4 4v12M8 10h8M12.5 6.5L16 10l-3.5 3.5" />
          </svg>
        </button>
        <span className="rail-divider" />
        {TOOLS.map((t) => (
          <button
            key={t.id}
            className="tool"
            aria-pressed={tool === t.id}
            title={`${t.label} (${t.key})`}
            onClick={() => switchTool(t.id)}
          >
            <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden>
              <path d={t.icon} />
            </svg>
            <kbd>{t.key}</kbd>
          </button>
        ))}
        <span className="rail-gap" />
        <button className="tool" title="Zoom to extents (Home)" onClick={fitExtents}>
          <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden>
            <path d={FIT_ICON} />
          </svg>
        </button>

        {/* Expanded: over the canvas, so the plan never reflows. */}
        <div className="rail-panel" data-open={railOpen} aria-hidden={!railOpen}>
          {/* The rail's toggle sits over this header's left end. */}
          <header>Tools</header>
          {TOOLS.map((t) => (
            <button
              key={t.id}
              className="tool-row"
              aria-pressed={tool === t.id}
              tabIndex={railOpen ? 0 : -1}
              onClick={() => switchTool(t.id)}
            >
              <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden>
                <path d={t.icon} />
              </svg>
              <span className="tool-text">
                <span className="tool-name">
                  {t.label}
                  <kbd>{t.key}</kbd>
                </span>
                <span className="tool-about">{t.about}</span>
              </span>
            </button>
          ))}
          <button className="tool-row" tabIndex={railOpen ? 0 : -1} onClick={fitExtents}>
            <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden>
              <path d={FIT_ICON} />
            </svg>
            <span className="tool-text">
              <span className="tool-name">
                Zoom to extents<kbd>Home</kbd>
              </span>
              <span className="tool-about">Fit the whole plan in view.</span>
            </span>
          </button>
          <p className="rail-help">
            Right-drag to move around · scroll to zoom
            <br />
            Esc cancels · Ctrl+Z undoes · F8 ortho · F3 snap
          </p>
        </div>
      </aside>

      <div
        className="stage"
        ref={wrapRef}
        onDragOver={(e) => {
          e.preventDefault()
          if (!dragOver) setDragOver(true)
        }}
        onDragLeave={(e) => {
          // Leaving into a child (canvas, HUD) is not leaving the stage.
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false)
        }}
        onDrop={(e) => {
          e.preventDefault()
          setDragOver(false)
          const f = e.dataTransfer.files[0]
          if (f) importFile(f)
        }}
      >
        <canvas ref={planCanvas} className="plan-canvas" data-ready={plan ? 'true' : 'false'} />
        <canvas ref={overlayCanvas} className="overlay-canvas" data-tool={tool} />
        <div ref={hudRef} className="hud mono" />
        {!plan && load.state !== 'loading' && (
          <div className="empty-state">
            <p>{load.state === 'missing' ? load.msg : 'Drop a DXF floor plan here, or'}</p>
            <button className="primary" onClick={() => fileInput.current?.click()}>
              Import plan…
            </button>
            {load.state === 'error' && <p className="bad">{load.msg}</p>}
          </div>
        )}
        <div className="drop-target" data-active={dragOver} aria-hidden />
        {webglError && <div className="empty-state bad">Can't draw the plan: {webglError}</div>}
        {load.state === 'loading' && <LoadingScreen message={load.msg} />}
      </div>

      <aside className="side">
        <section>
          <h3>Plan</h3>
          {plan || drawing.plan ? (
            <>
              <p className="file" title={drawing.plan?.name}>
                {drawing.plan?.name}
              </p>
              {load.state === 'error' && <p className="bad">{load.msg}</p>}
            </>
          ) : (
            <p className="muted">No plan imported.</p>
          )}
          <button onClick={() => fileInput.current?.click()}>{plan ? 'Replace plan…' : 'Import plan…'}</button>
          <input
            ref={fileInput}
            type="file"
            accept=".dxf,.dwg"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) importFile(f)
              e.target.value = ''
            }}
          />
        </section>

        <section className="network">
          <h3>Network</h3>
          {network.errors.map((m) => (
            // Before anything is drawn this is guidance, not an error.
            <p key={m} className={drawing.ducts.length ? 'note bad' : 'note muted'}>
              {m}
            </p>
          ))}
          {network.input && (
            <dl>
              <dt>Sections</dt>
              <dd className="mono">{network.stats.sections}</dd>
              <dt>Branches</dt>
              <dd className="mono">{network.stats.branches}</dd>
              <dt>Diffusers</dt>
              <dd className="mono">{network.stats.diffusers}</dd>
              <dt>Total airflow</dt>
              <dd className="mono">{network.stats.totalLps} l/s</dd>
            </dl>
          )}
          {network.warnings.map((m) => (
            <p key={m} className="note muted">
              {m}
            </p>
          ))}
          {linked ? (
            <p className={failed ? 'note bad' : 'note good'}>
              Linked to Sheet · {failed ? `${failed} check${failed > 1 ? 's' : ''} failed` : 'all checks pass'}
            </p>
          ) : (
            network.input && (
              <button className="primary" onClick={onLink}>
                Build Sheet from drawing
              </button>
            )
          )}
        </section>

        {/* Always present, fixed height, so selecting never pushes the panels below around. */}
        <section className="selection">
          {!selection && (
            <>
              <h3>Selection</h3>
              <p className="muted">Nothing selected. Press V and click a duct, diffuser or the AHU.</p>
            </>
          )}

          {selection?.kind === 'section' && selSection && (
            <>
              <h3>Section {selSection.id}</h3>
              <div className="size-row">
                <label className="field">
                  W
                  <NumberInput value={selSection.widthMm} min={0} onChange={(v) => v && setSize({ widthMm: v })} />
                </label>
                <label className="field">
                  H
                  <NumberInput value={selSection.heightMm} min={0} allowNull onChange={(v) => setSize({ heightMm: v })} />
                </label>
                <small>mm</small>
              </div>
              <button className="fittings-button" onClick={() => setFittingsOpen(true)}>
                <span>{selSection.fittings.length ? selSection.fittings.map((f) => (f.count > 1 ? `${f.name} ×${f.count}` : f.name)).join(', ') : 'Add fittings…'}</span>
                <span className="mono muted">{selSection.co || ''}</span>
              </button>
              {selResult && (
                <dl>
                  <dt>Q</dt>
                  <dd className="mono">{selResult.qLps.toFixed(0)} l/s</dd>
                  <dt>V</dt>
                  <dd className={`mono ${selResult.flags.some((f) => f.check === 'minVelocity' || f.check === 'firstSectionVelocity') ? 'bad' : ''}`}>
                    {selResult.velocityMs.toFixed(2)} m/s
                  </dd>
                  <dt>Friction</dt>
                  <dd className={`mono ${selResult.flags.some((f) => f.check === 'friction') ? 'bad' : ''}`}>{selResult.frictionRatePaM.toFixed(2)} Pa/m</dd>
                  <dt>Ps</dt>
                  <dd className={`mono ${selResult.hasTakeOff ? (selResult.psInBand ? 'good' : 'bad') : ''}`}>{selResult.staticPressurePa.toFixed(1)} Pa</dd>
                </dl>
              )}
              <button onClick={deleteSelection}>Delete duct run</button>
            </>
          )}

          {selection?.kind === 'duct' && selected && 'points' in selected && (
            <>
              <h3>Duct run</h3>
              <div className="size-row">
                <label className="field">
                  W
                  <NumberInput
                    value={runSize(selected).widthMm}
                    min={0}
                    onChange={(v) => v && commit({ ...drawing, ducts: drawing.ducts.map((r) => (r.id === selected.id ? { ...r, widthMm: v } : r)) })}
                  />
                </label>
                <label className="field">
                  H
                  <NumberInput
                    value={runSize(selected).heightMm}
                    min={0}
                    allowNull
                    onChange={(v) => commit({ ...drawing, ducts: drawing.ducts.map((r) => (r.id === selected.id ? { ...r, heightMm: v } : r)) })}
                  />
                </label>
                <small>mm</small>
              </div>
              <dl>
                <dt>Length</dt>
                <dd className="mono">{fmtM(runLength(selected.points))} m</dd>
                <dt>Points</dt>
                <dd className="mono">{selected.points.length}</dd>
              </dl>
              <button onClick={deleteSelection}>Delete</button>
            </>
          )}

          {selection?.kind === 'diffuser' && selected && 'qLps' in selected && (
            <>
              <h3>Diffuser</h3>
              <label className="field">
                Airflow
                <span>
                  <NumberInput
                    value={selected.qLps}
                    min={0}
                    onChange={(v) =>
                      v && commit({ ...drawing, diffusers: drawing.diffusers.map((f) => (f.id === selected.id ? { ...f, qLps: v } : f)) })
                    }
                  />
                  <small>l/s</small>
                </span>
              </label>
              <label className="field">
                Face size
                <span>
                  <NumberInput
                    value={selected.sizeMm ?? DEFAULT_DIFFUSER_MM}
                    min={0}
                    onChange={(v) =>
                      v && commit({ ...drawing, diffusers: drawing.diffusers.map((f) => (f.id === selected.id ? { ...f, sizeMm: v } : f)) })
                    }
                  />
                  <small>mm sq.</small>
                </span>
              </label>
              {diffuserInfo.get(selected.id) && (
                <p className={`mono ${diffuserInfo.get(selected.id)!.ok ? 'good' : 'bad'}`}>
                  Ps {diffuserInfo.get(selected.id)!.ps.toFixed(1)} Pa
                </p>
              )}
              <button onClick={deleteSelection}>Delete</button>
            </>
          )}

          {selection?.kind === 'ahu' && (
            <>
              <h3>AHU</h3>
              <div className="size-row">
                <label className="field">
                  L
                  <NumberInput
                    value={drawing.ahuSize.lengthMm}
                    min={0}
                    onChange={(v) => v && commit({ ...drawing, ahuSize: { ...drawing.ahuSize, lengthMm: v } })}
                  />
                </label>
                <label className="field">
                  W
                  <NumberInput
                    value={drawing.ahuSize.widthMm}
                    min={0}
                    onChange={(v) => v && commit({ ...drawing, ahuSize: { ...drawing.ahuSize, widthMm: v } })}
                  />
                </label>
                <small>mm</small>
              </div>
              <p className="muted">Start of the main run. Length runs along the duct it feeds.</p>
              <button onClick={deleteSelection}>Delete</button>
            </>
          )}
        </section>
      </aside>

      <footer className="statusbar">
        <span className="hint">{hint}</span>
        <span className="spacer" />
        <span ref={coordsRef} className="coords mono" />
        <button className="toggle" aria-pressed={snapOn} title="Object snap (F3)" onClick={() => setSnapOn((s) => !s)}>
          Snap
        </button>
        <button className="toggle" aria-pressed={ortho} title="Ortho: horizontal/vertical only (F8, hold Shift to flip)" onClick={() => setOrtho((o) => !o)}>
          Ortho
        </button>
      </footer>

      {fittingsOpen && selSection && (
        <FittingsEditor
          section={selSection}
          pvPa={selResult?.velocityPressurePa}
          onChange={(fittings) => onInputChange(setFittings(input, selSection.id, fittings))}
          onClose={() => setFittingsOpen(false)}
        />
      )}
    </div>
  )
}
