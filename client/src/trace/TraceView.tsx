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
import { ControlsPanel } from './ControlsPanel'
import { SnapIndex, closestOnSegment, type Snap } from './snap'
import { paintOverlay, type DiffuserInfo, type Ghost, type Palette, type SectionMark, type Selection } from './overlay'
import { cachedPlan, loadPlan, memoryPlan, planKey, planRef } from './planStore'
import { DEFAULT_DIFFUSER_MM, FLEX_MAX_MM, ahuCorners, ahuSnap, flexTap, keepAhuOn, newId, runSize, segmentBlocked, type Drawing, type Pt } from './drawing'
import { copyItems, deleteItems, itemKey, itemsInBox, liveItems, moveItems, pasteClip, uniqueItems, type Clip, type Item } from './edit'
import type { DesignMode } from '../model'
import type { NetworkResult } from './network'
import { NumberInput } from '../components/NumberInput'
import { FittingsEditor } from '../components/FittingsEditor'
import { LoadingScreen } from '../components/LoadingScreen'
import { setFittings, updateSection, type EditorInput } from '../model'
import { TAKEOFF_CLEAR_MM, reducerAtTakeOff, splitAt } from '../fittings'
import './TraceView.css'

type Tool = 'select' | 'duct' | 'diffuser' | 'damper' | 'ahu' | 'measure'

