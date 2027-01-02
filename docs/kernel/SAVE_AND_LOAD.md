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

`saveModel(model)` returns a `ModelDocument`:

```json
{
  "format": "commonplace-kernel-mesh",
  "formatVersion": "2026-05-06",
  "tolerances": { "weld": 0.0004, "linearRatio": 1e-6, "planarityRatio": 0.01 },
  "version": "3f2c9a1e-…",
  "since": { "version": "8b07d4c2-…", "became": { "faces": [ ... ], "halfEdges": [ ... ], "vertices": [ ... ], "bodies": [ ... ] } },
  "mesh": { "vertices": [ ... ], "halfEdges": [ ... ], "faces": [ ... ] }
}
```

| Field | Meaning |
|---|---|
| `format` | Always `"commonplace-kernel-mesh"` (`MODEL_DOCUMENT_FORMAT`). |
| `formatVersion` | The shape of `mesh`, an ISO date (`MODEL_FORMAT_VERSION`). |
| `tolerances` | The tolerances the model was made under (`MeshTolerances`), put back on load. See [Tolerances](#tolerances). |
| `version` | This save's own stamp, drawn anew at every `saveModel`. |
| `since` | What became of the faces, edges, corners and bodies of the version this model was copied from (`MeshSince`). See [Since a version](#since-a-version). |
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
`saveModel` records the model's weld (set with `configureTolerances(model, …)`,
by hand or scaled from the model's size) and its two ratios
(`toleranceSettings(model)`), so a model welded at 0.4 mm on a 300 m site
reopens welded at 0.4 mm, not at whatever the opening program would
derive.

| Field | Meaning |
|---|---|
| `weld` | The host's weld, in model units. Absent when the host left it unset: each operation then welds at its own operand's size, and a load leaves the weld as it is. |
| `linearRatio` | The weld ratio (`ToleranceSettings.linearRatio`). |
| `planarityRatio` | The face-planarity ratio (`ToleranceSettings.planarityRatio`). |

Once a document has loaded, the model keeps its tolerances as its own, so
its next edit welds as it was made. A host that wants its own
passes them, one setting at a time; what it gives wins:

```ts
loadModel(doc, { tolerances: { weld: 0.001 } }); // the host's weld, the document's ratios
loadModel(doc, { tolerances: 'keep' });           // no tolerances of its own, as a new model
```

A document saved before tolerances were recorded, a bare payload, and a refused document change no tolerance. A saved value that
is not a finite positive number is ignored.

Each model keeps its own tolerances: loading a second document leaves
the first model's as they were. A Boolean of two models (`unite`,
`subtract`, `intersect` with `other`) runs under the edited model's
tolerances, which do not change. When the other model was made to
coarser ones, the result carries a warning, `other-coarser`: a gap or
step in the other model smaller than its tolerance may come through as
a gap or step.

## Refusals

`loadModel` never throws. It returns `{ ok: true, model }` or
`{ ok: false, error: { code, message } }`:

| `code` | When |
|---|---|
| `not-a-mesh` | Not a mesh document (another `format`, no `formatVersion`) and not a bare payload with `vertices`, `halfEdges` and `faces` arrays. |
| `newer-format` | Saved by a newer kernel, in a shape this one does not know. |
| `unreadable` | The records do not join up: a half-edge names a vertex the document does not hold, or rebuilding the links fails. Or a stored curve or surface holds a number that is not finite or is left out, or a stored curve turns more than once. |

A load checks that the records join up and that every stored number
can be drawn, not that the model is valid. For a document from outside
your own program, follow the load with `validate(loaded.model)` and
decide what to do with its problems, and run both in a worker or a
process with a memory limit and a time limit, as
[SECURITY.md](SECURITY.md) advises: a valid model can be large.

## Since a version

A model loaded from a save remembers that save's `version`, and every
save of it after that says what became of that version's ids:
`since.version` names it, and `since.became` says it in the lines an
edit's `became` uses (`kept`, `split`, `merged`, `made`, `removed`),
every edit since chained into one line per id. A copy of a copy still
names the first version: two people who each opened one save and each
saved their own copy both say what became of the same faces, which is
what a merge of their copies reads.

`since` is left out of a model never loaded from a save, and of one
whose history since that version is not whole (one undone past the
load and edited anew).

`diff(before, after)` reads two saves of one model and returns what
became of the faces, edges, corners and bodies of `before` in `after`, in the
same lines. When `after.since` names `before`'s version, a new face says
what it came from (`split`, `merged`, `made`), and bodies have lines
too; otherwise the two saves are compared by id alone, so a face in both
that changed is `kept`, one only in `before` is `removed`, and one only
in `after` is `made`.

```ts
const v0 = saveModel(model);              // shared with a colleague
const loaded = loadModel(v0);             // the colleague opens it …
if (loaded.ok) {
    await draw.line(loaded.model, { points: [[1, 0, 3], [1, 1, 3]] }); // … and cuts the top
    const v1 = saveModel(loaded.model);   // v1.since.version === v0.version
    diff(v0, v1).faces;                   // the top kept, the new piece split from it
}
```

## Writers

A host can name who is writing, once, as it starts the kernel:
`await loadKernel({ writer: 'ana' })`. Every face, edge and corner made
from then on is named after the writer (`ana_a0`, `ana_a1`, …), so ids
two writers make never meet, and each entity says who made it. A writer
can be a person, an AI or a pseudonym: a lowercase letter other than
`z`, then up to 23 lowercase letters and digits. Give it before loading
any saved model. Two sessions writing at once under one writer can still
make the same ids, so give each device or agent its own writer. Without
a writer, ids are named after a tag drawn at random for the session.

## Reconciling two copies

When two people each open one save and each save their own copy,
`reconcile(base, mine, yours)` makes one model of the two. `base` is
the save both opened, `mine` is the owner's copy, and `yours` is the
colleague's.

It first runs the colleague's edits again on the owner's copy. A save
keeps the edits since its version (`since.edits`), so a line drawn on a
face the owner has since moved is drawn on the moved face. When the
edits run and the result passes the kernel's checks, the answer is
`{ ok: true, model }`, with the edits that ran in `ran`. Show the model
before keeping it. Pass `{ rerun: false }` to skip this step.

When the edits can't be run again, the two copies are merged record by
record. Wherever both copies changed the same thing differently, the
result holds a `conflict` with the base's value, mine and yours, and
the answer is `{ ok: false }`. No conflict is settled by itself. The
conflicts are gathered into `regions`: faces of the base joined edge to
edge. The person merging picks a side once for each region:

```ts
const first = await reconcile(base, mine, yours);
if (!first.ok) {
    // Show each region, the owner's side first; then:
    const picked = await reconcile(base, mine, yours, {
        picks: first.regions.map((region) => ({ region, side: 'mine' })),
    });
    if (picked.ok) model = picked.model;
}
```

A pick takes its side's edits whole within the region and never mixes
them with the other side's, so a face is never left half one way and
half the other. Copies whose edits don't touch merge with no conflicts.

Every save of a reconciled model says how it was made, in `merged`:

- the three versions it read (`base`, `mine`, `yours`);
- the writer who reconciled (`by`) and when (`at`);
- every conflict a pick settled, with the side taken and the version not
  taken (`picked`);
- the edits run again (`ran`).

Its `since` reads from the owner's copy, so `diff(mine, saved)` shows
what the reconciling changed. A load keeps `merged` for as long as
`since` reads from that copy.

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
