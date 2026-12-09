# ADR-134: Imported cylinders and cones are recognized, not added as new face kinds

**Status:** Accepted 2026-11-24 ("recognize, don't add"). Answers an
independent engineering review's recommendation to add first-class
`Cylinder` and `Cone` surface kinds.

## Context

The kernel has no `cylinder` or `cone` face kind, and does not need one to
be exact. A cylinder or cone wall is a `ruled` face between two circular
rails ([ADR-002](002-every-face-has-an-exact-surface.md)); once something
cuts it, it is a `trimmed-rail`. Both are exact, both are offset and carved
by the exact Boolean, and a recognizer already identifies a rail pair that
is a circular cylinder or cone and evaluates it in closed form.

The review observed real costs. STEP import read a cylinder face as a ruled
face only in its simplest shape (no holes, square ends, no rim shared with
another curved face); every other cylinder or cone came in as a trimmed
NURBS patch, which was slower to operate on, read as doubly curved by the
buildability check, and exported as a B-spline rather than a cylinder.

A new face kind is expensive. A kind is a key that every exhaustive switch
must handle; the existing kinds are each named in between forty and a
hundred and thirty source files. Two more kinds, behaving like `ruled`
everywhere they are cut, offset, imprinted, tessellated, saved and
validated, would touch something like a hundred files each, and the kernel
would hold one surface two ways: every cylinder a person draws would still
be `ruled`. Every pairwise intersection
([ADR-108](108-every-pair-intersects-exactly.md)) would gain rows.

## Decision

**Keep the vocabulary. Get the benefits by recognition, not by
representation.**

**D1.** An imported face on a cylindrical or conical surface becomes the
kernel's ruled face on the two circles that bound its extent, cut by the
face's loops as a `trimmed-rail`, whenever it lies on one. Holes, oblique
trims and shared rims no longer send it to a NURBS patch.

**D2.** One recognizer answers "is this face a circular cylinder or cone,
and what are its axis, radius and half-angle". STEP export, the
developability check, unfold, mass properties, the Boolean and
tessellation all read it; none re-derives the fact from samples.

**D3.** STEP export writes `CYLINDRICAL_SURFACE` and `CONICAL_SURFACE` for
any face the recognizer accepts, so a file the kernel writes reads back to
the same faces.

**D4.** A new kind only if a measurement says recognition is not enough:
faces in the public corpora that cannot be offset, carved or exported
exactly because of their representation, with counts. Not before.

## Consequences

- Imported cylinders and cones become first-class in behavior without
  becoming a second representation.
- The same rule applies to any future request for a face kind: first show
  that recognition on the existing kinds fails, with numbers.
- Faces that cannot be held this way (an elliptic cylinder whose trims span
  more than one turn, a cone face containing its apex) stay patches, and
  the import ledger says why.

## In the code

`src/core/math/RailPairCircular.ts`, `src/core/half-edge/FaceKindTier.ts`,
and the STEP reader and writer in `src/core/io/step/`.
