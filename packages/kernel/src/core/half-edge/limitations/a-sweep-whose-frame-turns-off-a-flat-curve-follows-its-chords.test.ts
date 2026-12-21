// Regression for docs/limitations/live/a-sweep-whose-frame-turns-off-a-flat-curve-follows-its-chords.md
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh, type HalfEdge } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { setEdgeCurve } from '../RadialRingCore';
import { sweepProfileAlongPath, type FrameMode } from '../Sweep';
import { loadDevelopedArcEvaluator } from '../DevelopedArcCore';
import type { EdgeCurve } from '../EdgeCurve';

// ─────────────────────────────────────────────────────────────────────
// A turning frame along a flat curve is exact (`SweepPlanarCurve.ts`).
// Off a flat curve it is not: a rotation-minimizing frame along a
// Bézier that leaves its plane, a fixed-up frame on a tilted plane, and
// a sharp corner beside a curve follow the curve's chords.
// ─────────────────────────────────────────────────────────────────────
describe('regression: a sweep whose frame turns off a flat curve follows its chords', () => {
    beforeAll(async () => { await loadDevelopedArcEvaluator(); });

    /** Path edges in their own mesh, each walked from its first point. */
    function path(pieces: { a: Vector3; b: Vector3; curve?: EdgeCurve }[]): HalfEdge[] {
        const mesh = new HalfEdgeMesh();
        const vertexAt = (p: Vector3) => [...mesh.vertices.values()].find((v) => v.position.distanceTo(p) < 1e-12) ?? mesh.addVertex(p.clone());
        return pieces.map(({ a, b, curve }) => {
            const vb = vertexAt(b);
            const he = mesh.makeFaceEdge(vertexAt(a), vb, true);
            if (curve) setEdgeCurve(he, curve);
            return he.vertex === vb ? he : he.twin!;
        });
    }

    function sweep(p: HalfEdge[], frameMode?: FrameMode) {
        const mesh = new HalfEdgeMesh();
        const r = 0.3;
        const v0 = mesh.addVertex(new Vector3(-r, -r, 0));
        let prev = v0;
        for (const [x, y] of [[r, -r], [r, r], [-r, r]]) prev = mesh.makeEdgeVertex(prev, new Vector3(x, y, 0)).vertex;
        const face = mesh.makeFaceEdge(prev, v0).face!;
        const res = sweepProfileAlongPath(mesh, face, p, frameMode ? { frameMode } : undefined);
        const rims = [...mesh.halfEdges.values()].filter((h) => h.curve.type === 'trim-rim').length / 2;
        return { mesh, res, rims };
    }

    /** A cubic that rises out of its plane. */
    const twisted = () => path([{ a: new Vector3(0, 0, 0), b: new Vector3(4, 4, 2), curve: { type: 'bezier-cubic', controls: [new Vector3(0, 0, 0), new Vector3(3, 0, 0), new Vector3(4, 2, 1.5), new Vector3(4, 4, 2)] } }]);

    /** A quarter ellipse in the plane tilted 45° about x. */
    const tilted = () => {
        const u = new Vector3(5, 0, 0), v = new Vector3(0, 3, 3).normalize().multiplyScalar(3);
        return path([{ a: u.clone(), b: v.clone(), curve: { type: 'ellipse', center: new Vector3(), axisU: u, axisV: v, startAngle: 0, sweepAngle: Math.PI / 2 } }]);
    };

    it('today: a rotation-minimizing frame along a Bézier that leaves its plane follows its chords, closed and clean', () => {
        const { mesh, res, rims } = sweep(twisted(), 'rotation-minimizing');
        expect(rims).toBe(0);
        expect(res.sideFaces.length).toBeGreaterThan(4);
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
    });

    it('today: a fixed-up frame asked for on a tilted ellipse follows its chords; with no frame asked it is exact', () => {
        const asked = sweep(tilted(), 'fixed-up');
        expect(asked.rims).toBe(0);
        expect(validateMesh(asked.mesh, undefined, { expectClosed: true })).toEqual([]);
        const unasked = sweep(tilted());
        expect(unasked.rims).toBe(4);
        expect(validateMesh(unasked.mesh, undefined, { expectClosed: true })).toEqual([]);
    });

    it('today: a sharp corner beside an ellipse follows its chords (inherent: no plane miter exists)', () => {
        const e: EdgeCurve = { type: 'ellipse', center: new Vector3(), axisU: new Vector3(5, 0, 0), axisV: new Vector3(0, 3, 0), startAngle: 0, sweepAngle: Math.PI / 2 };
        const p = path([{ a: new Vector3(3, -2, 0), b: new Vector3(5, 0, 0) }, { a: new Vector3(5, 0, 0), b: new Vector3(0, 3, 0), curve: e }]);
        const { mesh, rims } = sweep(p, 'rotation-minimizing');
        expect(rims).toBe(0);
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
    });

    it.fails('SHOULD carry the curve along a sweep whose frame turns off a flat curve (a swept kind, which the kernel does not add)', () => {
        expect(sweep(twisted(), 'rotation-minimizing').rims).toBeGreaterThan(0);
    });
});
