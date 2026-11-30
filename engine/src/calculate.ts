import { checkSection, DEFAULT_LIMITS, isPsInBand } from './checks.js';
import { frictionRatePaM } from './friction.js';
import {
  circleAreaMm2,
  equivalentDiameterMm,
  surfaceAreaM2,
  trueAreaMm2,
  velocityMs,
  velocityPressurePa,
} from './geometry.js';
import type {
  Branch,
  BranchResult,
  CalcOptions,
  CheckLimits,
  Section,
  SectionResult,
  SystemInput,
  SystemResult,
} from './types.js';

export type CalcOptionsInput = Partial<Omit<CalcOptions, 'limits'>> & { limits?: Partial<CheckLimits> };

export const DEFAULT_OPTIONS: CalcOptions = {
  deMethod: 'huebscher',
  velocityBasis: 'equivalentCircle',
  fittingLossRow: 'current',
  applyBranchCcb: false,
  limits: DEFAULT_LIMITS,
};

/** Thrown for input the engine cannot walk: missing main run, unknown parent, cycles, bad sizes. */
export class InputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InputError';
  }
}

export function resolveOptions(input: CalcOptionsInput = {}): CalcOptions {
  return {
    deMethod: input.deMethod ?? DEFAULT_OPTIONS.deMethod,
    velocityBasis: input.velocityBasis ?? DEFAULT_OPTIONS.velocityBasis,
    fittingLossRow: input.fittingLossRow ?? DEFAULT_OPTIONS.fittingLossRow,
    applyBranchCcb: input.applyBranchCcb ?? DEFAULT_OPTIONS.applyBranchCcb,
    limits: { ...DEFAULT_LIMITS, ...input.limits },
  };
}

interface Network {
  mainBranch: Branch;
  branchById: Map<number, Branch>;
  sectionsByBranch: Map<number, Section[]>;
  /** Branches leaving each section, keyed by parent section id. */
  childBranches: Map<string, Branch[]>;
}

function buildNetwork(input: SystemInput): Network {
  const branchById = new Map<number, Branch>();
  for (const b of input.branches) {
    if (branchById.has(b.id)) throw new InputError(`Branch ${b.id} is listed twice`);
    branchById.set(b.id, b);
  }
  const mains = input.branches.filter(b => b.parentSectionId === null);
  if (mains.length !== 1) throw new InputError(`Expected one main branch (no parent section), found ${mains.length}`);

  const sectionById = new Map<string, Section>();
  const sectionsByBranch = new Map<number, Section[]>(input.branches.map(b => [b.id, []]));
  for (const s of input.sections) {
    if (sectionById.has(s.id)) throw new InputError(`Section ${s.id} is listed twice`);
    const list = sectionsByBranch.get(s.branchId);
    if (!list) throw new InputError(`Section ${s.id} belongs to unknown branch ${s.branchId}`);
    if (!(s.widthMm > 0)) throw new InputError(`Section ${s.id} needs a width above 0`);
    if (s.heightMm !== null && !(s.heightMm > 0)) throw new InputError(`Section ${s.id} needs a height above 0, or null for round`);
    if (!(s.lengthM >= 0)) throw new InputError(`Section ${s.id} has a negative length`);
    if (!(s.spigotQLps >= 0)) throw new InputError(`Section ${s.id} has a negative airflow`);
    sectionById.set(s.id, s);
    list.push(s);
  }

  const childBranches = new Map<string, Branch[]>();
  for (const b of input.branches) {
    if ((sectionsByBranch.get(b.id) ?? []).length === 0) throw new InputError(`Branch ${b.id} has no sections`);
    if (b.parentSectionId === null) continue;
    const parent = sectionById.get(b.parentSectionId);
    if (!parent) throw new InputError(`Branch ${b.id} leaves from unknown section ${b.parentSectionId}`);
    if (parent.branchId === b.id) throw new InputError(`Branch ${b.id} cannot leave from its own section ${parent.id}`);
    const list = childBranches.get(parent.id) ?? [];
    list.push(b);
    childBranches.set(parent.id, list);
  }

  return { mainBranch: mains[0]!, branchById, sectionsByBranch, childBranches };
}

