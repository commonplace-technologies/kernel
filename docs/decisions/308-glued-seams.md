# ADR-308: A glued seam matches within a stated gap, and is cut and glued unless asked to fold

**Status:** Accepted, December 2026.

## Context

A paper model fitted to a scanned or sculpted mesh is made of pieces of
planes, cylinders and cones, each within a gap of the mesh (4 mm on a
200 mm model, say). Two neighboring pieces agree with the mesh, and so
with each other, only within that gap. Where they meet, no single curve
lies on both surfaces, and where three or more meet, no single point lies
on all of them.

The kernel's edges are exact: an edge is one curve on both faces, and a
vertex lies on every face at it. A fitted model written as one mesh breaks
those rules at every seam. Making the seams exact would mean replacing each
one with the true intersection of its two surfaces and each corner with
their common point. Where the surfaces are nearly tangent, that moves the
seam far outside the gap, and the pieces no longer match the model.

Tolerant entities (ADR-126) are the wrong tool. They are for imported
geometry with gaps near rounding, capped at 1e-4 of the model's size, and
every operation tries to tighten them toward the exact intersection.
Raising the kernel's linear tolerance to the gap would loosen every other
check in the kernel.

## Decision

**An edge may be a glued seam.** `HalfEdge.glued` holds the seam's gap,
the same number on both halves, saved as `glued: { gap }`. Each half
keeps its own curve on its own face; the twins share their end vertices.
Nothing tightens a glued seam, and no operation reads its gap to decide
whether two things coincide. Glued seams join `planar` and
`trimmed-rail` faces.

**The validator checks the gap, and only there.** Rule 42 checks that the
gap is the same on both halves, finite, above zero and at most a tenth of
the model's diagonal; that each side lies within the gap of the other; and
that each side ends within the gap of the shared vertices. The faces' own
rules (21 for a `trimmed-rail` face, 24 for a `planar` one, 38 for the
rows that bound a `trimmed-rail` face) let a corner stand off a face, and
a row end off its corner, by the largest glued gap at that corner. Every
edge and corner away from a glued seam is checked exactly as before.

**Unfold cuts a glued seam, always.** The two sides of a glued seam can
differ in flat length by up to about the gap, so hinging across one would
lay a piece where its neighbor's edge does not fit. A glued seam is never
hinged and never folded on the page. A planar face is laid on its plane
when its corners stand off that plane by no more than the largest glued
gap at them, the same allowance the validator gives it, and a cone tip's
rows may end that far from their corners.

**Unless the caller lets it fold where both sides lay flat alike.** With
`foldGlued: { within }` (an unfold or paper-model option, in model
units), a run of glued edges between two faces may be one fold of a net
when its two flat runs match, after a rigid motion, within `within` at
every point (at equal shares of their lengths). A straight crease between
two pieces always does; a curved seam does where the surfaces either side
bend alike. The moved piece takes the least-squares rigid motion of its
run onto the placed one, the fold is checked for overlap like any other
(to within `within`), and every edge of the run is reported as a fold.
`foldGlued.shortest` leaves runs shorter than it cut, since a short hinge
holds two large pieces poorly. Without `foldGlued` a glued seam is cut, as
above. A host that cuts its pieces from a scan gets far fewer parts to cut
and glue: 13% to 29% fewer on three scans fitted with a 4 mm gap at 200 mm.

**A run is one seam.** A seam fitted to a mesh follows the mesh's
triangles, so between two pieces it is a chain of many short edges. A
paper model treats a run of glued edges between the same two faces,
through corners only those two faces meet, as one seam: one number on
each side, one row of flap tabs along the whole run, and both sides' flat
lengths with the gap. A tab that would cross its part is made shallower,
and left out if it still crosses, with the seam cut along its own curve
there. A curve kind for a whole run (a polyline or spline row) was
considered and not added: the planar side would also need a new 3D curve
kind, and numbering by run gives the same pages.

**Edits carry it.** Save and load, undo, copy and an edge split keep the
gap on both new edges; a scale multiplies it with the model.

## Consequences

- A paper model fitted to a scan can be handed to the kernel as one mesh,
  and the kernel builds its nets, seam numbers, flaps and pages.
- Modeling operations other than moving, scaling, copying and erasing are
  not a goal on a glued model yet. Validating after an edit reports a seam
  pulled past its gap.
- A load no longer gives a glued seam's two halves one shared curve
  object, as it does every other edge.

## In the code

- `packages/kernel/src/core/half-edge/GluedSeam.ts`, `packages/kernel/src/core/half-edge/GluedSeamRule.ts`
- `packages/kernel/src/core/analysis/GluedRuns.ts`
- `packages/kernel/src/core/analysis/FlatPattern.ts` (hinges), `packages/kernel/src/core/analysis/GluedFolds.ts` (glued runs that fold), `packages/kernel/src/core/analysis/PaperFlaps.ts` (tabs along a run)
