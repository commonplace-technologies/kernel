# ADR-118: The exact Boolean: imprint, classify, select, sew

**Status:** Accepted 2026-10-18. Built in slices through 2026-10-26; the
default engine for union, intersection and difference.

## Context

The first Boolean engine works on triangles: it tessellates both solids
(earcut's ear-clipping triangulation on flat faces), splits the triangles
against each other's planes in a binary space partitioning (BSP) tree,
selects by Thibault and Naylor's classification table (1987), welds what it keeps, and then re-fits exact
surfaces onto the result. The re-fit is good, but it is a recovery: it has
to rediscover which triangles came from which cylinder or patch, and where
it cannot, the result keeps facets.

The rule this record serves: **an operation whose inputs and exact result
are in the kernel's vocabulary returns that exact result, or refuses with a
named reason. It never returns facets where the exact result exists.** A
triangle engine cannot meet that by construction.

Most of what an exact Boolean needs already existed: exact face-against-face
curves and overlaps ([ADR-108](108-every-pair-intersects-exactly.md)),
cutting a face along a curve, edges with more than two faces
([ADR-110](110-more-than-two-faces-on-an-edge.md)), and an exact ray
against a trimmed face.

## Decision

**D1. Two engines, one in front of the other.** The exact engine runs
first. If it cannot finish, or its result fails validation, the BSP engine
with its re-fit runs instead. The caller sees one Boolean, and the result
says which engine made it and how many faces the fallback could not put
back on their surfaces.

**D2. The pipeline.**

1. **Imprint.** Intersect every face of A with every face of B whose boxes
   overlap, and cut both along each curve, so that the two boundaries meet
   only along shared edges. Coincident overlaps are imprinted as regions.
2. **Classify.** For each piece, take a point strictly inside it and
   classify it against the other solid. Pieces joined across an edge that
   is not a seam lie on the same side, so one sample stands for each such
   region. A piece on a coincident overlap is "on", with its sense read
   from the two normals.
3. **Select** by the Thibault–Naylor table, now choosing faces rather than
   triangles.
4. **Sew** the kept pieces along their imprinted edges.
5. **Validate.**

**D3. Point in solid by exact ray parity.** A point is inside a closed
shell when a ray from it crosses the shell an odd number of times (the
ray-casting parity test, from the Jordan curve theorem). Every crossing is
solved against the exact surface, and nothing is tessellated. A ray that grazes a
face, lies in one, or passes within tolerance of an edge or a vertex is
degenerate, and the next of a fixed list of directions is cast (sixteen
points of a spherical Fibonacci lattice, turned off the coordinate axes
and face diagonals), so the answer is deterministic. If no direction is clean, the classification
refuses and the Boolean falls back.

**D4. Interior sample point.** The sample for a piece is found in the
face's own 2D domain by a grid search with successive refinement: each
candidate on a grid is scored by its clearance (its distance to the nearest
loop, in closed form per piece), and the best is refined on finer grids
around it. A sliver
with no point clear of its boundary is refused rather than guessed.

**D5. Every face kind** the exact ray reads is in scope, including the
patch kinds.

**D6. Never a partial result.** Each failure of the exact engine is named
(`face-unresolved`, `no-clean-ray`, `no-interior`, an imprint refusal, a
validation failure) and leads to the fallback.

**D7. Validation** is the full validator, closure, and the Euler–Poincaré
counts of a closed shell set. While the engine was new it also had to
agree in volume with the BSP result; that check was dropped once it had run
on every Boolean fixture without a disagreement.

## Consequences

- Booleans of exact solids are exact: cylinders stay cylinders, holes stay
  circles, and a flat pattern of the result is still exact.
- Where the exact engine cannot finish, the result still comes, from the
  fallback, and says how much of it is faceted.
- The exact engine is slower than the triangle engine on some inputs. Speed
  work continues; correctness came first.
- Results are checked nightly against OpenCASCADE's on public CAD corpora,
  as a reference for volume, not as a race.

## In the code

`packages/kernel/src/core/bsp/ExactBoolean.ts`, `packages/kernel/src/core/half-edge/SolidImprint.ts`,
`packages/kernel/src/core/half-edge/ExactSolidClassify.ts`, `packages/kernel/src/core/bsp/Recombine.ts`,
`packages/kernel/src/core/bsp/MeshBoolean.ts` (the fallback),
`packages/kernel/src/core/verbs/combineVerb.ts`.
