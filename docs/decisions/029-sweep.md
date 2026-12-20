# ADR-029: Sweep is exact where its pieces are, and says which frame carries the profile

**Status:** Accepted 2026-05-11 (a faceted sweep with three frames); the
exact sweep along lines, arcs and flat curves built through October and
November 2026.

## Context

A sweep carries a profile along a path. Two questions decide what comes
out: how the profile turns as the path turns (its frame), and whether the
walls it leaves are exact.

## Decision

**Frames.** The caller chooses how the profile is carried:

- **fixed up** (the default, S1): the profile's up stays a fixed world
  direction, as for a handrail; on a path that leaves its plane the
  profile rolls.
- **parallel transport** (S2): each station's frame is the last one
  turned by the least rotation that takes the old tangent to the new one
  (Bishop, "There is more than one way to frame a curve", 1975), so the
  profile does not roll about the path.
- **rotation minimizing** (S3): the double-reflection method of Wang,
  Jüttler, Zheng and Liu ("Computation of rotation minimizing frames",
  2008), one reflection across the bisector of the segment and one across
  the bisector of the tangents, accurate to fourth order per step.

`orientation: 'keep'` moves the profile without turning it.

**Exact where the pieces are.** With no station count asked for, each
piece of the path moves the profile by a map whose walls are already in
the face vocabulary:

- a straight run translates it: each wall is ruled between a profile edge
  and its translate, a curved edge included;
- an arc turns it about the arc's axis: the run is a piece of a revolve
  (ADR-028);
- a sharp corner between two straight runs is a miter: the profile is
  carried onto the corner's bisector plane, so a circle there is an
  ellipse and the walls on both sides stay ruled;
- along a flat ellipse or Bézier the profile turns in the curve's plane,
  and each corner of the profile follows the curve's offset.

A turn tighter than the profile is followed along a spline of circular
arcs (biarcs: two arcs from each end's point and tangent, meeting where
they share a tangent), each piece split in half until its biarc is within
tolerance of the curve, so the turn is a revolve across its axis.

**Faceted otherwise, and said.** A path the exact maps do not cover (a
curve out of its plane, a tilted arc under the fixed-up frame) is swept
at stations, each wall a ruled strip. A path too tight for the profile is
refused before anything is built, rather than left tangled: the
validator checks topology and would accept a closed but self-crossing
tube.

## Consequences

- Moldings, rails and pipes along lines, arcs and flat curves are exact.
- S4, a swept face kind for every path, is not built; ADR-134 argues
  against adding it.

## In the code

- `packages/kernel/src/core/half-edge/Sweep.ts`, `packages/kernel/src/core/half-edge/SweepFrame.ts`
- `packages/kernel/src/core/half-edge/SweepExact.ts`, `packages/kernel/src/core/half-edge/SweepPlanarCurve.ts`, `packages/kernel/src/core/half-edge/SweepArcSpline.ts`, `packages/kernel/src/core/half-edge/SweepTightTurn.ts`
