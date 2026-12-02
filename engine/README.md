# duct-engine: guide to this folder

The engine is the calculator behind the duct design app.

---

## 1. The folder at a glance

```
engine/
├── src/                      ← the engine itself
│   ├── index.ts              ← everything you can use is listed here
│   ├── types.ts              ← what the data looks like (inputs and results)
│   ├── calculate.ts          ← the main job: walks the duct network, section by section
│   ├── geometry.ts           ← shapes: equivalent diameter, areas, velocity, Pv
│   ├── friction.ts           ← friction rate (Pa/m): Darcy-Weisbach + Colebrook
│   ├── checks.ts             ← the rules: ±5 Pa, min/max velocity, max friction
│   └── coefficients.ts       ← typical loss coefficients (bend 0.3, damper 1.1, …)
│
├── test/                     ← proof that the engine is right
│   ├── fixtures/
│   │   └── worked-example.json   ← the manual's example (p.8–9): inputs + expected answers
│   ├── worked-example.test.ts    ← checks the manual's example (geometry and flows against the manual, pressures by Colebrook)
│   ├── friction.test.ts          ← checks Colebrook against Moody-chart reference values
│   └── options.test.ts           ← checks the switches and the error messages
│
├── dist/                     ← built output (made by `npm run build`, don't edit)
├── node_modules/             ← installed tools (don't edit)
├── package.json              ← package name and the commands you can run
├── tsconfig.json             ← TypeScript settings (strict mode)
├── tsconfig.build.json       ← settings for building `dist/`
└── README.md                 ← this guide
```

---

## 2. How the pieces fit together

```
              SystemInput  (globals + branches + sections)
                   │
                   ▼
        ┌──────────────────────┐
        │   calculate.ts       │   calculateSystem(input, options)
        │                      │
        │  1. check the input  │──► throws InputError if the network makes no sense
        │  2. add up flows     │
        │  3. walk each branch │──uses──► geometry.ts   (De, area, V, Pv)
        │     section by       │──uses──► friction.ts   (Pa/m)
        │     section          │──uses──► checks.ts     (flags)
        └──────────────────────┘
                   │
                   ▼
              SystemResult  (one row per section + flags + ok)
```

`coefficients.ts` is separate: it is a lookup table you (or the UI) use to _choose_ a
Co value for a section. The calculation itself just reads `co` from each section.

---

## 3. What goes in

Defined in `src/types.ts`. Three parts, just like the sheet:

| Part       | What it is                                | Example from the manual                                                                |
| ---------- | ----------------------------------------- | -------------------------------------------------------------------------------------- |
| `globals`  | One set of numbers for the whole system   | start Pt 110 Pa, design static 35 Pa, tolerance 5 Pa, roughness 0.15 mm, air 1.2 kg/m³ |
| `branches` | The main run and every branch off it      | branch 1 = main (no parent), branch 2 leaves from section `1.04`                       |
| `sections` | One row per duct piece, **in flow order** | `1.05`: 155 l/s diffuser, 600 × 300 mm, 5.2 m long, Co 0.3                             |

A section's fields:

| Field                 | Meaning                                                                 |
| --------------------- | ----------------------------------------------------------------------- |
| `id`                  | `'branch.sequence'`, e.g. `'1.04'`                                      |
| `branchId`            | which branch it belongs to                                              |
| `spigotQLps`          | airflow of the diffuser at the **end** of this section (0 if none)      |
| `widthMm`, `heightMm` | duct size. `heightMm: null` means round duct, and width is the diameter |
| `lengthM`             | length in metres                                                        |
| `co`                  | loss coefficient of the fitting in this section                         |

> **Units are always in the name.** `qLps` = litres per second, `widthMm` = millimetres,
> `lengthM` = metres, `...Pa` = pascals, `velocityMs` = metres per second.

---

## 4. What comes out

`calculateSystem()` returns a `SystemResult`:

| Field      | What it holds                                            |
| ---------- | -------------------------------------------------------- |
| `sections` | one result row per section, same order as you gave them  |
| `branches` | per branch: total airflow, total length, its section ids |
| `flags`    | every broken rule, from all sections                     |
| `ok`       | `true` when nothing is flagged                           |

Each section row has the same columns as the sheet:

