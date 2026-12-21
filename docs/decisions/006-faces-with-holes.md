# ADR-006: A face has an outer loop, inner loops, and a surface the loops trim

**Status:** Accepted 2026-04-16. A per-use trim in the surface's own
`(u, v)` was added for trimmed NURBS faces on 2026-10-18.

## Context

A face that is one loop plus a surface cannot hold the shapes ordinary
editing makes: a rectangle drawn on a box top and pushed down leaves the
top a frame with a hole; a window cut through a wall leaves a hole in both
of its faces. Two ways around that were tried and dropped. Splitting a
holed face into simple pieces shows the user faces they never drew. Dropping
the surface from a holed face throws away what is still true: a ruled face
with a hole drilled through it is still the same ruled surface, with less
of it present.

## Decision

A face has one **outer loop**, zero or more **inner loops**, and a
**surface**. The surface says how the face's interior is parameterized;
the loops say which part of it is present. A hole trims the surface's
domain and never changes its kind. This is the trimmed-surface model of
the boundary-representation literature (Piegl and Tiller, *The NURBS
Book*, ch. 12).

**Orientation.** Face normals point from material into air. Seen from the
front, the outer loop runs counterclockwise and each inner loop
clockwise, so both give the same normal by the right-hand rule.

**Nesting is flat.** Inner loops are one list. An island inside a hole is
its own face, not a face nested inside the hole.

**Parts** (the code cites them by these labels):

- **H1.** The face record: `outerLoop`, `innerLoops`, and the readers that
  take a loop selector.
- **H2, H3.** Making a hole: a closed loop inside a face becomes an inner
  loop, and the explicit `punchHole` / `fillHole` pair. Since ADR-080 the
  arrangement decides which loops are holes.
- **H4.** Save and load of inner loops, and the validator's rules for
  them: each is a closed cycle on its face, lies inside the outer loop,
  runs opposite to it, and crosses neither the outer loop nor another
  inner loop; on a curved face it lies on the surface.
- **H5.** Drawing a holed face: flat faces by ear-clipping triangulation
  with holes (the `earcut` library); curved faces by trimming a `(u, v)`
  grid of the surface against the loops.
- **H6.** Operations on holed faces: offsetting a face moves its inner
  loops with it, and turning a face over reverses all of its loops
  together.

**Trims in `(u, v)`.** For a doubly curved face, a loop's 3D curve does
not say where it lies on the surface, so each half-edge of a trimmed NURBS
face also carries its trim as a chain of rational cubic Béziers in the
surface's own parameter domain, the edge use's curve in the sense of other
boundary representations. The 3D curve stays authoritative: the trim is
read only while its ends land on the half-edge's vertices.

## Consequences

- One face for what the user sees as one face, and the surface kind
  survives holes.
- Every consumer of faces has to handle more than one loop: fill,
  area, point-in-face, Offset and the Boolean all read inner loops.
- Wires inside a face (a slit, a bridge from the outline to an island)
  are not inner loops: ADR-109 stores them in the vertex rings and in no
  face loop.

## In the code

- `packages/kernel/src/core/half-edge/FaceSurface.ts`, `packages/kernel/src/core/half-edge/HalfEdgeMesh.ts`
- `packages/kernel/src/core/half-edge/MeshValidator.ts` (rule 8, inner loops)
- `packages/kernel/src/core/half-edge/ParametricTrim.ts`
