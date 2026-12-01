import { useState } from 'react'
import type { CheckId, SystemResult } from 'duct-engine'
import { NumberInput } from './NumberInput'
import { FittingsEditor } from './FittingsEditor'
import {
  addBranch,
  childBranches,
  deleteSection,
  insertSectionAfter,
  setFittings,
  updateSection,
  type EditorInput,
  type EditorSection,
} from '../model'
import './SystemTable.css'

interface Props {
  input: EditorInput
  /** Null when the input can't be calculated (see the error banner). */
  result: SystemResult | null
  onChange: (input: EditorInput) => void
  /** Sections come from the Trace drawing: routes, lengths and airflows are read-only here. */
  linked?: boolean
  /** Section highlighted in both tabs. */
  selectedId?: string | null
  onSelect?: (id: string | null) => void
  /** Auto mode: widths and fittings are worked out; the height edits the duct runs (onSetHeight). */
  auto?: boolean
  onSetHeight?: (sectionId: string, heightMm: number | null) => void
}

const n = (v: number | undefined, d = 1) => (v === undefined ? '' : v.toFixed(d))

/** "Bend ×2, Reducer < 30°" */
const fittingSummary = (s: EditorSection) =>
  s.fittings.map((f) => (f.count > 1 ? `${f.name || 'Custom'} ×${f.count}` : f.name || 'Custom')).join(', ')

