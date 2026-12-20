/**
 * ADR-018 Phase 1 — `arbOpSequence`: a fast-check arbitrary that
 * yields a fuzz sequence weighted across an alphabet.
 *
 * Each step picks an op via `fc.oneof(weight: w, arbArgs)` per op,
 * where `w` is the op's `weight` field. fast-check then composes the
 * per-step arbitraries into a sequence-level arbitrary that shrinks
 * by:
 *   - Reducing sequence length (drops trailing items first).
 *   - Shrinking each item's args independently (indices toward 0,
 *     coordinates toward 0).
 *
 * Result: a failed seed minimizes to the shortest prefix + smallest
 * args that still trigger the failure — exactly the corpus-friendly
 * shape.
 */
import * as fc from 'fast-check';
import type { FuzzOp } from '../FuzzOp';
import type { FuzzSequenceItem } from '../GeometricFuzzer';

/**
 * Build an `fc.Arbitrary<FuzzSequenceItem[]>` that emits sequences
 * of length `[minLength, maxLength]` from the given alphabet, with
 * each step's op chosen by weight.
 *
 * The default `[1, 30]` length matches the plan's "up to 30 ops per
 * family per seed" budget — enough surface to provoke L2 ops on
 * accumulated L1 stock without ballooning shrink time.
 * @internal
 */
export function arbOpSequence(
    alphabet: FuzzOp[],
    {
        minLength = 1,
        maxLength = 30,
    }: { minLength?: number; maxLength?: number } = {},
): fc.Arbitrary<FuzzSequenceItem[]> {
    if (alphabet.length === 0) {
        throw new Error('arbOpSequence: alphabet must be non-empty');
    }

    // Per-op arbitrary that wraps `arbArgs` with the op name. The
    // op name is fixed per branch — fast-check picks the branch via
    // `fc.oneof` with explicit weights.
    const branches = alphabet.map((op) => ({
        weight: Math.max(1, op.weight),
        arbitrary: op.arbArgs.map((args): FuzzSequenceItem => ({
            opName: op.name,
            args,
        })),
    }));
    const arbItem = fc.oneof(...branches);

    return fc.array(arbItem, { minLength, maxLength });
}
