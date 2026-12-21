/**
 * Before the lazy half of the curved-edge geometry has loaded
 * (`CurvedEdgeOps`, in the developed-arc chunk, off first paint), a
 * freeform curve is refused or skipped, never read as its chord; once it
 * has loaded, the same calls work. This file must not load the chunk
 * before its first test: vitest gives each file its own module state.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge } from './HalfEdgeMesh';
import { curvedEdgeOpsOrNull, halfEdgeCurveLength } from './CurvedEdgeGeometry';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { tessellateHalfEdge } from './EdgeTessellation';
import { splitEdgesByCutter } from './MeshEdgeSplit';

// Self-contained on purpose: the shared fixtures import the lazy chunk.
const P = (x: number, y: number) => new Vector3(x, y, 0);
function arch() {
    const mesh = new HalfEdgeMesh();
    const controls = [P(0, 0), P(1, 2), P(2, 3), P(3, 2), P(4, 0)];
    const a = mesh.addVertex(controls[0].clone());
    const b = mesh.addVertex(controls[4].clone());
    const he = mesh.makeRationalBezierGeneralEdge(a, b, { type: 'rational-bezier-general', controls, weights: [1, 2, 1, 2, 1] });
    return { mesh, he, P };
}
function edges(mesh: HalfEdgeMesh): HalfEdge[] {
    const seen = new Set<HalfEdge>();
    return [...mesh.halfEdges.values()].filter((h) => {
        if (seen.has(h)) return false;
        seen.add(h);
        if (h.twin) seen.add(h.twin);
        return true;
    });
}

describe('freeform curves before and after the lazy half loads', () => {
    it('refuses or skips until loaded, then works', async () => {
        const f = arch();
        // Creating the edge started the load; it has not finished.
        expect(curvedEdgeOpsOrNull()).toBeNull();
        const onCurve = tessellateHalfEdge(f.he)[16].clone();
        const before = JSON.stringify(f.mesh.toJSON());

        // Split: refused, mesh untouched (it used to keep the whole curve on one half).
        expect(() => f.mesh.splitEdge(f.he, onCurve)).toThrow(/still loading/);
        expect(JSON.stringify(f.mesh.toJSON())).toBe(before);
        // Found and cut on the curve only, so not at all yet; never on the chord.
        expect(f.mesh.findEdgeAtPoint(onCurve, 0.01)).toBeNull();
        expect(f.mesh.findEdgeAtPoint(f.P(2, 0), 0.1)).toBeNull();
        expect(splitEdgesByCutter(f.mesh, { type: 'line', start: f.P(1.3, -1), end: f.P(1.3, 4) })).toHaveLength(0);
        // Length: the render tessellation's, close to the curve and far from the 4-long chord.
        const early = halfEdgeCurveLength(f.he, f.mesh);
        expect(early).toBeGreaterThan(5.5);

        await loadDevelopedArcEvaluator();
        expect(curvedEdgeOpsOrNull()).not.toBeNull();
        const found = f.mesh.findEdgeAtPoint(onCurve, 0.01);
        expect(found === f.he || found === f.he.twin).toBe(true);
        expect(halfEdgeCurveLength(f.he, f.mesh) / early).toBeCloseTo(1, 2);
        f.mesh.splitEdge(f.he, onCurve);
        expect(edges(f.mesh)).toHaveLength(2);
        for (const e of edges(f.mesh)) expect(e.curve.type).toBe('rational-bezier-general');
    });
});
