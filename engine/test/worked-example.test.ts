import { describe, expect, it } from 'vitest';
import fixture from './fixtures/worked-example.json' with { type: 'json' };
import { calculateSystem, equivalentDiameterMm, trueAreaMm2, velocityMs, velocityPressurePa } from '../src/index.js';
import type { SectionResult, SystemInput } from '../src/index.js';

const input = fixture.input as SystemInput;
const result = calculateSystem(input);
const byId = (id: string, r = result): SectionResult => {
  const s = r.sections.find(x => x.id === id);
  if (!s) throw new Error(`no section ${id}`);
  return s;
};

// Tolerances from the brief: values shown to 1 dp within 0.06, 2 dp within 0.006, De within 0.6 mm.
// Only fields that don't depend on friction are compared with the manual: the manual's friction
// (and so its Pt and Ps) comes from the sheet's curve fit, which the engine replaced with
// Darcy-Weisbach + Colebrook. Those are checked in 'Darcy-Colebrook pressures' below.
const TOLERANCE = {
  deMm: 0.6,
  qLps: 1e-9,
  velocityMs: 0.06,
  fittingLossPa: 0.06,
  velocityPressurePa: 0.06,
} as const;

// Ps by Darcy-Weisbach + Colebrook (μ 1.81e-5 Pa·s). Manual (curve fit) values in comments.
const COLEBROOK_PS: Record<string, number> = {
  '1.01': 84.9, // 84.9
  '1.02': 56.9, // 56.9
  '1.03': 29.0, // 30.1
  '1.04': 37.6, // 38.8
  '1.05': 32.5, // 33.8
  '1.06': 30.6, // 32.0
  '1.07': 31.6, // 33.2
  '1.08': 32.0, // 33.7
  '1.09': 31.4, // 33.3
  '2.01': 35.3, // 36.5
  '2.02': 32.3, // 33.8
  '2.03': 31.9, // 33.6
};

