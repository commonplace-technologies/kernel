# ADR-053: The face loops decide the order of edges around a vertex

**Status:** Accepted, May 2026. The order is now stored, as the vertex
ring of [ADR-109](109-vertex-ring-stored-apart-from-face-loops.md).

## Context

Every edge inserted or deleted at a vertex changes the cyclic order of
the edges around it, and the face loops through that vertex are
threaded from that order. The first version of the kernel found the
order by projecting the edges onto a tangent plane at the vertex and
sorting them by angle.

The projection loses information. At a corner where faces meet at
angles that no single plane can show, such as the corner of a box, where
the three face normals are 90 degrees apart, no tangent plane keeps
every sector the right way round. When the angular sort disagreed with
the direction of a face loop that was already there, relinking from the
sort crossed that loop over itself and made a face whose boundary was a
figure eight. It happened, for example, when a box was drawn one line at
a time.

## Decision

**Where a face already bounds an edge at the vertex, the face loops
decide the order, not a projection.**

1. The edges at the vertex are split into face-bound edges (a face on
   at least one side) and wires (no face on either side).
2. Each face-bound edge's neighbors in the cycle are read off the face
   loops: for an edge `e` with a face, `e.prev.twin` is the next edge
   clockwise; for an edge whose twin has a face, `e.twin.next` is the
   next counter-clockwise. These pairs form the sector graph.
3. The sector graph is walked once around the vertex. The walk visits
   each face-bound edge once. A walk that does not close means the
   state at the vertex is not a manifold one.
4. Wires are placed into the sector they lie in, by their direction in
   the plane of that sector's face.
5. Only where no face anchors the vertex (every edge a wire), or where
   the walk does not close during a construction step, does the kernel
   fall back to the angular sort in the tangent plane. With no face
   loop at the vertex, there is no loop for the sort to cross.

Every angular comparison in these sorts (the fallback, and the
placement of wires in a sector) is an exact angular order, not the
`atan2` of rounded projections: two directions are compared first by
the half plane each lies in, then by the sign of their cross product.
Each sign is taken from floating point when a certified error bound
shows it is right, and otherwise computed exactly in Shewchuk's
expansion arithmetic. A curved edge's outgoing tangent is taken as given, and
its order against the others is still decided exactly, so the sort is a
consistent total order.

## Consequences

- A face loop that exists is never reordered by geometry, so an edit
  next to a face cannot turn its boundary into a figure eight.
- The order the sorts decide is stored as the vertex ring
  (`HalfEdge.rotationNext`, ADR-109) and written by `writeFanOrder`.
  The face loops are then threaded from the ring. Walking a vertex by
  `h.twin.next` is not allowed, because it skips detached wires.
- Validator rule 13 rejects a flat face whose loop runs both ways
  along one edge, which is how the old failure showed.

## In the code

- `packages/kernel/src/core/half-edge/SectorCycleSort.ts` (`sectorCycleSortAndRelink`,
  `legacyTangentPlaneSortAndRelink`)
- `packages/kernel/src/core/half-edge/FanAngularOrder.ts`, `packages/kernel/src/core/math/ExactAngularOrder.ts`
- `packages/kernel/src/core/half-edge/OpenFanSort.ts`, `packages/kernel/src/core/half-edge/SolidCornerWires.ts`
- `packages/kernel/src/core/half-edge/VertexRing.ts` (`writeFanOrder`)
