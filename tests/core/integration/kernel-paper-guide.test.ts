/**
 * docs/kernel/PAPER.md, run: each section's snippets on a fresh mesh,
 * through the kernel package's own entry. Every verb a snippet calls must
 * commit, the mesh it leaves must pass the validator, and the results the
 * guide states in its comments must hold.
 */
import { describe, expect, it } from 'vitest';
import { unfold, validate, type Model } from '../../../packages/kernel/src/kernel/index';
import { guideSections, runSection } from './kernelGuideSnippets.testutil';

const { preamble, sections } = guideSections('docs/kernel/PAPER.md');

describe('docs/kernel/PAPER.md', () => {
    it('has a snippet in every section it promises', () => {
        expect(sections.map((s) => s.heading)).toEqual([
            'Make paper faces',
            'Lay faces flat',
            'Thicken and cut',
            'Grain',
            'Crease and fold a sheet',
            'Fold layers of a flat stack',
            'Fold along a curve',
            'Nets',
            'Print it',
            'Draw a view',
            'A cone, unrolled',
        ]);
    });

    for (const section of sections) {
        it(section.heading, async () => {
            const { calls, scope } = await runSection(preamble, section);
            expect(calls.length).toBeGreaterThan(0);
            expect(calls.filter((c) => !c.ok)).toEqual([]);
            const model = scope.model as Model;
            expect(validate(model).problems).toEqual([]);
            // The sections that end with an exact pattern: every paper face lies flat exactly.
            if (['Thicken and cut', 'A cone, unrolled', 'Make paper faces', 'Nets'].includes(section.heading)) {
                expect(unfold(model, undefined, { exactOnly: true, connect: false }).refused).toEqual([]);
            }
        }, 60_000);
    }
});
