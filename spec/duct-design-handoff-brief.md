# Duct design web app: handoff brief

## 1. Project in one paragraph

A web app for sizing HVAC supply ducts so that every diffuser take-off sees the same static pressure (the "even pressure" method). It replaces the Excel "Duct design Sheet V2" described in the **Fantech Even Pressure Duct Design Manual, Rev B** (keep a copy at `docs/Even_Pressure_Duct_Design_Manual.pdf`; page references below are to that manual). End goal: the user draws duct centrelines over an imported DXF floor plan, places diffusers and enters each diffuser's airflow; the app works out lengths, flows and all pressures, flags rule breaks and suggests duct sizes for the engineer to approve.

## 2. Architecture (agreed)

Three layers. The **system** is the single source of truth.

1. **Drawing** (Trace tab): DXF background, scale calibration, user polylines (duct centrelines), AHU point, diffuser points with l/s. Pure geometry in metres.
2. **System**: the engineering model. Tree of branches and sections, each section with W, H, length, Co, take-off airflow; plus global inputs. This is what the engine reads and the database stores.
3. **Network builder**: converts drawing to system. Splits polylines at diffuser connections and tees, numbers sections (1.01, 1.02, ... 2.01), measures lengths (manual: to the end of each reducer), proposes fittings from geometry. Each section keeps the id of the drawn line it came from, both ways.

What cannot be derived from a 2D plan and must stay user input: diffuser airflows (from load calculations, p.2), vertical drops/rises, fitting details that change Co (radius, vanes, angle), start pressure, design static. Duct sizes: the app suggests, the engineer approves.

## 3. Roadmap

0. Get Spoormaker to sign off the open questions in section 9.
1. **Calculation engine: TypeScript package (THIS TASK).**
2. Loss coefficient module: typical table first, ASHRAE lookups later (check ASHRAE Duct Fitting Database licensing before embedding any data).
3. Data model, then database (one JSON document per system is fine at first).
4. MVP UI: sheet-like table editor with live results, flags and pressure profile (React/Vite). No CAD yet.
5. DXF import, scale calibration, tracing tools, network builder.
6. Auto-sizing suggestions.
7. Outputs: schedule (xlsx/PDF), annotated DXF.
8. Accounts, projects, deployment.

Do not start with the database. The engine defines what needs storing.

---

## 4. Task: `duct-engine` TypeScript package

### Requirements

- Pure TypeScript, `strict: true`, ESM, zero runtime dependencies. Runs in the browser and in Node (same code for live UI results and server validation).
- No DOM, no I/O, no global state. Pure functions in, plain objects out.
- Tests with Vitest. The worked example in section 7 is the acceptance test: every listed value must match.
- Put units in field names (`qLps`, `widthMm`, `lengthM`, `pa`).
- Suggested layout:
  ```
  src/types.ts         input/output types
  src/geometry.ts      equivalent diameter, areas
  src/friction.ts      friction rate
  src/calculate.ts     network walk, per-section calc
  src/checks.ts        rule checks
  src/coefficients.ts  typical loss coefficient table
  src/index.ts         public API
  test/fixtures/worked-example.json
  test/worked-example.test.ts
  ```
- Out of scope for this package: UI, database, DXF, auto-sizing, ASHRAE tables.

### Suggested types

```ts
export interface GlobalInputs {
  startTotalPressurePa: number;      // example 110 (manual's table shows "e.g. 100")
  designStaticPa: number;            // 35 = 30 Pa diffuser + 5 Pa spigot/flex allowance (p.2)
  toleranceTargetPa: number;         // 5
  roughnessMm: number;               // 0.15 galvanised steel (Appendix B)
  airDensityKgM3: number;            // 1.2
}

export interface CalcOptions {
  deMethod: 'huebscher' | 'equalArea';               // default 'huebscher' (matches sheet)
  velocityBasis: 'equivalentCircle' | 'trueArea';    // default 'equivalentCircle' (matches sheet)
  fittingLossRow: 'current' | 'previous';            // default 'current' (matches sheet)
  applyBranchCcb: boolean;                           // default false (Cc,b blank in example)
}

export interface Branch {
  id: number;                        // 1 = main run
  parentSectionId: string | null;    // section the branch leaves from, e.g. '1.04'; null for main
  branchCcb?: number | null;         // Cc,b, blank in the example
}

export interface Section {
  id: string;                        // 'branch.sequence', e.g. '1.04'
  branchId: number;
  spigotQLps: number;                // diffuser airflow leaving at the END of this section, 0 if none
  widthMm: number;                   // or diameter for round duct
  heightMm: number | null;           // null = round duct
  lengthM: number;
  co: number;                        // line loss coefficient
}

export interface SystemInput { globals: GlobalInputs; branches: Branch[]; sections: Section[]; }
```

Sections of a branch are listed in flow order. Output one result object per section with every field in section 5, plus the checks in section 6.

## 5. Formulas, column by column

