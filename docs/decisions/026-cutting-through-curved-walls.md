# ADR-026: Cutting through curved walls

**Status:** Accepted 2026-05-10; built in phases through 2026-06-06. The
developed circle (§4c) was accepted 2026-09-24, and its crossings (4c-X)
were built 2026-10-15, on walls that unroll and on walls that do not.

## Context

A window in a cylindrical wall is an ordinary architectural request, and it
touches everything at once: drawing an outline on a curved face, offsetting
part of a curved face along the surface's own normals, cutting through the
wall, and keeping the edges of the opening on the wall rather than on their
chords.

A line between two points on a cylinder is a chord; it does not lie on the
wall. For a window a meter wide on a wall of five meters' radius the error
is small, but it is not zero, and for tight curves it shows. Commercial
kernels store such an edge as a curve in the host surface's parameter space
and evaluate it through the surface. That is the device this record adopts,
for the kernel's own surfaces.

## Decision

1. **Outlines on ruled faces become holes of the face.** An outline drawn
   on a ruled face is an inner loop of that face, as on a flat one.
2. **An offset of part of a curved face follows the surface.** Each vertex
   moves along the surface normal at its own point, and the side walls
   are ruled faces between the old and new outlines. A cut that passes
   through the opposite wall becomes a through-opening.
3. **A trim curve lives on its host surface.** An edge can be a curve in
   the host face's `(u, v)` parameters (a line or an arc there), evaluated
   through the host surface. It lies on the wall exactly.
4. **§4c: a circle on a curved wall is a circle on the wall.** A circle in
   the normalized `(u, v)` square is not a circle on the wall (the square is
   not isometric to the surface; on a cylinder it lands as an ellipse). A
   circle drawn on a wall is a circle in the wall's **development**: the map
   that unrolls the surface flat while keeping lengths. The kernel
   classifies each host as a right circular cylinder or a cone (closed
   forms), a general developable, or not developable. A general
   developable's development is integrated along the rail with the
   classical fourth-order Runge–Kutta method (RK4), doubling the step count
   until two passes agree (step doubling), and interpolated between nodes by
   cubic Hermite interpolation; a point is mapped back by root finding on
   the ruling through it, by the Illinois variant of the false-position
   method (regula falsi) with a bisection fallback.
5. **On a wall that does not unroll** (a twisted quad, a hypar), the circle
   is a **geodesic circle**: the points at a fixed distance from the center
   measured along the surface. Each ring point is the end of a geodesic shot
   from the center (the exponential map), integrated from the geodesic
   equations by RK4, with the step count certified per ring by step
   doubling on eight probe rays. A ruled surface has `K ≤ 0`, so there are no
   conjugate points; a ring that meets itself is refused as past the cut
   locus.
6. **4c-X: circles cross what they meet.** A developed or geodesic circle
   that crosses an edge, a rim, another circle or a seam is cut at its
   crossings, solved in the wall's own coordinates, rather than refused.

## Consequences

- Openings in curved walls are exact: the edge lies on the wall, and the
  flat pattern of the wall shows the opening at its true shape.
- Some cases remain refused, each with a named code: a circle that wraps
  more than once round a closed band, or one whose ring meets itself.
  They are listed in [`docs/limitations/`](../limitations/README.md) where
  they are gaps rather than geometry.
- The development is cached per face, because classifying a general
  developable costs a sweep of its rulings.

## In the code

`packages/kernel/src/core/half-edge/DevelopedArcCore.ts`, `packages/kernel/src/core/math/GeodesicCircle.ts`,
`packages/kernel/src/core/half-edge/GeodesicCircleTrim.ts`,
`packages/kernel/src/core/half-edge/GeodesicArcCrossing.ts`,
`packages/kernel/src/core/analysis/FaceDevelopment.ts`.
