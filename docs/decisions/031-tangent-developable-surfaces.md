# ADR-031: Tangent developable surfaces

**Status:** Accepted 2026-05-11. Rational and NURBS directrices admitted
the same day. A rail pair that is developable only in pieces is built as
a chain of faces (2026-10-17).

## Context

Shelden's taxonomy of developable surfaces has four foundational types:
the plane, the cylinder, the cone, and the tangent developable, the
surface swept by the tangent lines of a space curve. The first three are
single patches of ADR-009's kind. The tangent developable is not: its
ruling direction is the curve's unit tangent, and the normalization takes
it out of polynomial form. It is also the type that makes twisting,
helical strips.

## Decision

A face kind `tangent-developable`: given a directrix curve `c(t)`, the
surface is

`S(t, s) = c(t) + s · c′(t)`,  `t ∈ [0, 1]`, `s ∈ [s_min, s_max]`.

**D1. The directrix lives on the surface, not on an edge.** It generates
the surface but is not a face boundary, so it is stored on the face's
surface record. It may be a cubic Bézier, a rational cubic Bézier, or a
cubic NURBS curve.

**D2. The un-normalized tangent.** The surface uses `c′(t)`, not the
unit tangent. With a cubic Bézier directrix the surface is then a
polynomial of degree (3, 1) in `(t, s)`; normalizing would bring in a
square root and lose that. Both trace the same surface; only the
parameter along each ruling differs. The unit ruling direction is
available from `rulingAt`.

**D3. A constant `s` range.** One `[s_min, s_max]` for the whole face: a
strip of constant parameter width along the directrix.

**D4. Developable by construction.** The surface is linear in `s`, and
its normal at `c(t)` is along `c′ × c″`, so both second-form terms
`L = N̂ · S_ss` and `M = N̂ · S_ts = N̂ · c″` are zero, and the Gaussian
curvature `K = (LN − M²)/(EG − F²)` vanishes identically off the edge of
regression (`s = 0`). No developability check is needed: the kernel
certifies it as constructed (ADR-302).

**D5. NURBS directrices** are split into rational Bézier pieces by knot
insertion (Bézier extraction), cached per curve.

**Laying it flat.** The directrix's curvature is all geodesic on the
surface (its second derivative lies in the tangent plane), so the flat
pattern is the plane curve with the same arc length and curvature, with
the rulings along its tangents. The kernel integrates the developed
heading `∫κ ds` and the run by five-point Gauss–Legendre quadrature on a
fine sampling of the directrix. There is no closed form for a general
directrix, but the integration is high order.

**§10. A chain of faces.** A pair of rails that is developable only in
pieces is split along shared rulings into adjacent faces, each of a kind
the kernel already carries exactly (a plane, a developable Bézier patch,
a tangent developable, a ruled strip, or a cone fan). There is no chain
kind. The pieces are read off the zero set of the torsal residual
`F(u, w) = r̂ · (A′(u) × B′(w))` with `r = B(w) − A(u)`: a monotone path
of fewest pieces through that zero set, from corner to corner, so
adjacent pieces share a tangent plane along their common ruling.

## Consequences

- Twisting strips are paper by construction and lay flat.
- Moving a boundary vertex of the face directly is not compatible with a
  surface made from its directrix; ADR-043 refuses it and offers a ruled
  face instead.

## In the code

- `packages/kernel/src/core/math/TangentDevelopableMath.ts`, `packages/kernel/src/core/math/TangentDevelopableUnfold.ts`
- `packages/kernel/src/core/math/DevelopableChain.ts`, `packages/kernel/src/core/half-edge/DevelopableChainBuild.ts`
- `packages/kernel/src/core/half-edge/policies/TangentDevelopablePolicy.ts`