export function SystemTable({ input, result, onChange, linked = false, selectedId = null, onSelect, auto = false, onSetHeight }: Props) {
  const resultById = new Map(result?.sections.map((r) => [r.id, r]))
  const flagsOf = (id: string) => new Set<CheckId>(result?.flags.filter((f) => f.sectionId === id).map((f) => f.check))
  const set = (id: string, patch: Parameters<typeof updateSection>[2]) => onChange(updateSection(input, id, patch))
  // Section whose fittings are open in the dialog.
  const [editing, setEditing] = useState<string | null>(null)
  const editingSection = input.sections.find((s) => s.id === editing)

  const branches = [...input.branches].sort((a, b) => a.id - b.id)

  return (
    <>
    <table className="sheet">
      <thead>
        <tr className="groups">
          <th colSpan={6}>Input</th>
          <th colSpan={8}>Calculated</th>
          <th />
        </tr>
        <tr>
          <th>Section</th>
          <th title="Diffuser airflow leaving at the end of the section">Spigot Q<small>l/s</small></th>
          <th>W<small>mm</small></th>
          <th title="Leave empty for round duct (W = diameter)">H<small>mm</small></th>
          <th>Length<small>m</small></th>
          <th title="Fittings in the section and their total loss coefficient (ΣCo)">Fittings<small>ΣCo</small></th>
          <th>Q<small>l/s</small></th>
          <th>De<small>mm</small></th>
          <th>V<small>m/s</small></th>
          <th>Friction<small>Pa/m</small></th>
          <th>Pv<small>Pa</small></th>
          <th title="Sectional loss (ASHRAE Eq. 33): friction + fitting. Pt drops by this across the section.">Loss<small>Pa</small></th>
          <th>Pt<small>Pa</small></th>
          <th>Ps<small>Pa</small></th>
          <th />
        </tr>
      </thead>
      {branches.map((b) => (
        <tbody key={b.id}>
          <tr className="branch">
            <td colSpan={15}>
              {b.id === 1 ? 'Branch 1 · main run' : `Branch ${b.id} · leaves from ${b.parentSectionId}`}
            </td>
          </tr>
          {input.sections
            .filter((s) => s.branchId === b.id)
            .map((s) => {
              const r = resultById.get(s.id)
              const f = flagsOf(s.id)
              const bad = (c: CheckId) => (f.has(c) ? 'bad' : undefined)
              const hasChildren = childBranches(input, s.id).length > 0
              const onlyMain = s.branchId === 1 && input.sections.filter((x) => x.branchId === 1).length === 1
              return (
                <tr key={s.id} className={s.id === selectedId ? 'selected' : undefined}>
                  <td className="id">
                    <button className="id-button" title="Select this section (also highlights it in Trace)" onClick={() => onSelect?.(s.id === selectedId ? null : s.id)}>
                      {s.id}
                    </button>
                  </td>
                  <td className={linked ? 'locked' : undefined} title={linked ? 'Set by the diffusers in Trace' : undefined}>
                    {linked ? n(s.spigotQLps, 0) : <NumberInput value={s.spigotQLps} min={0} onChange={(v) => set(s.id, { spigotQLps: v ?? 0 })} />}
                  </td>
                  {auto ? (
                    <td className="locked" title="Auto: sized to put every take-off in band">{s.widthMm}</td>
                  ) : (
                    <td><NumberInput value={s.widthMm} min={0} onChange={(v) => set(s.id, { widthMm: v ?? 0 })} /></td>
                  )}
                  <td>
                    <NumberInput
                      value={s.heightMm}
                      min={0}
                      allowNull
                      onChange={(v) => (auto && onSetHeight ? onSetHeight(s.id, v) : set(s.id, { heightMm: v }))}
                    />
                  </td>
                  <td className={linked ? 'locked' : undefined} title={linked ? 'Measured from the drawing in Trace' : undefined}>
                    {linked ? n(s.lengthM, 2) : <NumberInput value={s.lengthM} min={0} onChange={(v) => set(s.id, { lengthM: v ?? 0 })} />}
                  </td>
                  <td className={auto ? 'locked' : undefined}>
                    {auto ? (
                      <span className="fittings-cell" title={`Auto: ${fittingSummary(s) || 'no fittings'}`}>
                        <span className="names">{fittingSummary(s)}</span>
                        <span className="co">{s.co || ''}</span>
                      </span>
                    ) : (
                      <button
                        className={`fittings-cell ${s.fittings.length ? '' : 'empty'}`}
                        title={s.fittings.length ? `${fittingSummary(s)} (click to edit)` : 'Add fittings'}
                        onClick={() => setEditing(s.id)}
                      >
                        <span className="names">{s.fittings.length ? fittingSummary(s) : '+ Add'}</span>
                        <span className="co">{s.co || ''}</span>
                      </button>
                    )}
                  </td>
                  <td className="out">{n(r?.qLps, 0)}</td>
                  <td className="out">{n(r?.deMm, 0)}</td>
                  <td className={`out ${bad('firstSectionVelocity') ?? bad('minVelocity') ?? ''}`}>{n(r?.velocityMs, 2)}</td>
                  <td className={`out ${bad('friction') ?? ''}`}>{n(r?.frictionRatePaM, 2)}</td>
                  <td className="out">{n(r?.velocityPressurePa)}</td>
                  <td className="out" title={r && `Friction ${n(r.frictionLossPa, 2)} + fitting ${n(r.fittingLossPa, 2)} Pa`}>
                    {n(r?.sectionLossPa)}
                  </td>
                  <td className="out">{n(r?.totalPressurePa)}</td>
                  <td className={`out ${bad('takeOffStatic') ?? (r?.hasTakeOff && r.psInBand ? 'good' : '')}`}>
                    {n(r?.staticPressurePa)}
                  </td>
                  <td className="actions" hidden={linked}>
                    <button title="Insert a section after this one" onClick={() => onChange(insertSectionAfter(input, s.id))}>+</button>
                    <button title="Start a new branch from the end of this section" onClick={() => onChange(addBranch(input, s.id))}>⑂</button>
                    <button
                      title={hasChildren ? 'A branch leaves from this section; delete that branch first' : 'Delete section'}
                      disabled={hasChildren || onlyMain}
                      onClick={() => onChange(deleteSection(input, s.id))}
                    >
                      ×
                    </button>
                  </td>
                </tr>
              )
            })}
        </tbody>
      ))}
    </table>
    {editingSection && (
      <FittingsEditor
        section={editingSection}
        pvPa={resultById.get(editingSection.id)?.velocityPressurePa}
        onChange={(fittings) => onChange(setFittings(input, editingSection.id, fittings))}
        onClose={() => setEditing(null)}
      />
    )}
    </>
  )
}
