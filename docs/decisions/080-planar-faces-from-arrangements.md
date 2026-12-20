# ADR-080: Flat faces are derived from a planar arrangement

**Status:** Accepted 2026-07-03. Built in phases through 2026-10; since
2026-10-24 lines drawn on a curved wall get an arrangement in the wall's
own `(u, v)` as well.

## Context

Drawing a line on a flat face splits it; erasing the line heals it. The
kernel first decided that one edge insertion at a time: each new edge ran
a cascade of tests (is the new loop large enough, is it the outer boundary
or a hole, which face does a wire inside a face belong to) with absolute
tolerances in world units. Each bug in that cascade was fixed by another
guard, and the class did not close. Two of its faults were structural:

- **Order dependence.** Which face a loop became could depend on the order
  its edges were drawn in.
- **Scale.** Absolute tolerances that are right for a building are wrong
  for a millimeter detail or a site in survey coordinates.

The lines on a plane are a planar graph, and its faces are the bounded
cells of that graph. The doubly connected edge list (de Berg et al.,
*Computational Geometry*, ch. 2), which the kernel's own mesh is, was
invented to represent exactly that.

## Decision

**D1. Each plane has an arrangement.** The flat faces on one plane are
read off a 2D arrangement of the segments and curves drawn on it. A line
drawn is a segment inserted; a line erased is a segment removed. A face
split or merge is not a separate operation but the difference between the
cells before and after. The mesh is brought to match with Euler operators
(make or kill an edge and face, make or kill an edge and ring, make or
kill an edge and vertex), so every step keeps the mesh's counts.

**D2. Exact predicates inside the plane.** The only approximation is at
input: endpoints and crossing points weld to an existing vertex within a
tolerance relative to the arrangement's own extent (one part in 10⁹ of
its diagonal), so a detail plane and a site plane each have their own
scale. After welding, every topological decision (which way a turn goes,
how a cycle is oriented, which side of a cycle a point is on) is the sign
of Shewchuk's adaptive-precision `orient2d` predicate on the welded
coordinates, and that sign is exact. No floating-point epsilon decides
topology.

**D3. What it replaces.** The per-edge detection cascade, the hole
routing, and the labels that tracked wires inside a face are gone. The
faces on a plane are a function of the set of segments on it, so they do
not depend on the order of drawing. Holes come from containment: a cell
strictly inside another is a hole in it.

**D4. The arrangement decides; the mesh represents.** After every edit
the mesh's faces on that plane are synced to the arrangement's cells. A
face keeps its identity (and with it its color, tags and anything a host
keys on its id) when its cell survives, matched by containment and
overlap of area. The sync runs inside the edit's undo step.

Curved fragments (circular arcs and Béziers of any degree) are admitted
into the arrangement on their own parameters, never their chords. The
area of a cell bounded by a Bézier is integrated by Gauss–Legendre
quadrature, exact for its degree. On a curved wall the same arrangement
is built in the wall's `(u, v)`.

## Consequences

- Split, merge and heal cannot disagree, because none is implemented on
  its own.
- Order independence is tested, not hoped for: the arrangement's fuzz
  harness inserts the same segments in random orders and requires the same
  cells.
- The cost is a component with real math and a sync that has to be
  watertight under undo; plane welding is itself a tolerance and is kept
  relative to scale.

## In the code

- `packages/kernel/src/core/arrangement/Arrangement2D.ts`, `packages/kernel/src/core/arrangement/predicates.ts`, `packages/kernel/src/core/arrangement/Curve2D.ts`
- `packages/kernel/src/core/arrangement/ArrangementSync.ts`, `packages/kernel/src/core/arrangement/ArrangementFaceSync.ts`, `packages/kernel/src/core/arrangement/ClusterSync.ts`
- `packages/kernel/src/core/arrangement/HostArrangementDraw.ts` (curved walls)
- `packages/kernel/src/core/arrangement/ArrangementFuzz.test.ts`
