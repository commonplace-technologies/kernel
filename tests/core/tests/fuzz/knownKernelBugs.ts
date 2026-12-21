/**
 * Failure classes the kernel fuzzer (`fuzz.test.ts`) has found and whose
 * fix has not landed, each with its minimal sequence. The PR properties
 * tolerate a pinned class (the sequence stops there, the property goes
 * on); `fuzz.test.ts` replays each pin as an `it.fails`, so a pin whose
 * sequence stops failing turns the suite red: delete it then. Never pin a
 * class to make a run green without handing the bug to its own thread.
 * @internal
 */
import type { HalfEdgeMesh } from '../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import type { FuzzFailure, FuzzSequenceItem } from './GeometricFuzzer';

/** @internal */
export interface KnownKernelBug {
    /** The op that fails; any op when left out. */
    opName?: string;
    kind: FuzzFailure['kind'];
    /** Matches one of the failure's messages. */
    errorMatch: RegExp;
    /** A finer test on the failure and the mesh the failing op left. */
    matches?: (failure: FuzzFailure, mesh: HalfEdgeMesh) => boolean;
    /** The thread or issue that owns it, and a line on the cause. */
    note: string;
    /** The minimal sequence that shows it, on an empty mesh, with `PHASE_2_ALPHABET` (or `alphabet`). */
    sequence: FuzzSequenceItem[];
    /** The ops the sequence needs when they are not all in `PHASE_2_ALPHABET`, by name. */
    alphabet?: 'coincident-shells';
}

/** @internal */
export const KNOWN_KERNEL_BUGS: KnownKernelBug[] = [];

/**
 * The pinned class `failure` belongs to, if any; `mesh` is the mesh the
 * failing op left.
 * @internal
 */
export function knownKernelBug(failure: FuzzFailure, mesh: HalfEdgeMesh): KnownKernelBug | undefined {
    return KNOWN_KERNEL_BUGS.find((b) => (b.opName === undefined || b.opName === failure.opName) && b.kind === failure.kind
        && failure.errors.some((e) => b.errorMatch.test(e)) && (b.matches?.(failure, mesh) ?? true));
}
