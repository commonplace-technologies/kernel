# @commonplace-technologies/kernel

A modeling kernel for architecture based on paper surfaces: flat, ruled and
developable faces that can be cut from sheet and laid flat exactly. It is
written in TypeScript and runs in a browser and in Node, with no native code,
no WASM and no server.

Paper surfaces are the curved forms that bend from flat sheet without
stretching: steel plate, plywood, sheet metal, glass and formwork are built
this way. The surfaces the kernel's verbs make are flat, ruled or
developable, kept exact rather than faceted; a verb that would leave a face
that cannot develop (a twisted quad) says so. `unfold` lays a developable
face on the page with every length as it is on the surface.

Every committed edit, a window pushed through a wall included, is computed
by the package's own TypeScript Boolean. A host application can also use
`manifold-3d` (WASM), which is not part of this package, for two things:
displaying voids while you drag, and pushing a face of an imported
triangle mesh that intersects itself, which the Boolean refuses. Without
it, that push is refused with the Boolean's reason.

From 0.3.0 about a hundred names are stable, with the promise in
[Stable and experimental names](../../docs/kernel/STABILITY.md);
every other name is experimental and can change between releases.

## What it is

- Verbs that make paper surfaces: `develop` (a sheet from a rail and its
  ruling family, or the tangent developable of a curve), `loft`, `sweep`,
  `revolve` and `offset`; `markCrease`, `fold`, `foldCurvedCrease` and `foldLayers` for folded sheet; and
  `unfold`, which lays faces flat and, when asked, refuses any face it could
  not lay flat exactly.
- A model whose faces lie on exact surfaces and whose edges lie on exact
  curves. Facets are for drawing, not for modeling. Internally it is a
  half-edge boundary representation.
- `transformEntities` to move, rotate or scale corners, edges and faces,
  with `planTransform` to preview the result without touching the model.
- Verbs that edit a model as one undoable step each. A verb either leaves a
  model the validator accepts, or refuses with a code and a sentence and
  leaves the model as it was.
- An exact classify-and-select Boolean, with a BSP engine behind it that
  reports what it left faceted.
- A validator whose rules are listed, and mass properties integrated on the
  faces' own surfaces.

## What it is not

- Not a mechanical CAD kernel. There are no blends or fillets between
  curved faces, by design: buildings are cut from sheet, not machined.
  Doubly curved surfaces are carried exactly where they arrive from other
  tools or from the few verbs that make one (a revolved arc, a filled
  `patch`), but they are not the kernel's subject.
- Not a repair tool. Input that is not a manifold solid or sheet is refused
  with a reason, not healed.
- Not finished. The repository's limitations index lists what is known not to
  work, each entry with a regression test.

## Install

```sh
npm install @commonplace-technologies/kernel
npm install @commonplace-technologies/kernel-step   # STEP interop, optional
```

Node 20 or later. Each version is published from the repository's release
tag by its publish workflow, with a provenance statement that ties it to
the commit it was built from (`npm audit signatures` checks it).

To run the examples, clone the repository; they import the packages by
name, as a program outside the repository would:

```sh
git clone https://github.com/commonplace-technologies/kernel
cd kernel
npm ci
npm run example:kernel        # a curved panel, laid flat
npm run example:kernel:step   # STEP interop: read a part, cut it, write it back
```

The kernel does not need three.js. Its vectors and matrices are its own
(`Vector3`, `Matrix4` and the rest, exported from
`@commonplace-technologies/kernel/math`), ported
from three.js's math with the same methods and the same arithmetic. If
your app draws with three.js, its vectors and matrices go into the kernel
as they are, and `@commonplace-technologies/kernel/three` converts the
kernel's into three's classes and turns a tessellation into
`BufferGeometry`. That entry is the only one that imports three, an
optional peer dependency (0.181.2 through 0.188): install three yourself
to use it.

## A first edit

```ts
import { Model, develop, loadKernel, offset, undo, unfold, validate } from '@commonplace-technologies/kernel';

await loadKernel();

const panel = new Model(); // an empty model, with its own undo history

// A sheet swept from a curved rail along a straight direction.
const sheet = await develop(panel, {
    kind: 'rail',
    rail: [[0, 0, 0], [1, 1, 0], [2, 1, 0], [3, 0, 0]],
    family: { kind: 'cylindrical', offset: [0, 0, 2] },
});
if (!sheet.ok) throw new Error(`${sheet.error.code}: ${sheet.error.message}`);

// Give it a thickness: the far side is the sheet's exact offset.
await offset(panel, { mode: 'push', faceIds: [sheet.value.faceId], distance: 0.05 });
console.log(validate(panel, { expectClosed: true }).problems.length); // 0

// Lay every face flat. Exact pieces only: a face that would stretch is refused.
const pattern = unfold(panel, undefined, { exactOnly: true, connect: false });
console.log(pattern.refused.length);                                  // 0
console.log(pattern.islands.flatMap((i) => i.pieces).every((p) => p.exact)); // true

undo(panel);                                                          // the sheet again
```

Booleans work on the same faces: `subtract` cuts a window through the curved
panel above and every face of the result still lays flat exactly
(`examples/kernel/paper-sheet.ts` in the repository).

## The surface

