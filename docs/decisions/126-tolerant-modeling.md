# ADR-126: Tolerant modeling, for imported geometry only

**Status:** Written 2026-10-29 and held until a trigger fired. Opened
2026-11-13, when STEP import was built and public test parts showed the
cost of having no tolerant entities. Built 2026-11-14.

## Context

Parasolid (Jackson, *Boundary representation modelling with local
tolerances*, 1995) and OpenCASCADE
give vertices and edges a tolerance of their own, decide coincidence near a
tolerant entity against the sum of tolerances, grow a tolerance when
topology joins, and can tighten one again by recomputing an edge from its
surfaces. Around that sits import healing. It is how they model on foreign
data with gaps from 1e-5 to 1e-2 without moving geometry to repair it.

This kernel decides topology exactly
([ADR-083](083-exact-predicates-and-scale-relative-tolerances.md)), and
everything it authors is exact. A measurement in October 2026 showed that
tolerant entities would have recovered under 1% of the curved faces lost
on import from one format; the rest were vocabulary. So the design was
written and held. When STEP import arrived, a set of public test parts came
out off their reference volumes, and Booleans on them were refused, mostly
at imported edges that did not quite meet. The trigger had fired.

## Decision

**D1. Tolerant at rest, tight at work.** A tolerance is an exception carried
by an imported entity, never a regime. Authored geometry never carries
one. Every operation that touches a tolerant entity first tries to make it
exact, and uses the band only where it cannot.

**D2. Entity data.** An edge may carry `tol`, the radius of a tube about its
3D curve, which stays the authority; every face at the edge lies within
`tol` of it. A vertex carries one only where its corner gap exceeds its
edges'. Faces carry none: a face's geometry is exact, and its edges say
how far its neighbors are. Tolerances are monotone (a vertex's is at least
its edges') and capped relative to the body's size; a gap over the cap is a
hole, reported as one.

**D3. Scope.** Tolerant edges border only flat faces and imported trimmed
patches. An operation that would carry a tolerance onto an authored curved
face tightens first, and refuses with a named reason if it cannot. This is
what keeps the curved-face builders and the intersection solvers free of
tolerances.

**D4. Band first, then the exact sign.** If neither entity is tolerant, the
decision is exactly what it was, bit for bit. If either is, a distance
within the sum of their tolerances is coincidence; otherwise the exact
predicate decides. Tolerances are read once when an operation starts, so
its decisions are deterministic.

**D5. Tighten before growing.** Intersect the edge's two surfaces near its
curve, replace the curve with the exact intersection, and drop the
tolerance where it now fits.

**D6. Growth is bounded and recorded.** A join keeps the larger tolerance;
past the cap the operation refuses by name. Growth is never silent.

**D8. Validator, save, export.** A validator rule checks the tolerances
(finite, capped, monotone, and actually covering the gap). They are saved
only where present, so a model with none saves as before. STEP export
writes them into the file's uncertainty.

## Consequences

- Imported parts that do not quite close can be combined and edited without
  first being moved to close.
- The kernel stays one tolerance regime for everything it authors.
- Healing that needs no tolerance (pinched loops, wrongly wound inner
  loops, slivers) is a separate decision for each case.

## In the code

`packages/kernel/src/core/half-edge/EntityTolerance.ts`, `packages/kernel/src/core/half-edge/ToleranceOps.ts`,
`packages/kernel/src/core/half-edge/ToleranceTighten.ts`,
`packages/kernel/src/core/half-edge/ToleranceRule.ts`.
