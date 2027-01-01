/**
 * docs/kernel/SECTION.md, run: each section's snippets on a fresh model,
 * through the kernel package's own entry. Every verb a snippet calls must
 * commit, and what the guide's comments say a section returns must hold.
 */
import { describe, expect, it } from 'vitest';
import type { Section } from '../../../packages/kernel/src/kernel/index';
import { guideSections, runSection } from './kernelGuideSnippets.testutil';

const { preamble, sections } = guideSections('docs/kernel/SECTION.md');

/** Each section's code with its last statement's value returned, so the test can read it. */
const returning = (code: string, name: string) => code.replace(/\}\n*$/, `return { ${name} };\n}\n`);

describe('docs/kernel/SECTION.md', () => {
    it('has a snippet in every section it promises', () => {
        expect(sections.map((s) => s.heading)).toEqual(['Cut a plan', 'Read the regions', 'Several models', 'Open sheets', 'Keep a strip']);
    });

    for (const section of sections) {
        it(`${section.heading}: runs, and every verb commits`, async () => {
            const { calls } = await runSection(preamble, section);
            expect(calls.filter((c) => !c.ok)).toEqual([]);
        });
    }

    it('says what each cut returns', async () => {
        const at = (heading: string) => sections.find((s) => s.heading === heading)!;
        const plan = (await runSection(preamble, { heading: 'plan', code: returning(at('Cut a plan').code, 'plan') })).scope.plan as Section;
        expect(plan.frame).toEqual({ origin: [0, 0, 1.2], normal: [0, 0, 1], uAxis: [1, 0, 0], vAxis: [0, 1, 0] });
        expect(plan.regions).toHaveLength(1);
        expect(plan.regions[0].area).toBeCloseTo(12, 12);
        expect(plan.regions[0].holes).toEqual([]);
        expect(plan.regions[0].outline.pieces.map((p) => p.curve.kind)).toEqual(['line', 'line', 'line', 'line']);
        const cut = (await runSection(preamble, { heading: 'several', code: returning(at('Several models').code, 'cut') })).scope.cut as Section;
        expect(cut.regions.map((r) => r.body)).toEqual([0, 1]);
        const sheet = (await runSection(preamble, { heading: 'sheet', code: returning(at('Open sheets').code, 'withSheet') })).scope.withSheet as Section;
        expect([sheet.regions.length, sheet.traces.length]).toEqual([1, 1]);
        const strip = await runSection(preamble, { heading: 'strip', code: returning(at('Keep a strip').code, 'left, right') });
        const [left, right] = [strip.scope.left, strip.scope.right] as Section[];
        expect(left.regions[0].area + right.regions[0].area).toBeCloseTo(10, 12);
    });
});
