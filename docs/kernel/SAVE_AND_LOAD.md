---
title: "Save and load"
---

# Save and load

A kernel model saves as plain JSON and loads back with every entity under
the id it had. A host stores the JSON however it likes: a file, a
database row, a request body.

```ts
import { loadModel, saveModel } from '@commonplace-technologies/kernel';

const text = JSON.stringify(saveModel(model));

const loaded = loadModel(JSON.parse(text));
if (loaded.ok) use(loaded.model);
else console.log(loaded.error.code, loaded.error.message);
```

## The document

`saveModel(model)` returns a `MeshDocument`:

```json
{
  "format": "commonplace-kernel-mesh",
  "formatVersion": "2026-05-06",
  "tolerances": { "weld": 0.0004, "linearRatio": 1e-6, "planarityRatio": 0.01 },
  "mesh": { "vertices": [ ... ], "halfEdges": [ ... ], "faces": [ ... ] }
}
```

| Field | Meaning |
|---|---|
| `format` | Always `"commonplace-kernel-mesh"` (`MESH_DOCUMENT_FORMAT`). |
| `formatVersion` | The shape of `mesh`, an ISO date (`MESH_FORMAT_VERSION`). |
| `tolerances` | The tolerances the model was made under (`MeshTolerances`), put back on load. See [Tolerances](#tolerances). |
| `mesh` | The model's records: every vertex, half-edge and face, with the curve each edge lies on and the surface each face lies on. |

The `mesh` payload is the one the host application stores under each
definition's `geometry` in its own documents, so a host document's
geometry and a kernel document's `mesh` are interchangeable. Its records
are records of
vertices with positions, half-edges with their twin, loop and ring links,
faces with their outline and holes, and the exact curve and surface
records (arcs, Béziers, rails, developable and NURBS surfaces). Positions
are Z up and unitless; the host says what a unit is.

A model whose edges between curved faces would write the same large
surfaces over and over (a part read from STEP with big B-spline faces:
each such edge carries both of its faces' surfaces) adds one key to
`mesh`: `curveGrids`, each of those surfaces once, and each edge's curve
names its surfaces by place in it (`{ "gridRef": 0 }`) instead of
writing them out. A save uses it only where writing the surfaces out
would pass four million numbers, so every model that saved before saves
as it did. A kernel older than the key does not read those edges'
surfaces; no such model could be saved before it.

## Versions

`formatVersion` versions the mesh records. A host application stores
the same records, so the two move together. It changes only when the shape of the records needs a forward
migration; a new optional key (a new curve kind, a tag) is added without
a bump, and an older kernel reading it ignores the key.

`loadModel` reads:

- the current version and every earlier one, migrating older shapes on the
  way in;
- a bare payload of records with no wrapper, as found in a host
  document's `geometry`.

A document from a newer kernel is refused (`newer-format`) rather than
read in part.

## Tolerances

A model is made under a weld: two points closer than it are one point.
`saveModel` records the weld the host set (`toleranceContext.linear`, set
by hand or scaled from the model's size) and the two ratios a host may
tune (`toleranceSettings()`), so a model welded at 0.4 mm on a 300 m site
reopens welded at 0.4 mm, not at whatever the opening program would
derive.

| Field | Meaning |
|---|---|
| `weld` | The host's weld, in model units. Absent when the host left it unset: each operation then welds at its own operand's size, and a load leaves the weld as it is. |
| `linearRatio` | The weld ratio (`ToleranceSettings.linearRatio`). |
| `planarityRatio` | The face-planarity ratio (`ToleranceSettings.planarityRatio`). |

Once a document has loaded, `loadModel` puts its tolerances in force, so
the next edit welds as the model was made. A host that wants its own
passes them, one setting at a time; what it gives wins:

```ts
loadModel(doc, { tolerances: { weld: 0.001 } }); // the host's weld, the document's ratios
loadModel(doc, { tolerances: 'keep' });           // every tolerance as it is now
```

A document saved before tolerances were recorded, a bare payload, and a refused document change no tolerance. A saved value that
is not a finite positive number is ignored.

The tolerances are the program's, not the model's: loading a second
document puts its tolerances in force for every model. A host that keeps
several models open passes `'keep'` and sets the tolerances itself.

## Refusals

`loadModel` never throws. It returns `{ ok: true, model }` or
`{ ok: false, error: { code, message } }`:

| `code` | When |
|---|---|
| `not-a-mesh` | Not a mesh document (another `format`, no `formatVersion`) and not a bare payload with `vertices`, `halfEdges` and `faces` arrays. |
| `newer-format` | Saved by a newer kernel, in a shape this one does not know. |
| `unreadable` | The records do not join up: a half-edge names a vertex the document does not hold, or rebuilding the links fails. |

A load checks that the records join up, not that the model is valid.
For a document from outside your own program, follow the load with
`validate(loaded.model)` and decide what to do with its problems.

## What stays stable across a save

- **Ids.** Every vertex, half-edge and face keeps its id, so selections,
  annotations or links a host stores beside the document still resolve
  after a load. An edge's id (the smallest id among its half-edges, as
  `query` names it) and a body's (its oldest face's) are stable for the
  same reason.
- **Geometry.** Positions, curves and surfaces are written as numbers, not
  re-derived, and `saveModel(loadModel(doc).model)` writes the same JSON
  again.
- **Order.** Records are written in the model's own order and loaded back
  in it, so iteration order (and the order of a tessellation frame) is the
  same after a load.

## What a save does not hold

- **Undo history.** A loaded model starts with an empty history; the
  first verb on it is the first step `undo` can take back.
- **Anything of the host's.** Scenes, placements, cameras, selections,
  materials beyond a face's color and tags: those go in the host's own
  document, beside the model, keyed by the kernel's ids.
