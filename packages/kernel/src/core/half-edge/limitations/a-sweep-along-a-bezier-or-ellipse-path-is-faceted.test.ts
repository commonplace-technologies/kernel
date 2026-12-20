// Regression for docs/limitations/retired/a-sweep-along-a-bezier-or-ellipse-path-is-faceted.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { setEdgeCurve } from '../RadialRingCore';
import { sweepProfileAlongPath } from '../Sweep';
import { loadDevelopedArcEvaluator } from '../DevelopedArcCore';

// ─────────────────────────────────────────────────────────────────────
// The exactness work left a Bézier or ellipse path to the faceted
// sweep. A translation sweep is exact since 2026-11-28, and since
// 2026-12-06 a frame that turns the profile along a flat curve is too
// (`SweepPlanarCurve.ts`: each corner's edge the curve's offset in its
// plane). An explicit station count still asks for the chords.
// ─────────────────────────────────────────────────────────────────────
describe('regression: a sweep along a Bézier or ellipse path is faceted', () => {
    /** A quarter ellipse (semi-axes 5 and 3) from (5, 0, 0) to (0, 3, 0), walked in that order. */
    function quarterEllipse(): HalfEdge {
        const mesh = new HalfEdgeMesh();
        const a = mesh.addVertex(new Vector3(5, 0, 0));
        const b = mesh.addVertex(new Vector3(0, 3, 0));
        const he = mesh.makeFaceEdge(a, b, true);
        setEdgeCurve(he, {
            type: 'ellipse', center: new Vector3(), axisU: new Vector3(5, 0, 0), axisV: new Vector3(0, 3, 0),
            startAngle: 0, sweepAngle: Math.PI / 2,
        });
        return he.vertex === b ? he : he.twin!;
    }

    function square(r: number): { mesh: HalfEdgeMesh; face: Face } {
        const mesh = new HalfEdgeMesh();
        const v0 = mesh.addVertex(new Vector3(-r, -r, 0));
        let prev = v0;
        for (const [x, y] of [[r, -r], [r, r], [-r, r]]) prev = mesh.makeEdgeVertex(prev, new Vector3(x, y, 0)).vertex;
        return { mesh, face: mesh.makeFaceEdge(prev, v0).face! };
    }

    const curvedEdges = (mesh: HalfEdgeMesh) => [...mesh.halfEdges.values()].filter((h) => h.curve.type !== 'line').length;

    it('an explicit station count: a square along a quarter ellipse is one-quad strips with straight edges, closed and clean', () => {
        const { mesh, face } = square(0.5);
        const res = sweepProfileAlongPath(mesh, face, [quarterEllipse()], { segments: 16, frameMode: 'rotation-minimizing' });
        expect(res.sideFaces.length).toBe(4 * 16);
        for (const f of res.sideFaces) expect(mesh.getFaceVertices(f)).toHaveLength(4);
        expect(curvedEdges(mesh)).toBe(0);
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
    });

    it('a translation sweep along a rising ellipse carries the ellipse along every long edge, each wall paper', async () => {
        const { developabilityCertificate, isPaperCertificate } = await import('../../analysis/DevelopabilityCertificate');
        const { mesh, face } = square(0.5);
        const p = mesh.addVertex(new Vector3(0, 0, 0));
        const q = mesh.addVertex(new Vector3(2.5, 0, 3 * Math.sin(Math.PI / 3)));
        const he = mesh.makeFaceEdge(p, q, true);
        setEdgeCurve(he, {
            type: 'ellipse', center: new Vector3(5, 0, 0), axisU: new Vector3(-5, 0, 0), axisV: new Vector3(0, 0, 3),
            startAngle: 0, sweepAngle: Math.PI / 3,
        });
        const path = he.vertex === q ? he : he.twin!;
        const res = sweepProfileAlongPath(mesh, face, [path], { frameMode: 'translation' });
        expect(res.sideFaces).toHaveLength(4);
        for (const f of res.sideFaces) {
            expect(mesh.getFaceHalfEdges(f, 'outer').filter((h) => h.curve.type === 'ellipse')).toHaveLength(2);
            expect(isPaperCertificate(developabilityCertificate(mesh, f))).toBe(true);
        }
    });

    it('carry the ellipse along the sweep\'s long edges (CLOSED 2026-12-06: each an offset of the ellipse)', async () => {
        await loadDevelopedArcEvaluator();
        const { mesh, face } = square(0.5);
        sweepProfileAlongPath(mesh, face, [quarterEllipse()], { frameMode: 'rotation-minimizing' });
        expect(curvedEdges(mesh)).toBeGreaterThan(0);
    });
});