None of these formulas is printed in the manual. They were reverse-engineered from the completed sheet (p.8 to 9) and reproduce every displayed value of all 12 sections. Units: Q in l/s, W/H/De in mm, L in m, pressures in Pa.

| Field | Formula |
|---|---|
| Equivalent diameter De | Huebscher: `1.30 * (W*H)^0.625 / (W+H)^0.25`. Equal-area option: `2*sqrt(W*H/PI)`. Round duct (H null): `De = W` |
| Duct area Ac (mm²) | `PI * De^2 / 4` (sheet). With `velocityBasis: 'trueArea'`: `W*H` (round: `PI*W^2/4`) for the velocity calc |
| Adjusted branch/spigot vol | `spigotQ(n) + sum of total flow of every branch whose parentSectionId = n` |
| Duct vol Q | first section of a branch: sum of all adjusted vols in that branch, including nested branches. Then `Q(n) = Q(n-1) - adjustedVol(n-1)` |
| Area ratio As/Ac | `Ac(n+1) / Ac(n)`, blank on the last section |
| Flow ratio Qs/Qc | `Q(n+1) / Q(n)`, blank on the last section |
| Velocity V (m/s) | `1000 * Q / Ac` (Q l/s, Ac mm²) |
| Friction rate (Pa/m) | `0.109136 * (Q/1000)^1.9 / (De/1000)^5.02 * roughnessMm`. Always uses Huebscher/selected De, not true area |
| Friction loss (Pa) | `rate * L` |
| Velocity pressure Pv | `0.5 * rho * V^2` |
| Fitting loss | `co(n) * Pv(n)` (option `'previous'`: `co(n) * Pv(n-1)`) |
| Total pressure Pt | first main section: `startTotalPressure - fitting - friction`. Then `Pt(n-1) - fitting(n) - friction(n)`. First section of a branch starts from the parent section's Pt (end of parent), minus `Ccb * Pv(parent)` only if `applyBranchCcb` |
| Static pressure Ps | `Pt - Pv` |
| Duct surface area (m²) | rectangular `2*(W+H)/1000 * L`; round `PI*W/1000 * L` (round not verified by the example) |

Take-off convention: a section's own diffuser and any branch off it leave at the **end** of that section, so they are included in that section's Q.

## 6. Checks

| Check | Rule | Source |
|---|---|---|
| Take-off static | `abs(Ps - designStatic) <= 5` on every section with a take-off (adjusted vol > 0) | p.8 |
| First section velocity | `V <= 8 m/s` on the first section | p.8 (column R) |
| Minimum velocity | `V >= 2.5 m/s` on every section | p.9, sheet highlights red |
| Friction | `rate <= 1 Pa/m` on every section | p.9, sheet highlights red |

From the screenshot, the sheet colours Ps blue when within design ±5 on any row (1.03 is blue with no take-off) and pink otherwise. Expose `psInBand` per row and leave colouring to the UI.

Typical loss coefficients for basic design (p.7): bend 0.3, reducer < 30° 0.05, reducer < 45° 0.1, pressure control damper 1.1, branch 0.5. Conservative per the manual; branch coefficients vary hugely with take-off sizes and airflows.

## 7. Acceptance test: the manual's worked example

"CCL - West Perimeter Duct Design". Globals: start Pt 110 Pa, design static 35 Pa, roughness 0.15 mm, density 1.2. Branch 2 leaves from section 1.04.

### Inputs

| Sect | Branch | Qb l/s | W | H | L m | Co |
|---|---|---|---|---|---|---|
| 1.01 | 1 | 0 | 700 | 300 | 0.5 | 0.00 |
| 1.02 | 1 | 0 | 700 | 300 | 1.0 | 1.10 |
| 1.03 | 1 | 0 | 700 | 300 | 23.0 | 0.30 |
| 1.04 | 1 | 0 | 950 | 300 | 0.5 | 0.10 |
| 1.05 | 1 | 155 | 600 | 300 | 5.2 | 0.30 |
| 1.06 | 1 | 150 | 500 | 300 | 5.4 | 0.05 |
| 1.07 | 1 | 150 | 450 | 300 | 5.4 | 0.05 |
| 1.08 | 1 | 150 | 350 | 300 | 4.2 | 0.05 |
| 1.09 | 1 | 155 | 200 | 300 | 3.7 | 0.05 |
| 2.01 | 2 | 150 | 350 | 300 | 1.5 | 0.25 |
| 2.02 | 2 | 150 | 250 | 300 | 5.3 | 0.05 |
| 2.03 | 2 | 150 | 150 | 300 | 3.6 | 0.05 |

### Expected outputs (as displayed in the manual)

