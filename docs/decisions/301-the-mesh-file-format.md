# ADR-301: A model saves as plain JSON of its exact records, with every id kept

**Status:** Accepted. The document wrapper and its version were set
2026-05-06; the rules below were settled for the first release.

## Context

A kernel model has to outlive the program that made it: saved to a
file, stored in a database row, sent in a request, read back by a later
version of the kernel. Three choices shape a format for that: what is
written (the exact geometry, or something derived from it), what stays
stable across a save, and how versions are handled.

## Decision

**Plain JSON of the records.** `saveMesh(mesh)` returns a document

```json
{ "format": "commonplace-kernel-mesh", "formatVersion": "2026-05-06",
  "mesh": { "vertices": [], "halfEdges": [], "faces": [] } }
```

whose `mesh` holds every vertex with its position, every half-edge with
its twin, loop and ring links, every face with its outer loop, inner
loops and surface, and the exact curve on each edge and surface under
each face. Nothing is tessellated and nothing is re-derived on save:
an arc is its center, axes, radius and angles; a developable patch is
its control points. Positions are Z up and unitless; the host says what
a unit is. The host stores the JSON however it likes.

**Ids are kept.** Every vertex, half-edge and face keeps its id across a
save and load, so selections, annotations and links a host keeps beside
the document still resolve. Records are written in the mesh's own order
and read back in it, so iteration order is the same after a load.

**Round trip.** `saveMesh(loadMesh(doc).mesh)` writes the same JSON again.
Curve records are written and read verbatim; a load does no repair.

**Versions.** `formatVersion` is an ISO date that versions the shape of
the records. It changes only when a shape needs a forward migration. A
new optional key (a new curve kind, a tag) is added without a change, and
an older kernel reading it ignores the key. A load reads the current
version and every earlier one, migrating older shapes on the way in, and
a bare record payload with no wrapper. A document from a newer kernel is
refused (`newer-format`), never read in part.

**Load never throws.** It returns the mesh or a refusal: `not-a-mesh`,
`newer-format`, or `unreadable` (the records do not join up). A load
checks that the records make a mesh, not that the mesh is a valid model:
for a document from outside its own program, a host follows the load with
`validate` and decides what to do with what it finds.

**What a save does not hold.** Undo history (a loaded model starts with
an empty history), and anything of the host's: scenes, placements,
cameras, materials beyond a face's color and tags. Those belong in the
host's own document, keyed by the kernel's ids.

## Consequences

- A saved model is exact and can be read by anything that reads JSON.
- The kernel carries migrations for every earlier shape, for as long as
  documents in that shape may exist.
- A host that keeps its own data beside the mesh can rely on ids not
  changing under a save.

## In the code

- `packages/kernel/src/core/half-edge/MeshDocument.ts`, `packages/kernel/src/core/half-edge/HalfEdgeMeshIO.ts`
- [`docs/kernel/SAVE_AND_LOAD.md`](../kernel/SAVE_AND_LOAD.md)
