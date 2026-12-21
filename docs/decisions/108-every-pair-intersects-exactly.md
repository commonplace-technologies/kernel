# ADR-108: Every pair of entities intersects exactly, and the refusals are a named list

**Status:** Accepted 2026-10-03, with further decisions 2026-10-04.
Workstreams K1 to K9 built through 2026-10-15; D2 amended 2026-12-09
(the list of closed forms, measured against the general solve). What is still refused is
listed in [`docs/limitations/`](../limitations/README.md) and in each
verb's refusal codes.

## Context

A survey in October 2026 found intersections were solved exactly in only
two places: curves drawn into a mesh (lines and arcs) and closed solids
combined with each other (flat faces exactly, curved walls faceted).
Elsewhere, curves other than lines and arcs were intersected as their
chords, nothing found where an edge passes through a face, two open faces
could not be intersected, and sections were faceted.

The rest was answered by about thirty typed refusals. Each was a correct
statement of a limit, and to a person using a tool each was a dead end.
The direction for this record: **minimize refusals.** People never
understand why the operation they just tried was refused.

## Decision

**D1. One exact answer per pair.** For every pair of entity kinds there is
one function that returns their intersection: points with both entities'
parameters, curves parameterized on both, and overlaps as intervals or
regions. That covers every curve kind (line, arc, ellipse, the Bézier
kinds, trims on a surface, intersection curves) against every other and
against every surface kind. "Exact" means evaluated to rounding against
the entities' own definitions. A tessellated answer is not an answer.

**D2. Closed form where one exists; one general solve otherwise.** A
closed form, or a reduction of a pair to one equation in fewer unknowns,
is kept for these pairs and no others:

- **Curve × curve.** Two lines (their closest approach). A line and an
  arc or an ellipse (a quadratic). Two arcs or ellipses (a trigonometric
  polynomial of degree 2, made a quartic by the tangent half-angle
  substitution). Two trims on one host face, in the host's (u, v), where
  they are segments and circles. Two developed circles on one wall, in
  the wall's development, where they are two circles. Two geodesic
  circles on a wall that does not unroll, by Newton's method on the
  logarithmic map ([ADR-026](026-cutting-through-curved-walls.md)), and
  a developed or geodesic circle against any curve on its wall, the same
  way.
- **Curve × surface.** Any curve and a plane (the signed distance: a
  Bernstein polynomial, its roots isolated by subdivision, or
  `a·cos θ + b·sin θ + c` for an arc). A line and a right circular
  cylinder or cone (a quadratic). A line and a ruled surface whose
  rulings are polynomial, meaning straight or cubic Bézier rails, or the
  tangent developable over a cubic Bézier (one Bernstein polynomial in
  the ruling parameter: the line meets a ruling where the two are
  coplanar).
- **Surface × surface.** A plane and a flat face (a line). A plane and a
  cylinder or cone (an ellipse, a circle, or rational quadratic Béziers
  for a parabola or hyperbola, per D5). A plane and any other ruled face
  (each ruling meets the plane at one point, in closed form). A plane and
  a patch (marching squares on the signed distance over the patch's
  parameter domain, at two resolutions that must agree). Two coaxial
  surfaces of revolution (the parallels they share). Two equal cylinders
  (two plane sections). Two ruled surfaces (the reduction of Heo, Kim and
  Elber (1999) to one scalar function of the two ruling parameters, traced
  on a grid at two resolutions that must agree), and two ruled surfaces
  whose rulings are parallel everywhere (their cross-sections, crossed in
  the plane square to the rulings).

Every other pair takes the one general solve, which needs from each
entity only an evaluator and a conservative bound. Topology comes from
recursive subdivision with bounding-box exclusion: both entities are
split in half, and a pair of pieces whose bounds do not meet is
discarded. A Bézier piece is split by de Casteljau's algorithm and bounded
by the convex hull of its control points. Each candidate is then taken to
a point by the method that fits its system of equations: a curve against
a curve (three equations, two unknowns) by the Gauss–Newton algorithm,
with Levenberg damping only at a tangency or a step that does not reduce
the gap; a curve against a surface (three equations, three unknowns) by
Newton's method; and the starting points between two surfaces (three
equations, four unknowns) by the Levenberg–Marquardt algorithm with
minimum-norm steps. Intersection curves between two curved surfaces are
traced from those points by predictor–corrector continuation (marching):
a step along the curve's tangent, then a correction back onto both
surfaces by Newton's method in the plane square to the tangent (four
equations, four unknowns). Wherever subdivision or a trace decides
topology, it is run at two resolutions, which must agree.

