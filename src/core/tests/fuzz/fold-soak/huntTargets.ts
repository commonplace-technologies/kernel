/**
 * The fold soak as a fuzz-hunt target (the `HuntTarget` contract of the fuzz hunt): a crease
 * pattern and the steps done to it, run with every check of
 * `FoldFuzzer.ts`. A case is the fold sequence itself, plain JSON.
 *
 * The types here are the hunt contract's shape, stated again so this file
 * stands on its own; the hunt's target list registers the target.
 * @internal
 */
import type * as fc from 'fast-check';
import { setMeshPostconditionGate, setMeshPostconditionRefusalHandler } from '../../../commands/MeshPostconditionGate';
import { arbFoldSequence } from './arbFoldSequence';
import { runFoldSequence, type FoldFailure, type FoldSequence } from './FoldFuzzer';

/** A hunt finding (`HuntFailure`). */
interface FoldHuntFailure {
    kind: string;
    step: number;
    op: string;
    errors: string[];
    rule?: string;
    severity: 'wrong-result' | 'invalid' | 'crash' | 'refusal';
}

/**
 * A fold fuzzer failure as a hunt finding.
 * @internal
 */
export function huntFailureOfFold(f: FoldFailure): FoldHuntFailure {
    const severity: FoldHuntFailure['severity'] = f.kind === 'threw' ? 'crash' : f.kind === 'invalid' || f.kind === 'setup' ? 'invalid' : 'wrong-result';
    const out: FoldHuntFailure = { kind: f.kind, step: f.index, op: f.step?.op ?? 'setup', errors: f.messages, severity };
    const rule = f.kind === 'invalid' ? f.messages.join('\n').match(/\[rule(\d+[a-z]?)\]/i) : null;
    if (rule) out.rule = rule[1];
    return out;
}

/** @internal */
export const FOLD_HUNT_TARGETS = [
    {
        name: 'folds/patterns',
        setup: async () => {
            setMeshPostconditionGate(true);
            setMeshPostconditionRefusalHandler(() => {});
        },
        arbitrary: (): fc.Arbitrary<FoldSequence> => arbFoldSequence,
        run: async (c: FoldSequence): Promise<FoldHuntFailure | null> => {
            const { failure } = await runFoldSequence(c);
            return failure ? huntFailureOfFold(failure) : null;
        },
    },
];
