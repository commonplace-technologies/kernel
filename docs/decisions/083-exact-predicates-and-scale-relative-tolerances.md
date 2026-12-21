# ADR-083: Exact sign predicates, and tolerances relative to size

**Status:** Accepted 2026-07-24. Built in phases from 2026-07 to 2026-09.
Amended 2026-12-09: a weld set from the whole model's size is a ceiling,
not the weld of every feature (D2); exact signs decide flat geometry only,
and curved decisions are floating point against tolerance bands (D3).

## Context

Two failures turned out to be one. Fixed tolerances in model units meant a
model in millimeters and the same model in meters disagreed on what "the
same point" was, by a factor of a thousand, and a very large or very small
model ran out of precision. And decisions made by comparing a floating-point
result with a small epsilon (is this point above the plane? are these four
points coplanar?) could flip with rounding, so the same edit gave a
different topology near the origin than a kilometer away.

Architecture runs from a hinge pin to a site plan, often in one model. A
kernel for it cannot be tuned to one size.

## Decision

**D1. Every tolerance is tagged with its dimension:** none, length, area or
volume. The interesting cases are disguised: the length of a cross product
of two edge vectors is an area, not a length, and its zero scales with the
square of the size.

**D2. Dimensional tolerances derive from a length scale, operand first.**
Where a decision has an operand in hand (a face, a cutter, a solid, the
shape being drawn), the scale `L` is that operand's bounding-box diagonal,
computed once per operation. A bare point query with no operand falls back
to the model's extent. A length tolerance is `k·L`, an area `k·L²`, a
volume `k·L³`.

A host may set a weld from the whole model's size (a millionth of its
diagonal). That weld is a ceiling, never imposed on a smaller feature: an
operation welds at the smaller of the host's weld and `k` times its own
operand's extent, and a check between two edges at the smaller of the
host's weld and `k` times the smaller of the loops that hold them. On a
300 m site the host's weld is 0.42 mm; a 0.4 mm groove drawn on the slab
is welded at a millionth of its own 20 cm length, and kept. Operations
that do not yet state their operand still weld at the host's weld.

**D3. Topological decisions on flat geometry use exact sign predicates.**
Side of a plane, coplanarity, face planarity and the orientation of flat
faces are answered by `orient3d` with Shewchuk's adaptive-precision
arithmetic (1997): a fast floating-point evaluation with a proven error
bound, and an exact recomputation only when the bound cannot certify the
sign. Coordinates, intersection points and areas stay floating point. Only
the sign that chooses a branch is exact.

Curved decisions are not exact. Which side of a cylinder or a freeform
surface a point is on, where two curves meet (the Gauss–Newton
algorithm), where a curve meets a surface (subdivision, then Newton's
method on `C(t) − S(u, v)`), where two surfaces meet (starting points by
the Levenberg–Marquardt algorithm, then predictor–corrector continuation
along the intersection), and whether two surfaces are tangent are computed
in floating point and decided against tolerance bands, each
relative to the size of what is cut (D2). They can be wrong near a
tangency or where two curved faces nearly coincide. The kernel's checks
refuse a result they find invalid; a valid but wrong one is possible, and
is what the fuzz and corpus runs look for.

**D4. On flat geometry, approximation is confined to welding.** Deciding
which points are one point is the one place a tolerance remains there, and
it is scale-relative (D2). After the weld, flat topology is decided
exactly. Curved topology is not (D3).

**D5. The predicates stay in TypeScript.** They are the obvious first
candidate if any computation ever moves to compiled code
([ADR-037](037-kernel-in-typescript.md)).

## Consequences

- Units do not matter to the kernel. It never needs to know whether a model
  is in feet or meters.
- On flat geometry, the same edit gives the same topology wherever the
  model sits and however it is rotated, on every machine. On curved
  geometry it holds only as far as the tolerance bands of D3 hold; the
  test corpus checks it by moving and rotating Boolean operands and
  comparing the results.
- Where geometry really is too close to call, the kernel refuses with a
  reason rather than guessing.
- The user-facing join distance (points a person draws closer than about a
  millionth of the model's size become one) is a separate, looser band that
  a host may set. It joins the model's points; it does not coarsen a
  smaller feature's own (D2).

## In the code

`packages/kernel/src/core/math/ExactPredicates.ts`, `packages/kernel/src/core/math/ExactArithmetic.ts`,
`packages/kernel/src/core/math/tolerances/basis.ts`, `packages/kernel/src/core/ToleranceContext.ts`
(`linear`, `localLinear`), `packages/kernel/src/core/half-edge/BooleanScale.ts`
(`withOperandWeld`).
