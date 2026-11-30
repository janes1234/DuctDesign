import type { GlobalInputs } from 'duct-engine'
import { NumberInput } from './NumberInput'
import './GlobalsForm.css'

const FIELDS: { key: keyof GlobalInputs; label: string; unit: string }[] = [
  { key: 'startTotalPressurePa', label: 'Start total pressure', unit: 'Pa' },
  { key: 'designStaticPa', label: 'Design static', unit: 'Pa' },
  { key: 'toleranceTargetPa', label: 'Tolerance ±', unit: 'Pa' },
  { key: 'roughnessMm', label: 'Roughness', unit: 'mm' },
  { key: 'airDensityKgM3', label: 'Air density', unit: 'kg/m³' },
]

export function GlobalsForm({ value, onChange }: { value: GlobalInputs; onChange: (g: GlobalInputs) => void }) {
  return (
    <fieldset className="globals">
      {FIELDS.map((f) => (
        <label key={f.key}>
          {f.label}
          <span>
            <NumberInput value={value[f.key]} min={0} onChange={(v) => onChange({ ...value, [f.key]: v ?? 0 })} />
            <small>{f.unit}</small>
          </span>
        </label>
      ))}
    </fieldset>
  )
}
