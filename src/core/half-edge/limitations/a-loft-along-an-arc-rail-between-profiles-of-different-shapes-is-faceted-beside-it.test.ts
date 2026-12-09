// Regression for docs/limitations/retired/a-loft-along-an-arc-rail-between-profiles-of-different-shapes-is-faceted-beside-it.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { normalizeArcBasis } from '../EdgeCurve';
import { loftAlongRails, type LoftRailInput } from '../LoftRails';

describe('regression: a loft along an arc rail between profiles of different shapes is faceted beside it (ADR-027 L4)', () => {
    /** The 2 × 2 square lofted to the 1 × 1 square at z = 3, along a half circle from corner 0 (and `more` rails). */
    function arcRailToSmaller(more: (pts: Vector3[], target: Vector3[]) => LoftRailInput[] = () => []) {
        const mesh = new HalfEdgeMesh();
        const pts = [[0, 0], [2, 0], [2, 2], [0, 2]].map(([x, y]) => new Vector3(x, y, 0));
        const v0 = mesh.addVertex(pts[0]);
        let prev = v0;
        for (let i = 1; i < 4; i++) prev = mesh.makeEdgeVertex(prev, pts[i]).vertex;
        const face = mesh.makeFaceEdge(prev, v0).face!;
        const curve = normalizeArcBasis({
            type: 'arc', center: new Vector3(0, 0, 1.5), normal: new Vector3(0, 1, 0), radius: 1.5,
            startAngle: 0, sweepAngle: Math.PI, refAxis: new Vector3(0, 0, -1),
        });
        const target = pts.map((p) => p.clone().multiplyScalar(0.5).setZ(3));
        const result = loftAlongRails(mesh, face, [target], [
            { corner: 0, pieces: [{ a: pts[0], b: new Vector3(0, 0, 3), curve }] },
            ...more(pts, target),
        ]);
        const rec = mesh.records.loftRails.get(result.recordId)!;
        const edge = (k: number, c: number) => mesh.findHalfEdge(mesh.vertices.get(rec.rings[k][c])!, mesh.vertices.get(rec.rings[k + 1][c])!)!;
        return { mesh, result, rec, edge };
    }

    /** A second rail on corner 2: a cubic Bézier bowing out, from the source corner to the target's. */
    const bezierOnCorner2 = (pts: Vector3[], target: Vector3[]): LoftRailInput[] => [{
        corner: 2,
        pieces: [{
            a: pts[2], b: target[2],
            curve: { type: 'bezier-cubic', controls: [pts[2].clone(), new Vector3(2.6, 2.6, 1), new Vector3(1.8, 1.8, 2.4), target[2].clone()] },
        }],
    }];

    it('since 2026-11-28: one arc rail to a smaller profile is exact, rational cubic tracks beside it', () => {
        const { mesh, result, rec, edge } = arcRailToSmaller();
        expect(result.faceted).toBe(0);
        for (let k = 0; k + 1 < rec.rings.length; k++) {
            expect(edge(k, 0).curve.type).toBe('arc');
            expect(edge(k, 1).curve.type).toBe('rational-bezier-cubic');
        }
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
    });

    it('since 2026-12-06: an arc rail beside a Bézier rail is exact, no station added, the solid valid and closed', () => {
        const { mesh, result, rec, edge } = arcRailToSmaller(bezierOnCorner2);
        expect(result.faceted).toBe(0);
        // The half circle's two quarter pieces, nothing between.
        expect(rec.rings.length).toBe(3);
        for (let k = 0; k + 1 < rec.rings.length; k++) {
            expect(edge(k, 0).curve.type).toBe('arc');
            expect(edge(k, 1).curve.type).toBe('rational-bezier-general');
        }
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
    });

    it('loft an arc rail beside a Bézier rail with every wall edge exact (CLOSED 2026-12-06: a rational track of general degree)', () => {
        const { result } = arcRailToSmaller(bezierOnCorner2);
        expect(result.faceted).toBe(0);
    });
});
