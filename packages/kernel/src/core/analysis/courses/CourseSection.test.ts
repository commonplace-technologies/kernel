/**
 * Course fitting slice 1 (plan 113 §2.1): the section edge
 * of a skin, fitted with cubic Béziers in the section plane, within the
 * stated band of the skin.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh, type Face } from '../../half-edge/HalfEdgeMesh';
import { makeRationalBezierBicubicPatchFace } from '../../half-edge/CurvedSurfaceBuilders';
import { pointOnBezier } from '../../math/BezierMath';
import { fitSectionEdge, projectToSkin, readSkin, sectionPolylines, type Skin } from './CourseSection';
import { bulgeSkin, curvedWallSkin } from './CourseFit.skins.testutil';

function edgesAt(mesh: HalfEdgeMesh, faces: Face[], z: number, tol: number) {
    const skin = readSkin(mesh, faces) as Skin;
    expect(typeof skin).not.toBe('string');
    const plane = { point: new Vector3(0, 0, z), normal: new Vector3(0, 0, 1) };
    const polys = sectionPolylines(mesh, skin, plane);
    if (typeof polys === 'string') throw new Error(polys);
    return { skin, plane, edges: polys.map((p) => fitSectionEdge(skin, p, plane, tol)) };
}

describe('course section edge', () => {
    it('fits a curved wall’s horizontal section within the band, in the plane', () => {
        const mesh = new HalfEdgeMesh();
        const face = curvedWallSkin(mesh);
        const tol = 0.0005;
        const { skin, edges } = edgesAt(mesh, [face], 4, tol);
        expect(edges).toHaveLength(1);
        const e = edges[0];
        if (typeof e === 'string') throw new Error(e);
        expect(e.pieces.length).toBeGreaterThan(0);
        expect(e.nodes).toHaveLength(e.pieces.length + 1);
        // Every control lies in the plane, so the edge does.
        for (const c of e.pieces) for (const p of c.controls) expect(Math.abs(p.z - 4)).toBeLessThan(1e-9);
        // Pieces share their ends exactly.
        for (let i = 1; i < e.pieces.length; i++) expect(e.pieces[i].controls[0].equals(e.pieces[i - 1].controls[3])).toBe(true);
        // An independent dense check: 50 samples a piece, each within the band.
        for (let i = 0; i < e.pieces.length; i++) {
            for (let k = 0; k <= 50; k++) {
                const q = pointOnBezier(e.pieces[i], k / 50);
                expect(projectToSkin(skin, q, e.nodes[i]).dist).toBeLessThanOrEqual(tol * 1.01);
            }
        }
    });

    it('fits a doubly curved bulge, and splits more where the band is tighter', () => {
        const mesh = new HalfEdgeMesh();
        const face = bulgeSkin(mesh);
        const loose = edgesAt(mesh, [face], 2, 0.005).edges[0];
        const tight = edgesAt(mesh, [face], 2, 0.00005).edges[0];
        if (typeof loose === 'string' || typeof tight === 'string') throw new Error('fit refused');
        expect(tight.pieces.length).toBeGreaterThan(loose.pieces.length);
        expect(tight.worst).toBeLessThanOrEqual(0.00005);
    });

    it('joins the sections of two neighboring faces into one edge', () => {
        const mesh = new HalfEdgeMesh();
        const a = curvedWallSkin(mesh, 0);
        const b = curvedWallSkin(mesh, 1);
        const { edges } = edgesAt(mesh, [a, b], 4, 0.0005);
        expect(edges).toHaveLength(1);
        const e = edges[0];
        if (typeof e === 'string') throw new Error(e);
        expect(new Set(e.nodes.map((n) => n.face.face.id)).size).toBe(2);
    });

    it('returns no edge where the plane misses the skin', () => {
        const mesh = new HalfEdgeMesh();
        const face = curvedWallSkin(mesh);
        expect(edgesAt(mesh, [face], 40, 0.001).edges).toHaveLength(0);
    });

    it('refuses a face with no surface', () => {
        const mesh = new HalfEdgeMesh();
        const ok = makeRationalBezierBicubicPatchFace(mesh, [], []);
        expect(ok).toBeNull();
        expect(readSkin(mesh, [])).toMatchObject({ code: 'course-fit.not-a-surface' });
    });
});
