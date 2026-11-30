import { useEffect, useRef } from 'react'
import { NumberInput } from './NumberInput'
import { addFitting, FITTING_CATALOGUE, totalCo, type EditorSection, type Fitting } from '../model'
import './FittingsEditor.css'

interface Props {
  section: EditorSection
  /** Velocity pressure of the section, to show each fitting's loss. Undefined if it can't be calculated. */
  pvPa: number | undefined
  onChange: (fittings: Fitting[]) => void
  onClose: () => void
}

const pa = (co: number, pv: number | undefined) => (pv === undefined ? '–' : (co * pv).toFixed(1))

/** Modal list of a section's fittings. Changes apply immediately; Esc, Done or a click outside closes it. */
export function FittingsEditor({ section, pvPa, onChange, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const { fittings } = section

  useEffect(() => {
    dialog.current?.showModal()
  }, [])

  const update = (i: number, patch: Partial<Fitting>) =>
    onChange(fittings.map((f, j) => (j === i ? { ...f, ...patch } : f)))
  const remove = (i: number) => onChange(fittings.filter((_, j) => j !== i))
  const total = totalCo(fittings)

  return (
    <dialog
      ref={dialog}
      className="fittings"
      onClose={onClose}
      // A click on the backdrop lands on the dialog element itself.
      onClick={(e) => e.target === dialog.current && dialog.current.close()}
    >
      <header>
        <h2>Fittings in section {section.id}</h2>
        <span className="muted">Pv {pvPa === undefined ? '–' : pvPa.toFixed(1)} Pa</span>
      </header>

      {fittings.length === 0 ? (
        <p className="empty">No fittings yet. Add one below.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Fitting</th>
              <th>Co each</th>
              <th>Qty</th>
              <th>Loss<small>Pa</small></th>
              <th />
            </tr>
          </thead>
          <tbody>
            {fittings.map((f, i) => (
              <tr key={i}>
                <td>
                  <input
                    className="name"
                    value={f.name}
                    placeholder="Name, e.g. Bend r/W 1.5"
                    autoFocus={f.name === ''}
                    onChange={(e) => update(i, { name: e.target.value })}
                  />
                </td>
                <td>
                  <NumberInput value={f.co} min={0} onChange={(v) => update(i, { co: v ?? 0 })} />
                </td>
                <td className="qty">
                  <button aria-label="One fewer" disabled={f.count <= 1} onClick={() => update(i, { count: f.count - 1 })}>
                    −
                  </button>
                  <span>{f.count}</span>
                  <button aria-label="One more" onClick={() => update(i, { count: f.count + 1 })}>
                    +
                  </button>
                </td>
                <td className="loss">{pa(f.co * f.count, pvPa)}</td>
                <td>
                  <button className="remove" aria-label={`Remove ${f.name}`} onClick={() => remove(i)}>
                    ×
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <div className="add">
        <span className="muted">Add:</span>
        {FITTING_CATALOGUE.map((t) => (
          <button key={t.name} title={`Co ${t.co}`} onClick={() => onChange(addFitting(fittings, t))}>
            {t.name}
          </button>
        ))}
        <button onClick={() => onChange([...fittings, { name: '', co: 0, count: 1 }])}>Custom…</button>
      </div>

      <footer>
        <span>
          Total Co <b>{total}</b> · fitting loss <b>{pa(total, pvPa)} Pa</b>
        </span>
        <button className="primary" onClick={() => dialog.current?.close()}>
          Done
        </button>
      </footer>
    </dialog>
  )
}
