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
`2·SB − BA`. `K` defaults to DIN 6935, `k = 0.65 + ½·log₁₀(r/t)`,
`K = k/2`, held to 0 to ½: ½ from `r = 5t` up, and 0 at a sharp bend
(`r = 0`), the limit of the formula as `r` falls, so the allowance never
jumps as the radius changes. A material may state its own `kFactor`, and a
shop's bend table: rows of measured `{ degrees, radius, allowance }`. A
bend whose radius is in the table takes its allowance from it, by
straight-line interpolation in angle (the end row's past either end);
any other bend reads `kFactor`, then DIN 6935. Paper Craft's board states
K = ½. A part drawn as its outside faces can be unfolded with a material
given at the call, and its flat length comes from the bend deduction.

**D5. A fold limit, beside the bend limit.** A fold is a bend past the
material's elastic limit: it takes a set. A bend within the existing bend
limit (`MaterialSpec.bend`, `SheetStock.minBendRadius`) springs back, which
is what a curved panel is checked against. So a material states a second
radius, the smallest inside radius it folds to without cracking
(`MaterialSpec.fold`, `SheetStock.minFoldRadius`), absent for a material
that does not fold (plywood: its corners are joints between pieces). Fold
and unfold take it and report each fold tighter than it (`tightFolds`)
rather than refusing: the geometry is valid, a shop just can't make it.
About a crease's axis the limit is blended from the grain by `cos²` and
`sin²`, as `requiredBendRadius` blends the bend limit; with no grain, the
stricter. Heat is a material, not a temperature: acrylic line-bent hot is
its own entry, with its own fold radius.

**D6. Contact uses the plates.** A fold stops where two plates would pass
through each other, not where two zero-thickness faces would.

**D7. A sheet-metal part read from a file becomes a sheet.** A STEP body
whose faces are two skins a constant thickness apart, joined by bends that
are coaxial cylinder pairs, is read back into the form of D1 and D2: the
sheet is its flat pattern folded as the part is, each crease marked, plus
the material whose plate is the body (thickness, side, inside radius per
crease, K-factor from D4: the shop's `kFactor` or `bendTable` when the
host gives them as `sheets: { kFactor, bendTable }`). The part is a sheet only when that plate lies
on the file's solid, to within 2% of the thickness; otherwise it is read
as a solid as before, and the ledger says how near it came. Countersinks
and engravings stay features of a panel, placed on the flat pattern, not
faces of the sheet. Reading is on by default, and `sheets: false` leaves
it out.

**D8. Springback is a reading.** `springback(material, { degrees, radius })`
gives the angle and radius a brake forms a bend to, so that, released, it
opens to the bend as drawn; the model stays as drawn. It is the elastic
springback estimate of pure bending, `Rᵢ/R_f = 4x³ − 3x + 1`,
`x = Rᵢ·Y/(E·t)`, solved for `Rᵢ` by Newton–Raphson iteration inside a
bisection bracket, with the angle from keeping the neutral layer's length,
`θᵢ·(Rᵢ + K·t) = θ_f·(R_f + K·t)`. It needs the material's
`yieldStrength` and `elasticModulus`, so it reads metals. It is a lower
bound: an air bend springs back more, and a shop's own figures replace it.

## Consequences

- The flat pattern of a bent part is cut to the right size, and folds back
  to the part.
- The fold solver, the Fold verb and the crease marks are unchanged by
  thickness.
- A material's properties are a schema the kernel reads (thickness, bend
  and fold radii, K-factor, bend table, allowed strain, yield strength and
  modulus), not a list of named materials; presets
  belong in libraries outside the kernel.

## In the code

`packages/kernel/src/core/folding/SheetPlate.ts`, `packages/kernel/src/core/folding/BendAllowance.ts`,
`packages/kernel/src/core/folding/PlateContact.ts`, `packages/kernel/src/core/verbs/netVerb.ts`.
D7: `packages/kernel/src/core/analysis/SheetReading.ts` (the reading),
`packages/kernel/src/core/analysis/SheetFromPart.ts` (the sheet, its
material and features, and the check against the part),
`packages/kernel/src/core/folding/DenseSheet.ts` (curved panel outlines),
`packages/kernel/src/core/io/generated-import/stepBodies.ts` (`StepBody.sheet`).
