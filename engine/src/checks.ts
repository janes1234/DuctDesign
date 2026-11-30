import type { CheckLimits, Flag, GlobalInputs } from './types.js';

export const DEFAULT_LIMITS: CheckLimits = {
  maxFirstSectionVelocityMs: 8,
  minVelocityMs: 2.5,
  maxFrictionRatePaM: 1,
};

export function isPsInBand(staticPressurePa: number, globals: GlobalInputs): boolean {
  return Math.abs(staticPressurePa - globals.designStaticPa) <= globals.toleranceTargetPa;
}

export interface CheckRow {
  id: string;
  isFirstMainSection: boolean;
  hasTakeOff: boolean;
  velocityMs: number;
  frictionRatePaM: number;
  staticPressurePa: number;
}

/** Rule checks of manual p.8 to 9 for one section. */
export function checkSection(row: CheckRow, globals: GlobalInputs, limits: CheckLimits): Flag[] {
  const flags: Flag[] = [];
  const v = row.velocityMs;

  if (row.hasTakeOff && !isPsInBand(row.staticPressurePa, globals)) {
    flags.push({
      check: 'takeOffStatic',
      sectionId: row.id,
      value: row.staticPressurePa,
      limit: globals.designStaticPa,
      message: `Take-off static ${row.staticPressurePa.toFixed(1)} Pa is outside ${globals.designStaticPa} ± ${globals.toleranceTargetPa} Pa`,
    });
  }
  if (row.isFirstMainSection && v > limits.maxFirstSectionVelocityMs) {
    flags.push({
      check: 'firstSectionVelocity',
      sectionId: row.id,
      value: v,
      limit: limits.maxFirstSectionVelocityMs,
      message: `First section velocity ${v.toFixed(1)} m/s is above ${limits.maxFirstSectionVelocityMs} m/s`,
    });
  }
  if (v < limits.minVelocityMs) {
    flags.push({
      check: 'minVelocity',
      sectionId: row.id,
      value: v,
      limit: limits.minVelocityMs,
      message: `Velocity ${v.toFixed(1)} m/s is below ${limits.minVelocityMs} m/s`,
    });
  }
  if (row.frictionRatePaM > limits.maxFrictionRatePaM) {
    flags.push({
      check: 'friction',
      sectionId: row.id,
      value: row.frictionRatePaM,
      limit: limits.maxFrictionRatePaM,
      message: `Friction rate ${row.frictionRatePaM.toFixed(2)} Pa/m is above ${limits.maxFrictionRatePaM} Pa/m`,
    });
  }
  return flags;
}
