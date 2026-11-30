/**
 * Friction rate in Pa/m, reverse-engineered from the Duct design Sheet V2:
 *   0.109136 * (Q/1000)^1.9 / (De/1000)^5.02 * roughnessMm
 *
 * KNOWN LIMIT: this is an empirical fit, verified only at roughness 0.15 mm (galvanised
 * steel, the manual's worked example). The sheet multiplies by roughness linearly; whether
 * that holds for other materials is unknown. Open question 3 for Spoormaker: confirm the
 * fit or replace it with a standard method (e.g. Colebrook).
 *
 * De is the equivalent diameter from the selected method, never the true area.
 */
export function frictionRatePaM(qLps: number, deMm: number, roughnessMm: number): number {
  if (qLps <= 0) return 0;
  return ((0.109136 * (qLps / 1000) ** 1.9) / (deMm / 1000) ** 5.02) * roughnessMm;
}
