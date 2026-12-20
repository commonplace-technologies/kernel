# ADR-106: The curve two ruled surfaces share is stored as their intersection

**Status:** Accepted 2026-10-02; built 2026-10-05.

## Context

Two curved walls cut by a Boolean used to come back faceted wherever one
curved wall met another. Two quadrics (two cylinders, a cylinder and a
cone, two twisted quads) generally share a degree-4 space curve of genus
1, which has no rational parameterization, so no Bézier or NURBS edge can
carry it exactly. That rules out storing the curve as a polynomial edge.
It does not rule out storing it as what it is: the intersection of two
surfaces the kernel already stores exactly.

## Decision

**D1. Scope: rail-pair surfaces.** The operands are surfaces of the form
`S(u, v) = (1 − v)·A(u) + v·B(u)`, written `A(u) + v·D(u)` with
`D = B − A`, over `[0, 1]²`. That covers ruled faces (twisted quads,
cylinders, cones, frustums, walls on Bézier rails), developable Bézier
faces and cut ruled faces. A plane is the degenerate case. Surfaces with
no rail pair (tangent developables, the patch kinds) are met by the
general surface solver of ADR-108.

**D2. One function of two ruling parameters.** Ruling `u` of the first
surface and ruling `s` of the second are two lines. They meet when they
are coplanar and not parallel, so the whole intersection is the zero set
of

`g(u, s) = (A₂(s) − A₁(u)) · (D₁(u) × D₂(s))`

and, at a root, the position along each ruling is the lines' meeting
point, in closed form. The curve is that zero set clipped to the two
surfaces' extents. This is the reduction of Heo, Kim and Elber ("The
intersection of two ruled surfaces", *Computer-Aided Design*, 1999). It
replaces a march in four parameters with a root find in one.

**D3. The edge is procedural.** A `surface-intersection` edge is the
intersection of the two surfaces, between its two vertices, along one
branch. It stores a chart: an ordered list of nodes, each with its four
parameters, and for each span which parameter is held while the other is
solved. A point between two nodes is found by a safeguarded Newton's
method (Newton steps, with bisection taking over when a step leaves the
bracket), started from the span's own nodes, so an evaluation does not
depend on what was evaluated before. Both surfaces are carried on the
edge by value, so the edge can be evaluated with no mesh and survives the
erasure of a face beside it. Two alternatives were declined: a fitted
Bézier chain (it lies only near both surfaces, so every later operation
inherits the error) and a chain of chords with exact vertices (each face
pulls each chord onto its own surface, and the two faces crack).

**D4. One sampling per edge.** The edge is densified once, on the true
curve, and both faces read the same points. Each sample carries its
parameters on both surfaces, so a face places it in its own domain
without inverting anything, and the two faces cannot crack along it.

**D5. Topology from the Boolean, geometry from the curve.** In a Boolean,
the faceted result says which faces meet along a cut and in what order.
That structure is kept, and the geometry replaced: each cut vertex moves
onto the intersection, and each run of chords between two curved faces
becomes `surface-intersection` edges. For two open sheets there is no
Boolean, so the branches are found by tracing `g = 0`: `g` is sampled on
a grid over the `(u, s)` square, each grid edge with a sign change holds
one point found by bisection, and the points are chained cell by cell, a
marching-squares contour. The trace runs at two resolutions and the two
must agree.

**D6. Special cases are answered or refused, never guessed.** Rulings
parallel everywhere (two walls extruded the same way): `g` is identically
zero and the intersection is whole rulings, found from the two
cross-sections; answered. A turning point: the chart switches which
parameter it holds. Surfaces that touch (the curve crosses itself):
refused `near-tangent`, with the place. The same surface twice: refused
`coincident-surfaces`. Two resolutions that never agree: refused
`unresolved-topology`. A refusal is a typed value; nothing is thrown and
nothing is approximated in its place.

**D7. What "exact" means here.** The curve is exact by definition and
evaluated to rounding: a point of the edge is on both surfaces to
rounding, and no validator band is loosened for it. The open-sheet trace
is limited by its grid: a loop smaller than a cell, or two branches
closer than one, can be missed. The two-resolution check catches a trace
that has not settled; it does not prove one that has. Booleans do not
depend on the trace.

## Consequences

- Two curved walls cut by a Boolean stay curved on both sides of the cut.
- Every edge consumer needs a branch for the kind; the validator checks
  that every sample lies on both carried surfaces.
- Two open sheets can be intersected and split along their shared curve.

## In the code

- `packages/kernel/src/core/math/RuledRuledIntersection.ts`, `packages/kernel/src/core/math/RuledRuledParallel.ts`
- `packages/kernel/src/core/half-edge/SurfaceIntersectionEdge.ts`, `packages/kernel/src/core/half-edge/SurfaceIntersectionCore.ts`, `packages/kernel/src/core/half-edge/SurfaceIntersectionImprint.ts`
- `packages/kernel/src/core/half-edge/MeshValidator.ts` (rule 37)
