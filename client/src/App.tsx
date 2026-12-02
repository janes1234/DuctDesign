import { useEffect, useMemo, useRef, useState } from 'react'
import { calculateSystem, InputError, type SystemResult } from 'duct-engine'
import { GlobalsPanel } from './components/GlobalsPanel'
import { SystemTable } from './components/SystemTable'
import { TraceView } from './trace/TraceView'
import { buildNetwork } from './trace/network'
import { fitEndsToDiffusers, type Drawing } from './trace/drawing'
import { AppMenu, type Theme } from './components/AppMenu'
import { emptySystem, parseSystem, type DesignMode, type DuctSystem } from './model'
import { autoSize } from './autosize'
import './App.css'

const STORAGE_KEY = 'duct-design:system'
const THEME_KEY = 'duct-design:theme'
const TAB_KEY = 'duct-design:tab'

type Tab = 'sheet' | 'trace'

function loadSaved(): DuctSystem {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) return derive(parseSystem(JSON.parse(raw)))
  } catch {
    // Corrupt or old save: start empty.
  }
  return emptySystem()
}

/** Rebuilds the Sheet from the drawing when linked; Auto mode also sizes it. */
function derive(s: DuctSystem): DuctSystem {
  if (!s.linked) return s
  const net = buildNetwork(s.drawing, s.input, s.mode)
  // A drawing that can't be built (e.g. AHU deleted) keeps the last good sections.
  if (!net.input) return s
  // Auto: widths are carried over here and re-sized once the drawing settles (see App).
  return { ...s, input: net.input }
}

/** A Sheet nobody has typed into: the one blank section a new system starts with. */
function untouched(s: DuctSystem): boolean {
  const [only, ...rest] = s.input.sections
  return !rest.length && (!only || (!only.source && only.spigotQLps === 0 && only.fittings.length === 0))
}

/** Auto mode links the Sheet to the drawing by itself once it builds, unless the Sheet holds typed sections. */
function autoLink(s: DuctSystem): DuctSystem {
  if (s.mode !== 'auto' || s.linked || !untouched(s)) return s
  return buildNetwork(s.drawing, s.input, 'auto').input ? { ...s, linked: true } : s
}

