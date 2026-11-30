import { useEffect, useMemo, useRef, useState } from 'react'
import { calculateSystem, InputError, type SystemResult } from 'duct-engine'
import { GlobalsForm } from './components/GlobalsForm'
import { SystemTable } from './components/SystemTable'
import { TraceView } from './trace/TraceView'
import { buildNetwork } from './trace/network'
import type { Drawing } from './trace/drawing'
import { AppMenu, type Theme } from './components/AppMenu'
import { emptySystem, parseSystem, type DuctSystem } from './model'
import './App.css'

const STORAGE_KEY = 'duct-design:system'
const THEME_KEY = 'duct-design:theme'
const TAB_KEY = 'duct-design:tab'

type Tab = 'sheet' | 'trace'

function loadSaved(): DuctSystem {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) return parseSystem(JSON.parse(raw))
  } catch {
    // Corrupt or old save: start empty.
  }
  return emptySystem()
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

  const replace = (next: DuctSystem) => {
    if (confirm('Replace the current system? Unsaved changes will be lost.')) setSystem(next)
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
  const network = useMemo(() => buildNetwork(system.drawing, system.input), [system.drawing, system.input])

  /** Drawing edits from Trace; when linked, the Sheet's sections follow immediately. */
  const changeDrawing = (drawing: Drawing) =>
    setSystem((s) => {
      if (!s.linked) return { ...s, drawing }
      const net = buildNetwork(drawing, s.input)
      // A drawing that can't be built (e.g. AHU deleted) keeps the last good sections.
      return net.input ? { ...s, drawing, input: net.input } : { ...s, drawing }
    })

  /** First link: the Sheet's sections are replaced by the traced network. */
  const link = () => {
    const manual = system.input.sections.filter((s) => !s.source).length
    if (manual && !confirm(`Replace the Sheet's ${manual} section${manual > 1 ? 's' : ''} with the ${network.stats.sections} traced on the plan?`)) return
    if (network.input) setSystem((s) => ({ ...s, linked: true, input: network.input! }))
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
        />
      </div>
      <div className="view sheet" hidden={tab !== 'sheet'}>
        <GlobalsForm
          value={system.input.globals}
          onChange={(globals) => setSystem({ ...system, input: { ...system.input, globals } })}
        />

        {system.linked && (
          <p className="banner linked">
            Sections come from the Trace drawing: change routes, lengths and diffusers there; sizes and fittings here.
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
        />
      </div>
    </div>
  )
}

export default App
