# ADR-123: Rigid folding: a flat sheet folds about its creases

**Status:** Accepted 2026-10-24. Built in phases; holes and curved sides
2026-11-25; curved creases by reflection later the same month.

## Context

A crease pattern folded with every panel rigid is a mechanism. The fold
angles are its coordinates, and every interior vertex, where the panels
round it must close up, constrains them. Tachi's method keeps those
constraints while the sheet is driven (Tachi, 2009): the motion is
projected onto the constraints' null space and the drift is pulled back, so the result is
exact kinematics, not a spring relaxation. Spring-based simulators (such as
Origami Simulator, by Ghassaei, Demaine and Gershenfeld) are faster to
build and not exact.

In the kernel a crease pattern is already a mesh: a flat face split by
lines is coplanar faces sharing edges. Folding it changes vertex positions
and nothing else.

## Decision

**D1. A sheet is faces; a crease is an edge.** A sheet is a set of flat
faces connected across edges, forming a disk (holes allowed). Every edge
with a sheet face on each side is a crease. No new geometry type exists.

**D2. Mountain and valley are marks, not geometry.** A crease may carry a
mark (mountain or valley, with the angle it asks for). Marks are intent:
an unmarked crease folds whichever way the mechanism needs. The mark lives
on both halves of the edge, so undo, copy and save carry it, and an edit
that removes the edge drops it.

**D3. The solver** keeps one fold angle per crease. Panels' motions follow
by walking a spanning tree from a ground panel. A step drives the held
creases and moves the free ones by the minimum-norm change that keeps
every vertex closed to first order, found by solving the regularized
normal equations with a sparse Cholesky factorization after a minimum
degree ordering (Tachi's paper uses conjugate gradients, which do not
converge near the flat state). It then closes every vertex to 1e-11
radians by Newton's method with minimum-norm steps (the Moore–Penrose
pseudoinverse, regularized), since there are more fold angles than
closure equations. A
step that will not close is halved; a drive that cannot move reports
`locked`. Kawasaki and Maekawa failures are reported as advice. At the flat
state a pattern sits at a bifurcation, and the marks choose the branch.

**D4. The edit is a position change.** Fold writes the sheet's vertex
positions as one undo step. No edge or face is made or removed, so the
validator's rules hold by construction.

**D8. Panels do not pass through each other.** A fold stops where two
panels would penetrate, decided by Möller's triangle–triangle interval
overlap test (1997) on the panels' triangles. Layers lying flat on one
another only touch, and do not stop it. Each step is also checked as a
sweep, with a separating-axis test on the region a panel sweeps, so a fast
step cannot jump a panel through another.

**D9. Panels may bend.** A pattern of quads, or one with a vertex of three
creases, may not move at all while every panel is rigid. Optionally, each
panel is triangulated (earcut, an ear-clipping triangulation) along
diagonals that the solver may fold; only diagonals
that actually bend become edges.

## Consequences

- Fold is exact: a folded sheet is an isometry of the flat one, and its
  flat pattern is the sheet it came from.
- The solver reads the mesh once and runs on flat typed arrays, with a
  sparse direct solve, so it is fast enough to drive interactively.
- Thickness is not here. It is read from the folded sheet in
  [ADR-135](135-sheet-thickness.md).
- A material may allow a small strain (`allowedStrain`), so a fold can flex
  where paper would; the default, zero, is exact.

## In the code

`packages/kernel/src/core/folding/` (`FoldSheet.ts`, `RigidFoldSolver.ts`,
`PanelContact.ts`, `BendPanels.ts`, `FoldChecks.ts`),
`packages/kernel/src/core/verbs/foldVerb.ts`.
