/**
 * The verb soaks as fuzz-hunt targets (the `HuntTarget` contract of the fuzz hunt): the
 * random verb sequences, the pushes beside revolves, and the
 * tolerance-straddling cases, each case run on a fresh document with
 * every check of `VerbFuzzer.ts`. A case is plain JSON: `{ steps }`, and a
 * straddling case also says what it straddles.
 *
 * The types here are the hunt contract's shape, stated again so this file
 * stands on its own; the hunt's target list registers the targets.
 * @internal
 */
import type * as fc from 'fast-check';
import { setMeshPostconditionGate, setMeshPostconditionRefusalHandler } from '../../../commands/MeshPostconditionGate';
import { arbRevolvePushSequence, arbVerbSequence } from './arbVerbSequence';
import { arbStraddleCase, type StraddleCase } from './straddle';
import { runVerbSequence, type VerbFailure, type VerbFailureKind, type VerbStep } from './VerbFuzzer';

/** A hunt finding (`HuntFailure`). */
interface VerbHuntFailure {
    kind: string;
    step: number;
    op: string;
    errors: string[];
    code?: string;
    rule?: string;
    stack?: string;
    severity: 'wrong-result' | 'invalid' | 'crash' | 'refusal';
}

/** A hunt target (`HuntTarget`). */
interface VerbHuntTarget<Case> {
    name: string;
    setup?(): Promise<void>;
    arbitrary(): fc.Arbitrary<Case>;
    run(c: Case): Promise<VerbHuntFailure | null>;
}

/**
 * A verb case: steps run on a fresh document.
 * @internal
 */
export interface VerbCase { steps: VerbStep[] }

const SEVERITY: Record<VerbFailureKind, VerbHuntFailure['severity']> = {
    'threw': 'crash',
    'postcondition-refused': 'invalid',
    'invalid': 'invalid',
    'volume': 'wrong-result',
    'measure': 'wrong-result',
    'paper': 'wrong-result',
    'suspect-refusal': 'refusal',
    'refusal-changed-model': 'wrong-result',
    'undo': 'wrong-result',
    'redo': 'wrong-result',
};

/**
 * A verb fuzzer failure as a hunt finding: a refusal's code as
 * `<op>/<code>` (the suspect code is the message's first word), the
 * validator rule a problem names, and the stack of a throw.
 * @internal
 */
export function huntFailureOfVerb(f: VerbFailure): VerbHuntFailure {
    const out: VerbHuntFailure = { kind: f.kind, step: f.index, op: f.step.op, errors: f.messages, severity: SEVERITY[f.kind] };
    if (f.kind === 'suspect-refusal') out.code = `${f.step.op}/${f.messages[0]?.split(':')[0] ?? ''}`;
    if (f.kind === 'postcondition-refused') out.code = `${f.step.op}/postcondition-refused`;
    if (f.kind === 'invalid' || f.kind === 'postcondition-refused') {
        const rule = f.messages.join('\n').match(/\[rule\s*(\d+[a-z]?)\]|\brule\s+(\d+[a-z]?)/i);
        if (rule) out.rule = rule[1] ?? rule[2];
    }
    if (f.kind === 'threw') {
        const at = f.messages[0]?.indexOf('\n') ?? -1;
        if (at >= 0) out.stack = f.messages[0].slice(at + 1);
    }
    return out;
}

async function setup(): Promise<void> {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
}

async function runSteps(steps: readonly VerbStep[]): Promise<VerbHuntFailure | null> {
    const { failure } = await runVerbSequence(steps, { undoRedo: true });
    return failure ? huntFailureOfVerb(failure) : null;
}

/** @internal */
export const VERB_HUNT_TARGETS = [
    {
        name: 'verbs/random',
        setup,
        arbitrary: () => arbVerbSequence(10).map((steps) => ({ steps })),
        run: (c) => runSteps(c.steps),
    } satisfies VerbHuntTarget<VerbCase>,
    {
        name: 'verbs/revolve-push',
        setup,
        arbitrary: () => arbRevolvePushSequence().map((steps) => ({ steps })),
        run: (c) => runSteps(c.steps),
    } satisfies VerbHuntTarget<VerbCase>,
    {
        name: 'verbs/straddle',
        setup,
        arbitrary: () => arbStraddleCase(),
        run: (c) => runSteps(c.steps),
    } satisfies VerbHuntTarget<StraddleCase>,
];
