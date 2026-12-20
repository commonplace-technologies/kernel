# ADR-028: Revolve is exact, on the face kinds the kernel already has

**Status:** Accepted 2026-05-11 (a faceted revolve); exact revolves on
the existing face kinds decided 2026-10-16 and built 2026-10-17; a profile
across its axis built 2026-10-26.

## Context

A surface of revolution (a column, a dome, a vase, a torus) is the
profile turned about an axis. The first revolve placed the profile at a
number of angles and ruled flat strips between them: a faceted
approximation. The obvious exact answer is a new `revolution` face kind.
A survey found it was not needed: each surface a revolve makes is already
held exactly by a kind the kernel has.

## Decision

Every revolve is exact, with no new face kind.

- **A straight profile edge** sweeps a cylinder, a cone, a flat ring, or
  (skew to the axis) a hyperboloid. Each wall is a `ruled` face whose
  rails are two arcs about the axis: the rotated profile edge is the
  ruling at each angle.
- **An arc or ellipse profile edge** sweeps a sphere zone, a torus band or
  a spheroid: an exact rational biquadratic patch, degree-elevated to a
  rational bicubic patch.
- **A cubic Bézier profile edge**, polynomial or rational, sweeps a
  rational patch of degree 3 × 2, elevated to bicubic. Higher degrees are
  refused.
- **Stations are a quarter turn at most** (a full turn is four), so every
  rim arc is at most 90° and every patch spans one station.
- **Poles.** A profile edge that starts on the axis sweeps a cone tip: a
  face whose one rail is the rim arc and whose other is the apex, a single
  point.
- **Across the axis.** A profile the axis crosses is cut where it crosses,
  and each side is revolved.

**Offset of a revolved wall** is the revolve of the profile offset in its
meridian plane: a cone offsets to the cone with the same half-angle, a
sphere to a concentric sphere.

**Phases** the code cites: R1 the revolve's topology (the profile placed
at its stations, with walls between), R2 caps and poles, R3 a partial
turn, R4 the exact walls on those stations.

## Consequences

- A revolved solid is exact in the model, in the Boolean and in export.
- A revolve of a curved profile is doubly curved and not paper; the verb
  says so in a notice (ADR-302).

## In the code

- `packages/kernel/src/core/half-edge/RevolveExact.ts`, `packages/kernel/src/core/half-edge/RevolvePatch.ts`, `packages/kernel/src/core/half-edge/RevolvePoleFaces.ts`, `packages/kernel/src/core/half-edge/RevolveAcrossAxis.ts`
- `packages/kernel/src/core/half-edge/Revolve.ts`
