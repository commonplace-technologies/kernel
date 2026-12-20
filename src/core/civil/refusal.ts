import type { Refusal, RefusalKind } from '../kernelShapes';

/**
 * Why kernel-civil could not build or evaluate an alignment.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type CivilRefusalCode =
    | 'bad-input' // a number missing, not finite, or out of its range
    | 'unknown-kind' // a segment kind this package does not know
    | 'not-yet' // a kind this version does not evaluate yet (named in the message)
    | 'outside' // a distance along past either end
    | 'no-solution'; // an inverse (station, locate) with no answer

/**
 * An error with a stable code and, where it applies, the index of the
 * segment at fault: a thrown {@link Refusal}.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export class CivilRefusal extends Error implements Refusal<CivilRefusalCode> {
    /** Why: a stable code a program can branch on. */
    readonly code: CivilRefusalCode;
    /** Which part of the call the reason lies in: the operands for a bad number or kind, else the geometry. */
    get kind(): RefusalKind {
        return this.code === 'bad-input' || this.code === 'unknown-kind' ? 'operands' : 'geometry';
    }
    /** The index of the segment at fault, when one is. */
    readonly segmentIndex: number | undefined;
    constructor(code: CivilRefusalCode, message: string, segmentIndex?: number) {
        super(segmentIndex === undefined ? message : `segment ${segmentIndex}: ${message}`);
        this.name = 'CivilRefusal';
        this.code = code;
        this.segmentIndex = segmentIndex;
    }
}

/**
 * `x` when it is a finite number, else a refusal naming `what`.
 *
 * @internal
 */
export function finite(x: unknown, what: string, segmentIndex?: number): number {
    if (typeof x !== 'number' || !Number.isFinite(x)) throw new CivilRefusal('bad-input', `${what} is not a finite number`, segmentIndex);
    return x;
}
