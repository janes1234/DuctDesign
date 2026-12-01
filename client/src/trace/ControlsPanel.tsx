// The canvas controls: what the current tool does, then the mouse and keys that always work.
// Floats bottom-left of the canvas and collapses to its title, like the System panel.
import { useEffect, useState } from 'react'
import './ControlsPanel.css'

const OPEN_KEY = 'duct-design:controls-open'

/** Always available, whatever the tool. */
const GENERAL: [string, string][] = [
  ['Right-drag', 'Move around'],
  ['Scroll', 'Zoom'],
  ['Right-click', 'Options in Select; back to Select in other tools'],
  ['Ctrl+C / V / D', 'Copy, paste, duplicate'],
  ['Ctrl+A', 'Select all'],
  ['Ctrl+Z', 'Undo'],
  ['Esc', 'Cancel'],
  ['F3', 'Object snap'],
  ['F8', 'Ortho (hold Shift to flip)'],
  ['Home', 'Fit the whole plan'],
]

interface Props {
  /** The current tool's name. */
  tool: string
  /** What the current tool does, one action per line. */
  steps: string[]
  /** The expanded tool panel: closed, names only, or with help. Sits clear of it. */
  rail: 'closed' | 'names' | 'help'
}

export function ControlsPanel({ tool, steps, rail }: Props) {
  const [open, setOpen] = useState(() => localStorage.getItem(OPEN_KEY) === 'true')
  useEffect(() => localStorage.setItem(OPEN_KEY, String(open)), [open])

  return (
    <section className="controls-panel" data-open={open} data-rail={rail} aria-label="Controls">
      <button className="controls-head" aria-expanded={open} onClick={() => setOpen((o) => !o)} title={open ? 'Collapse' : 'Show the controls'}>
        <span className="controls-title">Controls</span>
        <span className="controls-summary">{tool}</span>
        <svg viewBox="0 0 20 20" width="14" height="14" aria-hidden>
          <path d={open ? 'M5 8l5 5 5-5' : 'M5 12l5-5 5 5'} fill="none" stroke="currentColor" strokeWidth="1.6" />
        </svg>
      </button>
      {open && (
        <div className="controls-body">
          <h3>{tool}</h3>
          <ul>
            {steps.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
          <h3>Always</h3>
          <dl>
            {GENERAL.map(([k, v]) => (
              <div key={k}>
                <dt>
                  <kbd>{k}</kbd>
                </dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
    </section>
  )
}
