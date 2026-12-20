# ADR-304: The same edit on the same model gives the same result

**Status:** Accepted. Held by tests since May 2026; stated as a rule for
the first release.

## Context

A kernel that answers differently on two runs of the same input cannot be
tested, cannot be debugged from a bug report, and gives a host previews
that disagree with their commits. Three habits make a geometric kernel
nondeterministic: drawing random numbers (a random ray direction for an
inside/outside test, a random splitting plane), letting the result depend
on how identifiers happen to sort, and iterating containments whose order
is not defined.

## Decision

**No random draws in a decision.** The kernel never calls a random
number generator to decide geometry or topology. Where a method needs a
direction to try, the directions are fixed: the classification of a point
as inside or outside a solid by ray parity tries, in order, sixteen fixed
points of a spherical Fibonacci lattice, turned away from every coordinate
axis and face diagonal.

**Ids name; they do not order.** An entity id is a process tag drawn once
from the platform's cryptographic random source, then a counter. Ids are
unique, and they differ between sessions. Nothing the kernel decides
depends on how ids sort: where an algorithm needs an order (which face to
visit first, which face a refusal names), it uses the mesh's own order,
the order entities were made in, which a save and load preserve
(ADR-301). A test moves ids around and checks that the answer does not
move.

**Same path, same answer.** A dry run and a commit run the same code on
the same input (ADR-300), so they give the same result, and the ids the
dry run reports are the ids the commit will draw, provided nothing else
draws an id in between. Iterative solvers start from the same state,
visit in the same order and stop after a fixed number of steps or at a
fixed tolerance.

**Randomness is for tests, and it is seeded.** Fuzzers and metamorphic
checks draw from a seeded generator (mulberry32), so a failure is
reported with the seed that reproduces it, and a replay with that seed
fails the same way.

## Consequences

- A bug report with a model and an edit is a reproduction.
- Results can still differ between platforms where their floating-point
  library functions round differently. Decisions that must not differ go
  through exact predicates (ADR-083).
- Two sessions that build the same model give it different ids. A host
  that needs to match entities across sessions matches them by what they
  are, not by id.

## In the code

- `packages/kernel/src/core/half-edge/EntityId.ts`
- `packages/kernel/src/core/half-edge/ExactSolidClassify.ts` (the fixed directions)
- `packages/kernel/src/core/half-edge/BendResolve.idOrder.test.ts`
