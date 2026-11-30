// Input and output types for the even pressure duct calculation.
// Units are in the field names: Lps = l/s, Mm = mm, M = m, Pa = pascal, Ms = m/s.

export interface GlobalInputs {
    /** Total pressure available at the start of the main run */
    startTotalPressurePa: number;

    /** Target static pressure at each take-off */
    designStaticPa: number;

    /** Allowed deviation from designStaticPa at a take-off */
    toleranceTargetPa: number;

    /** Absolute duct roughness */
    roughnessMm: number;

    airDensityKgM3: number;
}

export interface CheckLimits {
    /** Maximum velocity on the first section of the main run */
    maxFirstSectionVelocityMs: number;

    /** Minimum velocity on every section */
    minVelocityMs: number;

    /** Maximum friction rate on every section */
    maxFrictionRatePaM: number;
}

export interface CalcOptions {
    deMethod: "huebscher" | "equalArea";

    velocityBasis: "equivalentCircle" | "trueArea";

    fittingLossRow: "current" | "previous";

    applyBranchCcb: boolean;
    limits: CheckLimits;
}

export interface Branch {
    /** 1 = main run. */
    id: number;

    /** Section the branch leaves from, e.g. '1.04' */
    parentSectionId: string | null;

    /** Branch inlet loss coefficient Cc,b. Used only with applyBranchCcb. */
    branchCcb?: number | null;
}

export interface Section {
    /** 'branch.sequence', e.g. '1.04'. */
    id: string;

    branchId: number;

    /** Diffuser airflow leaving at the END of this section, 0 if none. */
    spigotQLps: number;

    /** Width, or diameter for round duct. */
    widthMm: number;
    /** null = round duct. */
    heightMm: number | null;

    lengthM: number;

    /** Line loss coefficient of the fitting in this section. */
    co: number;
}

export interface SystemInput {
    globals: GlobalInputs;
    branches: Branch[];
    sections: Section[];
}

export type CheckId =
    | "takeOffStatic"
    | "firstSectionVelocity"
    | "minVelocity"
    | "friction";

export interface Flag {
    check: CheckId;
    sectionId: string;
    /** The value that broke the rule. */
    value: number;
    /** The limit it was compared with. */
    limit: number;
    message: string;
}

export interface SectionResult {
    id: string;
    branchId: number;
    deMm: number;
    /** Area used for velocity: the equivalent circle (sheet) or W x H (trueArea). */
    acMm2: number;
    /** Spigot airflow plus the total flow of every branch leaving this section. */
    adjustedQLps: number;
    /** Airflow in the section. */
    qLps: number;
    /** Ac(n+1) / Ac(n) within the branch; null on its last section. */
    areaRatio: number | null;
    /** Q(n+1) / Q(n) within the branch; null on its last section. */
    flowRatio: number | null;
    velocityMs: number;
    frictionRatePaM: number;
    frictionLossPa: number;
    velocityPressurePa: number;
    fittingLossPa: number;
    /** Sectional loss (ASHRAE Eq. 33): friction + fitting loss. Pt drops by this across the section. */
    sectionLossPa: number;
    totalPressurePa: number;
    staticPressurePa: number;
    surfaceAreaM2: number;
    hasTakeOff: boolean;
    /** Ps within designStatic +/- tolerance, whether or not there is a take-off. */
    psInBand: boolean;
    flags: Flag[];
}

export interface BranchResult {
    id: number;
    parentSectionId: string | null;
    totalQLps: number;
    lengthM: number;
    sectionIds: string[];
}

export interface SystemResult {
    /** In input order. */
    sections: SectionResult[];
    branches: BranchResult[];
    /** Every flag of every section. */
    flags: Flag[];
    /** True when no check failed. */
    ok: boolean;
}
