# ADR-100: A bent face re-solves its neighbors

**Status:** Accepted 2026-10-16; Phases 2 and 3 built 2026-10-17. The
third answer, fold, added 2026-10-19.

## Context

Moving a vertex, an edge or a face of a solid moves some corners of the
faces around it and not others. A flat face with some corners moved is
generally no longer flat. Accepting the stretched geometry leaves a face
that says it is flat and is not; triangulating it silently fills the
model with faces nobody drew.

## Decision

**D1. A bend is answered, never triangulated.** When a move, rotate or
scale bends a face, the kernel finds new positions such that the moved
vertices land exactly on their targets, every face keeps its class (flat
stays flat, a curved face keeps its surface), faces outside the solve
keep their planes exactly, the topology changes only by a named Euler
operator, and among the solutions the one that changes the model least is
chosen, deterministically. If there is none, the edit is refused with a
typed reason. The answer is one of three, chosen by the caller
(`bend: 'twist' | 'flat' | 'fold'`):

| Answer | The bent face | Everything else |
|---|---|---|
| Twist | A flat quad becomes a ruled face; a straight-edged face with more corners becomes an n-sided ruled face (`ruled-chain`), on the pair of end rulings that twists least. | Unchanged. |
| Keep flat | Stays flat, on a new plane. | The neighbors lean. |
| Fold | Split along soft creases into flat pieces. | Only the moved vertices move. |

A twisted quad whose surface would turn over (two of its corners facing
opposite ways) is creased instead. A fold uses the fewest creases, and for
a quad with one corner moved, the diagonal that leaves the far triangle
where it was.

**D2. What is held is the geometric class.** A face counts as flat when
it is flat before the edit, whatever its kind says: a box side stored on
its rails is still a flat face.

**D3. Planes are the unknowns, vertices are derived.** For flat faces
the natural unknowns are planes. Faces whose every vertex moves are
carried; faces with some corners moved are free; the rest are held. Each
free plane passes through its moved corners and otherwise moves as little
as possible, measured as the squared distance its other corners leave the
old plane: a closed-form linear least-squares fit, with no iteration. A
vertex where three planes meet is their intersection; where fewer meet,
the least-norm solution in their span.

**D4. Topology events are refused or made by name.** A face that would
turn over, an edge that would cross itself, or planes that meet
ill-conditioned are refused, typed, before any step is built. A corner of
four faces that can no longer be one point is split into two corners
joined by a new edge (make edge and vertex); an edge that shrinks to
nothing has its ends made one (kill edge and vertex). The validator gate
(ADR-300) stays the backstop.

**D5. Curved neighbors are held.** A curved face beside the bend keeps its
surface and its vertices; if holding it makes the solve infeasible, the
edit is refused `curved-neighbor`. Holes and wires on a free flat face
ride its plane, carried by the least rotation from the old plane to the
new one.

**D6. The preview is the solve.** A host previewing the edit (a dry run,
ADR-300) gets the solved geometry, not the stretched one.

## Consequences

- No face keeps a kind it no longer has, and no triangulation appears
  that nobody asked for.
- The same solver, with a target plane per face, serves face-set offsets
  (ADR-101).

## In the code

- `packages/kernel/src/core/half-edge/BendResolve.ts`, `packages/kernel/src/core/half-edge/PlaneResolve.ts`, `packages/kernel/src/core/half-edge/FoldBend.ts`
- `packages/kernel/src/core/verbs/transformEntitiesVerb.ts`
