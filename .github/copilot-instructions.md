# Review instructions

This repository is a geometry kernel: a half-edge mesh with topological
operations, exact and mesh Booleans, NURBS curves and surfaces, and STEP
reading and writing. Lint, type checks, house style, American spelling and
the public-text check all run in CI, so do not comment on formatting,
naming, wording or style.

Comment only on what can change a result:

- **Correctness.** Wrong geometry or topology, an off-by-one in a loop or
  ring walk, a missed case (degenerate, coincident, collinear, coplanar,
  zero-length, empty input), a broken invariant, or an error swallowed
  where the operation should refuse.
- **Mesh invariants.** After an edit, twins must pair, face loops must
  close, the ring of edges around each vertex must close, and the
  Euler–Poincaré count must hold. A walk around a vertex must use the
  stored ring, not `h.twin.next` or `h.prev.twin`.
- **Tolerances.** A distance or angle that decides whether two things
  coincide must come from the tolerance basis
  (`packages/kernel/src/core/math/tolerances/`), never from a new literal such as `1e-9`.
- **Refusals.** An operation that cannot produce a valid result must
  refuse with a stated reason and leave the model unchanged. Flag any path
  that returns a partial or invalid model instead.
- **Public API.** Flag any change to what `packages/kernel/src/kernel/` exports, and any
  public type that exposes a mutable internal.
- **Tests.** A fix needs a test that fails without it. Flag a change to
  behavior with no test, and a test that cannot fail.
- **Performance.** Flag work that grows faster than linear in the size of
  the model on a path that runs per edit.

If you find nothing of this kind, say so in one line rather than offering
suggestions.
