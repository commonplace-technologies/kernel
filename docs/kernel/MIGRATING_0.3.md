---
title: "Moving from 0.2 to 0.3"
---

# Moving from 0.2 to 0.3

0.3.0 removes the names that 0.2 marked "goes in 0.3.0". They are the
mesh-shaped names the `Model` replaced. In 0.2 a host could hold either a
`HalfEdgeMesh` or a `Model`; in 0.3 it holds a `Model`. It makes one with
`new Model()`, reads it with `query(model)`, changes it with the verbs,
takes a change back with `undo(model)`, and saves it with `saveModel`.
Every replacement below already works in 0.2, so a host can move first and
upgrade after.

## The short way

1. Install the latest 0.2 (all the packages you use, at the same version)
   and get your host working on it.
2. In a TypeScript editor, every name that goes in 0.3.0 is struck through
   in 0.2, and hovering over it shows what to use instead. Replace each
   one. The tables below list them all, for code that is not type-checked.
3. Install 0.3.0. The add-on packages name the kernel at its exact
   version, so move them all together:

   ```sh
   npm install @commonplace-technologies/kernel@0.3.0 @commonplace-technologies/kernel-step@0.3.0
   ```

## Functions on the main entry

| Removed | Use instead |
|---|---|
| `meshVerbContext(mesh)`, `MeshHostContext` | Pass the `Model` itself as the verb's subject (`draw.cuboid(model, …)`), and take changes back with `undo(model)` and `redo(model)`. A host that keeps one history for several models passes it to each: `new Model({ history })`. |
| `kernelQuery(mesh)` | `query(model)`, which asks the same questions of a `Model` and is never `null`. |
| `kernelTessellation(mesh)` | `tessellate(model)`. |
| `computeMassProperties(mesh)` | `query(model).massProperties()`. |
| `saveMesh(mesh)`, `loadMesh(document)` | `saveModel(model)` and `loadModel(document)`, which write and read the same documents. `loadModel` answers `{ ok, model }`. |
| `meshUnion`, `meshDifference`, `meshIntersection` | The verbs `unite`, `subtract` and `intersect`, which take the other `Model` as `other`, commit one undoable step and answer with refusal codes. |
| `Body` | `PlacedModel`: `{ model, matrix? }`. |
| The material and fabrication checks (`checkMaterialBuild`, `sheetStockFromMaterial`, `validateMaterial`, `thickenPattern` and the rest) | Import them from `@commonplace-technologies/kernel/fabrication`. |
| `readMaterialLibrary` | `validateMaterialLibrary`, the same check. |

## The mesh

0.3.0 also takes `HalfEdgeMesh` off the main entry and `./core`. In 0.2
every member of it but `new HalfEdgeMesh()`, `id` and `clone()` was
struck through; in 0.3 the class itself is gone from the published names,
and so is every way to reach one from a `Model`.

| Removed | Use instead |
|---|---|
| `new HalfEdgeMesh()` | `new Model()`. |
| `mesh.clone()`, `mesh.id` | `model.clone()`, `model.id`. |
| A `HalfEdgeMesh` given to `validate`, `isMeshClosed`, `computeSignedVolume`, `computeEulerPoincareCounts`, `planTransform`, `checkFlatFold`, `unfold`, `paperModel`, `viewDrawing`, `writeFold`, `canRun`, the `./fabrication` checks and planners, or as a Boolean's `other` | The `Model`. |
| `BooleanResult` | Nothing: it described what `meshUnion` and the others answered. The verbs answer with `VerbResult`. |
| `MeshLoadResult` | What `loadModel` answers: `{ ok: true, model }` or `{ ok: false, error }`. |

## Fields the readers and writers no longer carry

| Removed | Use instead |
|---|---|
| `mesh` on what `readStep`, `readIfc`, `readStl`, `readFold` and `paperFit` return | `model`. |
| `{ mesh, matrix }` given to `writeStep`, `writeStl` or `viewDrawing` | `{ model, matrix }`. |
| `StlWriteBody` | `PlacedModel`. |
| `summary` on what `writeStep` returns | `ledger`. |
| `triangles` and `skippedFaces` on what `writeStl` returns | `ledger`. |
| `skipped` on what `readDxf` returns | `ledger`: one entry per type left out, with its `count`. |
| `note` on what `writeFold` returns | `ledger`. |
| `preview` from `planTransform` as a mesh | `preview` is a `Model`: draw it with `tessellate(plan.preview)`. |
| `drawDxf(meshVerbContext(mesh), drawing)` | `drawDxf(model, drawing)`, one step of the model's history. |

## The MCP server

| Removed | Use instead |
|---|---|
| `Model` (the whole workspace), `Body` | `Scene`, and its `NamedModel`s: `{ name, model }`. |
| `Session.model` | `Session.scene`. |
| `sceneOf(session)` | `session.scene`. |
| `MODEL_FORMAT`, `MODEL_FORMAT_VERSION`, `ModelFile`, `BODY_NAME` | `SCENE_FORMAT`, `SCENE_FORMAT_VERSION`, `SceneFile`, `MODEL_NAME`. |
| `RenderBody` | `RenderModel`: `{ name, model }`. |
| Setting `units` or `dirty` on the scene | `scene.setUnits(units)`, one undoable step, and `scene.markSaved()`. |

A scene file written by 0.2 (version 1, its models under `bodies`) still
opens.
