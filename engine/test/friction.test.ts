import { describe, expect, it } from 'vitest';
import { colebrookFrictionFactor, frictionRatePaM } from '../src/index.js';

// Reference values from an independent bisection solve of the Colebrook equation;
// they agree with the Moody chart (e.g. smooth pipe at Re 1e5: f = 0.0180).
describe('Colebrook friction factor', () => {
  const cases: [re: number, relRoughness: number, f: number][] = [
    [1e5, 0, 0.01799],
    [1e6, 1e-4, 0.013441],
    [1e5, 1e-3, 0.022175],
    [4e3, 0, 0.039907],
    [1e7, 1e-2, 0.03791],
  ];
  for (const [re, rr, want] of cases) {
    it(`Re ${re}, ε/D ${rr}: f = ${want}`, () => {
      expect(colebrookFrictionFactor(re, rr)).toBeCloseTo(want, 5);
    });
  }

  it('satisfies the Colebrook equation', () => {
    const re = 2.1e5, rr = 3.06e-4;
    const f = colebrookFrictionFactor(re, rr);
    const residual = 1 / Math.sqrt(f) + 2 * Math.log10(rr / 3.7 + 2.51 / (re * Math.sqrt(f)));
    expect(Math.abs(residual)).toBeLessThan(1e-9);
  });

  it('laminar below Re 2300: f = 64 / Re', () => {
    expect(colebrookFrictionFactor(1000, 1e-3)).toBeCloseTo(0.064, 12);
  });
});

describe('Darcy-Weisbach friction rate', () => {
  it('1210 l/s in De 490 mm, galvanised 0.15 mm: 0.891 Pa/m', () => {
    expect(frictionRatePaM(1210, 490, 0.15, 1.2)).toBeCloseTo(0.89096, 4);
  });

  it('100 l/s in De 200 mm: 0.728 Pa/m', () => {
    expect(frictionRatePaM(100, 200, 0.15, 1.2)).toBeCloseTo(0.72777, 4);
  });

  it('rougher duct (3 mm) raises friction by under 2x, not 20x', () => {
    const steel = frictionRatePaM(1210, 490, 0.15, 1.2);
    const rough = frictionRatePaM(1210, 490, 3, 1.2);
    expect(rough).toBeCloseTo(1.6496, 3);
    expect(rough / steel).toBeLessThan(2);
  });

  it('no flow, no friction', () => {
    expect(frictionRatePaM(0, 300, 0.15, 1.2)).toBe(0);
  });
});
