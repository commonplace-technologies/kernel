# ADR-122: Kernel memory is cut where it is measured

**Status:** Accepted, October 2026. P1 to P3 are built. Column storage
for the entities is not built.

## Context

A model read from a large file used too much memory: a definition of
about 48,000 faces held roughly 650 MB. Before anything was changed, the
heap was measured by part, on fields of 6,000 to 48,000 faces. Three
parts dominated: the spatial index, the per-face caches of exact surface
models, and the ids, which were 36-character UUID strings referenced
about 31 times by every face of a box.

Two directions were open. One was a second, packed form of a model for
when it is not being edited. The other was to make the one form
smaller. A second form doubles every reader's work and every chance of
the two forms disagreeing.

## Decision

### D1. One form, cut in the order of measured weight

A model is held in one form, whatever is being done with it. The work is
ordered by what the measurement says each part costs, and each phase
measures again before the next one starts: the index (P1), the caches
(P2), the ids (P3), and the storage of the entities themselves only if
P1 to P3 leave it worth doing.

### D2. The spatial index is flat and sized to the model (P1)

`SpatialIndex` keeps its API (`insert`, `update`, `remove`, `raycast`
with a work budget, `itemsNear`). Behind it, the uniform grid is held in
typed arrays: an item's slot is found from its id in an open-addressed
hash table (linear probing) in an `Int32Array`, a cell's index from its
coordinates the same way, and each item and cell pair is an entry in
`Int32Array` columns threaded on two linked lists, the cell's items and
the item's cells. A vertex or edge item is kept as its id, and the mesh
makes the item again when a query returns it.

The cell is sized to the model when the index is built in bulk (a load,
a rebuild): the median edge length rounded down to a power of two, but
not under a floor set by the model's diagonal, and halved toward the
median again where one cell would hold more than 512 vertices.

Every query returns the same items in the same order as the index it
replaced. A test checks that against a reference implementation, with
random trims.

### D3. Derived caches have a byte budget (P2)

Caches keyed on kernel objects, first among them `FaceModelCache` (the
exact model of each face), register their entries with one
`CacheBudget`. The budget keeps every entry on one least-recently-used
list with an estimate of its bytes and, past the cap, asks the owners of
the oldest entries to drop them. Eviction never changes a result: an
owner only caches what it can build again, so a dropped entry is rebuilt
on its next read. Keys are held weakly, and an entry whose key is
collected leaves the list through a `FinalizationRegistry`, so
registering never keeps a face alive.

The cap is 128 MB by default, and a host can set it. A flat face's model
builds its surface when a point on it is first asked for.

### D4. Ids are short and counted, and still persistent (P3)

A new id is a tag drawn once per process (eight base-36 characters, 41
random bits), then `_` and a counter in base 36: `k3j9x2qa_1z`, about a
third of the length of a UUID. Ids stay strings, because every id lookup
is a `Map` keyed by them.

- An id is unique within a process by the counter, and across processes
  by the tag.
- Ids loaded from a file are kept as they were, UUIDs included. A load
  reserves the ids it reads, so the counter never draws an id the model
  already holds.
- Ids name entities and do not order them. New ids happen to sort in
  creation order within a session, and nothing may depend on that
  (ADR-304).

### Measured

On a field of 12,000 flat faces: the index went from 20.0 MB to 6.3 MB
(550 B per face); a saved file went from 1,502 B to 778 B per face; a
model loaded from a file went from 2,903 B to 2,167 B per face. With the
cap, the heap after reading every face stays under the mesh, the index
and the cap together on every field measured.

## Consequences

- Picking a face whose model was evicted pays to build it again, about
  0.1 ms for a flat face.
- Moving the entities into column storage would take a model loaded from
  a file from about 2,167 B per face to the 300 B per face it would need
  to be worth its cost. It is not built, and will be decided on a new
  measurement.

## In the code

- `packages/kernel/src/core/spatial/SpatialIndex.ts`, `packages/kernel/src/core/half-edge/HalfEdgeMeshIO.ts` (`modelCellSize`)
- `packages/kernel/src/core/memory/CacheBudget.ts`, `packages/kernel/src/core/math/FaceModelCache.ts`
- `packages/kernel/src/core/half-edge/EntityId.ts`
