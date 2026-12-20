# ADR-041: Tolerances are named, in one place, and counted

**Status:** Accepted 2026-05-12. Each tolerance tagged with its dimension
by [ADR-083](083-exact-predicates-and-scale-relative-tolerances.md)
(2026-07-24); restated 2026-10-19 as a small basis of quanta that every
other tolerance derives from.

## Context

Tolerance literals were scattered across about forty files. Similar
decisions had independently picked the same number (`1e-9` here, `1e-12`
there), and nothing said what each one gated. A reader who wanted the
kernel's error budget had to walk every file, and an audit found some
values were simply wrong: one admitted non-developable surfaces as
developable at high degree.

## Decision

1. **One source.** Kernel tolerances are defined in one place: a basis of
   quanta (`packages/kernel/src/core/math/tolerances/basis.ts`), in the manner of
   OpenCASCADE's `Confusion`, `Angular` and `Approximation`, plus named
   multiples of them, each with its reason (`KernelTolerances.ts` and the
   modules beside the basis). Linear resolution is relative to the size of
   what is being edited; fitted and sampled quantities get a looser band;
   dimensionless quantities (parameters, angles, ratios) have their own.
2. **Each tolerance says what it measures:** a length, an area, a volume,
   or a pure number. A length scales with the operand's size, an area with
   its square, a volume with its cube
   ([ADR-083](083-exact-predicates-and-scale-relative-tolerances.md)).
3. **A ratchet counts the rest.** A lint counts raw tolerance literals in
   kernel code; the count may fall but not rise without a reason recorded
   beside it (`eslint-rules/tolerance-literals.json`).
4. **Moving a value is a decision.** Every entry equals, to the bit, the
   literal it replaced. Changing one changes results, so it needs its own
   evidence.
5. **Out of scope:** tolerances that belong to the application (snap
   radius, pick aperture), export precision, and the user-facing join
   distance, which a host may set.

## Consequences

- The question "how close is the same" has one answer per kind of
  quantity, and one place to read it.
- An audit of the error budget is one file, not forty.
- Some tolerances are still starting points calibrated on use, and are
  listed as owed a measurement. The Boolean tessellation band, for one,
  became relative to the operands below one unit when public CAD corpora
  showed the absolute value was wrong for small parts.

## In the code

`packages/kernel/src/core/math/tolerances/`, `packages/kernel/src/core/math/KernelTolerances.ts`,
`packages/kernel/src/core/ToleranceModel.ts`, `eslint-rules/tolerance-literals.mjs`.
