# ADR-036: The triangle Boolean: a BSP tree with exact signs, re-fitted onto the surfaces

**Status:** Accepted 2026-05-12. Since 2026-10-18 it is the fallback
behind the exact Boolean (ADR-118).

## Context

Union, subtract and intersect underlie much of solid modeling: cutting an
opening, joining two solids, carving with an offset. The kernel needed one
Boolean that always gives an answer it can stand behind for any pair of
closed solids, including curved ones, before it had an exact engine for
every case.

Five families were weighed. Clipping polygons against each other in the
manner of Weiler and Atherton puts edge–edge intersection at the center
of robustness. Voxel or signed-distance Booleans are lossy at their
resolution. Plane-sweep mesh Booleans are fast and newer. Binary space
partitioning (Thibault and Naylor, "Set operations on polyhedra using
binary space partitioning trees", 1987) splits at each step against one
plane at a time, with a clear recursion.

## Decision

**The engine.** Each operand's faces are triangulated (curved faces to a
chord budget) and built into a binary space partitioning tree; each
operand's polygons are classified against the other's tree as inside,
outside or on; the operation keeps the pieces it needs; the soup is
welded, its T-junctions zipped, coplanar fragments resolved, and the
result assembled back into a half-edge mesh.

**Exact signs where topology is decided.** A point within the band of a
splitter plane is on it. Outside the band, the side is the sign of
`(p − anchor) · normal`: the floating-point sign where rounding cannot
change it, and otherwise that sign computed exactly with Shewchuk's
adaptive-precision expansion arithmetic, for the plane exactly as its
doubles give it. Coordinates elsewhere stay floating-point; there is no
exact rational arithmetic throughout.

**Re-fitted onto the surfaces.** A triangle result would leave every
curved face faceted. After assembly, each curved face of the result is
put back on its source surface: its vertices are snapped onto the
surface, and the face is re-tagged with the source's exact kind (a cut
ruled wall, a cut patch), with intersection curves between two curved
faces stored as such (ADR-106). A face the re-fit cannot place stays
faceted, and the result says how many.

**Its place.** Since the exact Boolean (ADR-118), this engine runs only
when the exact engine refuses or its result fails validation. A caller can
ask for the exact engine alone.

**One tolerance band** governs the engine's chord, on-plane test, weld,
T-junction zip and coplanar resolve; ADR-133 says how it scales.

## Consequences

- A Boolean of any two closed solids gives an answer or a typed refusal,
  and curved walls come back curved wherever the re-fit reaches.
- A facet narrower than the band and tilted slightly off a neighboring
  plane is absorbed into that plane: a resolution limit, stated in
  ADR-133.

## In the code

- `packages/kernel/src/core/bsp/MeshBoolean.ts`, `packages/kernel/src/core/bsp/BspTree.ts`, `packages/kernel/src/core/bsp/LazyBspTree.ts`, `packages/kernel/src/core/bsp/Classify.ts`, `packages/kernel/src/core/bsp/Recombine.ts`
- `packages/kernel/src/core/bsp/TessellationGateway.ts`, `packages/kernel/src/core/bsp/VertexWeld.ts`, `packages/kernel/src/core/bsp/ResolveTJunctions.ts`, `packages/kernel/src/core/bsp/CoplanarResolve.ts`, `packages/kernel/src/core/bsp/AssembleBrep.ts`
- `packages/kernel/src/core/bsp/TrimmedRailRefit.ts`, `packages/kernel/src/core/bsp/TrimmedPatchRefit.ts`, `packages/kernel/src/core/bsp/FaceRetag.ts`
