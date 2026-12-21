---
title: "Moving from 0.1 to 0.2"
---

# Moving from 0.1 to 0.2

0.2.0 removes the names that the 0.1 releases marked "until 0.2.0", and
the mesh with them. Most of the change follows from one idea: the model is
now a handle. In 0.1 a host held a `HalfEdgeMesh` and could reach inside
it to read its faces, half-edges and vertices as objects. In 0.2 it holds
a `Model`, which has nothing inside to read. It makes one with
`new Model()`, reads it with `query(model)`, changes it with the verbs,
takes a change back with `undo(model)`, and saves it with `saveModel`.
Everything else in this guide is a rename or a move.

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

Steps 1 and 2 cover the renames and moves, and can ship on their own
before you upgrade. The move from the mesh to `Model` cannot: `Model`
arrives in 0.2.0 itself, so make it as you install 0.2.0, with the tables
under [The model is a handle](#the-model-is-a-handle). The
[worked port](#a-worked-port) at the end type-checks and runs on 0.2.0.

## How you will know something was missed

- **TypeScript** reports a removed name as a missing export
  (`has no exported member`) or a missing property, and a renamed operand
  as an unknown property of the verb's operands.
- **At run time**, importing a removed name fails when the module loads
  (`does not provide an export named …`). A verb given an earlier operand
  name refuses with `error.code` `invalid-operands`, and the model is left
  as it was. A field read by its earlier name is `undefined`.

## The model is a handle

`HalfEdgeMesh` is no longer exported, and nothing a host can reach from a
`Model` is the kernel's own structure. The classes `Face`, `HalfEdge` and
`Vertex`, and the types `FaceLoopSelector` and `ContainmentResult`, are
gone with it.

| In 0.1 | In 0.2 |
|---|---|
| `new HalfEdgeMesh()` | `new Model()` |
| `mesh.clone()`, `mesh.id` | `model.clone()`, `model.id` |
| `meshVerbContext(mesh)`, `MeshHostContext` | Pass the `Model` itself as the verb's subject: `draw.cuboid(model, …)`. Take a step back with `undo(model)` and put it again with `redo(model)`. A host that keeps one history for several models passes it to each: `new Model({ history })`. |
| `mesh.faces.size` | `query(model).counts().faceCount` (also `edgeCount`, `vertexCount`) |
| `[...mesh.faces.keys()]` | `query(model).faceIds()` (also `edgeIds()`, `vertexIds()`) |
| `mesh.getFaceVertices(face)` | `query(model).face(id).outline`: vertex ids in loop order; `holes` for the inner loops |
| `vertex.position` | `query(model).position(id)`: `[x, y, z]` |
| `mesh.getBoundingBox()` (with `getCenter`, `getSize`) | `query(model).bounds()`: `{ min, max }` as `[x, y, z]`, or `null` for an empty model |
| `computeMassProperties(mesh)`, `faceSurfaceAreaOrNull(face)` | `query(model).massProperties()`, with `{ faceIds: [id] }` for one face's area |
| `mesh.addVertex(…)` and other direct edits | A verb: `draw.line`, `draw.cuboid`, `offset`, … (see [Verbs, by example](VERBS.md)) |
| `mesh.toJSON()` / `mesh.fromJSON(json)` | `saveModel(model)` / `loadModel(document)`, which checks the format version and answers `{ ok, model }` (see [Save and load](SAVE_AND_LOAD.md)) |
| A mesh given to `validate`, `isMeshClosed`, `computeSignedVolume`, `computeEulerPoincareCounts`, `planTransform`, `unfold`, `paperModel`, `viewDrawing`, the `./fabrication` checks and planners, or a writer | The `Model` |
| `kernelTessellation(mesh)` | `tessellate(model)` |

A query reads the live model: one `query(model)` keeps answering after
later edits, with ids, numbers and tuples that never point into the
model. See [Reading the model](QUERY.md) for every record it returns.

The mesh's interface type, `IGeometryKernel`, keeps only `type` and `id`,
for the same reason.

## Entries

| In 0.1 | In 0.2 |
|---|---|
| `Vector3`, `Matrix4`, `Box3`, `Euler`, `Line3`, `Matrix3`, `Plane`, `Quaternion`, `Ray`, `Sphere`, `Vector2` from the main entry | Import from `@commonplace-technologies/kernel/math`. Verbs and reads already take plain `[x, y, z]`, `{ x, y, z }` or three.js values. |
| `meshUnion(a, b)`, `meshDifference(a, b)`, `meshIntersection(a, b)` | The `unite`, `subtract` and `intersect` verbs, which edit the model they are given as one undoable step, take the other `Model` as `other`, and report the engine that answered. To keep the original, run the verb on `model.clone()`. |
| `detectSubRegionDispatch`, `subRegionOffset`, `carveSubRegionThroughHost` and the other sub-region functions | The `offset` verb, which pushes, pulls and cuts a region inside a face. |
| `setMeshPostconditionGate` | Nothing: the check after every edit is always on. |
| `setMeshPostconditionRefusalHandler` | Read the verb's result: `error.code` `postcondition-refused`, with the broken rules in `error.violations`. |
| `setMeshPostconditionSkipHandler` | Read the verb's notices: the warning `postcondition-skipped` on a model too large to check. |
| `loadEditLane`, `loadImprint`, `loadSurfaceArea` and the other per-part loaders on the main entry | Not needed: the main entry loads every part as it is imported, and `await loadKernel()` finishes it. A host that loads parts as it goes imports them from `@commonplace-technologies/kernel/core` (see [Loading](LOADING.md)). |
| `paperPageSVG`, `paperPDF`, `paperPagesPDF` | `paperPageSvg`, `paperPdf`, `paperPagesPdf` |
| `KernelBoundingBox`, `Vec3Target` | `query(model).bounds()` |
| `OffsetOperands` | `OffsetParams` |

The material and fabrication checks (`checkMaterialBuild`,
`sheetStockFromMaterial`, `validateMaterial`, `thickenPattern` and the
rest) move to `@commonplace-technologies/kernel/fabrication`, and are no
longer on the main entry. `readMaterialLibrary` is `validateMaterialLibrary`,
the same check.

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
| `checkFaceBend`, `checkFaceTwist`, `checkSheetBuild` and their `checkMaterial…` forms | a `Face` object | the face's id: `checkFaceBend(model, { faceId, stock }, options)` |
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
| `query` arc and ellipse definitions (`edgeCurve`) | `startAngle`, `sweepAngle` | `startDegrees`, `sweepDegrees` |
| `query` ellipse definitions (`edgeCurve`) | `phase` | `phaseDegrees` |
| `query` cone (`faceSurface`) and `fitSurface` | `halfAngle` | `halfAngleDegrees` |
| A crease mark (`query`) | `angle` | `degrees` |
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
| `query(model).counts()` | `faces`, `edges`, `vertices` | `faceCount`, `edgeCount`, `vertexCount` |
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
| A host's own history (`ctx.commandManager`) | `peekLastCommand()`, `getUndoStackSize()`, `getRecentHistory(n)` | `lastStep()`, `undoCount()`, `recentSteps(n)` |
| The spatial index | `getOccupiedBounds()` | `occupiedBounds()` |
| What `readStep`, `readIfc`, `readStl`, `readFold` and `paperFit` return | `mesh` | `model` |
| What `writeStep`, `writeStl` and `viewDrawing` take | `Body`: `{ mesh, matrix }` | `PlacedModel`: `{ model, matrix? }` |
| `writeStep` | `summary` | `ledger` |
| `writeStl` | `triangles`, `skippedFaces` | `ledger` |
| `readDxf` | `skipped` | `ledger`: one entry per type left out, with its `count` |
| `writeFold` | `note` | `ledger` |
| `planTransform` | `preview`, a mesh | `preview`, a `Model`: draw it with `tessellate(plan.preview)` |

## Calls that answer differently

These calls keep their names and change what they answer. None of them
has a 0.1.6 form to move to first: change each as you install 0.2.0.

| Call | In 0.1 | In 0.2 |
|---|---|---|
| `readFold`, `readDxf`, `readIfcDocument` | the result | a promise of it, like `readStep`, `readIfc` and `readStl`: `await` it |
| `writeDxf` | the file's text | `{ ok: true, text, ledger }`, or `{ ok: false, error }` with `unwritable` where it threw |
| `validateMaterial` | the material, or a sentence | `{ ok: true, material }` or `{ ok: false, error }` |
| `validateSheetStock`, `validateLinearStock`, `sheetStockFromMaterial` | the stock, or a sentence | `{ ok: true, stock }` or `{ ok: false, error }` |

## Refusal codes

A code names what the caller hit, without the verb's name in front and
without naming the kernel's own parts, and one meaning has one code on
every verb. Three meanings that came up on many verbs are now general
codes any verb may return: `loading` (a part the step needs is still
loading; the same call works in a moment), `cannot-build` (the step was
understood but its result could not be built; `message` says what to
try) and `zero-distance`. A host that switches on a code gets a
TypeScript error at each earlier one. There is no 0.1.6 step: a refusal
carries one code, so the earlier codes stop in 0.2.0.

| Verb | In 0.1 | In 0.2 |
|---|---|---|
| `offset` | `offset.face-too-far`, `offset.frame-inset-too-far` | `too-far` |
| `offset` | `offset.carve-not-exact` | `removes-solid` |
| `offset` | `offset.fuse-not-exact`, `offset.sheet-wall-overlap`, and `offset.invalid-result` where the push would lay a wall on the wall beside it | `meets-wall` |
| `offset` | `offset.island-undercut` | `undercuts` |
| `offset` | `offset.void-through-wall` | `through-void-wall` |
| `offset` | `offset.self-crossing-solid` | `self-crossing-solid` |
| `offset` | `offset.degenerate-face` | `degenerate-face` |
| `offset` | `offset.cannot-slant` | `cannot-slant` |
| `offset` | `offset.curved-push-unsupported` | `curved-pull-unsupported` |
| `offset` | `offset.strip-through-unsupported` | `through-unsupported` |
| `offset` | `offset.rail-drill-unavailable`, `offset.rail-sweep-unavailable` | `not-in-build` |
| `offset` | `offset.frame-inset-curved`, `offset.frame-inset-not-flat` | `inset-not-flat` |
| `offset` | `offset.frame-outset-off-face` | `outset-off-face` |
| `offset` | `offset.frame-inset-failed` | `unknown-face` |
| `offset` | `offset.not-a-chain` | `not-a-chain` |
| `offset` | `offset.mixed-selection` | `mixed-selection` |
| `offset` | `offset-ladder-intersection-edge`, `offset-ladder-curve-kind` | `edge-between-curved-faces` |
| `offset` | `offset-surface-not-a-rail-pair` | `surface-cannot-offset` |
| `offset`, `draw.circle`, `draw.arc` | `offset-past-focal` | `past-center` |
| `offset` | `offset-ladder-zero`, `offset-group-zero`, `offset.frame-inset-zero`, `offset.rejected` | `zero-distance` |
| `offset` | `offset-ladder-loading`, `offset.composer-loading`, `offset.join-loading`, `offset.rail-sweep-loading` | `loading` |
| `offset` | `offset-ladder-refused`, `offset-group-refused`, `offset-wall-refused`, `offset-chain-refused`, `offset.composer-failed`, `offset.sweep-failed`, `offset.sub-region-failed`, `offset.through-cut-failed`, `offset.rail-offset-failed`, `offset.rail-sweep-failed`, `offset.patch-push-refused`, and `offset.invalid-result` where the result was not a valid solid | `cannot-build` |
| `sweep` | `sweep.path-folds-back`, `sweep.curved-profile-path`, `sweep.translation-path`, `sweep.walls-fold-flat` | `path-folds-back`, `path-curve-kind`, `translation-path`, `walls-fold-flat` |
| `draw.ellipse` | `ellipse-on-curved-wall` | `host-kind-unsupported` |
| `skin`, `patch`, `loft`, `imprint`, `layOutNet` | `skin-rejected`, `patch-rejected`, `kernel-rejected`, `failed` | `cannot-build` |
| `layOutNet` | `has-hole` | `has-holes` |
| `revolve` | `face-has-holes`, `face-too-few-corners`, `face-curved-edges` | `has-holes`, `too-few-corners`, `curved-edge` |
| `foldCurvedCrease` | `degenerate` | `degenerate-face` |
| `unite`, `subtract`, `intersect` | `invalid-operand` | `invalid-solid` |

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
  `PlacedModel`.
- `drawDxf(meshVerbContext(mesh), drawing)` is `drawDxf(model, drawing)`,
  one step of the model's history.
- `kernel-fold` drops `FoldUnits`; use `LengthUnit`.
- `readStl` and `writeStl` take the length unit only as `units`, not `unit`.
- Each reader's refusal is `{ ok: false, error: { code, message } }`, as
  in the table above.

## The MCP server

| Removed | Use instead |
|---|---|
| `Model` (the whole workspace), `Body` | `Scene`, and its `NamedModel`s: `{ name, model }`. |
| `Session.model` | `Session.scene`. |
| `sceneOf(session)` | `session.scene`. |
| `MODEL_FORMAT`, `MODEL_FORMAT_VERSION`, `ModelFile`, `BODY_NAME` | `SCENE_FORMAT`, `SCENE_FORMAT_VERSION`, `SceneFile`, `MODEL_NAME`. |
| `RenderBody` | `RenderModel`: `{ name, model }`. |
| Setting `units` or `dirty` on the scene | `scene.setUnits(units)`, one undoable step, and `scene.markSaved()`. |

A scene file written by 0.1 (version 1, its models under `bodies`) still
opens.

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

The same host for 0.2. It type-checks under `strict` and runs on 0.2.0:

```ts
// 0.2
import { Model, draw, loadKernel, loadModel, offset, query, saveModel, subtract, undo } from '@commonplace-technologies/kernel';
import { readStep } from '@commonplace-technologies/kernel-step';

await loadKernel();

const cube = (x: number) => ({
    base: { kind: 'rectangle', corners: [[x, 0, 0], [x + 2, 0, 0], [x + 2, 2, 0], [x, 2, 0]] },
    height: 2,
} as const);
const block = new Model();
await draw.cuboid(block, cube(0));
const cutter = new Model();
await draw.cuboid(cutter, cube(1));

// subtract edits the model it is given, so run it on a copy to keep the block.
const part = block.clone();
const cut = await subtract(part, { other: cutter });
if (!cut.ok) throw new Error(cut.error?.message);
const q = query(part);
console.log('faces:', q.counts().faceCount);

const top = q.faceIds().find((id) => q.face(id)?.outline.every((v) => q.position(v)?.[2] === 2));
if (top === undefined) throw new Error('no top face');
const pushed = await offset(part, { mode: 'push', faceIds: [top], distance: 1 });
if (!pushed.ok) throw new Error(pushed.error?.message);
const height = () => {
    const bounds = q.bounds();
    if (bounds === null) throw new Error('empty model');
    return bounds.max[2] - bounds.min[2];
};
console.log('height:', height());

const arc = await draw.arcCenterRadius(part, { center: [0, 0, 3], start: [1, 0, 3], sweepDegrees: 90 });
if (!arc.ok) throw new Error(arc.error?.message);

const saved = JSON.stringify(saveModel(part));
const loaded = loadModel(JSON.parse(saved));
if (!loaded.ok) throw new Error(loaded.error.message);
console.log('faces after load:', query(loaded.model).counts().faceCount);

// Take back the quarter circle and the push.
undo(part);
undo(part);
console.log('height after undo:', height());

const read = await readStep(new TextEncoder().encode('not a STEP file'));
if (!read.ok) console.log('refused:', read.error.code);
```

Both print the same model: 6 faces, a height of 3 after the push, 7
faces after loading (the quarter circle divides the top face). The 0.1
host counts its steps to undo; a `Model` keeps its history inside, so the
0.2 host takes two steps back with `undo` and prints the height of 2 the
part had before the push. The subtract is a step of that history too:
a third `undo` would take it back.
