// Pure functions that change a system. Components call these and never
// edit the system directly, so numbering and fitting rules live in one place.
import { TYPICAL_COEFFICIENTS, type Section, type SystemInput } from 'duct-engine'
import { emptyDrawing, parseDrawing, type Drawing } from './trace/drawing'
import type { SectionSource } from './trace/network'

/** One fitting in a section. `count` of them, each with loss coefficient `co`. */
export interface Fitting {
  name: string
  co: number
  count: number
}

/**
 * A section as the editor keeps it: the engine's Section plus its fittings.
 * `co` is always the total of the fittings (ASHRAE ΣC); only setFittings changes it.
 */
export interface EditorSection extends Section {
  fittings: Fitting[]
  /** Set when the section was built from the Trace drawing. */
  source?: SectionSource
}

export interface EditorInput extends Omit<SystemInput, 'sections'> {
  sections: EditorSection[]
}

export interface DuctSystem {
  name: string
  input: EditorInput
  /** What was traced on the plan (Trace tab). */
  drawing: Drawing
  /** True when the sheet's sections are built from the drawing. */
  linked: boolean
  /**
   * auto: sizes and fittings are worked out from the drawing on every change.
   * custom: the engineer sets them; new sections start from the auto proposal.
   */
  mode: DesignMode
}

export type DesignMode = 'auto' | 'custom'

/** The fittings offered as quick-add buttons. */
export const FITTING_CATALOGUE: readonly { name: string; co: number }[] = Object.values(TYPICAL_COEFFICIENTS).map(
  (t) => ({ name: t.label, co: t.co }),
)

export const DEFAULT_GLOBALS: SystemInput['globals'] = {
  startTotalPressurePa: 110,
  designStaticPa: 35,
  toleranceTargetPa: 5,
  roughnessMm: 0.15,
  airDensityKgM3: 1.2,
}

/** ΣC: total loss coefficient of a list of fittings. */
export const totalCo = (fittings: Fitting[]) =>
  // Round away float noise (0.05 + 0.1 = 0.15000000000000002).
  Math.round(fittings.reduce((sum, f) => sum + f.co * f.count, 0) * 1e9) / 1e9

const newSection = (branchId: number, from?: Section): EditorSection => ({
  id: '',
  branchId,
  spigotQLps: 0,
  widthMm: from?.widthMm ?? 400,
  heightMm: from ? from.heightMm : 300,
  lengthM: 1,
  co: 0,
  fittings: [],
})

export function emptySystem(): DuctSystem {
  return {
    name: 'New system',
    drawing: emptyDrawing(),
    linked: false,
    mode: 'auto',
    input: renumber({
      globals: { ...DEFAULT_GLOBALS },
      branches: [{ id: 1, parentSectionId: null, branchCcb: null }],
      sections: [newSection(1)],
    }),
  }
}

/** Section id for the nth (0-based) section of a branch: 1.01, 1.02, ... */
const sectionId = (branchId: number, index: number) =>
  `${branchId}.${String(index + 1).padStart(2, '0')}`

/**
 * Sorts sections by branch, gives them sequential ids, and points branches
 * at their parent's new id. Keeps the order of sections within a branch.
 */
export function renumber(input: EditorInput): EditorInput {
  const branchIds = input.branches.map((b) => b.id).sort((a, b) => a - b)
  const renamed = new Map<string, string>()
  const sections: EditorSection[] = []
  for (const bid of branchIds) {
    input.sections
      .filter((s) => s.branchId === bid)
      .forEach((s, i) => {
        const id = sectionId(bid, i)
        if (s.id) renamed.set(s.id, id)
        sections.push({ ...s, id })
      })
  }
  const branches = input.branches.map((b) => ({
    ...b,
    parentSectionId: b.parentSectionId && (renamed.get(b.parentSectionId) ?? b.parentSectionId),
  }))
  return { ...input, branches, sections }
}

/** Changes a section's sizes, length or airflow. Fittings go through setFittings. */
export function updateSection(
  input: EditorInput,
  id: string,
  patch: Partial<Omit<EditorSection, 'co' | 'fittings'>>,
): EditorInput {
  return { ...input, sections: input.sections.map((s) => (s.id === id ? { ...s, ...patch } : s)) }
}

