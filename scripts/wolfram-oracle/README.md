# Wolfram oracle

Reference values for the geometry kernel, computed in Wolfram Language at
40 to 80 digits (or in exact rational arithmetic) and checked in as
fixtures, so the tests that read them run without Wolfram. Wolfram is a
verification tool here, never a dependency of the app or of CI.

| Script | Fixture | Test |
|---|---|---|
| `ellipse.wl` | `packages/kernel/src/core/math/oracle/ellipse.wolfram.json` | `packages/kernel/src/core/math/oracle/EllipseMath.wolfram.test.ts` |
| `conics.wl` | `packages/kernel/src/core/math/oracle/conics.wolfram.json` | `packages/kernel/src/core/math/oracle/CurveIntersection.wolfram.test.ts` |
| `predicates.wl` | `packages/kernel/src/core/math/oracle/predicates.wolfram.json` | `packages/kernel/src/core/math/oracle/ExactPredicates.wolfram.test.ts` |

Rules the scripts keep:

- **The reference never comes from the code under test.** A length is the
  arc-length integral, a crossing a real root of a polynomial, a sign the
  exact determinant of the doubles; none reuses the kernel's formula.
- **Inputs are the doubles the test builds.** Dyadic rationals, or a
  decimal read as the machine number (`SetPrecision[17.3, Infinity]` is
  the double JavaScript parses `17.3` to; the predicates test checks two).
- **Results are rounded once**, to 20 digits in the JSON, which a parse
  rounds to the nearest double.

`predicates.py` recomputes the predicates fixture's four grids in exact
rational arithmetic with Python's `fractions`, without Wolfram, and
checks them against the fixture (`python3 scripts/wolfram-oracle/predicates.py`):
an independent second derivation of those signs. The fixtures hold
numbers only: values and signs that the scripts here compute from their
stated inputs, no Wolfram code or data.

To regenerate a fixture, run its script with `wolframscript -file` (or
paste it into a notebook) and replace the
fixture's cases, pairs or grids with what it prints. `ellipse.wl` prints
the cases picked by `which` (all by default), so a long run can be done
in parts. Changing a fixture's inputs means re-running its script; a
test bound is the kernel's accuracy, so it moves only with the kernel.
