# ADR-310: A coincidence a Boolean decided stays decided until the faces part past a wider band

**Status:** Proposed, 19 December 2026, for the owner's review. The owner
chose this direction on 19 December 2026 (geometry, not names only) and
asked that the release band be a setting the host can tune. Amends
ADR-309. Built behind this record: the alias classes, their release band,
the no-creep bound, and the snap before a Boolean; the setting's public
name waits on the owner.

## Context

ADR-309 decides each coincidence once per Boolean, from the operands as
they are. The decision is stateless: two flat faces whose planes lie
within the weld are one plane; past it they are two. A pair whose gap
sits near the weld can flip between edits, and the result flips with it:
one flat top after one edit, a step a weld or two tall after the next.

Carrier-based naming (Rockwood, December 2026) asks the same of names: a
coincidence, once recorded, is released only beyond a wider band, the way
a Schmitt trigger holds its state between two thresholds. The kernel
already keeps history-dependent saved state of this kind: ADR-126's local
tolerances grow, are saved, and are read by later Booleans (Jackson
1995). ADR-304 (same edit on the same model, same result) holds as long
as the state is part of the model.

## Decision

**D1. What is recorded.** Every flat face lies on a plane carrier (the
naming work's carrier table, saved with the model). Two live plane
carriers within the weld of one another, facing either way, join one
*alias class*. A class is saved as each member's `alias`: the id of its
root, the eldest member, whose plane the others are held to. Flat faces
only; curved carriers wait for the naming work's later phases.

**D2. Join and release.** A pair joins at the weld. A pair already in one
class stays in it until its gap to the root's plane exceeds the release
band: the weld times a ratio the host can set (`aliasHoldRatio`, default 2, a starting
point, not measured). Both are read at the model's weld: the weld the
host set, else the default ratio times the model's size. Not an
operation's own scoped weld, which follows the operand and changes from
one edit to the next: a class joined at one band and read at another
would let go at random. Classes are settled after every edit, when the
carriers are, so release is a function of the model.

**D3. The Boolean snaps.** Before a Boolean, each vertex of a face in a
class of two or more moves the least distance that puts it on every
class plane its faces lie in: its projection onto one plane, or the
nearest point on the meet of two or three (solved from their normals'
Gram matrix by Gaussian elimination). A vertex that would move farther
than the release band, or whose planes do not meet near it, stays; so
does every vertex of a face with a curved edge. The older face's plane
wins, as the older face keeps its id in a merge. Both operands snap (the
other on a copy: it is read, never changed), so the answer does not
depend on which one is edited. The snap runs when a class holds a
member off its plane by more than the resolution of the model's size (a
thousandth of the weld), and moves no vertex by less: a member inside
the weld snaps too, since a rigid move of the model can bring it there
from past the weld, and the answer must not depend on where the model
stands; rounding moves nothing (amended 20 December 2026).

**D4. No creep.** A class's spread (its members' offsets from the root's
plane, on both sides) never exceeds the release band. A member that
would widen it past that leaves the class, alone, farthest first; two
classes whose union would span more do not join. Chained aliases cannot
walk a plane away by small steps.

**D5. Contradiction.** A sticky coincidence wider than a near value
(ADR-309 D3) refuses with `coincidence-contradicts`, as today.

**D6. What carries it.** Save and load (an additive field; files without
it load as today), undo and redo, and the corpus regression record. A
ghost carrier (its faces erased) belongs to no class. A copy does not
inherit its source's classes: it is a new placement.

**D7. Touching solids.** Solids that only touch stay apart (ADR-110 as
amended 2026-12-19, D7 and D8). Their coplanar faces can still share a class, so a later
Boolean between them reads it.

## Consequences

- Two models with the same geometry and different histories can give
  different Boolean results, by at most the release band. ADR-304 holds:
  the class is part of the model.
- A step the user meant, between faces once aliased, is flattened by the
  next Boolean until it is wider than the release band. On a 300 m site
  with a 0.4 mm weld that is up to about 0.8 mm.
- Names follow the classes: a name on one member resolves on every live
  member, so a pair that drifts inside the release band keeps answering
  to one another's names.
- The corpus record and fuzz save classes with operands.

## Tests

Rockwood's test 7 with drifting offsets
(`tests/core/integration/sticky-coincidence.test.ts`): two solids touching
along an edge, tops half a weld apart, joined; one top pushed 1.2 welds
further, 1.7 welds apart. The names still alias and the next Boolean
(a slab laid over both) meets both tops as one plane. The same 1.7 welds
reached without the join name as two planes, and the slab leaves the
lower top where it is. Pushed past twice the weld, the pair lets go. The
class rules (join, release, no creep, a root that is gone, facing planes,
save) are tested on the class table alone.

## Open for the owner

- Whether 2 is the right default: no corpus measurement yet.
