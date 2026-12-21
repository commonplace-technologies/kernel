# ADR-133: The triangle Boolean's band is relative to its operands, never looser than 10⁻⁶

**Status:** Accepted 2026-11-12; made per Boolean on 2026-11-25.

## Context

The triangle Boolean (ADR-036) reads one length in five places: the chord
budget of its curved-face tessellation, the on-plane band of its splitter
planes, the weld of its output, the zip of its T-junctions, and the
coplanar resolve. That length was an absolute 10⁻⁶.

Absolute, it suited parts about one unit across and grew coarse below.
Read in meters, as the public corpora are, a 7 cm part saw a band of
1.4 × 10⁻⁵ of its size, and features that size are real: a 0.1 mm rib, a
0.04 mm facet on a thin plate. Three failures followed on the corpora:
records that regressed at scale 1 against the same records at scale 100,
sub-millimeter cylinders whose rim slivers were dropped as having no area,
and a subtract that lost a sliver of its cut because a facet tilted 7°
lay within a neighboring splitter's band.

## Decision

**D1. One band, relative below one unit.** The band is
`10⁻⁶ × min(1, L)`, where `L` is the diagonal of the operands' joint
bounding box. Every reader takes it from one function; none keeps its own
copy.

**D2. Areas scale as areas.** The floor below which a triangle has no area
scales with `min(1, L)²`, and a flat loop has no normal when it is
narrower than the band.

**D3. Scoped to one Boolean.** The band, and the weld with it, belong to
the call: set for it and restored however it ends. A Boolean nested
inside another uses its own operands' size, not its caller's.

**D4. Never looser than 10⁻⁶ above one unit.** Letting the band grow with
`L` above one unit was measured: eight real regressions in the BSP, scene
and tool suites. Above one unit the band is already finer than the
model's resolution, and nothing has failed for that reason.

**D5. The on-plane test stays a distance test.** A polygon whose vertices
all lie within the band of a splitter plane is on that plane, whatever its
tilt. The resolution limit that follows: a facet narrower than
`band / sin θ`, tilted θ off a neighboring plane, is absorbed into it. A
test that also compared normals was tried and broke more than it fixed.

**D6. Never finer than the coordinates.** Whatever D1 and D4 give, the
band is at least 64 machine epsilons times the largest coordinate
magnitude of either operand, so a small part far from the origin is not
asked for precision its coordinates do not hold.

## Consequences

- Small parts in meters Boolean as their scaled-up copies do.
- A tolerance literal added to the triangle Boolean must read the scaled
  band, never the constant; the tolerance ratchet keeps new literals
  named, and review keeps them scaled.

## In the code

- `packages/kernel/src/core/bsp/BooleanScale.ts`
- `packages/kernel/src/core/bsp/BspTree.ts`, `packages/kernel/src/core/bsp/TessellationGateway.ts`, `packages/kernel/src/core/bsp/ResolveTJunctions.ts`, `packages/kernel/src/core/bsp/CoplanarResolve.ts`, `packages/kernel/src/core/bsp/AssembleBrep.ts`
