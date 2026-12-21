/**
 * ADR-018 Phase 2 — noise-floor telemetry.
 *
 * Counts unique failure signatures observed during a fuzz run so the
 * harness can answer the question ADR-018 §"Implementation path"
 * raises:
 *
 *   > Noise-floor telemetry surfaces when the random fuzzer has
 *   > saturated its current alphabet — that's the signal Phase 3 is
 *   > worth standing up.
 *
 * A failure signature is the tuple `(kind, opName, errorPrefix)` where
 * `errorPrefix` is the first 80 chars of the first error message
 * (after stripping numeric IDs and floating-point noise). Two seeds
 * that hit the same signature aren't independent finds — fast-check
 * is shrinking toward the same minimal reproducer in both cases.
 *
 * Usage from a test:
 *
 * ```ts
 * const telemetry = new FuzzTelemetry();
 * fc.assert(fc.property(arb, (seq) => {
 *   const result = runSequence(...);
 *   if (result.failure) telemetry.observe(result.failure);
 *   return result.failure === null;
 * }));
 * console.log(telemetry.report());
 * ```
 *
 * The telemetry is intentionally per-run, not persisted across runs.
 * Cross-run noise floor is the corpus's job — when fast-check seeds
 * stop producing new signatures and the corpus stops growing on soak
 * runs, the random alphabet has saturated.
 */
import { ENTITY_ID_PATTERN } from '../../../../packages/kernel/src/core/half-edge/EntityId';
import type { FuzzFailure } from './GeometricFuzzer';

/**
 * Canonicalized key for a failure signature. Two failures hashing to
 * the same key are treated as "the same finding."
 *
 * The error message is normalized by:
 *   - Truncating to 80 chars (longer messages tend to include
 *     instance-specific details)
 *   - Replacing numeric runs with `<n>` so float values don't
 *     fragment identical failures
 *   - Replacing UUIDs (8-4-4-4-12 hex pattern) with `<uuid>`
 * @internal
 */
function failureSignature(failure: FuzzFailure): string {
    const firstError = failure.errors[0] ?? '';
    const normalized = firstError
        .replace(
            /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g,
            '<uuid>',
        )
        .replace(ENTITY_ID_PATTERN, '<uuid>')
        .replace(/-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/g, '<n>')
        .slice(0, 80);
    return `${failure.kind}|${failure.opName}|${normalized}`;
}

/**
 * Per-run telemetry collector. Counts signatures, records the seed
 * index at which each one was first observed, and reports a
 * saturation-floor estimate at the end of a run.
 * @internal
 */
export class FuzzTelemetry {
    private signatures = new Map<
        string,
        { count: number; firstFailure: FuzzFailure; firstSeenAtSeed: number }
    >();
    private totalSeeds = 0;
    private failingSeeds = 0;

    /** Increment seed count (call once per fc.property invocation). */
    recordSeed(): void {
        this.totalSeeds++;
    }

    /** Record a failure observed during a seed's run. */
    observe(failure: FuzzFailure): void {
        this.failingSeeds++;
        const sig = failureSignature(failure);
        const existing = this.signatures.get(sig);
        if (existing) {
            existing.count++;
        } else {
            this.signatures.set(sig, {
                count: 1,
                firstFailure: failure,
                firstSeenAtSeed: this.totalSeeds,
            });
        }
    }

    /**
     * Returns true when the run has hit its noise floor: at least
     * `minSeeds` seeds have run AND the unique-signature density is
     * low enough that the random walk is mostly replaying the same
     * failures.
     *
     * Light-weight estimator — for the precise version (CGAL-style
     * empirical noise-floor decay), see
     * plan 018. This implementation
     * returns true when fewer than 5% of seeds produced a fresh
     * signature, i.e., 95%+ of failures are repeat hits.
     */
    hasSaturated(minSeeds: number = 200): boolean {
        if (this.totalSeeds < minSeeds) return false;
        // Heuristic: if the unique-signature count is < 5% of total
        // seeds, the random walk is replaying the same failures.
        const uniqueRatio = this.signatures.size / this.totalSeeds;
        return uniqueRatio < 0.05;
    }

    /**
     * Render a human-readable summary. Lists each unique signature
     * with its hit count, the seed-level totals, and the saturation
     * estimate.
     */
    report(): string {
        const lines: string[] = [];
        lines.push(`Fuzz run telemetry`);
        lines.push(`  Total seeds:       ${this.totalSeeds}`);
        lines.push(`  Failing seeds:     ${this.failingSeeds}`);
        lines.push(`  Unique signatures: ${this.signatures.size}`);
        lines.push(`  Saturated?         ${this.hasSaturated() ? 'YES' : 'no'}`);
        if (this.signatures.size > 0) {
            lines.push('');
            lines.push('  Unique failure signatures (count × signature, first seen at seed N):');
            const sorted = [...this.signatures.entries()].sort(
                (a, b) => b[1].count - a[1].count,
            );
            for (const [sig, { count, firstSeenAtSeed }] of sorted) {
                lines.push(
                    `    ${count.toString().padStart(4)}× ${sig}  (first seen seed ${firstSeenAtSeed})`,
                );
            }
        }
        return lines.join('\n');
    }

    /**
     * Convert to a structured object — useful for CI machinery that
     * wants to assert on signature counts without parsing the
     * human-readable report.
     */
    toJSON(): {
        totalSeeds: number;
        failingSeeds: number;
        uniqueSignatures: number;
        saturated: boolean;
        signatures: { signature: string; count: number; firstSeenAtSeed: number }[];
    } {
        return {
            totalSeeds: this.totalSeeds,
            failingSeeds: this.failingSeeds,
            uniqueSignatures: this.signatures.size,
            saturated: this.hasSaturated(),
            signatures: [...this.signatures.entries()].map(([signature, { count, firstSeenAtSeed }]) => ({
                signature,
                count,
                firstSeenAtSeed,
            })),
        };
    }
}
