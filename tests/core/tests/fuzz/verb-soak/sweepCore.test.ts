/**
 * The second judge of a grid sweep by point membership (`sweepCore.ts`).
 */
import { describe, expect, it } from 'vitest';
import { FuzzDocument, runStep, type VerbStep } from './VerbFuzzer';
import { sweepCoreBreaks } from './sweepCore';

type P3 = [number, number, number];
const G = 0.5;

/** The grid sweep's path: from (0, 0, 2 grid steps), by `path` grid steps. */
function pathOf(path: P3[]): P3[] {
    const points: P3[] = [[0, 0, 2 * G]];
    for (const d of path) { const q = points[points.length - 1]; points.push([q[0] + d[0] * G, q[1] + d[1] * G, q[2] + d[2] * G]); }
    return points;
}

async function swept(path: P3[], size: number, circle: boolean) {
    const doc = new FuzzDocument();
    doc.judge = true;
    const ran = await runStep(doc, { op: 'sweep', size, path, circle } as VerbStep);
    expect(ran?.result.ok).toBe(true);
    return { doc, mesh: doc.lastMesh!, intent: ran!.intent! };
}

describe('a grid sweep judged by the points it must and must not hold', () => {
    it('a straight run, a bend, and a corner turning back past a right angle hold their cores and nothing far away', async () => {
        for (const [path, size, circle] of [
            [[[3, 0, 0]], 1, false],
            [[[2, 0, 0], [0, 3, 0]], 2, true],
            [[[-1, -1, 1], [2, -2, -1]], 3, true],
            [[[3, 1, 0], [-2, 1, 1], [0, -2, 2]], 1, false],
        ] as [P3[], number, boolean][]) {
            expect((await swept(path, size, circle)).intent()).toEqual([]);
        }
    });

    it('a sweep that stops short of its path leaves a leg\'s core out', async () => {
        const { mesh } = await swept([[2, 0, 0]], 1, false);
        expect(sweepCoreBreaks(mesh, pathOf([[4, 0, 0]]), G / 2, false, 1)[0]).toMatch(/core of leg 0/);
    });

    it('a sweep missing the outer wedge of its corner is caught there', async () => {
        // Judged as the bent path, a straight sweep along its first leg lacks the corner's outer wedge and the second leg.
        const { mesh } = await swept([[3, 0, 0]], 2, true);
        expect(sweepCoreBreaks(mesh, pathOf([[3, 0, 0], [0, 3, 0]]), G, true, 1).length).toBe(1);
    });

    it('a sweep longer than its path holds points far from it', async () => {
        const { mesh } = await swept([[6, 0, 0]], 1, false);
        expect(sweepCoreBreaks(mesh, pathOf([[1, 0, 0]]), G / 2, false, 3)[0]).toMatch(/further than/);
    });
});
