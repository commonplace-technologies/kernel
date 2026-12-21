# ADR-135: Sheet thickness: the sheet stays the mechanism, the plate is read from it

**Status:** Accepted 2026-11-25.

## Context

Nothing in folding or unfolding knew thickness. A sheet is a set of flat
faces ([ADR-123](123-rigid-folding.md)), and Fold and unfold treated it as
having none. Three things followed that a person making a real part would
call wrong: folded flat, two layers coincided, where a 3 mm plate cannot;
the flat pattern was the wrong size, because material bends round a radius
and takes the bend allowance in the flat, not the sum of the outside
dimensions; and there was no plate at all.

Two physical models cover nearly every case, and the literature treats
them separately:

- **Bent material** (sheet metal, card, scored board): one plate, each fold
  a cylindrical bend of inside radius `r ≥ 0`, with length kept on the
  neutral layer at `K·t` from the inside skin. Bends do not meet at an
  interior vertex; a real part has a relief cut there.
- **Hinged panels** (thick origami, folding panels, deployable
  structures): rigid plates joined by hinges, no length gained or lost,
  interior vertices normal. The question is where the hinge axis sits and
  how the plates are trimmed so they fold without colliding (Tachi, 2011).

## Decision

**D1. The sheet stays a sheet; thickness is a reading of it.** The faces
remain zero-thickness and remain what the fold solver moves. A thick sheet
is a sheet plus a material: `thickness`, `side` (where the faces sit in
the plate), `joint` (`bend` or `hinge`), `radius` and `kFactor`, the last
three settable per crease. Everything thickness changes (where the plates
are, whether they collide, how long the flat pattern is, what the solid
is) is derived from the folded sheet and the material, on demand, and never
stored. A rigid fold of a thick sheet is still an exact isometry of the
zero-thickness sheet.

**D2. A bend: the sheet is the flat pattern, folded thin.** Flat, the sheet
is the flat pattern exactly, each crease the center line of the band the
bend will take. Folded, each panel's plate is moved across the crease by a
closed-form translation, and the bend band is a cylindrical sector: ruled
faces between arcs, all existing exact kinds. A bend may not meet an
interior vertex; that crease is refused (`bend-at-vertex`), with the advice
to make it a hinge.

**D3. A hinge: the sheet is the hinge layer.** The plates follow the
panels with no translation and no allowance, so the zero-thickness
mechanism is the thick one, interior vertices included. Plates are trimmed
so they can fold to a stated angle without colliding.

**D4. Bend allowance and flat length** use the standard formulas:
`BA = θ·(r + K·t)`, setback `(r + d)·tan(θ/2)`, and bend deduction
`2·SB − BA`. `K` defaults to DIN 6935 for `0 < r/t < 5`, and ½ otherwise.
A part drawn as its outside faces can be unfolded with a material given at
the call, and its flat length comes from the bend deduction.

**D6. Contact uses the plates.** A fold stops where two plates would pass
through each other, not where two zero-thickness faces would.

## Consequences

- The flat pattern of a bent part is cut to the right size, and folds back
  to the part.
- The fold solver, the Fold verb and the crease marks are unchanged by
  thickness.
- A material's properties are a schema the kernel reads (thickness, bend
  radius, K-factor, allowed strain), not a list of named materials; presets
  belong in libraries outside the kernel.

## In the code

`packages/kernel/src/core/folding/SheetPlate.ts`, `packages/kernel/src/core/folding/BendAllowance.ts`,
`packages/kernel/src/core/folding/PlateContact.ts`, `packages/kernel/src/core/verbs/netVerb.ts`.
