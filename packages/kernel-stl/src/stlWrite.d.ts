import type { LengthUnit } from '@commonplace-technologies/kernel/step-support';
import type { PlacedModel } from '@commonplace-technologies/kernel/step-support';
import type { LedgerEntry } from '@commonplace-technologies/kernel/step-support';
/** @internal */
export interface StlWriteOptions {
    /** The unit the file's numbers are in; STL states none. Millimeters when left out. */
    readonly units?: LengthUnit;
    /**
     * The old name of `units`.
     * @deprecated Use `units`; this name goes in 0.2.0.
     */
    readonly unit?: LengthUnit;
    /** ASCII STL in place of binary. */
    readonly ascii?: boolean;
    /** How far a triangle may lie from a curved face, in `units`. By default each face's own size sets it, as the kernel draws it. */
    readonly maxDeviation?: number;
    /** The name in the file's header (ASCII: after `solid`). */
    readonly name?: string;
}
/**
 * A model to write, and where it stands.
 * @internal
 */
export type StlWriteBody = PlacedModel;
/** @internal */
export interface StlWriteResult {
    /** The file was written. An STL write always is. */
    readonly ok: true;
    /** The STL file, binary. */
    readonly bytes: Uint8Array;
    /** What went into the file, what changed on the way out, and what STL could not hold. */
    readonly ledger: readonly LedgerEntry[];
}
/** @internal */
export declare function writeStlBodies(bodies: readonly StlWriteBody[], options?: StlWriteOptions): StlWriteResult;
