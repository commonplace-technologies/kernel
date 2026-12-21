# ADR-027: Loft rules each side between paired profile edges, or refuses

**Status:** Accepted 2026-05-11 (two profiles); guide rails, several
profiles and curved profiles built through October 2026.

## Context

A loft skins a solid between profiles. Its hard question is
correspondence: which part of one profile meets which part of the next.
Getting it silently wrong (reading a curved edge as its chord, pairing
corners that twist the walls) gives a valid solid of the wrong shape.

## Decision

- **L1. Two profiles.** A source face and a target profile; the sides are
  ruled faces between paired edges, the source the bottom cap and the
  target the top.
- **L2. Different corner counts.** Points are added on the sparser
  profile's edges, each a fixed fraction of the way along its edge, so
  the rulings pair up. The fractions are recorded, so a later edit of a
  profile corner moves its added points with it.
- **L4. Guide rails.** Loose edges (lines, arcs, ellipses, Béziers)
  running from a corner of the first profile through the matching corner
  of each profile to the last steer the sides between them.
- **L5. Several profiles** in sequence.
- **Curved profiles.** Profiles whose edges pair one to one are lofted
  with each side ruled between the paired edges, curved edges included,
  and the top keeps the target's own curves. Anything that cannot be
  paired is refused with the model untouched, never read as chords.

A side between profiles turned against each other twists, and is not
paper; the verb says so in a notice (ADR-302).

## Consequences

- A loft is exact where its correspondence is exact, and refuses where it
  is not.
- Automatic correspondence between profiles of different shapes beyond
  added points is not attempted.

## In the code

- `packages/kernel/src/core/half-edge/Loft.ts`, `packages/kernel/src/core/half-edge/LoftBetweenEdges.ts`, `packages/kernel/src/core/half-edge/LoftResample.ts`
- `packages/kernel/src/core/half-edge/LoftRails.ts`, `packages/kernel/src/core/half-edge/LoftRailMath.ts`
