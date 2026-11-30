/**
 * Typical loss coefficients for basic design
 */
export const TYPICAL_COEFFICIENTS = {
    bend: { co: 0.3, label: "Bend" },
    reducerUnder30: { co: 0.05, label: "Reducer < 30°" },
    reducerUnder45: { co: 0.1, label: "Reducer < 45°" },
    pressureControlDamper: { co: 1.1, label: "Pressure control damper" },
    branch: { co: 0.5, label: "Branch" },
    /** ASHRAE Fundamentals (Abushakra et al. 2001): tests range 0.87–3.27, use 2.0 for any bend. */
    flexBend: { co: 2.0, label: "Flex duct bend" },
} as const;

export type TypicalFitting = keyof typeof TYPICAL_COEFFICIENTS;

export function typicalCo(fitting: TypicalFitting): number {
    return TYPICAL_COEFFICIENTS[fitting].co;
}