/** Walks the tree of branches from the main run and calculates every section. */
export function calculateSystem(input: SystemInput, optionsInput: CalcOptionsInput = {}): SystemResult {
  const options = resolveOptions(optionsInput);
  const { globals } = input;
  const net = buildNetwork(input);

  // Total flow of each branch, nested branches included; also catches cycles.
  const branchTotals = new Map<number, number>();
  const visiting = new Set<number>();
  const adjustedQ = (s: Section): number =>
    s.spigotQLps + (net.childBranches.get(s.id) ?? []).reduce((sum, b) => sum + branchTotal(b.id), 0);
  function branchTotal(branchId: number): number {
    const known = branchTotals.get(branchId);
    if (known !== undefined) return known;
    if (visiting.has(branchId)) throw new InputError(`Branch ${branchId} feeds itself through its sub-branches`);
    visiting.add(branchId);
    const total = (net.sectionsByBranch.get(branchId) ?? []).reduce((sum, s) => sum + adjustedQ(s), 0);
    visiting.delete(branchId);
    branchTotals.set(branchId, total);
    return total;
  }
  for (const b of input.branches) branchTotal(b.id);

  const results = new Map<string, SectionResult>();
  const branchResults: BranchResult[] = [];
  const reached = new Set<number>();

  function walkBranch(branch: Branch, startPtPa: number, upstreamPvPa: number | null): void {
    reached.add(branch.id);
    const sections = net.sectionsByBranch.get(branch.id) ?? [];

    // Geometry and flow first: the ratios need the next section.
    let q = branchTotals.get(branch.id) ?? 0;
    const rows = sections.map(s => {
      const deMm = equivalentDiameterMm(s.widthMm, s.heightMm, options.deMethod);
      const acMm2 = options.velocityBasis === 'trueArea' ? trueAreaMm2(s.widthMm, s.heightMm) : circleAreaMm2(deMm);
      const adjusted = adjustedQ(s);
      const row = { s, deMm, acMm2, adjusted, qLps: q };
      q -= adjusted;
      return row;
    });

    let pt = startPtPa;
    let prevPv = upstreamPvPa;
    rows.forEach((row, i) => {
      const { s, deMm, acMm2, adjusted, qLps } = row;
      const next = rows[i + 1];
      const v = velocityMs(qLps, acMm2);
      const pv = velocityPressurePa(v, globals.airDensityKgM3);
      const rate = frictionRatePaM(qLps, deMm, globals.roughnessMm, globals.airDensityKgM3);
      const frictionLossPa = rate * s.lengthM;
      // 'previous' has no upstream row on the first main section, so it uses its own Pv.
      const fittingPv = options.fittingLossRow === 'previous' ? (prevPv ?? pv) : pv;
      const fittingLossPa = s.co * fittingPv;
      pt = pt - fittingLossPa - frictionLossPa;
      const ps = pt - pv;
      const hasTakeOff = adjusted > 0;

      results.set(s.id, {
        id: s.id,
        branchId: s.branchId,
        deMm,
        acMm2,
        adjustedQLps: adjusted,
        qLps,
        areaRatio: next ? next.acMm2 / acMm2 : null,
        flowRatio: next ? next.qLps / qLps : null,
        velocityMs: v,
        frictionRatePaM: rate,
        frictionLossPa,
        velocityPressurePa: pv,
        fittingLossPa,
        sectionLossPa: frictionLossPa + fittingLossPa,
        totalPressurePa: pt,
        staticPressurePa: ps,
        surfaceAreaM2: surfaceAreaM2(s.widthMm, s.heightMm, s.lengthM),
        hasTakeOff,
        psInBand: isPsInBand(ps, globals),
        flags: checkSection(
          {
            id: s.id,
            isFirstMainSection: branch.parentSectionId === null && i === 0,
            hasTakeOff,
            velocityMs: v,
            frictionRatePaM: rate,
            staticPressurePa: ps,
          },
          globals,
          options.limits,
        ),
      });

      // Branches leave at the end of this section, from its total pressure.
      for (const child of net.childBranches.get(s.id) ?? []) {
        const ccb = options.applyBranchCcb ? (child.branchCcb ?? 0) : 0;
        walkBranch(child, pt - ccb * pv, pv);
      }
      prevPv = pv;
    });

    branchResults.push({
      id: branch.id,
      parentSectionId: branch.parentSectionId,
      totalQLps: branchTotals.get(branch.id) ?? 0,
      lengthM: sections.reduce((sum, s) => sum + s.lengthM, 0),
      sectionIds: sections.map(s => s.id),
    });
  }

  walkBranch(net.mainBranch, globals.startTotalPressurePa, null);
  const unreached = input.branches.filter(b => !reached.has(b.id)).map(b => b.id);
  if (unreached.length > 0) throw new InputError(`Branches not connected to the main run: ${unreached.join(', ')}`);

  const sections = input.sections.map(s => results.get(s.id)!);
  const flags = sections.flatMap(s => s.flags);
  branchResults.sort((a, b) => a.id - b.id);
  return { sections, branches: branchResults, flags, ok: flags.length === 0 };
}
