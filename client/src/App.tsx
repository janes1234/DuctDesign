import { useEffect, useMemo, useRef, useState } from 'react'
import { calculateSystem, InputError, type SystemResult } from 'duct-engine'
import example from './examples/worked-example.json'
import { GlobalsForm } from './components/GlobalsForm'
import { SystemTable } from './components/SystemTable'
import { emptySystem, parseSystem, type DuctSystem } from './model'
import './App.css'

const STORAGE_KEY = 'duct-design:system'

function loadSaved(): DuctSystem {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) return parseSystem(JSON.parse(raw))
  } catch {
    // Corrupt or old save: fall through to the example.
  }
  return parseSystem(example)
}

function App() {
  const [system, setSystem] = useState<DuctSystem>(loadSaved)
  const fileInput = useRef<HTMLInputElement>(null)

  // Autosave every change to the browser.
  useEffect(() => localStorage.setItem(STORAGE_KEY, JSON.stringify(system)), [system])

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

  return (
    <main>
      <header className="toolbar">
        <input
          className="name"
          value={system.name}
          onChange={(e) => setSystem({ ...system, name: e.target.value })}
          aria-label="System name"
        />
        <button onClick={() => replace(emptySystem())}>New</button>
        <button onClick={() => replace(parseSystem(example))}>Load example</button>
        <button onClick={() => fileInput.current?.click()}>Open…</button>
        <button onClick={save}>Save</button>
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

      <GlobalsForm
        value={system.input.globals}
        onChange={(globals) => setSystem({ ...system, input: { ...system.input, globals } })}
      />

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

      <SystemTable input={system.input} result={result} onChange={(input) => setSystem({ ...system, input })} />
    </main>
  )
}

export default App
