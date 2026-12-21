# ADR-109: The ring of edges around a vertex is stored apart from the face loops

**Status:** Accepted 2026-10-03; built 2026-10-14 in six phases.

## Context

A half-edge mesh answers two questions from one set of pointers. The loop
of a face is `h.next`, `h.next.next`, …. The ring of edges around a vertex
is derived from it: `h`, `h.twin.next`, `h.twin.next.twin.next`, ….
Every edge in a vertex's ring is therefore in some face loop.

That breaks for an edge with no face. A line from one corner of a closed
box to the opposite corner, through its inside, is such an edge (a wire).
At a closed corner every edge already has a face on each side, so putting
the wire in the corner's ring put it into a face's loop: two four-edge
loops became one ten-edge cycle. Keeping it out of the ring left the faces
alone, but then the wire could not be found or erased, and a later edit
threaded it back into a face. Slits inside a face had the same cause, and
were handled with labels on threaded loops, plus walkers that tolerated
rings that did not close.

## Decision

**D1. The ring is stored, not derived.** Each half-edge carries
`rotationNext`, the next outgoing half-edge round its vertex. Face loops
(`next`, `prev`) describe faces and nothing else. A wire is an edge whose
halves have no face: it is in both end vertices' rings and in no face
loop.

**D2. A pointer, not an array.** Every mutation stays a pointer rewire, as
every Euler operator is already written, and the ring lives in the record
the save format already writes.

**D3. The ring is saved.** Its order comes from the sector-cycle sort,
which chains each face's two edges at the vertex into a cycle and falls
back to an angular sort in the tangent plane. That order depends on
geometry and on the order edges were added, so recomputing it at load
could differ. A half-edge's record carries `rotationNext` only where it
differs from `twin.next`, so a model with no wires saves byte for byte as
before, and older files load with their rings derived.

**D4. A wire at a vertex is not a second fan.** The one-fan rule of
[ADR-034](034-non-manifold-policy.md) is about faces. A wire has no face,
so a corner-to-corner line through a solid is no longer refused.

**D5. Counting.** An island joined to a face's outline by a wire stays an
inner loop of the face, and the hole count `H` does not count an inner loop
a wire joins to the outline, so `V − E + F − H` keeps its values.

**D6. No flag day.** The pointer was written alongside the old threading
first and checked equal on every mutation in the test and fuzz suites;
readers moved to it one at a time; only then did wires leave the face
loops.

## Consequences

- A line through a solid's inside is an edge, and wires anywhere stop
  disturbing faces.
- A face loop is its face's boundary in the data. A ring walk that does not
  close is corruption, and is reported as `VertexRingCorruption`.
- The validator checks that each ring is a ring and that the face loops
  follow it, in every build.
- Never walk a vertex by `h.twin.next`: that skips every wire. Use the
  ring readers.

## In the code

`packages/kernel/src/core/half-edge/VertexRing.ts`, `packages/kernel/src/core/half-edge/FaceRegion.ts`.