The list above is measured, not assumed. On 2026-12-09 each entry that is
not a closed form was run beside the general solve on the same inputs:
the kernel's test suite, its verb fuzzers, and the MFCAD, DeepCAD and NIST
models. An entry is removed only where the general solve gave the same
answer every time. One did: a line against a ruled surface with arc,
ellipse, rational or trim rails had been solved by sampling the ruling
equation at two agreeing resolutions. The general solve found the same
points in all 3,969 cases (to 1e-14 of the model's size) at no greater
cost. Where the two disagreed on tangency (83 cases), the sampled solve
was wrong: it had flagged as a touch a line that crosses the wall, at 9
to 90 degrees in each case examined. That entry was removed. The rest
stay because the general solve did not match them. On the developed and
geodesic circles it differed in 1 to 6 percent of cases and took up to
200 times as long. On two ruled surfaces it differed in 37 of 215 cases,
21 of them with topology the march could not certify (twisted lofts
among them).

**D3. Overlap is an answer.** Collinear segments, arcs on one circle,
coplanar faces and coincident curved surfaces return what they share.

**D4. Tangency is an answer.** A touching contact is returned, flagged
tangent, with its place. An operation that meets one keeps its result and
says where it is approximate.

**D5. Conics are ellipses.** A plane through a cylinder is an exact ellipse
edge. A plane through a cone is an ellipse where it is one, and a rational
Bézier for a parabola or hyperbola.

**D6. Every surface kind, at once.** The patch kinds are in scope from the
start, not deferred.

**D7. A circle on a wall that does not unroll is a geodesic circle.** See
[ADR-026](026-cutting-through-curved-walls.md).

**D8. Open geometry is imprinted when an operation commits.** A face, a
wire or a curve through a face is cut where it crosses, and joined where
it lies along an edge. No separate tool is needed for any case.

**D9. Refusals are a named list.** A refusal that survives this record has
a code and a sentence a person can act on, and the operation does what it
still can. A new refusal needs an entry. The non-manifold refusals of
[ADR-034](034-non-manifold-policy.md) are revisited under this rule
rather than kept by default (K9).

**D10. One sampling per shared curve.** Where two entities share a curve,
both of them, and every reader (drawing, snapping, Booleans, export), read
the same samples of it.

## Consequences

- The exact Boolean ([ADR-118](118-exact-boolean.md)) is built on D1's
  face-against-face solver.
- Every refusal is something the kernel can name and a test can pin.
  Retiring one is a test that flips.
- The number of solvers does not grow with the square of the number of
  kinds. A new kind needs an evaluator and a conservative bound, and the
  general solve then meets it against every other kind. A closed form for
  a pair is an addition made on measurement, when the general solve is
  wrong or too slow for that pair, and the list in D2 names every one.
- The solvers are checked against independent computations (closed forms
  where they exist, and a computer-algebra system for reference values)
  and against themselves under rigid motion.

## In the code

`packages/kernel/src/core/math/CurveIntersection.ts`,
`packages/kernel/src/core/math/CurveIntersectionSolver.ts`,
`packages/kernel/src/core/math/CurveSurfaceIntersection.ts`,
`packages/kernel/src/core/math/CurveSurfaceSolve.ts`, `packages/kernel/src/core/math/RulingPolynomial.ts`,
`packages/kernel/src/core/math/PlaneFaceIntersection.ts`,
`packages/kernel/src/core/math/RuledRuledIntersection.ts`,
`packages/kernel/src/core/math/FaceFaceIntersection.ts`, `packages/kernel/src/core/half-edge/Imprint.ts`,
`packages/kernel/src/core/half-edge/CommitImprint.ts`.
