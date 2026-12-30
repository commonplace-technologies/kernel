/**
 * A rim edge of a `trimmed-rail` face that ends on a column of the face's
 * frame is split there once, at its end.
 *
 * The fixture is the intersection of a quarter rod (radius 0.25, axis z
 * through (1, 0)) with a loft whose side through x = 1 twists: a wedge
 * 0.025 wide at its top, z = 0.5, which is the face's `u = 1/3`, a column
 * of its frame. The face's cut edge (the twisted side against the rod's
 * wall) ends there, read a hair past the column. A crossing made a hair
 * before that end put a second ring point on the column, a back step of
 * 4e-11 along it, and the frame's rows could not be traced: the face was
 * drawn in whole-width columns instead, up to 8e-5 off its surface, and the
 * drawn wedge held 0.45% less than the kernel's volume (fuzz hunt
 * d51db0e2ea, run 110). The kernel's volume is the exact one: the area of
 * the loft's section inside the rod's, integrated over z, is 7.03740e-4.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import fixture from './TrimmedRail.endOnColumn.fixture.json';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { computeSignedVolume } from './MeshValidator';
import { halfEdgeToMeshGL, type MeshGLGridReport } from './MeshGLConverter';
import { loadKernel } from '../kernelLoad';

/** The volume the drawn triangles bound, summed on their float64 positions. */
function drawnVolume(mesh: HalfEdgeMesh, fraction: number): number {
    const report: MeshGLGridReport = { gridFaceIds: new Set() };
    const g = halfEdgeToMeshGL(mesh, 0, undefined, undefined, report, { cap: Infinity, fraction });
    const P = report.positions!;
    const T = g.triVerts;
    let v6 = 0;
    for (let i = 0; i < T.length; i += 3) {
        const [a, b, c] = [T[i] * 3, T[i + 1] * 3, T[i + 2] * 3];
        v6 += P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1])
            - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c])
            + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c]);
    }
    return v6 / 6;
}

describe('a trimmed-rail rim edge ending on a column', () => {
    beforeAll(async () => { await loadKernel(); });

    it('is drawn on its surface: the drawn volume is the kernel\'s', () => {
        const mesh = new HalfEdgeMesh();
        mesh.fromJSON(fixture as Parameters<HalfEdgeMesh['fromJSON']>[0]);
        const kernel = computeSignedVolume(mesh);
        expect(kernel).toBeCloseTo(7.0374e-4, 8);
        for (const fraction of [0.01, 0.001]) {
            expect(Math.abs(drawnVolume(mesh, fraction) - kernel)).toBeLessThan(1e-3 * kernel);
        }
    });
});
