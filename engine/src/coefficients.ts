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
    /**
     * PROVISIONAL, not from a source: a duct splitting into two legs with neither carrying
     * straight on (a Y, or a bullhead tee with radiused legs). Counted once on each leg.
     * 0.3: the Fantech manual's worked example counts each leg of its split (1.05, 2.01) as a
     * Bend, so this keeps its numbers. Replace with the ASHRAE diverging wye / tee coefficients
     * (SD5-x) when that database is in.
     */
    ySplit: { co: 0.3, label: "Y split (provisional)" },
    /**
     * PROVISIONAL, not from a source: the branch leg of a straight-through Y (the main carries
     * straight on, the branch turns off it with a radius). 0.5, the manual's Branch, until the
     * ASHRAE diverging wye/tee branch coefficients (SD5-x) are in.
     */
    yBranch: { co: 0.5, label: "Y branch (provisional)" },
} as const;

export type TypicalFitting = keyof typeof TYPICAL_COEFFICIENTS;

export function typicalCo(fitting: TypicalFitting): number {
    return TYPICAL_COEFFICIENTS[fitting].co;
}