describe('manual worked example: CCL West Perimeter', () => {
  for (const row of fixture.expected.sections) {
    describe(`section ${row.id}`, () => {
      for (const [field, tol] of Object.entries(TOLERANCE) as [keyof typeof TOLERANCE, number][]) {
        it(`${field} = ${row[field]}`, () => {
          const actual = byId(row.id)[field];
          expect(Math.abs(actual - row[field]), `${row.id} ${field}: got ${actual}`).toBeLessThanOrEqual(tol);
        });
      }
    });
  }

  it('main run Ac within 0.1%', () => {
    fixture.expected.mainRun.ids.forEach((id, i) => {
      const want = fixture.expected.mainRun.acMm2[i]!;
      expect(Math.abs(byId(id).acMm2 - want) / want, id).toBeLessThanOrEqual(0.001);
    });
  });

  it('main run area and flow ratios to 2 dp, blank on the last section', () => {
    const { ids, areaRatio, flowRatio } = fixture.expected.mainRun;
    ids.forEach((id, i) => {
      const s = byId(id);
      for (const [actual, want] of [
        [s.areaRatio, areaRatio[i]],
        [s.flowRatio, flowRatio[i]],
      ] as const) {
        if (want === null || want === undefined) expect(actual, id).toBeNull();
        else expect(Math.abs(actual! - want), id).toBeLessThanOrEqual(0.006);
      }
    });
  });

  it('main run adjusted volumes and surface areas', () => {
    const { ids, adjustedQLps, surfaceAreaM2 } = fixture.expected.mainRun;
    ids.forEach((id, i) => {
      expect(byId(id).adjustedQLps, id).toBe(adjustedQLps[i]);
      expect(Math.abs(byId(id).surfaceAreaM2 - surfaceAreaM2[i]!), id).toBeLessThanOrEqual(0.06);
    });
  });

  it('branch lengths: main 48.9 m, branch 2 10.4 m', () => {
    for (const [id, want] of Object.entries(fixture.expected.branchLengthsM)) {
      const b = result.branches.find(x => x.id === Number(id))!;
      expect(b.lengthM).toBeCloseTo(want, 6);
    }
  });

  // 8 diffusers, plus the tee at 1.04 where branch 2 leaves: 9 sections with adjusted vol > 0.
  it('all 8 diffusers and the 1.04 tee pass the ±5 Pa check, no velocity or friction flags', () => {
    expect(input.sections.filter(s => s.spigotQLps > 0)).toHaveLength(8);
    const takeOffs = result.sections.filter(s => s.hasTakeOff);
    expect(takeOffs.map(s => s.id)).toEqual(['1.04', '1.05', '1.06', '1.07', '1.08', '1.09', '2.01', '2.02', '2.03']);
    expect(takeOffs.every(s => s.psInBand)).toBe(true);
    expect(result.flags).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it('1.03 has no take-off, so its Ps of 29 Pa (below the band) raises no flag', () => {
    expect(byId('1.03').hasTakeOff).toBe(false);
    expect(byId('1.03').psInBand).toBe(false);
    expect(byId('1.03').flags).toEqual([]);
  });
});

describe('Darcy-Colebrook pressures', () => {
  for (const [id, want] of Object.entries(COLEBROOK_PS)) {
    it(`${id} Ps = ${want}`, () => {
      expect(Math.abs(byId(id).staticPressurePa - want)).toBeLessThanOrEqual(0.06);
    });
  }

  it('every section: friction loss = rate x length, section loss = friction + fitting, Pt = previous Pt - fitting - friction, Ps = Pt - Pv', () => {
    for (const b of result.branches) {
      const rows = result.sections.filter(s => s.branchId === b.id);
      let pt = b.parentSectionId === null ? input.globals.startTotalPressurePa : byId(b.parentSectionId).totalPressurePa;
      for (const s of rows) {
        const len = input.sections.find(x => x.id === s.id)!.lengthM;
        expect(s.frictionLossPa).toBeCloseTo(s.frictionRatePaM * len, 9);
        expect(s.sectionLossPa, s.id).toBeCloseTo(s.frictionLossPa + s.fittingLossPa, 9);
        pt -= s.fittingLossPa + s.frictionLossPa;
        expect(s.totalPressurePa, s.id).toBeCloseTo(pt, 9);
        expect(s.staticPressurePa, s.id).toBeCloseTo(s.totalPressurePa - s.velocityPressurePa, 9);
      }
    }
  });
});

describe('extra tests', () => {
  it('equal-area De for 700 x 300 is 517 mm', () => {
    expect(equivalentDiameterMm(700, 300, 'equalArea')).toBeCloseTo(517, 0);
  });

  it('true-area velocity for 700 x 300 at 1210 l/s is 5.76 m/s, Pv about 20 Pa', () => {
    const v = velocityMs(1210, trueAreaMm2(700, 300));
    expect(v).toBeCloseTo(5.76, 2);
    expect(Math.round(velocityPressurePa(v, 1.2))).toBe(20);
    expect(calculateSystem(input, { velocityBasis: 'trueArea' }).sections[0]!.velocityMs).toBeCloseTo(5.76, 2);
  });

  it('start Pt 100 Pa: every Ps drops by exactly 10 Pa and every take-off fails', () => {
    const low = calculateSystem({ ...input, globals: { ...input.globals, startTotalPressurePa: 100 } });
    for (const s of low.sections) expect(s.staticPressurePa).toBeCloseTo(byId(s.id).staticPressurePa - 10, 9);
    expect(byId('1.05', low).staticPressurePa).toBeCloseTo(22.5, 1);
    const takeOffs = low.sections.filter(s => s.hasTakeOff);
    expect(takeOffs.every(s => s.flags.some(f => f.check === 'takeOffStatic'))).toBe(true);
    expect(low.ok).toBe(false);
  });

  it('1.04 at 700 wide instead of 950: no regain at the tee', () => {
    const narrow = calculateSystem({
      ...input,
      sections: input.sections.map(s => (s.id === '1.04' ? { ...s, widthMm: 700 } : s)),
    });
    expect(byId('1.04', narrow).staticPressurePa).toBeLessThan(38.8 - 5);
  });

  it('round duct (H null) runs and uses De = W', () => {
    const round = calculateSystem({
      ...input,
      sections: input.sections.map(s => (s.id === '2.03' ? { ...s, widthMm: 250, heightMm: null } : s)),
    });
    const s = byId('2.03', round);
    expect(s.deMm).toBe(250);
    expect(s.surfaceAreaM2).toBeCloseTo((Math.PI * 0.25) * 3.6, 9);
    expect(Number.isFinite(s.staticPressurePa)).toBe(true);
  });
});
