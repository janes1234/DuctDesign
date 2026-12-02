import { describe, expect, it } from 'vitest'
import { autoSize } from './autosize'
import { DEFAULT_GLOBALS, type EditorInput, type EditorSection } from './model'

const sec = (id: string, q: number, lengthM: number, after: string | null): EditorSection => ({
  id,
  branchId: 1,
  spigotQLps: q,
  widthMm: 400,
  heightMm: 300,
  lengthM,
  co: 0,
  fittings: [],
  source: { key: id, points: [], runIds: [], diffuserIds: q > 0 ? [`d${id}`] : [], after },
})

describe('autoSize: no reducer at a take-off', () => {
  it('keeps the take-off size through a section too short for a reducer', () => {
    const input: EditorInput = {
      globals: { ...DEFAULT_GLOBALS },
      branches: [{ id: 1, parentSectionId: null }],
      sections: [sec('1.1', 300, 4, null), sec('1.2', 0, 0.3, '1.1'), sec('1.3', 200, 4, '1.2'), sec('1.4', 100, 4, '1.3')],
    } as EditorInput
    const out = autoSize(input).input.sections
    const w = (id: string) => out.find((s) => s.id === id)!.widthMm
    expect(w('1.2')).toBe(w('1.1'))
    expect(out.find((s) => s.id === '1.2')!.fittings.some((f) => /reducer/i.test(f.name))).toBe(false)
  })
})