const TOOLS: { id: Tool; key: string; label: string; icon: string; about: string }[] = [
  {
    id: 'select',
    key: 'V',
    label: 'Select',
    icon: 'M5 3l10 6-4.5 1.5L13 16l-2 1-2.5-5.5L5 14z',
    about: 'Pick a duct, diffuser or the AHU to edit it. Drag a box or Ctrl+click to pick several; drag or arrow keys move them. Right-click for more.',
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
    about: `Click within ${FLEX_MAX_MM / 1000} m of a duct: it connects with flexible duct to the nearest one. Type the airflow in l/s first to change it.`,
  },
  {
    id: 'damper',
    key: 'P',
    label: 'Damper (PCD)',
    icon: 'M10 3v14M4 6h12v8H4zM6 15l8-10',
    about: 'Click on a duct to place a pressure control damper. Its loss (Co 1.1) goes into the section it sits in.',
  },
  {
    id: 'ahu',
    key: 'A',
    label: 'AHU',
    icon: 'M5 5h10v10H5z',
    about: 'Click near the end of the duct the air comes from: the AHU snaps onto it. The main run starts here.',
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
// v2: the panel now opens by default, so an older saved "closed" doesn't carry over.
const RAIL_KEY = 'duct-design:rail-open-v2'
/** Movement (px) before a press on a selected object becomes a drag. */
const DRAG_PX = 3
const TOOL_BY_KEY = new Map(TOOLS.map((t) => [t.key.toLowerCase(), t.id]))

/** What each tool does, one action per line, listed under Controls. */
const STEPS: Record<Tool, string[]> = {
  select: [
    'Click to select',
    'Drag a box or Ctrl+click to pick several: left to right picks what is wholly inside, right to left anything it touches',
    'Drag or arrow keys move',
    'Delete removes',
    'Right-click for options',
  ],
  duct: ['Click to start a duct run', 'End a run and start a new one where the duct size changes', 'Right-click returns to Select'],
  diffuser: [`Click within ${FLEX_MAX_MM / 1000} m of a duct to place a diffuser on flex`, 'Type l/s then Enter to set the airflow', 'Right-click returns to Select'],
  damper: ['Click on a duct to place a pressure control damper (PCD)', 'Right-click returns to Select'],
  ahu: ['Click near the start of the main run: the AHU snaps onto the nearest duct end', 'Right-click returns to Select'],
  measure: ['Click two points to measure', 'Right-click returns to Select'],
}
/** While a duct run is being drawn. */
const DRAFT_STEPS = ['Click the next point', 'Type a length in m + Enter', 'Enter or double-click finishes', 'Backspace removes a point', 'Right-click finishes and returns to Select']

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
  /** Auto: widths and fittings are worked out, so they show but don't edit here. */
  mode: DesignMode
  /** Auto: sets the height of the runs a section lies on (the width follows). */
  onSetHeight: (sectionId: string, heightMm: number | null) => void
  /** Changes when a different system is opened: the view fits it. */
  fitKey: number
}


const fmtM = (mm: number) => (mm / 1000).toFixed(2)

/** A damper goes on the duct centreline: the nearest point on a duct, if the click is close to one. */
const DAMPER_REACH_MM = 600
function damperGhost(d: Drawing, at: Pt): { kind: 'damper'; at: Pt; onDuct: boolean } {
  const t = flexTap(d, at)
  return t && t.lengthMm <= DAMPER_REACH_MM ? { kind: 'damper', at: t.tap, onDuct: true } : { kind: 'damper', at, onDuct: false }
}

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

export function TraceView({ active, drawing, onChange, input, result, linked, network, onInputChange, onLink, selectedSection, onSelectSection, mode, onSetHeight, fitKey }: Props) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const planCanvas = useRef<HTMLCanvasElement>(null)
  const overlayCanvas = useRef<HTMLCanvasElement>(null)
  const hudRef = useRef<HTMLDivElement>(null)
  const coordsRef = useRef<HTMLSpanElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  // A plan already in memory shows on the first frame: switching tabs is instant.
  // The plan under the drawing follows the drawing: another system opened (New, Open,
  // the worked example) never keeps the last one's plan, origin or extents.
  const [loaded, setLoaded] = useState<{ key: string; plan: Plan } | null>(null)
  const drawingPlanKey = drawing.plan ? planKey(drawing.plan) : ''
  const plan = !drawing.plan ? null : loaded?.key === drawingPlanKey ? loaded.plan : memoryPlan(drawing.plan)
  const [dragOver, setDragOver] = useState(false)
  const [fittingsOpen, setFittingsOpen] = useState(false)
  const [railOpen, setRailOpen] = useState(() => localStorage.getItem(RAIL_KEY) !== 'false')
  /** The expanded panel also says what each tool does (its help button). */
  const [railHelp, setRailHelp] = useState(false)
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
  /** Picked besides the primary selection (box, Ctrl+click): moved, copied and deleted together. */
  const [extra, setExtra] = useState<Item[]>([])
  /** What Ctrl+C copied. */
  const clip = useRef<Clip | null>(null)
  /** Box being dragged on empty space (screen px); `add` keeps what was picked (Ctrl). */
  const boxing = useRef<{ x0: number; y0: number; x1: number; y1: number; add: boolean } | null>(null)
  /** Where the right button went down: released there (no drag): the menu in Select, else back to Select. */
  const rightPress = useRef<{ x: number; y: number } | null>(null)
  const [menu, setMenu] = useState<{ x: number; y: number; entries: MenuEntry[] } | null>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  // The menu closes on a press anywhere outside it, on Escape, and when the window loses focus.
  useEffect(() => {
    if (!menu) return
    const outside = (e: PointerEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenu(null)
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopImmediatePropagation()
        setMenu(null)
      }
    }
    const close = () => setMenu(null)
    window.addEventListener('pointerdown', outside, true)
    window.addEventListener('keydown', key, true)
    window.addEventListener('blur', close)
    menuRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
    return () => {
      window.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('blur', close)
    }
  }, [menu])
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
    /** A vertex is a grip: the point (world mm, as in `base`) and every run through it. */
    target:
      | { kind: 'diffuser' | 'damper' | 'ahu' | 'run'; id: string }
      | { kind: 'vertex'; at: Pt; runIds: string[] }
      /** Several picked items; `press` is the one under the press (a click without a drag picks just it). */
      | { kind: 'group'; items: Item[]; press: Selection }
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
  // Only sections that still lie on the drawing's runs: when the drawing can't be built
  // (say no diffuser is connected after an undo) the Sheet keeps its last good sections,
  // and those must not be drawn over ducts that are gone or changed.
  const liveSections = useMemo(
    () => (linked ? input.sections.filter((s) => s.source && onRuns(s.source.points, s.source.runIds, drawing)) : []),
    [linked, input.sections, drawing],
  )
  const sectionMarks = useMemo<SectionMark[]>(
    () => {
      // A reducer never sits at a take-off: the upstream size carries on past the spigot
      // and the size changes TAKEOFF_CLEAR_MM downstream of it.
      const byId = new Map(liveSections.map((s) => [s.id, s]))
      const marks = new Map(liveSections.map((s) => [s.id, { id: s.id, points: s.source!.points, widthMm: s.widthMm, runIds: s.source!.runIds }]))
      for (const s of liveSections) {
        if (!reducerAtTakeOff(s, byId)) continue
        const up = marks.get(s.source!.after!)!
        const me = marks.get(s.id)!
        const [head, tail] = splitAt(me.points, TAKEOFF_CLEAR_MM)
        if (!tail) continue
        marks.set(up.id, { ...up, points: [...up.points, ...head.slice(1)] })
        marks.set(s.id, { ...me, points: tail })
      }
      return [...marks.values()]
    },
    [liveSections],
  )
  const diffuserInfo = useMemo(() => {
    const map = new Map<string, DiffuserInfo>()
    if (!linked || !result) return map
    const byId = new Map(result.sections.map((r) => [r.id, r]))
    for (const s of liveSections) {
      const r = byId.get(s.id)
      if (!r || !s.source) continue
      for (const id of s.source.diffuserIds) map.set(id, { ps: r.staticPressurePa, ok: r.psInBand })
    }
    return map
  }, [linked, result, liveSections])

  // Everything handlers need, refreshed after every render so they never go stale.
  // A layout effect declared first runs before the effects below and before paint.
  const live = useRef({ active, drawing, onChange, tool, selection, ortho, snapOn, typed, lastQ, origin, snapIndex, visibleSet, plan, sectionMarks, diffuserInfo, linked, onSelectSection, extra })
  useLayoutEffect(() => {
    live.current = { active, drawing, onChange, tool, selection, ortho, snapOn, typed, lastQ, origin, snapIndex, visibleSet, plan, sectionMarks, diffuserInfo, linked, onSelectSection, extra }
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
      const f = flexTap(L.drawing, { x: c.x + L.origin.x, y: c.y + L.origin.y })
      if (f && f.lengthMm > 1) text += f.connected ? `  flex ${fmtM(f.lengthMm)} m` : `  ${fmtM(f.lengthMm)} m: over ${FLEX_MAX_MM / 1000} m flex limit`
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
    // Placement preview for the tool that puts down a symbol (not while panning).
    const c = cursor.current
    const at = c && { x: c.x + L.origin.x, y: c.y + L.origin.y }
    const ghost: Ghost =
      !at || panning.current ? null
      : L.tool === 'diffuser' ? { kind: 'diffuser', at, sizeMm: DEFAULT_DIFFUSER_MM, q: L.typed ? Number(L.typed) : L.lastQ }
      : L.tool === 'ahu' ? { kind: 'ahu', at: ahuSnap(L.drawing, at) ?? at }
      : L.tool === 'damper' ? damperGhost(L.drawing, at)
      : null
    // The rubber band turns red where the next segment would run over a duct.
    const dr = draft.current
    const run = draftRun.current ? L.drawing.ducts.find((r) => r.id === draftRun.current) : undefined
    const draftBlocked = !!at && dr.length > 0 && segmentBlocked(L.drawing, dr, draftRun.current, dr[dr.length - 1], at, run ? runSize(run).widthMm : undefined)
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
      ghost,
      draftBlocked,
      picked: new Set(pickedOf(L.drawing, L.selection, L.extra).map(itemKey)),
      box: boxing.current,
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

  // A system was opened: show all of it (a plan, if it has one, fits again once loaded).
  useEffect(() => {
    if (fitKey) fitExtents()
  }, [fitKey, fitExtents])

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
        setLoaded({ key: planKey(planRef(file)), plan: p })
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

  // On opening the tab, or another system: restore the plan from the browser cache if the drawing has one.
  useEffect(() => {
    const ref = live.current.drawing.plan
    if (!ref || memoryPlan(ref)) {
      setLoad({ state: 'idle' })
      requestAnimationFrame(fitExtents)
      return
    }
    let cancelled = false
    setLoad({ state: 'loading', msg: `Opening ${ref.name}…` })
    cachedPlan(ref).then((p) => {
      if (cancelled) return
      if (p) {
        setLoaded({ key: planKey(ref), plan: p })
        setLoad({ state: 'idle' })
        requestAnimationFrame(fitExtents)
      } else setLoad({ state: 'missing', msg: `Import ${ref.name} again to see the plan under this drawing.` })
    })
    return () => {
      cancelled = true
    }
  }, [drawingPlanKey, fitExtents])

  // ---- editing ------------------------------------------------------------

  const commit = useCallback((next: Drawing) => {
    undoStack.current.push(live.current.drawing)
    if (undoStack.current.length > 200) undoStack.current.shift()
    redoStack.current = []
    live.current.onChange(next)
  }, [])

  /** Whether the next segment of the run being drawn, to p (world mm), would run over a duct. */
  const draftBlocked = useCallback((p: Pt) => {
    const pts = draft.current
    if (!pts.length) return false
    const d = live.current.drawing
    const run = draftRun.current ? d.ducts.find((r) => r.id === draftRun.current) : undefined
    return segmentBlocked(d, pts, draftRun.current, pts[pts.length - 1], p, run ? runSize(run).widthMm : undefined)
  }, [])

  /**
   * Adds a point to the run being drawn. The run is saved from its second point
   * on, and every point is its own undo step: Ctrl+Z takes back one segment.
   */
  const addDraftPoint = useCallback(
    (p: Pt) => {
      const last = draft.current[draft.current.length - 1]
      if (last && Math.hypot(last.x - p.x, last.y - p.y) < 1) return // double-click lands twice
      if (last && draftBlocked(p)) {
        setMessage('A duct can’t run over or across another duct. To split it in two (a Y), press Enter to finish this run, then start a new one from the corner it should split at.')
        return
      }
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
    [commit, draftBlocked],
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

  /** Everything picked: the primary selection (a section stands for its run) and the extras. */
  const pickedNow = useCallback((): Item[] => {
    const { selection: sel, extra: ex, drawing: d } = live.current
    return pickedOf(d, sel, ex)
  }, [])

  /** Picks these items; the last becomes the primary selection the panel shows. */
  const setPicked = useCallback((items: Item[]) => {
    const u = uniqueItems(items)
    const last = u[u.length - 1]
    setSelection(last ? { kind: last.kind, id: last.id } : null)
    live.current.onSelectSection(null)
    setExtra(u.slice(0, -1))
  }, [])

  const deleteSelection = useCallback(() => {
    const items = pickedNow()
    if (!items.length) return
    commit(deleteItems(live.current.drawing, items))
    setPicked([])
  }, [commit, pickedNow, setPicked])

  /** Pastes `c` with its middle at `at`; what was pasted is picked. */
  const pasteAt = useCallback(
    (c: Clip, at: Pt) => {
      const r = pasteClip(live.current.drawing, c, at)
      commit(r.drawing)
      setPicked(r.items)
    },
    [commit, setPicked],
  )
  const copySelection = useCallback(() => {
    const items = pickedNow()
    const c = copyItems(live.current.drawing, items)
    if (!c) return setMessage(items.length ? 'The AHU is not copied: a system has one.' : 'Select something to copy first.')
    clip.current = c
    const n = c.ducts.length + c.diffusers.length + c.dampers.length
    setMessage(`Copied ${n} item${n > 1 ? 's' : ''} · Ctrl+V pastes at the cursor`)
  }, [pickedNow])
  /** Ctrl+V: at the cursor, else 1 m off the original. */
  const paste = useCallback(
    (at?: Pt) => {
      const c = clip.current
      if (!c) return setMessage('Nothing copied yet: select something and press Ctrl+C.')
      const cur = cursor.current, o = live.current.origin
      pasteAt(c, at ?? (cur ? { x: cur.x + o.x, y: cur.y + o.y } : { x: c.anchor.x + 1000, y: c.anchor.y - 1000 }))
    },
    [pasteAt],
  )
  /** Ctrl+D: a copy 1 m right and 1 m down, picked so it can be dragged into place. */
  const duplicate = useCallback(() => {
    const c = copyItems(live.current.drawing, pickedNow())
    if (c) pasteAt(c, { x: c.anchor.x + 1000, y: c.anchor.y - 1000 })
  }, [pasteAt, pickedNow])
  const selectAll = useCallback(() => {
    const d = live.current.drawing
    setPicked([
      ...d.ducts.map((r) => ({ kind: 'duct' as const, id: r.id })),
      ...d.diffusers.map((f) => ({ kind: 'diffuser' as const, id: f.id })),
      ...d.dampers.map((f) => ({ kind: 'damper' as const, id: f.id })),
      ...(d.ahu ? [{ kind: 'ahu' as const, id: 'ahu' }] : []),
    ])
  }, [setPicked])

  /** Moves the picked items; a burst of nudges to the same items is one undo step. */
  const lastNudge = useRef<{ key: string; t: number } | null>(null)
  const nudge = useCallback(
    (dx: number, dy: number) => {
      const items = pickedNow()
      if (!items.length) return
      const next = moveItems(live.current.drawing, items, dx, dy)
      const key = items.map(itemKey).join('|')
      const now = performance.now()
      if (lastNudge.current?.key === key && now - lastNudge.current.t < 800) live.current.onChange(next)
      else commit(next)
      lastNudge.current = { key, t: now }
    },
    [commit, pickedNow],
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
  type Skip = { ahu?: boolean; runIds?: string[] }
  const resolveCursor = useCallback((px: number, py: number, skip: Skip = {}): Snap => {
    const L = live.current
    const p = toRel(px, py)
    const tol = SNAP_PX / view.current.scale
    // Drawing a duct into or out of the AHU's footprint: it connects to the AHU's outlet.
    const foot = L.tool === 'duct' ? ahuCorners(L.drawing) : null
    if (foot && insidePoly({ x: p.x + L.origin.x, y: p.y + L.origin.y }, foot)) {
      const a = ahuSnap(L.drawing, L.drawing.ahu!) ?? L.drawing.ahu!
      return { x: a.x - L.origin.x, y: a.y - L.origin.y, kind: 'end' }
    }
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
      for (const r of L.drawing.ducts) if (!skip.runIds?.includes(r.id)) for (const q of r.points) consider(q, 'end')
      for (const q of draft.current) consider(q, 'end')
      if (L.drawing.ahu && !skip.ahu) consider(L.drawing.ahu, 'end')
      if (best) return best
      const fromPlan = L.snapIndex.query(p.x, p.y, tol, (n) => L.visibleSet.has(n))
      if (fromPlan) return fromPlan
      // On a duct: for tees and for placing diffusers.
      let on: Snap | null = null
      let onD = tol * tol
      for (const r of L.drawing.ducts) {
        if (skip.runIds?.includes(r.id)) continue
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
    const dmp = L.drawing.dampers.find((d) => Math.hypot(d.at.x - w.x, d.at.y - w.y) <= 2 * tol)
    if (dmp) return { kind: 'damper', id: dmp.id }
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
      setMenu(null)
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
      setMenu(null)
      if (e.button === 2) rightPress.current = { x, y }
      // Right, middle or Space+left drag moves the view; left is only ever a click.
      if (e.button === 2 || e.button === 1 || (e.button === 0 && spaceDown.current)) {
        e.preventDefault()
        panning.current = { x, y }
        el.setPointerCapture(e.pointerId)
        el.dataset.panning = 'true'
        return
      }
      if (e.button !== 0) return
      click(x, y, e.pointerId, e.ctrlKey || e.metaKey)
    }

    /** What a left click does, by tool. */
    /** Selects what a plain click hit (or nothing), dropping any other picks. */
    const selectHit = (hit: Selection) => {
      setExtra([])
      if (hit?.kind === 'section') setLastRun(hit.runId)
      setSelection(hit?.kind === 'section' ? null : hit)
      live.current.onSelectSection(hit?.kind === 'section' ? hit.id : null)
    }

    const click = (x: number, y: number, pointerId: number, additive: boolean) => {
      const L = live.current
      const c = resolveCursor(x, y)
      const world = { x: c.x + L.origin.x, y: c.y + L.origin.y }
      setMessage(null)
      switch (L.tool) {
        case 'select': {
          const hit = hitTest(x, y)
          const item = hit ? toItem(hit) : null
          const picked = pickedNow()
          if (additive) {
            // Ctrl+click adds or removes one; Ctrl+drag on empty space adds a box.
            if (item) setPicked(picked.some((i) => itemKey(i) === itemKey(item)) ? picked.filter((i) => itemKey(i) !== itemKey(item)) : [...picked, item])
            else {
              boxing.current = { x0: x, y0: y, x1: x, y1: y, add: true }
              el.setPointerCapture(pointerId)
            }
            break
          }
          // Press on a duct's end or corner (the square snap marker): a grip, like
          // AutoCAD's; a drag moves that point in every run through it, so joints stay joined.
          const onSymbol = hit?.kind === 'diffuser' || hit?.kind === 'damper' || hit?.kind === 'ahu'
          const gripRuns = c.kind === 'end' && !onSymbol ? L.drawing.ducts.filter((r) => r.points.some((q) => near(q, world))).map((r) => r.id) : []
          if (item && !gripRuns.length && picked.length > 1 && picked.some((i) => itemKey(i) === itemKey(item))) {
            // Press on one of several picked: a drag moves them all; a click picks just it.
            dragging.current = { target: { kind: 'group', items: picked, press: hit }, grab: world, base: L.drawing, startPx: { x, y }, started: false }
            el.setPointerCapture(pointerId)
            break
          }
          selectHit(hit)
          if (gripRuns.length) {
            setSelection({ kind: 'duct', id: gripRuns[0] })
            L.onSelectSection(null)
            dragging.current = { target: { kind: 'vertex', at: world, runIds: gripRuns }, grab: world, base: L.drawing, startPx: { x, y }, started: false }
            el.setPointerCapture(pointerId)
          } else if (hit) {
            // Press on an object: a drag (past DRAG_PX) moves it.
            const target =
              hit.kind === 'diffuser' ? { kind: 'diffuser' as const, id: hit.id }
              : hit.kind === 'damper' ? { kind: 'damper' as const, id: hit.id }
              : hit.kind === 'ahu' ? { kind: 'ahu' as const, id: 'ahu' }
              : { kind: 'run' as const, id: hit.kind === 'section' ? hit.runId : hit.id }
            // Grab at the snapped point: the drag snaps too, so the run moves by snapped steps and never jumps.
            dragging.current = { target, grab: world, base: L.drawing, startPx: { x, y }, started: false }
            el.setPointerCapture(pointerId)
          } else {
            // Empty space: drag a box to pick (left to right: wholly inside; right to left: touching).
            boxing.current = { x0: x, y0: y, x1: x, y1: y, add: false }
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
          const f = flexTap(L.drawing, world)
          if (f && !f.connected)
            setMessage(`This diffuser is ${fmtM(f.lengthMm)} m from the nearest duct, over the ${FLEX_MAX_MM / 1000} m flexible duct limit: it is not connected. Move it closer or run a duct to it.`)
          if (L.typed) {
            setLastQ(q)
            setTyped('')
          }
          break
        }
        case 'damper': {
          const g = damperGhost(L.drawing, world)
          if (!g.onDuct) {
            setMessage('Click on a duct to place the damper.')
            break
          }
          commit({ ...L.drawing, dampers: [...L.drawing.dampers, { id: newId('p'), at: g.at }] })
          break
        }
        case 'ahu':
          // Snaps onto the nearest duct end within reach, so it is always connected.
          commit({ ...L.drawing, ahu: ahuSnap(L.drawing, world) ?? world })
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
          const t = d.target
          const skip =
            t.kind === 'ahu' ? { ahu: true }
            : t.kind === 'run' ? { runIds: [t.id] }
            : t.kind === 'vertex' ? { runIds: t.runIds }
            : t.kind === 'group' ? { runIds: t.items.filter((i) => i.kind === 'duct').map((i) => i.id), ahu: t.items.some((i) => i.kind === 'ahu') }
            : {}
          const c = resolveCursor(x, y, skip)
          const to = { x: c.x + L.origin.x, y: c.y + L.origin.y }
          const b = d.base
          // Diffuser and AHU go to the snapped point; runs and groups move by the grab point's offset.
          // An AHU on the end of a duct that moves goes with it.
          const next: Drawing =
            t.kind === 'group'
              ? moveItems(b, t.items, to.x - d.grab.x, to.y - d.grab.y)
              : t.kind === 'vertex'
              ? keepAhuOn(b, { ...b, ducts: b.ducts.map((r) => (t.runIds.includes(r.id) ? { ...r, points: r.points.map((q) => (near(q, t.at) ? to : q)) } : r)) })
              : t.kind === 'diffuser'
              ? { ...b, diffusers: b.diffusers.map((f) => (f.id === t.id ? { ...f, at: to } : f)) }
              : t.kind === 'damper'
                ? { ...b, dampers: b.dampers.map((f) => (f.id === t.id ? { ...f, at: damperGhost(b, to).at } : f)) }
              : t.kind === 'ahu'
                ? { ...b, ahu: ahuSnap(b, to) ?? to }
                : moveItems(b, [{ kind: 'duct', id: t.id }], to.x - d.grab.x, to.y - d.grab.y)
          L.onChange(next)
          cursorPx.current = { x, y }
          cursor.current = c
          invalidate()
          return
        }
      }
      if (boxing.current) {
        boxing.current.x1 = x
        boxing.current.y1 = y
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

    /** The right-click menu: what can be done with what is under the cursor, or with the drawing. */
    const openMenu = (x: number, y: number) => {
      const L = live.current
      const hit = hitTest(x, y)
      const item = hit ? toItem(hit) : null
      let picked = pickedNow()
      // Right-click on something not picked picks it, as in AutoCAD and file managers.
      if (item && !picked.some((i) => itemKey(i) === itemKey(item))) {
        selectHit(hit)
        picked = [item]
      }
      const raw = toRel(x, y)
      const at = { x: raw.x + L.origin.x, y: raw.y + L.origin.y }
      const n = picked.length
      const copyable = picked.some((i) => i.kind !== 'ahu')
      const entries: MenuEntry[] = []
      if (item) {
        if (item.kind === 'duct' && n === 1) {
          const on = damperGhost(L.drawing, at)
          entries.push({
            label: 'Draw a branch from here',
            run: () => {
              switchTool('duct')
              addDraftPoint(on.at)
            },
          })
          entries.push({ label: 'Place a damper here', run: () => commit({ ...live.current.drawing, dampers: [...live.current.drawing.dampers, { id: newId('p'), at: on.at }] }) })
        }
        entries.push({ label: n > 1 ? `Copy ${n} items` : 'Copy', keys: 'Ctrl+C', run: copySelection, disabled: !copyable })
        entries.push({ label: n > 1 ? `Duplicate ${n} items` : 'Duplicate', keys: 'Ctrl+D', run: duplicate, disabled: !copyable })
        if (clip.current) entries.push({ label: 'Paste here', keys: 'Ctrl+V', run: () => paste(at) })
        entries.push({ label: n > 1 ? `Delete ${n} items` : 'Delete', keys: 'Del', run: deleteSelection, danger: true })
      } else {
        entries.push({ label: 'Paste here', keys: 'Ctrl+V', run: () => paste(at), disabled: !clip.current })
        entries.push({ label: 'Select all', keys: 'Ctrl+A', run: selectAll })
        if (n) entries.push({ label: 'Clear selection', keys: 'Esc', run: () => setPicked([]) })
        entries.push({ label: 'Fit', keys: 'Home', run: fitExtents })
      }
      // Kept inside the canvas.
      const w = wrapRef.current!
      setMenu({ x: Math.max(4, Math.min(x, w.clientWidth - 236)), y: Math.max(4, Math.min(y, w.clientHeight - entries.length * 32 - 16)), entries })
    }

    const onUp = (e: PointerEvent) => {
      const { x, y } = local(e)
      const release = () => el.hasPointerCapture(e.pointerId) && el.releasePointerCapture(e.pointerId)
      const bx = boxing.current
      if (bx) {
        boxing.current = null
        release()
        const L = live.current
        if (Math.hypot(bx.x1 - bx.x0, bx.y1 - bx.y0) > DRAG_PX) {
          const a = toRel(bx.x0, bx.y0), b = toRel(bx.x1, bx.y1), o = L.origin
          const box = { x0: a.x + o.x, y0: a.y + o.y, x1: b.x + o.x, y1: b.y + o.y }
          const items = itemsInBox(L.drawing, box, bx.x1 < bx.x0)
          setPicked(bx.add ? [...pickedNow(), ...items] : items)
        }
        invalidate()
      }
      const d = dragging.current
      if (d) {
        dragging.current = null
        release()
        // A click (no drag) on one of several picked: just that one.
        if (d.target.kind === 'group' && !d.started) selectHit(d.target.press)
      }
      // Right-click without a drag: in Select it opens the menu; in any other tool it finishes
      // any duct being drawn, clears the selection and goes back to Select. A right drag pans (see onDown).
      const rp = rightPress.current
      if (e.button === 2 && rp) {
        rightPress.current = null
        if (Math.hypot(x - rp.x, y - rp.y) <= DRAG_PX) {
          if (live.current.tool === 'select') openMenu(x, y)
          else {
            switchTool('select')
            setPicked([])
            invalidate()
          }
        }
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
  }, [addDraftPoint, commit, copySelection, deleteSelection, duplicate, finishRun, fitExtents, invalidate, paste, pickedNow, resolveCursor, selectAll, setPicked, switchTool, updateCursor])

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
      if (mod && !draft.current.length) {
        const k = e.key.toLowerCase()
        const act = k === 'c' ? copySelection : k === 'v' ? () => paste() : k === 'd' ? duplicate : k === 'a' ? selectAll : null
        if (act) {
          e.preventDefault()
          setMenu(null)
          return act()
        }
      }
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
            setMenu(null)
            setTool('select')
            setPicked([])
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
      if (e.key.startsWith('Arrow') && pickedNow().length && !draft.current.length) {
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
  }, [addDraftPoint, copySelection, deleteSelection, duplicate, finishRun, fitExtents, invalidate, nudge, paste, pickedNow, redo, selectAll, setPicked, switchTool, undo, updateCursor])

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
  const pickedCount = pickedOf(drawing, selection, extra).length

  const steps = tool === 'duct' && draftCount > 0 ? DRAFT_STEPS : STEPS[tool]
  const toolLabel = TOOLS.find((t) => t.id === tool)!.label

  return (
    <div className="trace">
      <aside className="rail" aria-label="Tools">
        {/* One toggle, always in this spot: its arrow flips to show expand vs collapse.
            Its head row lines up with the open panel's header, which never scrolls. */}
        <div className="rail-head">
          <button
            className="tool rail-toggle"
            aria-expanded={railOpen}
            title={railOpen ? 'Collapse the tool names' : 'Show the tool names'}
            onClick={() => setRailOpen((o) => !o)}
          >
            <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden>
              <path d="M4 4v12M8 10h8M12.5 6.5L16 10l-3.5 3.5" />
            </svg>
          </button>
        </div>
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
        <div className="rail-foot">
          <button className="tool" title="Fit the whole plan (Home)" onClick={fitExtents}>
            <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden>
              <path d={FIT_ICON} />
            </svg>
          </button>
        </div>

        {/* Expanded: over the canvas, so the plan never reflows. */}
        <div className="rail-panel" data-open={railOpen} data-help={railHelp} aria-hidden={!railOpen}>
          {/* The rail's toggle sits over this header's left end. Only the list below scrolls. */}
          <header>
            Tools
            <button
              className="rail-help-toggle"
              aria-pressed={railHelp}
              tabIndex={railOpen ? 0 : -1}
              title={railHelp ? 'Hide what each tool does' : 'Show what each tool does'}
              onClick={() => setRailHelp((h) => !h)}
            >
              ?
            </button>
          </header>
          <div className="rail-list" data-help={railHelp}>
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
                {railHelp && <span className="tool-about">{t.about}</span>}
              </span>
            </button>
          ))}
          <button className="tool-row" tabIndex={railOpen ? 0 : -1} onClick={fitExtents}>
            <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden>
              <path d={FIT_ICON} />
            </svg>
            <span className="tool-text">
              <span className="tool-name">
                Fit<kbd>Home</kbd>
              </span>
              {railHelp && <span className="tool-about">Fit the whole plan in view.</span>}
            </span>
          </button>
          </div>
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
        <ControlsPanel tool={toolLabel} steps={steps} rail={!railOpen ? 'closed' : railHelp ? 'help' : 'names'} />
        {menu && (
          <div
            ref={menuRef}
            className="context-menu"
            role="menu"
            style={{ left: menu.x, top: menu.y }}
            onContextMenu={(e) => e.preventDefault()}
          >
            {menu.entries.map((m) => (
              <button
                key={m.label}
                role="menuitem"
                className={m.danger ? 'danger' : undefined}
                disabled={m.disabled}
                onClick={() => {
                  setMenu(null)
                  m.run()
                }}
              >
                <span>{m.label}</span>
                {m.keys && <kbd>{m.keys}</kbd>}
              </button>
            ))}
          </div>
        )}
        {!plan && load.state !== 'loading' && (!drawing.ducts.length || load.state !== 'idle') && (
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
              <p className="muted">Nothing selected. Press V and click a duct, diffuser or the AHU, or drag a box around several.</p>
            </>
          )}
          {selection && extra.length > 0 && (
            <p className="muted multi-note">
              {pickedCount} items picked: drag or arrow keys move them all, Ctrl+C / Ctrl+D copy or duplicate, Delete removes them. Below: the last one picked.
            </p>
          )}

          {selection?.kind === 'section' && selSection && (
            <>
              <h3>Section {selSection.id}</h3>
              <div className="size-row">
                <label className="field">
                  W
                  {mode === 'auto' ? (
                    <span className="mono locked" title="Auto: sized to put every take-off in band">{selSection.widthMm}</span>
                  ) : (
                    <NumberInput value={selSection.widthMm} min={0} onChange={(v) => v && setSize({ widthMm: v })} />
                  )}
                </label>
                <label className="field">
                  H
                  <NumberInput
                    value={selSection.heightMm}
                    min={0}
                    allowNull
                    onChange={(v) => (mode === 'auto' ? onSetHeight(selSection.id, v) : setSize({ heightMm: v }))}
                  />
                </label>
                <small>mm</small>
              </div>
              {mode === 'auto' ? (
                <p className="fittings-auto" title="Auto: from the drawing (bends, tees, dampers) and the sizes (reducers)">
                  <span>{selSection.fittings.length ? selSection.fittings.map((f) => (f.count > 1 ? `${f.name} ×${f.count}` : f.name)).join(', ') : 'No fittings'}</span>
                  <span className="mono muted">{selSection.co || ''}</span>
                </p>
              ) : (
                <button className="fittings-button" onClick={() => setFittingsOpen(true)}>
                  <span>{selSection.fittings.length ? selSection.fittings.map((f) => (f.count > 1 ? `${f.name} ×${f.count}` : f.name)).join(', ') : 'Add fittings…'}</span>
                  <span className="mono muted">{selSection.co || ''}</span>
                </button>
              )}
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

          {selection?.kind === 'damper' && (
            <>
              <h3>Pressure control damper</h3>
              <p className="muted">
                Adds a PCD (Co 1.1) to the section it sits in{linked ? '' : ' once the Sheet is built from the drawing'}. Drag it along the duct to move it.
              </p>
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
        {message && <span className="hint">{message}</span>}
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

/** Whether every point of a section's path lies on one of the given duct runs (within 5 mm). */
function onRuns(points: Pt[], runIds: string[], drawing: Drawing): boolean {
  const runs = drawing.ducts.filter((r) => runIds.includes(r.id))
  if (runs.length !== new Set(runIds).size) return false
  return points.every((p) =>
    runs.some((r) => r.points.some((a, i) => i > 0 && closestOnSegment(p.x, p.y, r.points[i - 1].x, r.points[i - 1].y, a.x, a.y).d2 <= 25)),
  )
}

/** Two drawing points are the same joint (within 5 mm). */
const near = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y) <= 5

/** Everything picked: the extras, then the primary selection; only what still exists. */
function pickedOf(d: Drawing, sel: Selection, extra: Item[]): Item[] {
  return liveItems(d, uniqueItems([...extra, ...(sel ? [toItem(sel)] : [])]))
}

/** The drawing element a selection stands for: a section stands for the run that was clicked. */
function toItem(sel: NonNullable<Selection>): Item {
  return sel.kind === 'section' ? { kind: 'duct', id: sel.runId } : { kind: sel.kind, id: sel.id }
}

/** A right-click menu line. */
interface MenuEntry {
  label: string
  keys?: string
  run: () => void
  disabled?: boolean
  danger?: boolean
}
