# DuctDesign: requirements (base document)

Source: client email of 2026-12-02 (Rickard / Spoormaker). **This is the base we work
from.** Where older documents (`spec/spec.txt`, `spec/duct-design-handoff-brief.md`)
disagree with it, this document wins. Those documents still hold the engineering
detail: formulas, checks, worked example and costing.

Status key: ✅ done · 🟡 started or spiked · ⬜ not started · ❓ needs a decision

---

## 1. BIM platform (P)

The client asks us to *find BIM software that the duct sizing can use as a platform*.

| ID | Requirement | Must / nice | Status |
|---|---|---|---|
| P1 | Compliant with the latest IFC standard (IFC4 / IFC4.3) | Must | 🟡 our IFC4 writer passes IfcOpenShell checks (`spikes/ifc`) |
| P2 | Native import **and** export of PDF, DWG, DXF, IFC | Must | 🟡 DXF import ✅; IFC import/export spiked; DWG and PDF ⬜ |
| P3 | A good API our software can drive from **Python or C#** | Must | ❓ see §6 |
| P4 | Built-in duct families: fittings and accessories | Nice | ⬜ our parametric bends are spiked (`spikes/ifc/src/fittings.ts`) |
| P5 | Built-in duct modification commands and auto-routing preferences | Nice | ⬜ |

**Open decision:** do we *build on* an existing BIM application (the duct sizing runs
inside or alongside it, through its API), or *build our own* web app that reads and writes
the same files? The spikes so far follow the second route: That Open Engine viewer, our own
IFC writer, our own engine. §6 compares the two.

## 2. User interface (U)

| ID | Page / view | Contents | Status |
|---|---|---|---|
| U1 | **Submission page** | | |
| U1.1 | | Architectural background and duct layout | 🟡 DXF plan + trace canvas exist |
| U1.2 | | Air quantities and terminal details | 🟡 diffuser l/s exists; terminal details (type, neck size) ⬜ |
| U1.3 | | Site info to get **elevation above sea level** (for air density) | ⬜ |
| U1.4 | | If the input is 2D: duct and terminal heights | ⬜ (heights assumed from ceiling today) |
| U1.5 | | Sizing parameters: max and min velocities | 🟡 engine `limits` |
| U1.6 | | Sizing parameters: pressure tolerances for sizing | 🟡 engine `toleranceTargetPa` |
| U1.7 | | Sizing parameters: duct material / internal finish | ⬜ (one roughness for the whole system today) |
| U1.8 | | Sizing parameters: maximum duct aspect ratio | ⬜ |
| U2 | **Preset views** | Fixed views for reviewing the design (plan, 3D, …) | 🟡 3D viewer spiked |
| U3 | **Results tables** | Tabular sizing results | 🟡 Sheet (`SystemTable.tsx`) |
| U4 | **Export page** | Export the design back to the user | ⬜ |

## 3. Features (F)

In the order the client lists them, which is also the order the system runs them:

| ID | Feature | Status |
|---|---|---|
| F1 | Generate the 3D BIM model from the user's input (*big task*) | 🟡 drawing → IFC and drawing → three.js spiked |
| F2 | Assign flows to the model elements | 🟡 flows summed through the traced network |
| F3 | Section the duct system into runs and sections | 🟡 network builder (`client/src/trace/network.ts`) |
| F4 | Friction losses for all elements | ✅ engine (Darcy-Weisbach + Colebrook) |
| F5 | Loss coefficients for all elements | 🟡 typical values + provisional Y fittings; Spoormaker tables awaited |
| F6 | Pressures through the system | ✅ engine |
| F7 | Update sizes and recalculate until the system is balanced (auto-sizing loop) | 🟡 Auto mode sizes widths, keeping heights (`client/src/autosize.ts`); no aspect-ratio or material limits yet |
| F8 | Regenerate the 3D BIM model on the new sizes (*big task*) | 🟡 parametric fittings rebuild in ms |
| F9 | Show the new design in the preset views | ⬜ |
| F10 | Export the updated design | 🟡 IFC (spike) |
| F11 | Ducting BOQ export (*optional: "if you guys want to develop this"*) | ⬜ costing rules in `spec/spec.txt` §4 |

## 4. What this changes from the earlier spec

- **3D/BIM is now in scope.** `spec/spec.txt` chose *Option 2, 2D single line* and rejected
  *Option 3, a 3D CAD/BIM plugin*. The client now asks for a BIM platform and a 3D model,
  so Option 3 is back on the table (§6).
- **Auto-sizing is required** (F7). The earlier brief had the engineer approve every size;
  now the software iterates sizes until the system balances. Auto mode already does this for
  widths; it must also respect the aspect-ratio limit and the user's material.
- **New sizing inputs:** elevation above sea level (air density), material per duct
  (roughness), maximum aspect ratio, min/max velocity and pressure tolerance as user settings.
- **More file formats:** PDF, DWG, DXF and IFC, in and out.
- **BOQ is optional** (it was F16 *BOM* in the older spec).

## 5. Unchanged from earlier decisions

- Static regain sizing to Spoormaker's method (`spec/spec.txt` §1–2), validated by Spoormaker.
- Loss coefficient tables come from Patrick at Spoormaker & Partners.
- Rickard rule: flex to a diffuser is at most 1.5 m.
- Speed first; UI per `DESIGN.md`.
- A browser web app backed by cloud hosting (from the meeting summary of 2026-12-01),
  **unless** the platform decision in §6 changes this.

## 6. Open decisions

1. **Platform route (P1–P5).**
   - **A. Build on a BIM application** (for example Revit with its C# API, or an IFC-native
     tool with a Python API). This gives P2, P4 and P5 out of the box, but ties users to that
     application and its licence, and the app runs on the desktop rather than the web.
   - **B. Own web app + libraries** (current spikes). We fully control speed and the web
     delivery, and our engine sits behind our own API (Python or C#, P3). P2 needs a converter
     SDK for DWG/RVT (CAD Exchanger or ODA). P4 and P5 we build ourselves.
   - **C. Hybrid:** our web app is the main tool, plus a thin plugin for the client's BIM
     application that pushes and pulls the design through the same API.
2. **"Latest IFC":** IFC4 ADD2 TC1 is what Revit and most tools exchange today; IFC4.3 is the
   newest ISO standard. Confirm which the client means.
3. **PDF import:** vector PDF plans (traceable) or scans (backdrop only)?
4. **Aspect ratio limit:** a hard limit or a warning? What default (4:1 is common)?
5. **Elevation:** correct air density only, or also temperature?
6. **BOQ:** in scope or not?
