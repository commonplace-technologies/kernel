# ADR-001: A half-edge mesh

**Status:** Accepted 2026-04-07. Extended by
[ADR-109](109-vertex-ring-stored-apart-from-face-loops.md) (the ring of
edges around a vertex is stored) and
[ADR-110](110-more-than-two-faces-on-an-edge.md) (an edge may carry more
than two faces).

## Context

A direct-manipulation modeler asks local questions constantly: which faces
meet at this edge, which edges leave this corner, what is on the other side
of this face. A face list or a triangle soup answers them by searching. A
boundary representation with explicit adjacency answers them by following
a pointer.

## Decision

The model is a half-edge mesh (a doubly connected edge list). Every edge is
two half-edges running opposite ways (`twin`). Each half-edge belongs to at
most one face, and the face's boundary is the cycle `next`, `next.next`, ….
Vertices, half-edges and faces have stable ids that survive save and load.

Changes to the mesh go through Euler operators (make an edge and a vertex,
make an edge and a face, split an edge, and their inverses), so every
change keeps `V − E + F − H = 2(C − G)` per closed shell, which the
validator checks.

Alternatives considered: winged-edge (more pointers per edge, no gain for
orientable surfaces), quad-edge (built for non-orientable surfaces, which
are not needed), an indexed face set (no efficient adjacency), and an
existing kernel compiled to WebAssembly (a payload of tens of megabytes and
months of integration, and a general B-rep kernel is not what is wanted;
see [ADR-002](002-every-face-has-an-exact-surface.md)).

## Consequences

- Adjacency is constant time. Topological edits are local pointer rewires.
- The structure can be checked mechanically. `validateMesh` holds the
  invariants as numbered rules, and every verb's result must pass them
  before it is committed.
- Pure half-edge cannot hold everything. A wire (an edge with no face) and
  an edge with three faces both needed later records:
  [ADR-109](109-vertex-ring-stored-apart-from-face-loops.md) and
  [ADR-110](110-more-than-two-faces-on-an-edge.md).
- Half-edge pointers are internal. The public API offers operations and
  ids, not structure ([ADR-132](132-kernel-first-release.md)).

## In the code

`packages/kernel/src/core/half-edge/HalfEdgeMesh.ts`, `packages/kernel/src/core/half-edge/MeshValidator.ts`.