| Area | Names |
|---|---|
| Model | `Model`, named by ids: `FaceId`, `EdgeId`, `VertexId`, `BodyId` |
| Shapes | `draw.line`, `draw.arc`, `draw.rectangle`, `draw.cuboid` and the rest of `draw` |
| Paper | `develop`, `regrain`, `markCrease`, `fold`, `foldCurvedCrease`, `foldLayers`, `checkFlatFold`, `foldMechanism`, `unfold`, `layOutNet`, `foldUpNet`, `paperModel`, `paperPageSvg`, `paperPdf` |
| Materials | `validateMaterialLibrary`, `validateMaterial`, `materialFromSheetStock`, `sheetStockFromMaterial`, `checkMaterialBuild`, `checkMaterialBend`, `checkMaterialTwist` |
| Drawings | `viewDrawing` (a model drawn from a direction, hidden lines removed), `viewStyles`, `paperPagesPdf` |
| Verbs on existing geometry | `loft`, `revolve`, `skin`, `sweep`, `imprint`, `merge`, `fillet`, `patch`, `offset`, `move`, `erase` |
| Move, rotate and scale | `transformEntities`, with `planTransform` for a live preview |
| Refusals and previews | `canRun`, `refusalCodes`, `RefusalCode<V>`; `{ dryRun: true }` on every verb |
| Booleans | `unite`, `subtract`, `intersect` as edits, exact engine first (`exactOnly` to refuse rather than fall back) |
| History | `undo`, `redo`; `History` to keep more or fewer steps |
| Queries | `query` (faces, edges, vertices and bodies by id, surface and curve evaluation, neighbors, picking, mass properties), `validate` |
| Display | `tessellate` |
| Tolerance | `toleranceContext`, `ToleranceContext`, `KERNEL_TOLERANCES`, `toleranceSettings`, `configureTolerances`, `scaleFor`, `contextLinearTolerance` |
| Loading | `loadKernel`; on `./core`, a loader per capability (`loadEditLane`, `loadCurveEvaluator`, `loadImprint`, …) |
| Save and load | `saveModel`, `loadModel`, `MODEL_FORMAT_VERSION` |

`loadKernel()` loads every part of the kernel that otherwise loads on first
use (solvers, evaluators, the exact Boolean, validator rules); await it once
before the first edit, and nothing after it waits for a load. Coordinates are Z-up and unitless; the STEP
package reads and writes meters.

Every point the kernel holds is its own `Vector3`. The signatures name the structural `Vector3Like` (`{ x, y, z }`), so you can pass plain objects or three.js vectors, the points you get back are typed as `Vector3Like`, and `move` takes any `{ elements }` in `Matrix4` order (the kernel's `Matrix4`, three's, or a plain object).

A `Model` is a handle: make one with `new Model()`, copy it with
`clone()`, read it with `query(model)`, change it with the verbs, take a
verb back with `undo(model)`, and save it with `saveModel`. It has no other
members: what is in it is named by id. The mesh-shaped names it replaced
(`meshVerbContext`, `kernelQuery`, `saveMesh`, …) left the package in
0.2.0; [Moving from 0.1 to 0.2](../../docs/kernel/MIGRATING_0.2.md) says
what to use instead.

The package ships one file per module, and its `"sideEffects"` lists only the
few files that register parts of the kernel. The main entry holds the whole
kernel, so `await loadKernel()` is safe at the top level of a bundled app's
entry module.

`@commonplace-technologies/kernel/core` exports the same names without
holding or registering anything as it loads, so a bundler keeps only what
the names you import reach. A host with a first-frame budget imports from
it and loads each part when it is first needed, with the
loader for that part (`loadEditLane()` before the first edit or document
read; `docs/kernel/LOADING.md` lists them and what each refuses until it
has loaded).

## Building on the kernel

The developer guides are published with the API reference at
https://commonplace-technologies.github.io/kernel/ (their source is the
repository's `docs/kernel/`): building your own modeler on the kernel (load, draw, display,
pick, edit, undo, save), reading the model with `query`, refusals and
`canRun`, dry runs, move/rotate/scale, save and load, and loading with the
host hooks and tolerances. `npm run docs:api:kernel` there generates the API reference for
every package.
"How the kernel works, in plain language", on the same site, explains the
kernel without code, for readers who will not program against it.

## Interop

Other formats are in add-ons, each a package of its own:
`@commonplace-technologies/kernel-step` (STEP),
`@commonplace-technologies/kernel-ifc` (IFC import),
`@commonplace-technologies/kernel-fold` (FOLD),
`@commonplace-technologies/kernel-stl` (STL, and `paperFit` from a
triangle mesh to paper pieces), `@commonplace-technologies/kernel-dxf`
(DXF), `@commonplace-technologies/kernel-3dm` (Rhino `.3dm`),
`@commonplace-technologies/kernel-3mf` (3MF export),
`@commonplace-technologies/kernel-gltf` (glTF export) and
`@commonplace-technologies/kernel-obj` (OBJ export).
`@commonplace-technologies/kernel-civil` evaluates road and rail
alignments, and `@commonplace-technologies/kernel-mcp` lets an AI agent
drive the kernel.

STEP reading and writing are in `@commonplace-technologies/kernel-step`. Import is for manufactured parts
bought from a catalog rather than modeled, such as plumbing fixtures or
furniture, placed in an architectural model for context. Export sends parts
made with the kernel to fabrication, such as cabinet parts to a CNC mill. Imported cylinders and cones are
read as the kernel's own ruled faces; other imported freeform is carried
exactly and edited only where that can be done exactly.
