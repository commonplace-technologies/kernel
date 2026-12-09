// Regression for docs/limitations/retired/autofold-leaves-a-pinched-face-when-the-raised-corner-touches-a-hole.md
import { describe, it, expect } from 'vitest';
import { Matrix4, Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { addOrientedCuboidShell } from '../CuboidBuilder';
import { sketchDrawSegment } from '../../arrangement/ArrangementFaceSync';

const TILT = new Matrix4().makeRotationAxis(new Vector3(0.36, -0.58, 0.73).normalize(), 0.71);
const FRAMES: { name: string; m: Matrix4; k: number }[] = [
    { name: 'axis-aligned', m: new Matrix4(), k: 1 },
    { name: 'rotated, off-origin', m: new Matrix4().makeTranslation(13.5, -7.25, 4.75).multiply(TILT), k: 1 },
    {
        name: 'building scale, tilted, off-origin',
        m: new Matrix4().makeTranslation(1350, -725, 475).multiply(TILT).multiply(new Matrix4().makeScale(40, 40, 40)),
        k: 40,
    },
];

/** A box with a closed triangle drawn on its top from the corner (4, 0); returns the mesh and that corner. */
function boxWithTriangleAtCorner(frame: (typeof FRAMES)[number]) {
    const P = (x: number, y: number, z: number) => new Vector3(x, y, z).applyMatrix4(frame.m);
    const m = new HalfEdgeMesh();
    addOrientedCuboidShell(m, [P(0, 0, 0), P(4, 0, 0), P(4, 4, 0), P(0, 4, 0)], 2 * frame.k);
    const v = (x: number, y: number) => m.findVertexAt(P(x, y, 2), 1e-6 * frame.k) ?? m.addVertex(P(x, y, 2));
    const tri: [number, number][] = [[4, 0], [3, 1], [3.6, 1.6]];
    for (let i = 0; i < 3; i++) sketchDrawSegment(m, v(...tri[i]), v(...tri[(i + 1) % 3]));
    return { m, corner: v(4, 0) };
}

describe('regression: autoFoldFaces leaves a pinched face when the raised corner touches a hole (found 2026-10-18)', () => {
    // Retired 2026-10-19: the fold is no longer in the kernel.
    // A Move of a corner re-solves through ADR-100 instead.
    it('the kernel has no autoFoldFaces', () => {
        expect('autoFoldFaces' in HalfEdgeMesh.prototype).toBe(false);
    });

    for (const frame of FRAMES) {
        it(`before the fold: the top runs through the corner twice, as an outline and a hole touching it, and is valid — ${frame.name}`, () => {
            const { m } = boxWithTriangleAtCorner(frame);
            expect(m.faces.size).toBe(7);
            const pinched = [...m.faces.values()].filter((f) => {
                const vs = m.getFaceHalfEdges(f).map((h) => h.vertex);
                return new Set(vs).size < vs.length;
            });
            expect(pinched).toHaveLength(1);
            expect(validateMesh(m)).toEqual([]);
        });

    }
});
