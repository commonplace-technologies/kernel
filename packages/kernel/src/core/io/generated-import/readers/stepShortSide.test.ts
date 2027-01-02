/**
 * A B-spline face with one side far shorter than the others, an edge of
 * the face's loop running along it (ABC 00067825: a fillet 25 µm across at
 * one end, 2.4 mm long). The side is within the surface's closure
 * tolerance, so the reader took it for a pole, made it one point, and put
 * the edge's two vertices on it: an edge of no length, which the kernel's
 * Booleans refuse (issue 1373). An edge along it says the side has length.
 */
import { describe, expect, it } from 'vitest';
import { kernelQuery } from '../../../half-edge/KernelQuery';
import { meshOf } from '../../../half-edge/ModelTable';
import { readStepBodies } from '../stepBodies';
import { StepTestFile } from './stepReader.testFile.testutil';

/** A biquadratic B-spline patch, its controls `net[i][j]` (millimeters). */
function patch(b: StepTestFile, net: number[][][]): number {
    const rows = net.map((r) => `(${r.map((p) => `#${b.point(p)}`).join(',')})`);
    return b.add(`B_SPLINE_SURFACE_WITH_KNOTS('',2,2,(${rows.join(',')}),.UNSPECIFIED.,.F.,.F.,.F.,(3,3),(3,3),(0.,1.),(0.,1.),.UNSPECIFIED.)`);
}

const mid = (p: number[], q: number[], lift = 0) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2 + lift];

describe('a B-spline face with one side an edge runs along, shorter than its closure tolerance', () => {
    it('keeps that edge its length', async () => {
        const w = 0.02;
        // Four straight sides, A–B and D–C along u, the net bulging 20 mm at its middle; B–C is the short side.
        const [A, B, C, D] = [[0, 0, 0], [100, 0, 0], [100, w, 0], [0, 100, 0]];
        const bytes = StepTestFile.sheet((b) => {
            const v = [A, B, C, D].map((p) => b.vertex(p));
            const pts = [A, B, C, D];
            const edges = [0, 1, 2, 3].map((k) => b.line(v[k], v[(k + 1) % 4], pts[k], pts[(k + 1) % 4]));
            // The net's v-side j = 2 is the short side B–C.
            const net = [[A, mid(A, B), B], [mid(A, D), mid(mid(A, D), mid(B, C), 20), mid(B, C)], [D, mid(D, C), C]];
            return [b.face([b.bound(b.loop(edges.map((e) => [e, true])), true)], patch(b, net), true)];
        }, { uncertainty: '1.E-02' });
        const r = await readStepBodies(bytes);
        if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
        expect(r.bodies).toHaveLength(1);
        const q = kernelQuery(meshOf(r.bodies[0].model))!;
        expect(q.faceIds()).toHaveLength(1);
        const chords = q.edgeIds().map((id) => {
            const e = q.edge(id)!, a = q.vertex(e.start!)!.position, z = q.vertex(e.end)!.position;
            return Math.hypot(a[0] - z[0], a[1] - z[1], a[2] - z[2]);
        }).sort((x, y) => x - y);
        expect(chords).toHaveLength(4);
        // Meters: the short side keeps its 0.02 mm.
        expect(Math.abs(chords[0] / (w / 1000) - 1)).toBeLessThan(1e-6);
    }, 60_000);
});