| Sect | De mm | Q l/s | V m/s | Rate Pa/m | Friction Pa | Fitting Pa | Pv | Ps | Pt |
|---|---|---|---|---|---|---|---|---|---|
| 1.01 | 490 | 1210 | 6.4 | 0.8 | 0.42 | 0.0 | 24.7 | 84.9 | 109.6 |
| 1.02 | 490 | 1210 | 6.4 | 0.8 | 0.84 | 27.1 | 24.7 | 56.9 | 81.6 |
| 1.03 | 490 | 1210 | 6.4 | 0.8 | 19.39 | 7.4 | 24.7 | 30.1 | 54.8 |
| 1.04 | 561 | 1210 | 4.9 | 0.4 | 0.21 | 1.4 | 14.4 | 38.8 | 53.1 |
| 1.05 | 457 | 760 | 4.6 | 0.5 | 2.57 | 3.9 | 12.9 | 33.8 | 46.7 |
| 1.06 | 420 | 605 | 4.4 | 0.5 | 2.65 | 0.6 | 11.4 | 32.0 | 43.5 |
| 1.07 | 400 | 455 | 3.6 | 0.4 | 1.98 | 0.4 | 7.9 | 33.2 | 41.1 |
| 1.08 | 354 | 305 | 3.1 | 0.3 | 1.32 | 0.3 | 5.8 | 33.7 | 39.5 |
| 1.09 | 266 | 155 | 2.8 | 0.4 | 1.34 | 0.2 | 4.6 | 33.3 | 37.9 |
| 2.01 | 354 | 450 | 4.6 | 0.7 | 0.99 | 3.1 | 12.5 | 36.5 | 49.0 |
| 2.02 | 299 | 300 | 4.3 | 0.7 | 3.77 | 0.5 | 10.9 | 33.8 | 44.7 |
| 2.03 | 229 | 150 | 3.7 | 0.7 | 2.65 | 0.4 | 8.0 | 33.6 | 41.7 |

Notes: 1.04's Ps and 2.03's Pv are partly hidden in the manual's screenshot; the values above are Pt minus the visible figure and the engine's own result. The unrounded 1.04 Pt is about 53.15, so compare with tolerance, not by string rounding.

Main run extra columns (1.01 to 1.09):

| Field | Values |
|---|---|
| Ac mm² | 188691, 188691, 188691, 247217, 164039, 138531, 125419, 98403, 55742 |
| Area ratio | 1.00, 1.00, 1.31, 0.66, 0.84, 0.91, 0.78, 0.57, blank |
| Flow ratio | 1.00, 1.00, 1.00, 0.63, 0.80, 0.75, 0.67, 0.51, blank |
| Adjusted vol | 0, 0, 0, 450, 155, 150, 150, 150, 155 |
| Surface m² | 1.0, 2.0, 46.0, 1.3, 9.4, 8.6, 8.1, 5.5, 3.7 |
| Main length total | 48.9 m (branch 2: 10.4 m) |

Tolerances: values shown to 1 dp within 0.06; 2 dp within 0.006; De and Ac within 0.6 mm / 0.1%. All 8 take-offs must pass the ±5 Pa check, and no velocity or friction flags.

### Extra tests

- Equal-area De for 700 × 300 = 517 mm.
- True-area velocity for 700 × 300 at 1210 l/s = 5.76 m/s (manual's ASHRAE screenshot shows 5.8 m/s, Pv 20 Pa, p.12).
- Start Pt 100 Pa: every Ps drops by exactly 10 Pa (1.05 becomes 23.8) and every take-off fails the band.
- Section 1.04 widened to 700 instead of 950: no regain at the tee, Ps at 1.04 falls well below 38.8.
- Round duct input (H null) runs without error and uses De = W.

## 8. Known limits (do not paper over)

- The friction formula is an empirical fit, verified only at roughness 0.15 mm. Whether roughness really scales it linearly is unknown. Flag it in code comments.
- The sheet takes velocity from the equivalent circle, which overstates the true mean velocity in a rectangular duct by about 11% (Pv about 24% high). Default matches the sheet; keep the `trueArea` option.
- Manual's own inconsistencies: cover says 30 to 50 Pa, text recommends 30 to 40 Pa; floor plan dimensions differ from the sheet lengths (20.6 m vs 23.0 m); the ASHRAE re-rated bend comes out higher than the typical value (0.33 vs 0.30) even though typical values are described as conservative.

## 9. Open questions for Spoormaker (engine defaults until answered)

1. Equivalent diameter: Huebscher (sheet) or equal-area (spec §2.4)?
2. Velocity and Pv: equivalent circle (sheet) or true W × H area (ASHRAE practice)?
3. Friction formula: confirm the fit, or replace with a standard method (e.g. Colebrook) and accept small differences from the sheet.
4. Fitting loss: current row's Pv (sheet) or previous row (spec)?
5. Branch inlet: does Cc,b × Pv get subtracted at the take-off?
6. Target: 35 ± 5 Pa at the spigots, or 30 Pa with spigot and flex losses modelled per diffuser?

(The "spec" is the separate Duct Design Software specification. Add it to `docs/` if available.)
