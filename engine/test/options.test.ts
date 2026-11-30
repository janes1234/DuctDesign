import { describe, expect, it } from 'vitest';
import fixture from './fixtures/worked-example.json' with { type: 'json' };
import { calculateSystem, InputError } from '../src/index.js';
import type { SystemInput } from '../src/index.js';

const input = fixture.input as SystemInput;
const base = calculateSystem(input);
const ps = (r: ReturnType<typeof calculateSystem>, id: string) => r.sections.find(s => s.id === id)!.staticPressurePa;

describe('options', () => {
  it("fittingLossRow 'previous' uses the upstream Pv, the parent's for a branch's first section", () => {
    const r = calculateSystem(input, { fittingLossRow: 'previous' });
    const get = (id: string) => r.sections.find(s => s.id === id)!;
    expect(get('1.01').fittingLossPa).toBe(0);
    expect(get('1.05').fittingLossPa).toBeCloseTo(0.3 * get('1.04').velocityPressurePa, 9);
    expect(get('2.01').fittingLossPa).toBeCloseTo(0.25 * get('1.04').velocityPressurePa, 9);
  });

  it('applyBranchCcb subtracts Cc,b x Pv(parent) at the branch start only', () => {
    const withCcb = { ...input, branches: input.branches.map(b => (b.id === 2 ? { ...b, branchCcb: 0.5 } : b)) };
    const off = calculateSystem(withCcb);
    const on = calculateSystem(withCcb, { applyBranchCcb: true });
    const pv104 = base.sections.find(s => s.id === '1.04')!.velocityPressurePa;
    expect(ps(off, '2.01')).toBeCloseTo(ps(base, '2.01'), 9);
    expect(ps(on, '2.01')).toBeCloseTo(ps(base, '2.01') - 0.5 * pv104, 9);
    expect(ps(on, '1.05')).toBeCloseTo(ps(base, '1.05'), 9);
  });

  it('limits can be overridden', () => {
    const r = calculateSystem(input, { limits: { maxFirstSectionVelocityMs: 6 } });
    expect(r.flags.map(f => [f.check, f.sectionId])).toEqual([['firstSectionVelocity', '1.01']]);
  });

  it('nested branches add their flow to every upstream section', () => {
    const nested: SystemInput = {
      ...input,
      branches: [...input.branches, { id: 3, parentSectionId: '2.01' }],
      sections: [...input.sections, { id: '3.01', branchId: 3, spigotQLps: 100, widthMm: 200, heightMm: 200, lengthM: 2, co: 0.5 }],
    };
    const r = calculateSystem(nested);
    const q = (id: string) => r.sections.find(s => s.id === id)!.qLps;
    expect(q('1.01')).toBe(1310);
    expect(q('2.01')).toBe(550);
    expect(r.sections.find(s => s.id === '2.01')!.adjustedQLps).toBe(250);
    expect(r.branches.find(b => b.id === 2)!.totalQLps).toBe(550);
  });
});

describe('input errors', () => {
  const bad = (patch: Partial<SystemInput>) => () => calculateSystem({ ...input, ...patch });

  it('needs exactly one main branch', () => {
    expect(bad({ branches: input.branches.map(b => ({ ...b, parentSectionId: null })) })).toThrow(InputError);
  });
  it('rejects a branch leaving from an unknown section', () => {
    expect(bad({ branches: [input.branches[0]!, { id: 2, parentSectionId: '9.99' }] })).toThrow(/unknown section 9.99/);
  });
  it('rejects a section on an unknown branch', () => {
    expect(bad({ sections: [...input.sections, { ...input.sections[0]!, id: '7.01', branchId: 7 }] })).toThrow(/unknown branch 7/);
  });
  it('rejects branches that feed each other', () => {
    const loop: SystemInput = {
      ...input,
      branches: [...input.branches, { id: 3, parentSectionId: '4.01' }, { id: 4, parentSectionId: '3.01' }],
      sections: [
        ...input.sections,
        { ...input.sections[11]!, id: '3.01', branchId: 3 },
        { ...input.sections[11]!, id: '4.01', branchId: 4 },
      ],
    };
    expect(() => calculateSystem(loop)).toThrow(/feeds itself/);
  });
  it('rejects zero width', () => {
    expect(bad({ sections: input.sections.map((s, i) => (i === 0 ? { ...s, widthMm: 0 } : s)) })).toThrow(/width/);
  });
});