/** Replaces a section's fittings and sets its Co to their total. */
export function setFittings(input: EditorInput, id: string, fittings: Fitting[]): EditorInput {
  return {
    ...input,
    sections: input.sections.map((s) => (s.id === id ? { ...s, fittings, co: totalCo(fittings) } : s)),
  }
}

/** Adds one of a catalogue fitting: bumps the count if the section already has it. */
export function addFitting(fittings: Fitting[], add: { name: string; co: number }): Fitting[] {
  const i = fittings.findIndex((f) => f.name === add.name && f.co === add.co)
  if (i < 0) return [...fittings, { ...add, count: 1 }]
  return fittings.map((f, j) => (j === i ? { ...f, count: f.count + 1 } : f))
}

/** Inserts a new section after `afterId`, copying its size. */
export function insertSectionAfter(input: EditorInput, afterId: string): EditorInput {
  const i = input.sections.findIndex((s) => s.id === afterId)
  const from = input.sections[i]
  const sections = [...input.sections]
  sections.splice(i + 1, 0, newSection(from.branchId, from))
  return renumber({ ...input, sections })
}

/** Branches that leave from this section. A section with any can't be deleted. */
export const childBranches = (input: EditorInput, sectionId: string) =>
  input.branches.filter((b) => b.parentSectionId === sectionId)

export function deleteSection(input: EditorInput, id: string): EditorInput {
  const s = input.sections.find((x) => x.id === id)
  if (!s || childBranches(input, id).length) return input
  const rest = input.sections.filter((x) => x.id !== id)
  // Removing a branch's last section removes the branch (never the main run).
  const branchEmpty = !rest.some((x) => x.branchId === s.branchId)
  if (branchEmpty && s.branchId === 1) return input
  const branches = branchEmpty ? input.branches.filter((b) => b.id !== s.branchId) : input.branches
  return renumber({ ...input, branches, sections: rest })
}

/** Adds a branch leaving from `parentSectionId`, with one section. */
export function addBranch(input: EditorInput, parentSectionId: string): EditorInput {
  const id = Math.max(...input.branches.map((b) => b.id)) + 1
  const parent = input.sections.find((s) => s.id === parentSectionId)
  return renumber({
    ...input,
    branches: [...input.branches, { id, parentSectionId, branchCcb: null }],
    sections: [...input.sections, newSection(id, parent)],
  })
}

/**
 * Fittings for a section saved before fittings existed (Co only): one fitting
 * named after the typical fitting with that Co, or "Fitting" if none matches.
 */
function fittingsFromCo(co: number): Fitting[] {
  if (!co) return []
  const match = FITTING_CATALOGUE.find((t) => t.co === co)
  return [{ name: match?.name ?? 'Fitting', co, count: 1 }]
}

const isFitting = (f: unknown): f is Fitting => {
  const x = f as Fitting
  return typeof x?.name === 'string' && Number.isFinite(x.co) && Number.isInteger(x.count) && x.count > 0
}

/** Loose check that a parsed JSON file looks like a saved system; fills in fittings for old files. */
export function parseSystem(json: unknown): DuctSystem {
  const o = json as { name?: unknown; input?: Partial<SystemInput>; drawing?: unknown; linked?: unknown; mode?: unknown }
  const inp = o?.input
  if (!inp || typeof inp !== 'object' || !inp.globals || !Array.isArray(inp.branches) || !Array.isArray(inp.sections)) {
    throw new Error('Not a duct system file (expected name and input with globals, branches, sections).')
  }
  const sections = (inp.sections as (Section & { fittings?: unknown })[]).map((s): EditorSection => {
    const fittings =
      Array.isArray(s.fittings) && s.fittings.every(isFitting) ? (s.fittings as Fitting[]) : fittingsFromCo(s.co)
    const src = (s as { source?: SectionSource }).source
    const source = src && typeof src.key === 'string' && Array.isArray(src.points) ? src : undefined
    return { ...s, fittings, co: totalCo(fittings), source }
  })
  return {
    name: typeof o.name === 'string' ? o.name : 'Untitled',
    drawing: parseDrawing(o.drawing),
    linked: o.linked === true,
    // Files saved before modes existed were edited by hand: keep them custom.
    mode: o.mode === 'auto' ? 'auto' : 'custom',
    input: renumber({ globals: inp.globals, branches: inp.branches, sections }),
  }
}
