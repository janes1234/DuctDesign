import { useState } from 'react'
import './NumberInput.css'

interface Props {
  value: number | null
  onChange: (v: number | null) => void
  /** Empty box means null (used for round duct height). */
  allowNull?: boolean
  min?: number
  title?: string
  className?: string
}

/**
 * A number box that keeps what you type ("0.", "", "-") while it isn't a
 * valid number yet, and only reports values that parse.
 */
export function NumberInput({ value, onChange, allowNull, min, title, className }: Props) {
  const [draft, setDraft] = useState<string | null>(null)
  const shown = draft ?? (value === null ? '' : String(value))

  const parse = (text: string): number | null | undefined => {
    if (text.trim() === '') return allowNull ? null : undefined
    const v = Number(text)
    if (!Number.isFinite(v) || (min !== undefined && v < min)) return undefined
    return v
  }
  const invalid = draft !== null && parse(draft) === undefined

  return (
    <input
      className={`num ${invalid ? 'invalid' : ''} ${className ?? ''}`}
      inputMode="decimal"
      title={title}
      value={shown}
      onChange={(e) => {
        setDraft(e.target.value)
        const v = parse(e.target.value)
        if (v !== undefined) onChange(v)
      }}
      onBlur={() => setDraft(null)}
    />
  )
}
