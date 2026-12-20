# ADR-107: A stretched circle is an ellipse, and the ellipse is an edge

**Status:** Accepted 2026-10-15; built 2026-10-15.

## Context

The kernel's one conic edge was the circular arc. Move, Rotate and Scale
carry curves with their vertices, and an arc is carried exactly under a
similarity. Under a map that is uneven in the arc's own plane its image is
an ellipse, and no edge could hold one, so an uneven scale of anything with
a rounded edge was refused whole: a rounded slab, a round column, a
cylinder made oval.

Three other answers were declined. A polyline loses the circle for good,
and a wall on it has to be faceted. Rational cubic Bézier edges are exact,
but a full circle becomes three edges with two new vertices, the
parameter is no longer the angle (so a wall whose other rail is still an
arc no longer pairs point for point), and scaling back returns three
Béziers. Re-fitting a circle gives an answer that depends on where the
rim's vertex happens to sit.

## Decision

**D1. The representation.** An `ellipse` edge has a center `C`, two
vectors `U` and `V`, a start angle and a signed sweep:

`P(θ) = C + cos θ · U + sin θ · V`, with `θ = startAngle + t · sweepAngle`.

`U` and `V` are conjugate semi-diameters: the images of two
perpendicular radii of a circle under an affine map. Neither is a unit
vector and they need not be perpendicular. A circular arc is the special
case `U = r · refAxis`, `V = r · (normal × refAxis)` with the same
angles. The plane's normal is derived from `U × V`, so nothing stored can
drift out of orthonormality. `θ` is the source circle's parameter, not the
angle at the center. A full ellipse is one self-loop edge on one vertex,
as a circle is. The JSON is the seven fields as plain numbers, written
and read verbatim.

**D2. The pair is stored as given.** One ellipse has a one-parameter
family of conjugate pairs. The kernel keeps the pair it was given and
derives the principal axes when a consumer wants them (snaps, readouts,
export). Canonicalizing to principal axes on every write was declined:
the angle of the principal axes is ill-conditioned near a circle, so a
nearly round ellipse would get an axis direction that changes with
rounding.

**D3. Carrying is applying the map.** For `x ↦ L·x + T`:
`C′ = L·C + T`, `U′ = L·U`, `V′ = L·V`, and the angles do not change.
That holds for every affine map: uneven scale, shear, mirror. An arc whose
map is a similarity in its plane stays an arc; under any other map it is
written as an ellipse. A map that flattens the curve's plane is refused,
typed.

**D4. A wall keeps its rails.** A ruled face is `(1 − v)·A(t) + v·B(t)`,
and an affine map preserves affine combinations. So when each rail's
carried curve at `t` is the image of the rail at `t`, the carried wall is
exactly the image of the wall. With D3 the arc has that property too:
a cylinder scaled unevenly across its axis is an elliptic cylinder, still
two discs and one wall. Rail-pair surfaces are closed under every affine
map.

**D5. A round ellipse is written as an arc.** Every write that produces
an ellipse tests whether it is round, relative to its size; if so it
writes an arc with the same angles. A circle stretched and restored is an
arc again, and every arc consumer accepts it. A load is verbatim.

**D6. Affine questions in closed form, metric ones separately.** An
ellipse is an affine image of the unit circle, so every affine-covariant
question (evaluation, splitting, crossing with a line or plane, tangents
from a point, bounding box, area, centroid, point-in-region, orthographic
projection) is answered by pulling it back to the circle. Metric
questions need their own numerics or have no answer in the kind: length
(an elliptic integral, by quadrature), closest point (a quartic),
curvature, the parallel curve (not a conic), development. A consumer that
does not carry the kind refuses with a typed `EllipseUnsupported`; it
never reads the ellipse as its chord.

## Consequences

- An uneven scale of a model with circles and arcs is exact, and scaling
  back returns the arcs.
- A plane through a cylinder at a slant cuts it in one exact ellipse edge
  (ADR-108).
- Offsetting an elliptic wall, or an ellipse within its plane, is
  refused: the curve parallel to an ellipse is not an ellipse.

## In the code

- `packages/kernel/src/core/half-edge/EdgeCurve.ts` (`EllipseCurve`)
- `packages/kernel/src/core/math/EllipseMath.ts`, `packages/kernel/src/core/math/EllipseMetric.ts`
- `packages/kernel/src/core/half-edge/CarryTransform.ts`
- `packages/kernel/src/core/half-edge/MeshValidator.ts` (rule 39)
