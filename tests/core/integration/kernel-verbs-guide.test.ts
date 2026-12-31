/**
 * docs/kernel/VERBS.md, run: each section's snippets on a fresh mesh,
 * through the kernel package's own entry. Every verb a snippet calls must
 * commit, and the mesh it leaves must pass the validator.
 */
import { describe, expect, it } from 'vitest';
import { validate, type Model } from '../../../packages/kernel/src/kernel/index';
import { guideSections, runSection } from './kernelGuideSnippets.testutil';

const { preamble, sections } = guideSections('docs/kernel/VERBS.md');

describe('docs/kernel/VERBS.md', () => {
    it('has a snippet in every section it promises', () => {
        expect(sections.map((s) => s.heading)).toEqual([
            'Draw',
            'Draw on a face, then push',
            'Offset',
            'Solids and surfaces from profiles',
            'Round, fill, cut and join',
            'Mirror',
            'Color, tags and copies',
        ]);
    });

    for (const section of sections) {
        it(section.heading, async () => {
            const { calls, scope } = await runSection(preamble, section);
            expect(calls.length).toBeGreaterThan(0);
            expect(calls.filter((c) => !c.ok)).toEqual([]);
            expect(validate(scope.model as Model).problems).toEqual([]);
        }, 60_000);
    }
});
