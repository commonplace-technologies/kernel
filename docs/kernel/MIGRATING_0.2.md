---
title: "Moving from 0.1 to 0.2"
---

# Moving from 0.1 to 0.2

0.2.0 removes the names that the 0.1 releases marked "until 0.2.0". Most
of the change follows from one idea: the mesh is now a handle. In 0.1 a
host could reach inside a `HalfEdgeMesh` and read its faces, half-edges and
vertices as objects. In 0.2 the mesh is something the host holds and hands
to the kernel. It reads the model through `kernelQuery(mesh)`, changes it
through the verbs, and saves it with `saveMesh`. Everything else in this
guide is a rename or a move, and each one has a replacement that already
works in 0.1.6.

## The short way

1. Install 0.1.6 (all the packages you use, at the same version) and get
   your host working on it.
2. In a TypeScript editor, every name that goes in 0.2.0 is struck through
   in 0.1.6, and hovering over it shows what to use instead. Replace each
   one. The tables below list them all, for code that is not type-checked.
3. Install 0.2.0. The add-on packages name the kernel at its exact
   version, so move them all together:

   ```sh
   npm install @commonplace-technologies/kernel@0.2.0 @commonplace-technologies/kernel-step@0.2.0
   ```

Code written for 0.2 runs on 0.1.6, so steps 1 and 2 can ship on their own
before you upgrade. The [worked port](#a-worked-port) at the end was checked
this way: the 0.2 version type-checks and runs on both 0.1.6 and 0.2.0.

## How you will know something was missed

- **TypeScript** reports a removed name as a missing export
  (`has no exported member`) or a missing property, and a renamed operand
  as an unknown property of the verb's operands.
- **At run time**, importing a removed name fails when the module loads
  (`does not provide an export named …`). A verb given an earlier operand
  name refuses with `error.code` `invalid-operands`, and the model is left
  as it was. A field read by its earlier name is `undefined`.

## The mesh is a handle

The published `HalfEdgeMesh` keeps its constructor, `type`, `id` and
`clone()`. Its other members (`faces`, `vertices`, `halfEdges`,
`getFaceVertices`, `addVertex`, `toJSON`, `fromJSON`, `getBoundingBox`
and the rest) are no longer in the package's types. The classes `Face`,
`HalfEdge` and `Vertex`, and the types `FaceLoopSelector` and
`ContainmentResult`, are no longer exported.

| In 0.1 | In 0.2 |
|---|---|
| `mesh.faces.size` | `kernelQuery(mesh).counts().faceCount` (also `edgeCount`, `vertexCount`) |
| `[...mesh.faces.keys()]` | `kernelQuery(mesh).faceIds()` (also `edgeIds()`, `vertexIds()`) |
| `mesh.getFaceVertices(face)` | `kernelQuery(mesh).face(id).outline`: vertex ids in loop order; `holes` for the inner loops |
| `vertex.position` | `kernelQuery(mesh).position(id)`: `[x, y, z]` |
| `mesh.getBoundingBox()` (with `getCenter`, `getSize`) | `kernelQuery(mesh).bounds()`: `{ min, max }` as `[x, y, z]`, or `null` for an empty model |
| `mesh.addVertex(…)` and other direct edits | A verb: `draw.line`, `draw.cuboid`, `offset`, … (see [Verbs, by example](VERBS.md)) |
| `mesh.toJSON()` / `mesh.fromJSON(json)` | `saveMesh(mesh)` / `loadMesh(document)`, which checks the format version (see [Save and load](SAVE_AND_LOAD.md)) |
| `faceSurfaceAreaOrNull(face)` | `kernelQuery(mesh).massProperties({ faceIds: [id] })` |

A query reads the live model: one `kernelQuery(mesh)` keeps answering
after later edits, with ids, numbers and tuples that never point into the
mesh. See [Reading the model](QUERY.md) for every record it returns.

The mesh's interface type, `IGeometryKernel`, keeps only `type` and `id`,
for the same reason.

## Entries

| In 0.1 | In 0.2 |
|---|---|
| `Vector3`, `Matrix4`, `Box3`, `Euler`, `Line3`, `Matrix3`, `Plane`, `Quaternion`, `Ray`, `Sphere`, `Vector2` from the main entry | Import from `@commonplace-technologies/kernel/math`. Verbs and reads already take plain `[x, y, z]`, `{ x, y, z }` or three.js values. |
| `meshUnion(a, b)`, `meshDifference(a, b)`, `meshIntersection(a, b)` | The `unite`, `subtract` and `intersect` verbs, which edit the mesh in their context as one undoable step and report the engine that answered. To keep the original, run the verb on `mesh.clone()`. |
| `detectSubRegionDispatch`, `subRegionOffset`, `carveSubRegionThroughHost` and the other sub-region functions | The `offset` verb, which pushes, pulls and cuts a region inside a face. |
| `setMeshPostconditionGate` | Nothing: the check after every edit is always on. |
| `setMeshPostconditionRefusalHandler` | Read the verb's result: `error.code` `postcondition-refused`, with the broken rules in `error.violations`. |
| `setMeshPostconditionSkipHandler` | Read the verb's notices: the warning `postcondition-skipped` on a model too large to check. |
| `loadEditLane`, `loadImprint`, `loadSurfaceArea` and the other per-part loaders on the main entry | Not needed: the main entry loads every part as it is imported, and `await loadKernel()` finishes it. A host that loads parts as it goes imports them from `@commonplace-technologies/kernel/core` (see [Loading](LOADING.md)). |
| `paperPageSVG`, `paperPDF`, `paperPagesPDF` | `paperPageSvg`, `paperPdf`, `paperPagesPdf` |
| `KernelBoundingBox`, `Vec3Target` | `kernelQuery(mesh).bounds()` |
| `OffsetOperands` | `OffsetParams` |

The material and fabrication checks (`checkMaterialBuild`,
`sheetStockFromMaterial`, `validateMaterial` and the rest) move to
`@commonplace-technologies/kernel/fabrication`. They are still on the
main entry in 0.2 and leave it in 0.3.0, so move these imports now.

## Verb operands

A verb given an earlier name refuses it as an operand it does not take
(`invalid-operands`). The functions in the last three rows take only the
new form.

| Verb | In 0.1 | In 0.2 |
|---|---|---|
| `erase`, `merge`, `transformEntities` | `ids` | `entityIds` |
| `imprint` | `faceA`, `faceB` | `firstFaceId`, `secondFaceId` |
| `skin` | `railAId`, `railBId` | `firstRailEdgeId`, `secondRailEdgeId` |
| `develop` | `sMin`, `sMax` | `nearDistance`, `farDistance` |
| `draw.cuboid`'s base | `shape` | `kind` |
| `draw.arcCenterRadius`, a sector base | `sweep` (radians) | `sweepDegrees` |
| `paperFit` | `sharpAngle` | `sharpDegrees` |
| `checkFaceBend`, `checkFaceTwist`, `checkSheetBuild` and their `checkMaterial…` forms | a `Face` object | the face's id: `checkFaceBend(mesh, { faceId, stock }, options)` |
| `bendRadiusAt`, `strainLimitAt`, `requiredBendRadius`, `bendMargin` | the grain angle as a number of radians | `{ grainDegrees }` |

`kind` is now required on `develop`, `fillet`, `patch`, `regrain` and the
cuboid base, which 0.1 let you leave out.

**How-words go in the options.** A word that says *how* a verb runs,
rather than *what* it runs on, goes in the third argument. 0.1 also read
these among the operands; 0.2 refuses them there with `invalid-operands`
and a message that says to "give it in the options, the third argument".

| Verb | Options |
|---|---|
| `unite`, `subtract`, `intersect` | `exactOnly` |
| `sweep` | `orientation` |
| `fold` | `followMarks`, `whole`, `contact`, `bend`, `allowedStrain` |
| `foldUpNet` | `contact` |
| `transformEntities`, `planTransform` | `imprint`, `bend`, `foldVariant`, `curved`, `arcRule`, `twistCurved` (no longer under an `options` operand) |

```ts
// 0.1
await fold(ctx, { faceIds, progress: 1, contact: 'pass' });
// 0.2
await fold(ctx, { faceIds, progress: 1 }, { contact: 'pass' });
```

## Angles are in degrees

Every angle the kernel gives back is in degrees, under a name that says
so. The earlier fields held radians, so a value read by the earlier name
also changes unit: convert, don't just rename.

| Where | In 0.1 (radians) | In 0.2 (degrees) |
|---|---|---|
| `kernelQuery` arc and ellipse definitions (`edgeCurve`) | `startAngle`, `sweepAngle` | `startDegrees`, `sweepDegrees` |
| `kernelQuery` cone (`faceSurface`) and `fitSurface` | `halfAngle` | `halfAngleDegrees` |
| A crease mark (`kernelQuery`) | `angle` | `degrees` |
| Page curves (paper patterns) | `startAngle`, `sweepAngle` | `startDegrees`, `sweepDegrees` |
| Page text, cant points | `angle` | `degrees` |
| Paper layout placements | `rotation` | `rotationDegrees` |
| Bend checks | `axisAngleToGrain` | `grainDegrees` |
| `regrain`'s result | `misalignmentBefore`, `misalignmentAfter` | `misalignmentBeforeDegrees`, `misalignmentAfterDegrees` |
| Alignment segments (`kernel-civil`) | `heading` | `headingDegrees` |
| DXF arcs and text (`kernel-dxf`), read and written | `startAngle`, `endAngle`, `angle` | `startDegrees`, `endDegrees`, `degrees` |
| Material files (`materials/*.json`) | `bias.maxShear` | `bias.maxShearDegrees` |

## Result fields

| Where | In 0.1 | In 0.2 |
|---|---|---|
| Every reader's refusal (`readStep`, `readIfc`, `readFold`, `readStl`, `readDxf`), the writers, and `canRun` | `code`, `message` beside `error` | `error.code`, `error.message` |
| `kernelQuery(mesh).counts()` | `faces`, `edges`, `vertices` | `faceCount`, `edgeCount`, `vertexCount` |
| `nurbs` surface definitions | `countU`, `countV` | `uCount`, `vCount` |
| Edge intersections | `tA`, `tB` | `firstParameter`, `secondParameter` |
| `readFold` | `foldSteps` | `foldStepCount` |
| `paperFit` | `faces` | `faceCount` |
| `drawDxf` | `drawn` | `drawnCount` |
| `readStl`'s report | `components`, `closedComponents` | `componentCount`, `closedComponentCount` |
| `readStep`'s statistics | `colouredBodies`, `colouredFaces` | `coloredBodies`, `coloredFaces` |
| IFC document values | `k`, `args`, `size` | `kind`, `attributes` (on entities) or `arguments` (on typed values), `entityCount` |
| `transformEntities` | `foldVariants` | `foldVariantCount` |
| Flat-foldability checks | `verdict` | `kind` |
| Paper layout tiles | `col`, `cols`, `rows` | `column`, `columnCount`, `rowCount` |
| Unfolded gores | `of` | `goreCount` |
| Tessellation records | `rulingNumQuads` | `rulingQuadCount` |
| The curved-wall re-fit report | `curvedFacets`, `leftFaceted` | `curvedFacetCount`, `stillFacetedCount` |
| Tolerance settings | `linearRel`, `planarityRel`, `resolutionRel` | `linearRatio`, `planarityRatio`, `resolutionRatio` |
| The history (`ctx.commandManager`) | `peekLastCommand()`, `getUndoStackSize()`, `getRecentHistory(n)` | `lastStep()`, `undoCount()`, `recentSteps(n)` |
| The spatial index | `getOccupiedBounds()` | `occupiedBounds()` |

## What a host passes in

A host that gives the verbs its own document or command executor (a scene
graph, an undo stack of its own) is called by the new names only:

| In 0.1 | In 0.2 |
|---|---|
| `getRoot()` | `root()` |
| `getDefinitionFromPath(path)` | `definitionAt(path)` |
| `getActiveCamera()` | `activeCamera()` |
| `peekLastCommand()` | `lastStep()` |

`VisibilityContext.hides` and `CommandRefusal.refusal` are no longer
public: they handed out the kernel's own entity objects.

## The add-on packages

- `kernel-step`, `kernel-ifc` and `kernel-stl` no longer export
  `ReadWorkers`, `ReadWorkerLike` or `ReadWorkerScope`; use `Workers`,
  `WorkerLike` and `WorkerScope`. `kernel-stl` drops `StlWriteBody`; use
  `Body`.
- `kernel-fold` drops `FoldUnits`; use `LengthUnit`.
- `readStl` and `writeStl` take the length unit only as `units`, not `unit`.
- Each reader's refusal is `{ ok: false, error: { code, message } }`, as
  in the table above.

## A worked port

A small 0.1 host: it subtracts one cube from another, pushes the top face
of the result, draws a quarter circle, saves and loads, and handles a file
that is not STEP.

```ts
// 0.1
import { HalfEdgeMesh, draw, loadKernel, meshDifference, meshVerbContext, offset } from '@commonplace-technologies/kernel';
import { readStep } from '@commonplace-technologies/kernel-step';

await loadKernel();

const cube = (x: number) => ({
    base: { shape: 'rectangle', corners: [[x, 0, 0], [x + 2, 0, 0], [x + 2, 2, 0], [x, 2, 0]] },
    height: 2,
} as const);
const block = new HalfEdgeMesh();
await draw.cuboid(meshVerbContext(block), cube(0));
const cutter = new HalfEdgeMesh();
await draw.cuboid(meshVerbContext(cutter), cube(1));

const cut = meshDifference(block, cutter);
if (!cut.ok) throw new Error(cut.reason);
const part = cut.mesh;
console.log('faces:', part.faces.size);

const top = [...part.faces.values()].find((f) => part.getFaceVertices(f).every((v) => v.position.z === 2));
const ctx = meshVerbContext(part);
const pushed = await offset(ctx, { mode: 'push', faceIds: [top!.id], distance: 1 });
if (!pushed.ok) throw new Error(pushed.error?.message);
console.log('steps to undo:', ctx.commandManager.getUndoStackSize());
const box = part.getBoundingBox()!;
console.log('height:', box.max.z - box.min.z);

const arc = await draw.arcCenterRadius(ctx, { center: [0, 0, 3], start: [1, 0, 3], sweep: Math.PI / 2 });
if (!arc.ok) throw new Error(arc.error?.message);

const saved = JSON.stringify(part.toJSON());
const copy = new HalfEdgeMesh();
copy.fromJSON(JSON.parse(saved));
console.log('faces after load:', copy.faces.size);

const read = await readStep(new TextEncoder().encode('not a STEP file'));
if (!read.ok) console.log('refused:', read.code);
```

The same host for 0.2. It type-checks under `strict` and runs on 0.1.6
and on 0.2.0:

```ts
// 0.2
import { HalfEdgeMesh, draw, kernelQuery, loadKernel, loadMesh, meshVerbContext, offset, saveMesh, subtract } from '@commonplace-technologies/kernel';
import { readStep } from '@commonplace-technologies/kernel-step';

await loadKernel();

const cube = (x: number) => ({
    base: { kind: 'rectangle', corners: [[x, 0, 0], [x + 2, 0, 0], [x + 2, 2, 0], [x, 2, 0]] },
    height: 2,
} as const);
const block = new HalfEdgeMesh();
await draw.cuboid(meshVerbContext(block), cube(0));
const cutter = new HalfEdgeMesh();
await draw.cuboid(meshVerbContext(cutter), cube(1));

// subtract edits the mesh it is given, so run it on a copy to keep the block.
const part = block.clone();
const ctx = meshVerbContext(part);
const cut = await subtract(ctx, { other: cutter });
if (!cut.ok) throw new Error(cut.error?.message);
const q = kernelQuery(part);
console.log('faces:', q.counts().faceCount);

const top = q.faceIds().find((id) => q.face(id)?.outline.every((v) => q.position(v)?.[2] === 2));
if (top === undefined) throw new Error('no top face');
const pushed = await offset(ctx, { mode: 'push', faceIds: [top], distance: 1 });
if (!pushed.ok) throw new Error(pushed.error?.message);
console.log('steps to undo:', ctx.commandManager.undoCount());
const bounds = q.bounds();
if (bounds === null) throw new Error('empty model');
console.log('height:', bounds.max[2] - bounds.min[2]);

const arc = await draw.arcCenterRadius(ctx, { center: [0, 0, 3], start: [1, 0, 3], sweepDegrees: 90 });
if (!arc.ok) throw new Error(arc.error?.message);

const saved = JSON.stringify(saveMesh(part));
const loaded = loadMesh(JSON.parse(saved));
if (!loaded.ok) throw new Error(loaded.error.message);
console.log('faces after load:', kernelQuery(loaded.mesh).counts().faceCount);

const read = await readStep(new TextEncoder().encode('not a STEP file'));
if (!read.ok) console.log('refused:', read.error.code);
```

Both print the same model: 6 faces, a height of 3 after the push, 7
faces after loading (the quarter circle divides the top face). One line
differs: "steps to undo" is 1 in 0.1 and 2 in 0.2, because the subtract
is now a step in the part's history that `undo` can take back.
