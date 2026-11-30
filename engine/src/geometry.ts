import type { CalcOptions } from "./types.js";

/**
 * Equivalent diameter in mm. Round duct (heightMm null) is its own diameter.
 * Huebscher: 1.30 (WH)^0.625 / (W+H)^0.25, which the sheet uses.
 */
export function equivalentDiameterMm(
    widthMm: number,
    heightMm: number | null,
    method: CalcOptions["deMethod"] = "huebscher",
): number {
    if (heightMm === null) return widthMm;
    const area = widthMm * heightMm;
    if (method === "equalArea") return 2 * Math.sqrt(area / Math.PI);
    return (1.3 * area ** 0.625) / (widthMm + heightMm) ** 0.25;
}

export function circleAreaMm2(diameterMm: number): number {
    return (Math.PI * diameterMm ** 2) / 4;
}

/** Real cross-section: W x H, or the circle for round duct. */
export function trueAreaMm2(widthMm: number, heightMm: number | null): number {
    return heightMm === null ? circleAreaMm2(widthMm) : widthMm * heightMm;
}

export function surfaceAreaM2(
    widthMm: number,
    heightMm: number | null,
    lengthM: number,
): number {
    const perimeterM =
        heightMm === null
            ? (Math.PI * widthMm) / 1000
            : (2 * (widthMm + heightMm)) / 1000;
    return perimeterM * lengthM;
}

/** Q in l/s over area in mm^2 gives m/s. */
export function velocityMs(qLps: number, areaMm2: number): number {
    return (1000 * qLps) / areaMm2;
}

export function velocityPressurePa(
    velocityMs: number,
    airDensityKgM3: number,
): number {
    return 0.5 * airDensityKgM3 * velocityMs ** 2;
}
