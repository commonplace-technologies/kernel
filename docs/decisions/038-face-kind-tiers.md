# ADR-038: Face kinds in two tiers

**Status:** Accepted 2026-05-12. The tangent developable was placed in
the first tier the same day. The save rule was settled 2026-10-16.

## Context

ADR-002 admits a small set of exact face kinds. Some of them are what
the kernel is for: paper surfaces that a designer makes and a fabricator
cuts from flat stock. Others are there so that imported geometry can be
carried exactly: doubly curved patches and NURBS surfaces from other
systems. Treating the two groups alike would make the import kinds look
like a design vocabulary they are not.

## Decision

Every face kind has a tier.

**Tier 1, primary.** The four foundational developable types of
Shelden's taxonomy:

- `planar`: the plane.
- `ruled` (and its n-sided form, `ruled-chain`): cylinders and cones, and
  twisted ruled faces, told apart by their rulings at analysis time.
- `developable-bezier`: the designed curved panel (ADR-009).
- `tangent-developable`: the surface of a curve's tangent lines
  (ADR-031), the type that makes twisting strips.

**Tier 2, fallback.** Admitted, fully dispatched, tested, and arriving
by import rather than by drawing:

- `rational-bezier-bicubic-patch`: a doubly curved patch.
- `nurbs-surface-bicubic`: a NURBS surface.

Kinds that are regions of another kind's surface take that kind's tier:
`host-patch` and `trimmed-rail` lie on a Tier 1 rail pair; a
`trimmed-patch` has the tier of the patch it cuts. The tier table is
exhaustive over the kinds, so a new kind does not compile until it is
given a tier.

**What the tier drives.**

- **Edits.** When an edit would break a Tier 1 face's invariant, ADR-043
  proposes a Tier 1 kind first. A Tier 1 face is never turned into a
  Tier 2 face silently.
- **Saving.** Every face is always written in full. A document that holds
  a Tier 2 face is stamped `kernel-advanced`; the stamp says so and
  drops nothing.
- **Documentation.** The guides describe Tier 1. Tier 2 is described as
  what import brings in.

**What this is not.** Not a deprecation: Tier 2 kinds are carried
exactly and stay. Not a freeze: a kind can be promoted when a workflow
needs it. Demoting a Tier 1 kind needs its own record.

## Consequences

- The design vocabulary stays paper, and the kernel still reads what
  other systems write.
- ADR-134 holds the line from the other side: an imported cylinder or
  cone is recognized as a Tier 1 kind, not added as a new one.

## In the code

- `packages/kernel/src/core/half-edge/FaceKindTier.ts`
- `packages/kernel/src/core/half-edge/FaceSurface.ts`