| Result field                        | Sheet column                                       | Made in        |
| ----------------------------------- | -------------------------------------------------- | -------------- |
| `deMm`                              | Equivalent diameter                                | `geometry.ts`  |
| `acMm2`                             | Duct area                                          | `geometry.ts`  |
| `adjustedQLps`                      | Adjusted branch/spigot vol                         | `calculate.ts` |
| `qLps`                              | Duct vol                                           | `calculate.ts` |
| `areaRatio`, `flowRatio`            | As/Ac, Qs/Qc (blank on the last section)           | `calculate.ts` |
| `velocityMs`                        | Velocity                                           | `geometry.ts`  |
| `frictionRatePaM`, `frictionLossPa` | Friction rate, friction loss                       | `friction.ts`  |
| `velocityPressurePa`                | Pv                                                 | `geometry.ts`  |
| `fittingLossPa`                     | Fitting loss                                       | `calculate.ts` |
| `sectionLossPa`                     | Sectional loss = friction + fitting (ASHRAE Eq. 33) | `calculate.ts` |
| `totalPressurePa`                   | Pt                                                 | `calculate.ts` |
| `staticPressurePa`                  | Ps                                                 | `calculate.ts` |
| `surfaceAreaM2`                     | Duct surface                                       | `geometry.ts`  |
| `hasTakeOff`                        | something leaves at the end of this section        | `calculate.ts` |
| `psInBand`                          | Ps within 35 ± 5 Pa (the sheet's blue/pink colour) | `checks.ts`    |
| `flags`                             | rules this section breaks                          | `checks.ts`    |

---

## 5. What happens inside, step by step

All of this is in `src/calculate.ts`, function `calculateSystem`.

**Step 1: check the input** (`buildNetwork`).
Is there exactly one main branch? Does every branch's parent section exist? Are sizes
above zero? If not, it stops with an `InputError` that says what's wrong.

**Step 2: add up the airflow** (`branchTotal`).
Working backwards from the diffusers:

- A section's _adjusted volume_ = its own diffuser + the total flow of any branch leaving it.
  Example: `1.04` has no diffuser, but branch 2 (450 l/s) leaves it, so its adjusted vol is 450.
- A branch's total = the sum of the adjusted volumes of its sections.
  Main run: 450 + 155 + 150 + 150 + 150 + 155 = **1210 l/s**.

**Step 3: walk the main run, then each branch** (`walkBranch`).
For each section, top to bottom:

1. **Flow:** first section gets the branch total; each next one gets the previous flow minus what left at the end of the previous section.
2. **Size:** equivalent diameter and area from W × H.
3. **Speed:** velocity = flow ÷ area, then Pv = ½ × ρ × V².
4. **Losses:** friction = rate × length, with the rate from Darcy-Weisbach and the Colebrook friction factor
   for a round duct of diameter De (`friction.ts`); fitting = Co × Pv.
5. **Pressure:** Pt = previous Pt − fitting − friction. Ps = Pt − Pv.
6. **Rules:** run the checks and attach any flags.
7. **Branches:** if a branch leaves here, walk it now, starting from this section's Pt.

**Why Ps can go _up_:** at `1.04` the duct widens (700 → 950), so the air slows down,
Pv drops, and Ps rises from 30.1 to 38.8 Pa. That's the "regain" the even pressure method relies on.

---

## 6. The rules (checks)

In `src/checks.ts`. Each broken rule becomes a flag with a plain-English message.

| Check id               | Rule                                            | Applies to                    |
| ---------------------- | ----------------------------------------------- | ----------------------------- |
| `takeOffStatic`        | Ps within design static ± tolerance (35 ± 5 Pa) | sections with a take-off      |
| `firstSectionVelocity` | V ≤ 8 m/s                                       | first section of the main run |
| `minVelocity`          | V ≥ 2.5 m/s                                     | every section                 |
| `friction`             | rate ≤ 1 Pa/m                                   | every section                 |

The limits live in `DEFAULT_LIMITS` and can be changed per calculation (see below).

---

## 7. The switches (options)

The sheet and good practice disagree in a few places (open questions for Spoormaker).
The engine follows the sheet by default and lets you switch:

| Option           | Default (= sheet)               | Alternative                                   |
| ---------------- | ------------------------------- | --------------------------------------------- |
| `deMethod`       | `'huebscher'`                   | `'equalArea'`                                 |
| `velocityBasis`  | `'equivalentCircle'`            | `'trueArea'` (real W × H, ASHRAE practice)    |
| `fittingLossRow` | `'current'`: Co × this row's Pv | `'previous'`: Co × the row above's Pv         |
| `applyBranchCcb` | `false`                         | `true`: subtract Cc,b × Pv at branch starts   |
| `limits`         | 8 / 2.5 / 1                     | any of the three, e.g. `{ minVelocityMs: 3 }` |

```ts
calculateSystem(system); // like the sheet
calculateSystem(system, { velocityBasis: "trueArea" }); // ASHRAE velocity
calculateSystem(system, { limits: { maxFrictionRatePaM: 0.8 } });
```

---

## 8. Running it

Open a terminal in the `engine` folder:

```bash
cd engine
npm install          # first time only
npm test             # run all tests; should end with "104 passed"
npm run test:watch   # re-runs tests every time you save a file
npm run typecheck    # checks the TypeScript without running anything
npm run build        # makes dist/ for the app to use
```

**Try it yourself** in Node, after `npm run build`:

```bash
node -e "
import('./dist/index.js').then(engine => {
  const example = require('./test/fixtures/worked-example.json');
  const result = engine.calculateSystem(example.input);
  console.table(result.sections.map(s => ({
    id: s.id, Q: s.qLps, V: s.velocityMs.toFixed(1),
    Pv: s.velocityPressurePa.toFixed(1), Ps: s.staticPressurePa.toFixed(1),
    Pt: s.totalPressurePa.toFixed(1), ok: s.flags.length === 0,
  })));
});"
```

Q, V and Pv match the manual's page 8. Pt and Ps come out 0–1.9 Pa lower than the manual, because
the engine uses Darcy-Colebrook friction where the manual's sheet used a curve fit (see section 10).

---

## 9. "I want to…" (where to look)

| I want to…                               | Go to                                                                           |
| ---------------------------------------- | ------------------------------------------------------------------------------- |
| understand a column of the sheet         | table in section 4 above, then that file                                        |
| change a formula                         | `geometry.ts` (shape/speed) or `friction.ts` (friction)                         |
| change how pressure flows along the duct | `walkBranch` in `calculate.ts`                                                  |
| add or change a rule                     | `checks.ts`: add to `CheckId` in `types.ts`, then add an `if` in `checkSection` |
| change a default limit                   | `DEFAULT_LIMITS` in `checks.ts`                                                 |
| add a typical fitting                    | `TYPICAL_COEFFICIENTS` in `coefficients.ts`                                     |
| add a new input field                    | `types.ts` first, then use it in `calculate.ts`                                 |
| add a test case                          | `test/`: copy a test from `options.test.ts` and change it                       |
| see the manual's numbers                 | `test/fixtures/worked-example.json`                                             |
| know the formula source                  | `../spec/duct-design-handoff-brief.md`, section 5                               |

**After any change:** run `npm test`. If the worked example still passes, you haven't
broken the sheet's behaviour.

---

## 10. Things to know (limits)

- **Friction is Darcy-Weisbach + Colebrook**, not the sheet's curve fit
  (`0.109136·Q^1.9/De^5.02 × roughness`). It is valid for any roughness. On the manual's
  example it gives 0–14% more friction than the sheet, so Pt and Ps are up to 1.9 Pa lower;
  every take-off still passes. Air viscosity is fixed at 1.81e-5 Pa·s (about 20 °C):
  `AIR_DYNAMIC_VISCOSITY_PA_S` in `friction.ts`.
- **Velocity from the equivalent circle** (sheet default) overstates real speed in a
  rectangular duct by about 11%, and Pv by about 24%. Use `velocityBasis: 'trueArea'` to compare.
- **Take-offs include branch tees.** `1.04` counts as a take-off because branch 2 leaves
  there, so the example has 9 take-off rows (8 diffusers + 1 tee). All pass.
- **Round ducts** work, but the manual has no round example to check them against.

---

## 11. Words used

| Word         | Meaning                                                                           |
| ------------ | --------------------------------------------------------------------------------- |
| **Section**  | one piece of duct between two points; one row of the sheet                        |
| **Branch**   | a run of sections; branch 1 is the main run from the AHU                          |
| **Take-off** | where air leaves: a diffuser spigot, or a branch tee                              |
| **De**       | equivalent diameter: the round duct that behaves like this rectangle              |
| **Pt**       | total pressure: what the air "has" in total                                       |
| **Pv**       | velocity pressure: the part due to the air's speed                                |
| **Ps**       | static pressure = Pt − Pv: what the diffuser sees; the number we try to keep even |
| **Co**       | loss coefficient of a fitting; fitting loss = Co × Pv                             |
| **Cc,b**     | loss coefficient at a branch inlet                                                |
| **Regain**   | Ps going up when a duct widens and the air slows                                  |

---

## 12. Coming next (from docs/REQUIREMENTS.md)

The client's 2026-12-02 brief adds sizing inputs the engine does not take yet:

- **Site elevation above sea level** → air density (today a single `airDensityKgM3`).
- **Duct material / internal finish per duct** → roughness per section (today one `roughnessMm`).
- **Maximum duct aspect ratio** → a new check, and a bound for auto-sizing.
- **Min/max velocity and pressure tolerance** as user settings: already possible through
  `limits` and `toleranceTargetPa`.
- **Loss coefficients for every element** from Spoormaker's tables (replacing the typical values).
