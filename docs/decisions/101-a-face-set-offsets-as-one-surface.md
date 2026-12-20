# ADR-101: A face set offsets as one surface

**Status:** Accepted 2026-10-16.

## Context

Offsetting several faces at once used to translate them all by one
vector. On a ring of side faces that moved the whole solid; on two
adjacent faces at most one moved along its normal and the other slid in
its plane; at a corner of three it was refused. Every result was valid,
and most were not what "offset" means. In every solid modeler surveyed
whose offset takes several faces, each face moves along its own normal
and the faces stay joined, and the most common use is to give a surface a
thickness.

## Decision

**D1. A connected face set offsets as one offset surface.** With a set of
faces and one signed distance `d`, each plane in the set moves by `d`
along its own outward normal while every other plane holds, and each
vertex is re-derived where its planes meet. Several disconnected sets
each move by the same `d`.

**D2. It is ADR-100's plane solve with a target per face.** Per vertex:
one distinct plane, the vertex moves by `d` along its normal; two, the
least-norm solution in their span; three, the exact 3 × 3 intersection;
more than three, exact only when the distances agree with the normals,
otherwise refused `needs-new-edge`. Coplanar faces count as one plane. No
averaged displacement, no triangulation.

**D3. The preview is the solve.** While the topology holds, each vertex
moves linearly with `d`, so the distance at which the first topology
event happens is known in closed form, and a preview can stop there.

**D4. The wall is the default.** The offset surface is built as a copy,
the selected faces stay, and a rim joins them along the set's boundary:
on an open sheet that is a mitered slab (`wall`), and on several faces of
a closed solid a shell of thickness `d` with the unselected faces open.
Moving the faces in place, so the solid grows or shrinks with no wall, is
the same solve without the copy (`move`). One face of a solid still moves
in place (`push`).

**D5. A one-vector move of several faces is a move,** not an offset.

**D6. Refusals are typed and come first:** `face-inverts`,
`edge-collapses`, `needs-new-edge`, `ill-conditioned`, `curved-neighbor`,
before any step is built.

**Phases** the code cites: 1, the joint offset of flat faces; 2, the wall;
4, the offset curve of a chain of edges in its plane (`chain`); 6, flat
faces with arc edges and right circular cylinders and cones, held or in
the set. Other curved faces are refused.

## Consequences

- One law covers a single face, a face set, a shell and a thickened
  sheet, without a Boolean in the common case.
- Vertices where more than three planes meet with inconsistent
  distances are refused until a vertex split is chosen for them.

## In the code

- `packages/kernel/src/core/half-edge/PlaneResolve.ts`, `packages/kernel/src/core/half-edge/OffsetWall.ts`, `packages/kernel/src/core/half-edge/OffsetPlan.ts`
- `packages/kernel/src/core/verbs/offsetVerb.ts`
