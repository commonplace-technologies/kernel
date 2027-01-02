/**
 * The `sweep-path` step (`sweepPath.ts`): the volume each path's sweep must
 * hold, from its numbers, and the judge run through the fuzzer's own step
 * runner on paths the sweep once got wrong with no notice.
 */
import { describe, expect, it } from 'vitest';
import { FuzzDocument, runStep, type VerbStep } from './VerbFuzzer';
import { sweepPathPlan, type SweepPathStep } from './sweepPath';

const BASE: SweepPathStep = { size: 1, circle: false, kind: 0, tangent: 0, side: 0, radius: 3, degrees: 90, lead: 0, bend: 0, legs: 2 };
const G = 0.5;

async function said(step: Partial<SweepPathStep>): Promise<string[]> {
    const doc = new FuzzDocument();
    doc.judge = true;
    const ran = await runStep(doc, { op: 'sweep-path', ...BASE, ...step } as VerbStep);
    expect(ran?.result.ok).toBe(true);
    return ran!.intent!();
}

describe('the volume a sweep-path holds, from its numbers', () => {
    it('an arc holds its profile times its length (Pappus)', () => {
        const plan = sweepPathPlan({ ...BASE, degrees: 180, circle: true }, G);
        const r = BASE.radius * G, half = (BASE.size * G) / 2;
        expect(plan.volume).toBeCloseTo(Math.PI * half * half * Math.PI * r, 12);
    });

    it('a ring of lines holds its profile times its perimeter', () => {
        const plan = sweepPathPlan({ ...BASE, kind: 2, lead: 2, bend: 3, legs: 2 }, G);
        const L = 2 * G * 2;
        // Two legs bent by 0.0001 radians, a right angle, and back: nearly a 2L by L rectangle.
        expect(plan.volume / (G * G)).toBeCloseTo(6 * L, 5);
        expect(plan.pieces).toHaveLength(1);
        expect(plan.pieces[0].kind).toBe('ring');
    });

    it('every path stays clear of the profile drawn about the origin', () => {
        for (const kind of [0, 1, 2]) for (const lead of [0, 1, 2]) for (const tangent of [0, 1, 2, 3, 4]) for (const side of [0, 1, 2, 3]) {
            const plan = sweepPathPlan({ ...BASE, kind, lead, tangent, side, degrees: 180 }, G);
            const low = Math.min(...plan.pieces.flatMap((p) => (p.kind === 'arc' ? [p.center[2] - Math.hypot(p.start[0] - p.center[0], p.start[1] - p.center[1], p.start[2] - p.center[2])] : p.points.map((q) => q[2]))));
            expect(low).toBeGreaterThan(G);
        }
    });
});

describe('the judge on sweeps the sweep once got wrong', () => {
    it('an arc lying level, a line and an arc, and a ring of slight bends hold their volume', async () => {
        expect(await said({ degrees: 90 })).toEqual([]);
        expect(await said({ kind: 1, lead: 1, degrees: 90 })).toEqual([]);
        expect(await said({ kind: 2, lead: 2, bend: 0 })).toEqual([]);
    });

    it('a half circle standing upright, starting straight up, holds its volume (it came out a flat plate)', async () => {
        expect(await said({ tangent: 1, side: 2, degrees: 180 })).toEqual([]);
        expect(await said({ tangent: 3, side: 1, degrees: 135 })).toEqual([]);
        expect(await said({ kind: 1, lead: 1, tangent: 0, side: 1, degrees: 180 })).toEqual([]);
    });

    it('a ring whose lines bend by 0.001 radians holds its volume (the bends were not taken as corners)', async () => {
        expect(await said({ kind: 2, lead: 2, bend: 2, legs: 3 })).toEqual([]);
        expect(await said({ kind: 2, lead: 1, bend: 2, legs: 3 })).toEqual([]);
    });
});
