# IFC spike

> Requirements: [`docs/REQUIREMENTS.md`](../../docs/REQUIREMENTS.md) (client email 2026-12-02).
> This spike covers P1 (IFC export), F1/F8 (3D model from the drawing, rebuilt on new sizes)
> and part of P4 (parametric duct fittings). It follows platform route **B** (own web app +
> libraries); the platform decision (REQUIREMENTS §6) is still open.

Question: can we go **drawing → IFC (BIM) → 3D in the browser → back out to Revit**,
fast and accurately, with tools that have a good API? Short answer: **yes.**

## Run it

```sh
npm install
npm run dev        # viewer at http://localhost:5173
npm run export     # sample drawing → out/ductdesign.ifc  (or: npm run export -- saved-project.json out/x.ifc)
npm run check      # re-open with web-ifc, plus a 2000-diffuser speed test
python -I scripts/validate.py out/ductdesign.ifc   # needs: pip install ifcopenshell pytest
```

For the building demo, download the public Revit samples first (they are not committed):

```sh
mkdir -p samples && cd samples
curl -LO https://raw.githubusercontent.com/youshengCode/IfcSampleFiles/main/Ifc4_Revit_ARC.ifc
curl -LO https://raw.githubusercontent.com/youshengCode/IfcSampleFiles/main/Ifc4_Revit_MEP.ifc
```

Viewer buttons: **Sample layout**, **Demo: in building** (the ducts inside the ghosted Revit
house), **Open project** (a project saved by the main app), **Add building .ifc**, **Download .ifc**.
Click any element to see its IFC data.

## What's here

| File | What |
|---|---|
| `src/step.ts` | Tiny IFC (STEP) text writer, plus stable GlobalIds derived from our element ids |
| `src/drawingToIfc.ts` | Trace drawing → IFC4: ducts, bends, tees, take-offs, flex, diffusers, damper, AHU, all connected through ports in one system |
| `src/main.ts` | Viewer built on That Open Engine (web-ifc + three.js) |
| `scripts/validate.py` | Independent check with IfcOpenShell: schema rules, geometry, connectivity |

It imports the real `client/src/trace/drawing.ts`, so it reads exactly what the app saves.

## Findings

**Our IFC is valid and "smart".** IfcOpenShell finds 0 schema/rule issues and builds geometry for
all 44 elements. Following the ports from the AHU reaches every duct and all 8 diffusers. Each
diffuser carries its airflow; each duct carries its size, length and roughness.

**It's the same structure Revit uses.** Revit's own IFC4 MEP export (in `samples/`) models
ductwork exactly like this: IfcDuctSegment / IfcDuctFitting / IfcAirTerminal, with ports nested
in their elements (IfcRelNests) and linked by IfcRelConnectsPorts, grouped into systems.

**Speed** (this machine, 8 cores):

| | Time |
|---|---|
| Export sample (44 elements) | ~30 ms |
| Export 2000-diffuser floor (238k IFC entities, 14 MB) | ~1 s |
| web-ifc parse + mesh, our 2000-diffuser floor | ~1 s |
| web-ifc parse + mesh, Revit ARC 13.6 MB / MEP 29 MB | 1.5 s / 2.6 s |
| Viewer, Revit ARC incl. conversion to Fragments (headless, software GL) | ~7 s |

**Stable GlobalIds.** Re-exporting the same drawing gives the same IFC ids, so a BIM tool can
*update* elements on re-import instead of duplicating them.

## Decisions this supports

1. **3D/BIM library: That Open Engine** (web-ifc + three.js). It runs in the browser and is free
   (MIT/MPL). It opens real Revit IFCs, does picking, ghosting and property reading. It is young
   and changing fast (v3), and the docs are thin. Pin versions.
2. **Write IFC ourselves** (`step.ts`, ~150 lines), checked by IfcOpenShell in CI. No Python in the app.
3. **Live editing should not round-trip through IFC.** Draw the 3D view straight from the
   drawing; IFC is for import and export only.
4. **Convert uploaded buildings to Fragments once and cache them.** The ~7 s first load
   becomes near-instant after that.

## Parametric fittings (three.js)

The viewer now draws the ducts **straight from the drawing** with three.js (tick
**Parametric 3D**; untick to see the IFC boxes again). Corners are real bends:

| File | What |
|---|---|
| `src/fittings.ts` | One definition per fitting (`BendDef`: section, r/W, angle), the same numbers a Co lookup uses. Sweeps rectangular (hard edges) or round profiles along an arc, with flanges. |
| `src/ductModel.ts` | Drawing → three.js: graph of runs, bends at corners (straights trimmed by the tangent length R·tan(θ/2)), tee boxes, damper rings, flex to diffuser plates, AHU. One merged mesh per material. |
| `scripts/bends.ts` | `npm run bends`: geometry checks (tangent length, arc length, turn direction, section size) and timing. |
| `scripts/shot.ts` | `npm run shot -- http://localhost:5173/ out/`: headless screenshots via DevTools. |

**Bend gallery** shows 8 bends with sliders for W, H, r/W, angle and round, rebuilt live (~2–7 ms).

Defaults: r/W 1.0 (`BEND_DEFAULTS`) until the fabricator's standards arrive. A bend that does not
fit between its neighbours is tightened (down to r/W 0.5) and counted.

Speed (this machine, node): sample 10–17 ms; 2000-diffuser floor with 41 bends ~250–390 ms,
525k triangles (flex is ~90% of that). TubeGeometry was ~10× slower for flex, so flex is swept directly.

## Not done / next

- **Open `out/ductdesign.ifc` in Revit.** Needs a person with Revit.
- Add IFC *type* objects (IfcDuctSegmentType etc.). Revit's exporter writes them, and they
  help schedules.
- IFC export still writes fittings as boxes; bends should use the same `BendDef` (IfcRevolvedAreaSolid, or OpenCascade for STEP).
- Tees/wyes, transitions (size changes) and offsets are not parametric yet; a bend between two sizes uses the larger.
- Bend r/W should come from the calc engine's chosen fitting, not a global default.
- Duct sizes come from the drawing, not yet from the Sheet's sized sections.
- Heights are assumed from the ceiling height; there's no per-run elevation yet.
- Headless-browser timings use software rendering; a real GPU will be faster.
