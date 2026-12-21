// The counting of the release quality report (scripts/quality/README.md):
// what a corpus record's steps count as, and how a task's kernel calls are
// counted.
import { describe, expect, it } from 'vitest';
// @ts-expect-error a plain ES module of the scripts, with no declarations
import { codeOf, corpusTally, exactShare, perMillion } from '../../../../scripts/quality/tally.mjs';
import { measureProgram } from '../../../../scripts/quality/usability';

describe('release quality report: corpus records', () => {
    it('reads a refusal code from the detail, and names the step when the detail is a sentence', () => {
        expect(codeOf({ status: 'refused', detail: 'offset.face-too-far' }, 'push#0.1+')).toBe('offset.face-too-far');
        expect(codeOf({ status: 'refused', detail: 'numerical-failure: the sew did not close' }, 'subtract-box#0')).toBe('numerical-failure');
        expect(codeOf({ status: 'refused', detail: '0 of 0 agree, 1 not read' }, 'reference')).toBe('(reference, no code)');
        expect(codeOf({ status: 'refused', detail: 'stopped' }, 'fold#3')).toBe('(fold, no code)');
    });

    it('counts exact, empty, fallback and faceted Booleans, refusals, reader losses and writes', () => {
        const t = corpusTally({
            a: { import: { status: 'ok', lost: 2 }, 'subtract-box#0': { status: 'ok', engine: 'exact', faceted: 0 }, 'push#0.0+': { status: 'refused', detail: 'invalid-operands' } },
            b: { import: { status: 'ok', lost: 0 }, 'subtract-box#0': { status: 'ok', engine: 'bsp', faceted: 3 } },
            c: { boolean: { status: 'ok' } },
            d: { import: { status: 'ok' }, write: { status: 'ok' }, 'stl-roundtrip': { status: 'wrong', detail: 'volume' } },
        });
        expect(t.cases).toBe(4);
        expect(t.steps).toBe(9);
        expect(t.booleans).toEqual({ steps: 3, exact: 1, empty: 1, fallback: 1, faceted: 1, refused: 0, wrong: 0 });
        expect(exactShare(t.booleans)).toBe(50);
        expect(t.refusedBy).toEqual({ 'invalid-operands': 1 });
        expect(t.invalidOperands).toBe(1);
        expect(t.reader).toEqual({ reads: 3, withLoss: 1, lost: 2 });
        expect(t.writes).toEqual({ steps: 2, ok: 1 });
    });

    it('gives rates per million to one decimal, and none when nothing ran', () => {
        expect(perMillion(27, 962_166)).toBe(28.1);
        expect(perMillion(0, 0)).toBeNull();
    });
});

describe('release quality report: what a task costs a developer', () => {
    it('counts lines of code and calls to names imported from a kernel package', () => {
        const t = measureProgram('example', [
            "import { HalfEdgeMesh, loadKernel, unite } from '@commonplace-technologies/kernel';",
            "import * as step from '@commonplace-technologies/kernel-step';",
            "import type { VerbResult } from '@commonplace-technologies/kernel';",
            '',
            '// A comment line is not code.',
            'await loadKernel();',
            'const mesh = new HalfEdgeMesh();',
            'const read = await step.readStep(new Uint8Array());',
            'await unite({ mesh }, {});',
            'await unite({ mesh }, {});',
            'console.log(read.ok, [1, 2].map((x) => x));',
        ].join('\n'));
        expect(t.lines).toBe(9);
        expect(t.calls).toBe(5);
        expect(t.distinctCalls).toBe(4);
    });
});
