# DuctDesign client

The browser app: React + TypeScript + Vite. UI follows [`../DESIGN.md`](../DESIGN.md).
What the product must do is in [`../docs/REQUIREMENTS.md`](../docs/REQUIREMENTS.md).

## Where things are

| Folder | What |
|---|---|
| `src/` | App shell, Sheet (`components/SystemTable.tsx`), fittings (`fittings.ts`), Auto-mode sizing (`autosize.ts`) |
| `src/trace/` | Trace tab: DXF floor plan import (`dxf.ts`, in a worker), drawing ducts, diffusers, dampers and the AHU (`drawing.ts`, `edit.ts`), network building (`network.ts`) |
| `../engine/` | The calc engine (friction, fittings, pressures, checks); see its README |
| `../spikes/ifc/` | Spike: drawing → IFC and 3D (That Open Engine + three.js), parametric fittings |

## Against the requirements

- Submission page (REQUIREMENTS U1): plan + layout ✅ (DXF), airflows ✅; site elevation,
  terminal details, heights, material, aspect ratio ⬜.
- Preset views (U2): 3D view to move in from `spikes/ifc`.
- Results tables (U3): the Sheet.
- Auto-sizing loop (F7): `autosize.ts`, widths only so far.
- Export page (U4): ⬜.

## Commands

```sh
npm install
npm run dev      # http://localhost:5173
npm test
npm run lint
```
