/**
 * The kernel fuzzer's properties (`../fuzz.test.ts`) as hunt targets: the
 * same generators and alphabets, run by the hunt at many seeds and with
 * every failure kept. A case is `{ sequence }` on an empty mesh.
 */
import { HalfEdgeMesh } from '../../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { loadDevelopedArcEvaluator } from '../../../../../packages/kernel/src/core/half-edge/DevelopedArcCore';
import type * as fc from 'fast-check';
import { runSequence, type FuzzFailure, type FuzzSequenceItem } from '../GeometricFuzzer';
import type { FuzzOp } from '../FuzzOp';
import { arbOpSequence } from '../generators/arbOpSequence';
import {
    arbMultiShellSequence,
    arbMultiVoidSequence,
    arbRuledTwistSequence,
    arbLangRoschelMixSequence,
    arbMixNewKindsSequence,
    arbCoincidentShellSequence,
} from '../generators/biasedSequences';
import { DEFAULT_ALPHABET, PHASE_2_ALPHABET, MIX_NEW_KINDS_ALPHABET, F5_FAMILY_OPS, F5_MIX_OPS, L1_OPS, L2_OPS, L3_OPS } from '../operations';
import { addCuboidShellOp, makeDevelopableBezierFaceOp } from '../operations/L3-surfaces';
import { extrudeFaceOp, filletSolidEdgeOp } from '../operations/L2-constructors';
import { moveVertexOp, addVertexOp, makeEdgeVertexOp } from '../operations/L1-euler';
import { addPrismOnFaceOp, drawFromSharedCornerOp } from '../operations/CoincidentShells';
import type { HuntFailure, HuntTarget } from './HuntTarget';

/**
 * A kernel fuzz case: an op sequence run on an empty mesh.
 * @internal
 */
export interface KernelCase {
    sequence: FuzzSequenceItem[];
}

/**
 * A runner failure as a hunt failure.
 * @internal
 */
function huntFailureOf(f: FuzzFailure): HuntFailure {
    return {
        kind: f.kind,
        step: f.opIndex,
        op: f.opName,
        errors: f.errors,
        stack: f.stack,
        severity: f.kind === 'invariant-violation' ? 'invalid' : 'crash',
    };
}

function kernelTarget(name: string, alphabet: FuzzOp[], arb: () => fc.Arbitrary<FuzzSequenceItem[]>): HuntTarget<KernelCase> {
    return {
        name,
        // The Bézier evaluators `splitEdge` needs live in a lazy chunk.
        setup: async () => { await loadDevelopedArcEvaluator(); },
        arbitrary: () => arb().map((sequence) => ({ sequence })),
        run: (c) => {
            const failure = runSequence(new HalfEdgeMesh(), c.sequence, alphabet).failure;
            return failure ? huntFailureOf(failure) : null;
        },
    };
}

const COINCIDENT_ALPHABET = [addCuboidShellOp, addPrismOnFaceOp, drawFromSharedCornerOp];

/**
 * One target per property of `fuzz.test.ts`, with the same alphabets and
 * generators.
 * @internal
 */
export const KERNEL_HUNT_TARGETS: HuntTarget<KernelCase>[] = [
    kernelTarget('kernel/L1', L1_OPS, () => arbOpSequence(L1_OPS, { maxLength: 30 })),
    kernelTarget('kernel/L1+L2', DEFAULT_ALPHABET, () => arbOpSequence(DEFAULT_ALPHABET, { maxLength: 30 })),
    kernelTarget('kernel/phase-2', PHASE_2_ALPHABET, () => arbOpSequence(PHASE_2_ALPHABET, { maxLength: 25 })),
    kernelTarget('kernel/multi-shell', [...L1_OPS, ...L2_OPS, ...L3_OPS],
        () => arbMultiShellSequence([extrudeFaceOp, moveVertexOp, addVertexOp, makeEdgeVertexOp, filletSolidEdgeOp])),
    kernelTarget('kernel/coincident-shells', COINCIDENT_ALPHABET,
        () => arbCoincidentShellSequence(addPrismOnFaceOp, [drawFromSharedCornerOp, addPrismOnFaceOp])),
    kernelTarget('kernel/multi-void', PHASE_2_ALPHABET,
        () => arbMultiVoidSequence([extrudeFaceOp, moveVertexOp, addVertexOp])),
    kernelTarget('kernel/ruled-twist', [...L1_OPS, ...L2_OPS, addCuboidShellOp],
        () => arbRuledTwistSequence([moveVertexOp, extrudeFaceOp])),
    kernelTarget('kernel/lang-roschel', [...L1_OPS, makeDevelopableBezierFaceOp],
        () => arbLangRoschelMixSequence([addVertexOp, makeEdgeVertexOp], makeDevelopableBezierFaceOp)),
    kernelTarget('kernel/f5-mix', MIX_NEW_KINDS_ALPHABET,
        () => arbMixNewKindsSequence([addVertexOp, makeEdgeVertexOp, addCuboidShellOp], [...F5_FAMILY_OPS, ...F5_MIX_OPS])),
];