function App() {
  const [system, setSystem] = useState<DuctSystem>(loadSaved)
  const [tab, setTab] = useState<Tab>(() => (localStorage.getItem(TAB_KEY) === 'sheet' ? 'sheet' : 'trace'))
  /** Section selected in either tab; the other tab highlights it too. */
  const [selectedSection, setSelectedSection] = useState<string | null>(null)
  const [theme, setTheme] = useState<Theme>(() => {
    const t = localStorage.getItem(THEME_KEY)
    return t === 'light' || t === 'dark' ? t : 'system'
  })
  const fileInput = useRef<HTMLInputElement>(null)

  // Autosave every change to the browser.
  useEffect(() => localStorage.setItem(STORAGE_KEY, JSON.stringify(system)), [system])
  useEffect(() => localStorage.setItem(TAB_KEY, tab), [tab])
  useEffect(() => {
    const root = document.documentElement
    if (theme === 'system') delete root.dataset.theme
    else root.dataset.theme = theme
    localStorage.setItem(THEME_KEY, theme)
  }, [theme])

  // Recalculate whenever the input changes. Invalid input gives an error instead of results.
  const { result, error } = useMemo((): { result: SystemResult | null; error: string | null } => {
    try {
      return { result: calculateSystem(system.input), error: null }
    } catch (e) {
      if (e instanceof InputError) return { result: null, error: e.message }
      throw e
    }
  }, [system.input])

  /** Bumped when another system is opened, so Trace fits the view to it. */
  const [opened, setOpened] = useState(0)
  const replace = (next: DuctSystem) => {
    if (!confirm('Replace the current system? Unsaved changes will be lost.')) return
    // Rebuild the Sheet from the drawing as loaded (loading fits duct ends to diffusers).
    setSystem(derive(next))
    setOpened((n) => n + 1)
  }

  const save = () => {
    const blob = new Blob([JSON.stringify(system, null, 2)], { type: 'application/json' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `${system.name.replace(/[^\w\- ]+/g, '').trim() || 'duct-system'}.json`
    a.click()
    URL.revokeObjectURL(a.href)
  }

  const open = async (file: File) => {
    try {
      replace(parseSystem(JSON.parse(await file.text())))
    } catch (e) {
      alert(`Could not open ${file.name}: ${(e as Error).message}`)
    }
  }

  // File shortcuts. Instant, never animated.
  const saveRef = useRef<() => void>(() => {})
  useEffect(() => {
    saveRef.current = save
  })
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return
      const k = e.key.toLowerCase()
      if (k === 's') {
        e.preventDefault()
        saveRef.current()
      } else if (k === 'o') {
        e.preventDefault()
        fileInput.current?.click()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // The drawing turned into branches and sections. Cheap enough to run on every change.
  const network = useMemo(() => buildNetwork(system.drawing, system.input, system.mode), [system.drawing, system.input, system.mode])

  /** Drawing edits from Trace; when linked, the Sheet's sections follow immediately. */
  // A duct end short of a diffuser's take-off is lengthened so the spigot sits on the duct.
  const changeDrawing = (drawing: Drawing) => setSystem((s) => derive(autoLink({ ...s, drawing: fitEndsToDiffusers(drawing) })))

  // Auto mode sizing. A big floor takes tens of ms, too slow for every pointer move,
  // so it runs once the drawing, globals or mode have settled.
  const [autoNote, setAutoNote] = useState<string | null>(null)
  const latest = useRef(system)
  useEffect(() => {
    latest.current = system
  })
  useEffect(() => {
    if (!system.linked || system.mode !== 'auto') return
    const t = setTimeout(() => {
      const before = latest.current
      const net = buildNetwork(before.drawing, before.input, 'auto')
      const sized = autoSize(net.input ?? before.input)
      setAutoNote(sized.note)
      // Skipped if the sections changed meanwhile: that change schedules its own sizing.
      setSystem((s) => (s.input === before.input && s.mode === 'auto' ? { ...s, input: sized.input } : s))
    }, 120)
    return () => clearTimeout(t)
  }, [system.drawing, system.input.globals, system.mode, system.linked])

  /** Auto: a section's height is set on the duct runs it lies on, and the widths re-size. */
  const setHeight = (sectionId: string, heightMm: number | null) =>
    setSystem((s) => {
      const runIds = new Set(s.input.sections.find((x) => x.id === sectionId)?.source?.runIds ?? [])
      const drawing = { ...s.drawing, ducts: s.drawing.ducts.map((r) => (runIds.has(r.id) ? { ...r, heightMm } : r)) }
      return derive({ ...s, drawing })
    })

  const setGlobals = (globals: DuctSystem['input']['globals']) =>
    setSystem((s) => {
      const next = { ...s, input: { ...s.input, globals } }
      return s.mode === 'auto' ? derive(next) : next
    })

  const setMode = (mode: DesignMode) => {
    if (mode === system.mode) return
    if (mode === 'auto' && system.linked && !confirm('Switch to Auto? Widths and fittings will be worked out from the drawing, replacing the ones set by hand.')) return
    // Custom keeps everything as it is, ready to edit.
    setSystem((s) => (mode === 'auto' ? derive(autoLink({ ...s, mode })) : { ...s, mode }))
  }

  /** First link: the Sheet's sections are replaced by the traced network. */
  const link = () => {
    const manual = system.input.sections.filter((s) => !s.source).length
    if (manual && !confirm(`Replace the Sheet's ${manual} section${manual > 1 ? 's' : ''} with the ${network.stats.sections} traced on the plan?`)) return
    if (network.input) setSystem((s) => derive({ ...s, linked: true }))
  }

  /** Keeps the current sections but stops following the drawing. */
  const unlink = () => {
    if (confirm('Stop building the Sheet from the drawing? The sections stay, but changes in Trace will no longer update them.')) {
      setSystem((s) => ({ ...s, linked: false }))
    }
  }

  return (
    <div className="app">
      <header className="topbar">
        <AppMenu
          onNew={() => replace(emptySystem())}
          onOpen={() => fileInput.current?.click()}
          onSave={save}
          theme={theme}
          onTheme={setTheme}
        />
        <input
          className="name"
          value={system.name}
          onChange={(e) => setSystem({ ...system, name: e.target.value })}
          aria-label="System name"
        />
        <nav className="tabs" role="tablist">
          <button role="tab" aria-selected={tab === 'trace'} onClick={() => setTab('trace')}>
            Trace
          </button>
          <button role="tab" aria-selected={tab === 'sheet'} onClick={() => setTab('sheet')}>
            Sheet
          </button>
        </nav>
        <span className="spacer" />
        <input
          ref={fileInput}
          type="file"
          accept=".json,application/json"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0]
            if (f) open(f)
            e.target.value = ''
          }}
        />
      </header>

      {/* Both views stay mounted: Trace keeps its GPU buffers, so switching tabs is instant. */}
      <div className="view" hidden={tab !== 'trace'}>
        <TraceView
          active={tab === 'trace'}
          drawing={system.drawing}
          onChange={changeDrawing}
          input={system.input}
          result={result}
          linked={system.linked}
          network={network}
          onInputChange={(input) => setSystem((s) => ({ ...s, input }))}
          onLink={link}
          selectedSection={selectedSection}
          onSelectSection={setSelectedSection}
          mode={system.mode}
          onSetHeight={setHeight}
          fitKey={opened}
        />
      </div>
      <div className="view sheet" hidden={tab !== 'sheet'}>

        {system.linked && (
          <p className="banner linked">
            {system.mode === 'auto'
              ? 'Auto: sections, widths and fittings come from the Trace drawing. Heights are yours; switch to Custom to set the rest by hand.'
              : 'Sections come from the Trace drawing: change routes, lengths and diffusers there; sizes and fittings here.'}
            {network.errors.length > 0 && <span className="bad"> The drawing has a problem: {network.errors[0]}</span>}
            <button onClick={unlink}>Unlink</button>
          </p>
        )}

        {error ? (
          <p className="banner error">Can't calculate: {error}</p>
        ) : result?.ok ? (
          <p className="banner ok">All checks pass.</p>
        ) : (
          <div className="banner warn">
            {result?.flags.length} check(s) failed:
            <ul>
              {result?.flags.map((f, i) => (
                <li key={i}>
                  <b>{f.sectionId}</b> {f.message}
                </li>
              ))}
            </ul>
          </div>
        )}

        <SystemTable
          input={system.input}
          result={result}
          linked={system.linked}
          selectedId={selectedSection}
          onSelect={setSelectedSection}
          onChange={(input) => setSystem({ ...system, input })}
          auto={system.linked && system.mode === 'auto'}
          onSetHeight={setHeight}
        />
      </div>
      <GlobalsPanel value={system.input.globals} onChange={setGlobals} mode={system.mode} onMode={setMode} tab={tab} note={system.linked && system.mode === 'auto' ? autoNote : null} />
    </div>
  )
}

export default App
