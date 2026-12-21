# ADR-018: Geometric fuzzing is the kernel's main quality discipline

**Status:** Proposed 2026-04-29; accepted in phases 2026-05-07 to
2026-05-11. Extended since with verb soaks, fold soaks and a long-running
hunt.

## Context

The kernel's invariants live in the validator: twins are paired, loops
close, surfaces are well formed, the Euler–Poincaré count holds, and so
on, one numbered rule each. Each feature arrives with unit tests of the
construction it was written for. But the bugs that matter come from two
correct features interacting: a hole beside a curved wall, a fold next to
a cut, a push into a solid that touches another. The number of such
interactions grows with the square of the number of features, and nobody
writes all of those tests by hand.

## Decision

1. **Sequenced invariant fuzzing.** Fuzzers drive the kernel through
   random sequences of operations and assert that the validator finds
   nothing after every step. The validator is the oracle.
2. **A failure has two outcomes, both useful.** Either the kernel has a
   bug (fix it and commit the shrunken sequence as a regression), or the
   validator missed an invariant (strengthen the rule).
3. **The alphabet is layered:** Euler operators, then constructors (split,
   extrude, merge, punch a hole), then each surface kind, then
   composition of solids. Later layers are biased toward configurations
   known to be hard: coincident faces, slivers, near tangency.
4. **Reproducers are committed.** Property-based shrinking (`fast-check`)
   reduces a failure to a minimal sequence, which is saved as a fixture
   under `tests/core/tests/fuzz/corpus/` and replayed on every run.
5. **Determinism is required.** Every run is seeded. The pull-request gate
   runs a fixed seed budget; flaky fuzzing is worse than none. Long soaks
   run separately, every night, and do not gate merges.
6. **Beyond the validator.** Metamorphic checks compare an operation with
   itself under a change that should not matter (move both operands
   rigidly, or nudge an input across a tolerance boundary) and compare measured
   volume, area and flatness against independent computations.

## Consequences

- The question "is this feature done" has a mechanical part: its fuzzer
  passes its seed budget, and every failure it found is fixed or pinned.
- Known failures are listed, not hidden. Each limitation in
  [`docs/limitations/`](../limitations/README.md) has a regression test
  that passes while the guard holds, or is marked as an expected failure
  while the bug is alive.
- Fuzzing costs CPU time every night, and its finds arrive as a queue of
  work, not on a schedule.

## In the code

`tests/core/tests/fuzz/` (the sequence fuzzer, `corpus/`, `verb-soak/`,
`fold-soak/`, and `hunt/`); `npm run fuzz`, `npm run fuzz:soak`,
`npm run fuzz:verbs`, `npm run fuzz:hunt`.
