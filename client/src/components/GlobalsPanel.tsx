// The system's global inputs and the design mode, floating over both tabs.
// Collapses to a one-line summary so it never hides the drawing or the table.
import { useEffect, useState } from 'react'
import type { GlobalInputs } from 'duct-engine'
import type { DesignMode } from '../model'
import { NumberInput } from './NumberInput'
import './GlobalsPanel.css'

const OPEN_KEY = 'duct-design:globals-open'

const FIELDS: { key: keyof GlobalInputs; label: string; unit: string }[] = [
  { key: 'startTotalPressurePa', label: 'Start total pressure', unit: 'Pa' },
  { key: 'designStaticPa', label: 'Design static', unit: 'Pa' },
  { key: 'toleranceTargetPa', label: 'Tolerance ±', unit: 'Pa' },
  { key: 'roughnessMm', label: 'Roughness', unit: 'mm' },
  { key: 'airDensityKgM3', label: 'Air density', unit: 'kg/m³' },
]

interface Props {
  value: GlobalInputs
  onChange: (g: GlobalInputs) => void
  mode: DesignMode
  onMode: (m: DesignMode) => void
  /** Which tab it floats over: it sits clear of that tab's panels. */
  tab: 'trace' | 'sheet'
  /** Auto mode: why some take-offs can't be put in band, if they can't. */
  note?: string | null
}

export function GlobalsPanel({ value, onChange, mode, onMode, tab, note }: Props) {
  const [open, setOpen] = useState(() => localStorage.getItem(OPEN_KEY) !== 'false')
  useEffect(() => localStorage.setItem(OPEN_KEY, String(open)), [open])

  return (
    <section className="globals-panel" data-tab={tab} data-open={open} aria-label="System inputs">
      <button className="globals-head" aria-expanded={open} onClick={() => setOpen((o) => !o)} title={open ? 'Collapse' : 'Expand'}>
        <span className="globals-title">System</span>
        <span className={`globals-summary mono ${note ? 'bad' : ''}`} title={note ?? undefined}>
          {value.startTotalPressurePa} Pa · {value.designStaticPa} ± {value.toleranceTargetPa} Pa · {mode === 'auto' ? 'Auto' : 'Custom'}
        </span>
        <svg viewBox="0 0 20 20" width="14" height="14" aria-hidden>
          <path d={open ? 'M5 8l5 5 5-5' : 'M5 12l5-5 5 5'} fill="none" stroke="currentColor" strokeWidth="1.6" />
        </svg>
      </button>
      {open && (
        <div className="globals-body">
          <div className="mode-row" role="radiogroup" aria-label="Design mode">
            <button
              role="radio"
              aria-checked={mode === 'auto'}
              onClick={() => onMode('auto')}
              title="Draw ducts and place diffusers: sizes and fittings are worked out on every change"
            >
              Auto
            </button>
            <button
              role="radio"
              aria-checked={mode === 'custom'}
              onClick={() => onMode('custom')}
              title="You set sizes and fittings; new sections start from the auto proposal"
            >
              Custom
            </button>
          </div>
          <p className="mode-note">
            {mode === 'auto' ? 'Widths and fittings follow the drawing. Heights are yours.' : 'Sizes and fittings are yours to set.'}
          </p>
          {note && <p className="mode-note bad">{note}</p>}
          {FIELDS.map((f) => (
            <label key={f.key}>
              <span>{f.label}</span>
              <NumberInput value={value[f.key]} min={0} onChange={(v) => onChange({ ...value, [f.key]: v ?? 0 })} />
              <small>{f.unit}</small>
            </label>
          ))}
        </div>
      )}
    </section>
  )
}
