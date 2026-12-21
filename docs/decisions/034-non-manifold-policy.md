# ADR-034: Non-manifold input is refused at the boundary, by name

**Status:** Accepted 2026-05-12. Amended 2026-10-04 by
[ADR-108](108-every-pair-intersects-exactly.md) (each refusal is revisited
under "minimize refusals"; two retired) and 2026-10-15 by
[ADR-110](110-more-than-two-faces-on-an-edge.md) (an edge may carry more
than two faces). Amended 2026-12-09: a result that touches at a single point
is kept; a touch between solids is never shared. Amended 2026-12-19: the
same for solids that touch only along an edge.

## Context

The ring of edges around a vertex is well defined only where the faces at
the vertex form a single fan. Where two shells touch at one point, the
ring splits into separate fans, and a plain half-edge structure cannot say
which is which. Weiler's radial edge structure (1986) and Lee and Lee's
partial entities (2001) can.

The kernel had grown separate guards for separate symptoms: a shell placed
on another's corners, a new outline routed into another face's hole slot,
a face lost along a chain of wires. Each new operation needed its own
guard, and every unguarded path was a latent corruption. Commercial
kernels choose: either they hold non-manifold topology fully, or they
reject it. Half-way is the worst of both.

## Decision

1. **The kernel is strict about what it holds, and says so at the door.**
   One sanitizer runs at every input boundary (verbs, import, load,
   Boolean results). For each non-manifold pattern it either refuses with
   a tagged reason, or, where the intent is unambiguous, makes the input
   representable.
2. **What is valid** (as amended by ADR-110): every vertex has one or more
   fans, joined through edges that carry more than two faces; every edge
   is one or more twin pairs ("uses"), ordered about the edge; every face
   is a disk, with holes as inner loops; no two shells share a vertex
   unless they also share an edge through it.
3. **Every refusal is named.** `manifold-vertex-fan`, the one non-manifold
   refusal left for authoring, says which vertex and what to do about it.
   Refusing is recoverable; a silently wrong ring is not.
4. **Not a permanent ceiling.** Where a real workflow needs more, the
   policy is reopened. Two cases have been: a line from corner to corner
   through a solid is a wire
   ([ADR-109](109-vertex-ring-stored-apart-from-face-loops.md)), and a
   fin standing on a box edge shares the edge
   ([ADR-110](110-more-than-two-faces-on-an-edge.md)). A shell placed
   exactly on another, and a line drawn across an opening of a flat face,
   are authored rather than refused.
5. **A point touch is kept, and never shared between solids.** A result
   that touches at a single point is not refused. Two pieces that meet at
   a point come back as separate solids, each with its own vertex there,
   as two boxes placed corner to corner do: they coincide in position
   and are not joined through the point. One solid that touches itself
   at a point (pinched by its own cut) is kept as one pinched solid. A
   refusal remains only where the kernel cannot build the result: a
   self-pinch the validator rejects, or seams that cross. (Decided
   2026-12-09; until then such results were refused.)
   The same holds along an edge: two pieces that touch only along an
   edge come back as separate solids, each with its own copy of the edge
   (decided 2026-12-19; until then the edge was shared,
   [ADR-110](110-more-than-two-faces-on-an-edge.md) D7). One solid that
   touches itself along a line (a cylinder inside another touching its
   wall, less the inner one) is kept as one solid, each side of the line
   on its own edge, nothing shared (decided 2026-12-20; until then it
   was refused).

## Consequences

- Operations can assume their input is valid, and the validator can check
  that their output is.
- Each refusal is a testable statement with a code a program can read
  ([`docs/kernel/REFUSALS.md`](../kernel/REFUSALS.md)).
- Two shells touching at a single point, or only along an edge, are not
  joined there: each keeps its own vertices and edge. Nor is one shell
  touching itself along a line.

## In the code

`packages/kernel/src/core/half-edge/NonManifoldSanitizer.ts`,
`packages/kernel/src/core/half-edge/MeshValidator.ts`.
