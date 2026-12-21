/**
 * ADR-029 — under an explicit station count the faceted sweep follows a
 * Bézier path edge by length (`SweepPathBezier.ts`), as it does an
 * ellipse: every station on the curve, spaced by length.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { setEdgeCurve } from './RadialRingCore';
import { pathArclengthAt, sweepProfileAlongPath } from './Sweep';
import type { BezierCurve } from './EdgeCurve';
import { pointOnBezier } from '../math/BezierMath';

/** A cubic that leaves its plane: from the origin up and round. */
const BEZ: BezierCurve = { type: 'bezier-cubic', controls: [new Vector3(0, 0, 0), new Vector3(3, 0, 0), new Vector3(4, 2, 1.5), new Vector3(4, 4, 2)] };

function pathEdge(reversed: boolean) {
    const paths = new HalfEdgeMesh();
    const a = paths.addVertex(BEZ.controls[0].clone());
    const b = paths.addVertex(BEZ.controls[3].clone());
    const he = paths.makeFaceEdge(a, b, true);
    setEdgeCurve(he, BEZ);
    const fwd = he.vertex === b ? he : he.twin!;
    return reversed ? fwd.twin! : fwd;
}

/** Distance from `p` to the cubic (dense samples, then a ternary refine). */
function offBezier(p: Vector3): number {
    const d = (t: number) => pointOnBezier(BEZ, t).distanceTo(p);
    let best = 0;
    for (let i = 1; i <= 400; i++) if (d(i / 400) < d(best / 400)) best = i;
    let lo = Math.max(0, (best - 1) / 400), hi = Math.min(1, (best + 1) / 400);
    for (let it = 0; it < 80; it++) {
        const m1 = lo + (hi - lo) / 3, m2 = hi - (hi - lo) / 3;
        if (d(m1) < d(m2)) hi = m2; else lo = m1;
    }
    return d((lo + hi) / 2);
}

describe('ADR-029 — a Bézier path at an explicit station count', () => {
    it.each([false, true])('stations on the curve, spaced by length (walked backward: %s); a clean closed solid', (reversed) => {
        const path = pathEdge(reversed);
        const pts = [0, 0.25, 0.5, 0.75, 1].map((t) => pathArclengthAt([path], t).point);
        for (const p of pts) expect(offBezier(p)).toBeLessThan(1e-9);
        // Equal lengths between: a dense polyline of the curve, cut at the stations.
        const dense = Array.from({ length: 4001 }, (_, i) => pointOnBezier(BEZ, i / 4000));
        let total = 0;
        for (let i = 1; i < dense.length; i++) total += dense[i].distanceTo(dense[i - 1]);
        const along = (p: Vector3) => {
            let best = 0;
            for (let i = 1; i < dense.length; i++) if (dense[i].distanceTo(p) < dense[best].distanceTo(p)) best = i;
            let len = 0;
            for (let i = 1; i <= best; i++) len += dense[i].distanceTo(dense[i - 1]);
            return reversed ? total - len : len;
        };
        pts.forEach((p, k) => expect(Math.abs(along(p) - (k / 4) * total) / total).toBeLessThan(2e-3));

        const mesh = new HalfEdgeMesh();
        const v0 = mesh.addVertex(new Vector3(-0.2, -0.2, 0));
        let prev = v0;
        for (const [x, y] of [[0.2, -0.2], [0.2, 0.2], [-0.2, 0.2]]) prev = mesh.makeEdgeVertex(prev, new Vector3(x, y, 0)).vertex;
        const face = mesh.makeFaceEdge(prev, v0).face!;
        const res = sweepProfileAlongPath(mesh, face, [path], { segments: 12, frameMode: 'rotation-minimizing' });
        expect(res.sideFaces).toHaveLength(4 * 12);
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
    });
});
