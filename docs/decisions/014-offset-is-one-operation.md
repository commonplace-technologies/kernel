# ADR-014: Offset is one operation, the same in both directions

**Status:** Accepted 2026-05-06. Extended to face sets by ADR-101 and to
bent neighbors by ADR-100.

## Context

Pushing a face out of a solid and pushing it in look like two operations:
one adds material and one removes it. An early design treated them so,
and made the inward push emit a separate cutting object. The result was
asymmetric: what an offset made depended on which way it went, and a
pocket became an object of its own that nobody had asked for.

## Decision

**1. One operation.** Offset moves the operand (a face, or a region drawn
on a face) along its outward normal by a signed distance and updates the
solid's own mesh: side walls are built between the old and new
positions, and faces are split or merged as the topology needs. Outward
grows the solid, inward shrinks it, on one code path. A typed negative
distance is the same as dragging the other way.

**2. Offset never makes a new object.** A pocket carved into a solid is
part of that solid; a hole through it is a hole in that solid. Making a
cut into an object with an identity is a separate act of the host's.
Shaping and authoring are kept apart.

**3. A whole face or a region of it.** If a region has been drawn on the
face, only the region moves, and the rest of the face stays where it was.
A whole face is the degenerate case with no remaining frame.

**4. The side is decided continuously.** While a distance is being
chosen, the side of the face it falls on is re-decided at each value, so
crossing the face plane switches cleanly between growing and carving. The
commit records only the final side.

**5. One step.** An offset is one step of the undo history, however many
times the side changed while it was being chosen.

**6. Through-cuts are topological.** An inward offset that reaches the
far side of the solid makes a tunnel: the face it exits through gains an
inner loop (ADR-006). No cutting object is made. On a void (a solid
whose material is the hole in another), a through-cut of its own wall is
refused (Q2).

**Offset the surface, not translate the face (Q1).** For a curved face or
a set of faces, "the face's normal" is not one vector. The primitive is
the offset surface: each face moves along its own normal and the result
stays joined. A single flat face moved along its normal is the simplest
case. Phase 2 is the region on a face; Phase 6 is several faces at once,
which ADR-101 settles.

## Consequences

- One law for growing and carving, and no surprise objects.
- The kernel's `offset` verb carries the operation in several modes
  (`push` for one face, `move` and `wall` for a set, `inset` and `chain`
  within a plane).

## In the code

- `packages/kernel/src/core/verbs/offsetVerb.ts`, `packages/kernel/src/core/half-edge/OffsetPlan.ts`, `packages/kernel/src/core/half-edge/OffsetWall.ts`
- [`docs/kernel/VERBS.md`](../kernel/VERBS.md) (Offset)
