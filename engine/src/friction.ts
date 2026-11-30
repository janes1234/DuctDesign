/**
 * Friction rate by Darcy-Weisbach with the Colebrook friction factor (ASHRAE Fundamentals, Duct Design).
 *
 *   V      = Q / (π De² / 4)                              velocity in a round duct of diameter De
 *   Re     = ρ V De / μ                                   Reynolds number
 *   1/√f   = −2 log10( ε / (3.7 De) + 2.51 / (Re √f) )   Colebrook, solved by iteration
 *   ΔP / L = f / De × ½ ρ V²                              Pa/m
 *
 * De is the equivalent diameter from the selected method: a round duct of that size has the
 * friction of the rectangular one at the same flow, so friction uses the velocity in that circle,
 * whatever velocityBasis is set for Pv.
 */

/** Dynamic viscosity of air at about 20 °C, Pa·s. */
export const AIR_DYNAMIC_VISCOSITY_PA_S = 1.81e-5;

/** Below this Reynolds number flow is laminar and f = 64 / Re. */
const LAMINAR_RE = 2300;

/**
 * Colebrook friction factor. Starts from Swamee-Jain (within ~1 %) and iterates the
 * fixed-point form until it changes by less than 1e-12; converges in a few steps.
 */
export function colebrookFrictionFactor(reynolds: number, relativeRoughness: number): number {
  if (reynolds <= 0) return 0;
  if (reynolds < LAMINAR_RE) return 64 / reynolds;
  const a = relativeRoughness / 3.7;
  let f = 0.25 / Math.log10(a + 5.74 / reynolds ** 0.9) ** 2;
  for (let i = 0; i < 50; i++) {
    const x = -2 * Math.log10(a + 2.51 / (reynolds * Math.sqrt(f)));
    const next = 1 / (x * x);
    if (Math.abs(next - f) < 1e-12) return next;
    f = next;
  }
  return f;
}

/** Friction rate in Pa/m for airflow qLps in a duct of equivalent diameter deMm. */
export function frictionRatePaM(
  qLps: number,
  deMm: number,
  roughnessMm: number,
  airDensityKgM3: number,
  viscosityPaS: number = AIR_DYNAMIC_VISCOSITY_PA_S,
): number {
  if (qLps <= 0) return 0;
  const d = deMm / 1000;
  const v = qLps / 1000 / ((Math.PI * d * d) / 4);
  const re = (airDensityKgM3 * v * d) / viscosityPaS;
  const f = colebrookFrictionFactor(re, roughnessMm / deMm);
  return (f / d) * 0.5 * airDensityKgM3 * v * v;
}
