# ADR-108: Every pair of entities intersects exactly, and the refusals are a named list

**Status:** Accepted 2026-10-03, with further decisions 2026-10-04.
Workstreams K1 to K9 built through 2026-10-15; what is still refused is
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

**D2. Closed form where one exists; a certified solve otherwise.** Lines,
planes, circles, ellipses, cylinders and cones use closed forms. Béziers,
trims and patch surfaces use recursive subdivision with bounding-box
exclusion for topology: both entities are split in half, and a pair of
pieces whose conservative bounds do not meet is discarded. A Bézier piece
is split by de Casteljau's algorithm and bounded by the convex hull of its
control points. Each candidate is then taken to a point by the method that
fits its system of equations: a curve against a curve (three equations, two
unknowns) by the Gauss–Newton algorithm, with Levenberg damping only at a
tangency or a step that does not reduce the gap; a curve against a surface
(three equations, three unknowns) by Newton's method; and the starting
points between two surfaces (three equations, four unknowns) by the
Levenberg–Marquardt algorithm with minimum-norm steps. Intersection curves
between two curved surfaces are traced from those points by
predictor–corrector continuation (marching): a step along the curve's
tangent, then a correction back onto both surfaces by Newton's method in
the plane square to the tangent (four equations, four unknowns). Wherever a trace decides topology, the
subdivision is run at two resolutions, which must agree.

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
- The solver set is large. It is checked against independent computations
  (closed forms where they exist, and a computer-algebra system for
  reference values) and against itself under rigid motion.

## In the code

`src/core/math/CurveIntersection.ts`,
`src/core/math/CurveSurfaceIntersection.ts`,
`src/core/math/FaceFaceIntersection.ts`, `src/core/half-edge/Imprint.ts`,
`src/core/half-edge/CommitImprint.ts`.
