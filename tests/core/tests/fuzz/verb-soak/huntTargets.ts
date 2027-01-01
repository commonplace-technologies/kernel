/**
 * The verb soaks as fuzz-hunt targets (the `HuntTarget` contract of the fuzz hunt): the
 * random verb sequences, the pushes beside revolves, and the
 * tolerance-straddling cases, each case run on a fresh document with
 * every check of `VerbFuzzer.ts`. A case is plain JSON: `{ steps }`, and a
 * straddling case also says what it straddles.
 *
 * The hunt's target list (`../hunt/targets.ts`) registers the targets.
 * @internal
 */
import type { HuntFailure, HuntTarget } from '../hunt/HuntTarget';
import { setMeshPostconditionGate, setMeshPostconditionRefusalHandler } from '../../../../../packages/kernel/src/core/commands/MeshPostconditionGate';
import { arbRevolvePushSequence, arbVerbSequence, arbVerbSession } from './arbVerbSequence';
import { arbStraddleCase, type StraddleCase } from './straddle';
import { runVerbSequence, type VerbFailure, type VerbFailureKind, type VerbStep } from './VerbFuzzer';

/**
 * A verb case: steps run on a fresh document.
 * @internal
 */
export interface VerbCase { steps: VerbStep[] }

const SEVERITY: Record<VerbFailureKind, HuntFailure['severity']> = {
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
    'frame': 'wrong-result',
    'judge': 'wrong-result',
};

/**
 * A verb fuzzer failure as a hunt finding: a refusal's code as
 * `<op>/<code>` (the suspect code is the message's first word), the
 * validator rule a problem names, and the stack of a throw.
 * @internal
 */
function huntFailureOfVerb(f: VerbFailure): HuntFailure {
    const out: HuntFailure = { kind: f.kind, step: f.index, op: f.step.op, errors: f.messages, severity: SEVERITY[f.kind] };
    if (f.kind === 'suspect-refusal') out.code = `${f.step.op}/${f.messages[0]?.split(':')[0] ?? ''}`;
    if (f.kind === 'frame') out.code = `${f.step.op}/frame:${f.messages[0]?.split(':')[0] ?? ''}`;
    if (f.kind === 'judge') out.code = `${f.step.op}/judge:${f.messages[0]?.split(':')[0] ?? ''}`;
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

async function runSteps(steps: readonly VerbStep[], check: 'frames' | 'judge' | null = null): Promise<HuntFailure | null> {
    const { failure } = await runVerbSequence(steps, check === 'frames' ? { frames: true } : check === 'judge' ? { judge: true } : { undoRedo: true });
    return failure ? huntFailureOfVerb(failure) : null;
}

/** @internal */
export const VERB_HUNT_TARGETS = [
    {
        name: 'verbs/random',
        setup,
        arbitrary: () => arbVerbSequence(10, { more: true }).map((steps) => ({ steps })),
        run: (c) => runSteps(c.steps),
    } satisfies HuntTarget<VerbCase>,
    {
        // A long session (100 to 300 steps) with saves, reloads, undo and redo between the verbs.
        name: 'verbs/session',
        setup,
        arbitrary: () => arbVerbSession().map((steps) => ({ steps })),
        run: (c) => runSteps(c.steps),
    } satisfies HuntTarget<VerbCase>,
    {
        name: 'verbs/revolve-push',
        setup,
        arbitrary: () => arbRevolvePushSequence().map((steps) => ({ steps })),
        run: (c) => runSteps(c.steps),
    } satisfies HuntTarget<VerbCase>,
    {
        name: 'verbs/straddle',
        setup,
        arbitrary: () => arbStraddleCase(),
        run: (c) => runSteps(c.steps),
    } satisfies HuntTarget<StraddleCase>,
    {
        // Every Boolean of a random sequence run again on its operands moved by a rigid motion, and swapped:
        // the outcome must not depend on the frame or the operand order.
        name: 'verbs/frame',
        setup,
        arbitrary: () => arbVerbSequence(10, { more: true }).map((steps) => ({ steps })),
        run: (c) => runSteps(c.steps, 'frames'),
    } satisfies HuntTarget<VerbCase>,
    {
        // A second judge of every Boolean of a random sequence, beside the validator: random points classified
        // against both operands and the result by winding number, and inclusion–exclusion between the volumes
        // (`secondJudge.ts`). Only its own findings count: any other failure is the plain target's to find.
        name: 'verbs/judge',
        setup,
        arbitrary: () => arbVerbSequence(10, { more: true }).map((steps) => ({ steps })),
        run: async (c) => {
            const f = await runSteps(c.steps, 'judge');
            return f && f.kind === 'judge' ? f : null;
        },
    } satisfies HuntTarget<VerbCase>,
];
