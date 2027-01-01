/**
 * docs/kernel/VIEW.md, run: each section's snippets on a fresh model,
 * through the kernel package's own entry. Every verb a snippet calls must
 * commit, and what the guide's comments say a view returns must hold.
 */
import { describe, expect, it } from 'vitest';
import type { View } from '../../../packages/kernel/src/kernel/index';
import { guideSections, runSection } from './kernelGuideSnippets.testutil';

const { preamble, sections } = guideSections('docs/kernel/VIEW.md');

/** Each section's code with its named values returned, so the test can read them. */
const returning = (code: string, name: string) => code.replace(/\}\n*$/, `return { ${name} };\n}\n`);

describe('docs/kernel/VIEW.md', () => {
    it('has a snippet in every section it promises', () => {
        expect(sections.map((s) => s.heading)).toEqual(['See a model', 'Read the lines', 'Where faces show', 'Cut a section view', 'Keep a strip', 'What was not checked']);
    });

    for (const section of sections) {
        it(`${section.heading}: runs, and every verb commits`, async () => {
            const { calls } = await runSection(preamble, section);
            expect(calls.filter((c) => !c.ok)).toEqual([]);
        }, 60_000);
    }

    it('says what each view returns', async () => {
        const at = (heading: string) => sections.find((s) => s.heading === heading)!;
        const front = (await runSection(preamble, { heading: 'front', code: returning(at('See a model').code, 'front') })).scope.front as View;
        expect(front.frame).toEqual({ right: [1, 0, 0], up: [0, 0, 1], forward: [0, 1, 0] });
        expect(front.lines).toHaveLength(8);
        expect(front.faces).toHaveLength(1);
        expect(front.faces[0].area).toBeCloseTo(10, 9);
        const lines = await runSection(preamble, { heading: 'lines', code: returning(at('Read the lines').code, 'seen, top') });
        expect((lines.scope.top as View['lines']).map((l) => l.hidden)).toEqual([false, true, false]);
        expect((lines.scope.seen as View).unchecked).toEqual({ bodies: [], faces: [] });
        const faces = (await runSection(preamble, { heading: 'faces', code: returning(at('Where faces show').code, 'faces') })).scope.faces as View['faces'];
        expect(faces.map((f) => [f.body, Number(f.area.toFixed(9))])).toEqual([[0, 6.75], [0, 2.5], [1, 0.9]]);
        const merged = at('Cut a section view').code.replace(/\n\}\n+\{\n/, '\n');
        const cut = await runSection(preamble, { heading: 'cut', code: returning(merged, 'plan, near') });
        const plan = cut.scope.plan as View;
        expect(plan.section?.regions).toHaveLength(2);
        expect(plan.faces).toEqual([]);
        expect([...new Set((cut.scope.near as View).lines.map((l) => l.body))]).toEqual([1]);
        const left = (await runSection(preamble, { heading: 'strip', code: returning(at('Keep a strip').code, 'left') })).scope.left as View;
        expect(left.faces[0].area).toBeCloseTo(5, 9);
    }, 120_000);
});
