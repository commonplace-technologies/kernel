# ADR-083: Exact sign predicates, and tolerances relative to size

**Status:** Accepted 2026-07-24. Built in phases from 2026-07 to 2026-09.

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
Where a decision has an operand in hand (a face, a cutter, a solid), the
scale `L` is that operand's bounding-box diagonal, computed once per
operation. A bare point query with no operand falls back to the model's
extent. A length tolerance is `k·L`, an area `k·L²`, a volume `k·L³`. The
same relative precision then holds for a 2 mm detail on a 100 m wall.

**D3. Topological decisions use exact sign predicates.** Side of plane,
coplanarity, face planarity and orientation are answered by `orient3d`
with Shewchuk's adaptive-precision arithmetic (1997): a fast
floating-point evaluation with a proven error bound, and an exact
recomputation only when the bound cannot certify the sign. Coordinates,
intersection points and areas stay floating point. Only the sign that
chooses a branch is exact.

**D4. Approximation is confined to welding.** Deciding which points are one
point is the one place a tolerance remains, and it is scale-relative (D2).
After the weld, the topology is decided exactly.

**D5. The predicates stay in TypeScript.** They are the obvious first
candidate if any computation ever moves to compiled code
([ADR-037](037-kernel-in-typescript.md)).

## Consequences

- Units do not matter to the kernel. It never needs to know whether a model
  is in feet or meters.
- The same edit gives the same topology wherever the model sits and
  however it is rotated, on every machine.
- Where geometry really is too close to call, the kernel refuses with a
  reason rather than guessing.
- The user-facing join distance (points a person draws closer than about a
  millionth of the model's size become one) is a separate, looser band that
  a host may set.

## In the code

`src/core/math/ExactPredicates.ts`, `src/core/math/ExactArithmetic.ts`,
`src/core/math/tolerances/basis.ts`.
