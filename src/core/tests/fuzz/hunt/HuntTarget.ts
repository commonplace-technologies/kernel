/**
 * The fuzz hunt's contract with a fuzzer (`README.md` beside this file).
 *
 * The hunt (`hunt.test.ts`, run by `.github/workflows/fuzz-hunt.yml`) draws
 * many cases from each registered target, runs every one, and sorts every
 * failure into a root-cause bucket (`signature.ts`) instead of stopping at
 * the first. It then shrinks one case per bucket (`shrink.ts`) and writes a
 * guard test for it (`scripts/fuzz-hunt/triage.mjs`).
 *
 * A target is any fuzzer that can (1) draw a case from a fast-check
 * arbitrary and (2) run that case deterministically, returning what went
 * wrong instead of throwing. The case is plain JSON, and the parameters it
 * runs with (positions, sizes, turns, jitter, indices) are in it as
 * numbers, so the shrinker can drop steps and simplify numbers without
 * knowing what the steps mean.
 */
import type * as fc from 'fast-check';

/**
 * How bad a finding is, which sets how it is handled (plan item 2, "Launch
 * stability"): a wrong result, an invalid mesh or a crash is fixed at once
 * through the normal fix lanes; a clean typed refusal waits for a batch.
 * @internal
 */
export type HuntSeverity = 'wrong-result' | 'invalid' | 'crash' | 'refusal';

/**
 * Which engine a Boolean-like step took, when the target knows it. Read
 * from the stack when the target does not say (`signature.ts`).
 * @internal
 */
export type HuntEngine = 'exact' | 'bsp' | 'composer' | 'mesh';

/**
 * One failure of one case. `run` returns it; it never throws for a finding.
 * @internal
 */
export interface HuntFailure {
    /** The target's own failure kind, e.g. `apply-threw`, `invariant-violation`, `volume-mismatch`. */
    kind: string;
    /** Index of the failing step in the case's steps. */
    step: number;
    /** The failing step's operation or verb name. */
    op: string;
    /** The messages: validator errors, or the one thrown message. */
    errors: string[];
    /** A typed refusal code (`bake/unsupported-input`), when the failure carries one. */
    code?: string;
    /** The validator rule that fired, when the target can name it. */
    rule?: string;
    /** The thrown error's stack, when the step threw. */
    stack?: string;
    /** The engine path, when the target knows it. */
    engine?: HuntEngine;
    severity: HuntSeverity;
}

/**
 * A fuzzer the hunt can drive.
 * @internal
 */
export interface HuntTarget<Case = unknown> {
    /** Stable name, used in bucket records, guard files and `FUZZ_HUNT_TARGETS`. */
    name: string;
    /** Loads what the target needs before its first case (lazy kernel parts). */
    setup?(): Promise<void>;
    /** The case generator. The hunt samples it with a new seed per batch. */
    arbitrary(): fc.Arbitrary<Case>;
    /**
     * Runs one case from scratch and returns its failure, or null when it
     * ran clean. Deterministic: the same case gives the same answer on
     * every machine. Must not depend on state left by an earlier case.
     */
    run(c: Case): HuntFailure | null | Promise<HuntFailure | null>;
}
