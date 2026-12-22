/**
 * Plan 080 P5: a flat face is imprinted through its cluster's
 * `Arrangement2D`, so curves of one call that cross each other are cut
 * where they cross, as a draw would cut them.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { LINE_CURVE, type ArcCurve } from '../half-edge/EdgeCurve';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { imprint } from '../half-edge/Imprint';
import { validateMesh } from '../half-edge/MeshValidator';
import { setEngineTally } from './EngineTally';
import { setFlatImprintRoute } from './ImprintArrangement';

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver()]);
});

const V = (x: number, y: number, z = 0) => new Vector3(x, y, z);

/** A flat pentagon (four-sided flat faces are `ruled`), side about `k`, facing +z (or −z). */
function pentagon(k: number, down = false): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const pts = [V(0, 0), V(k, 0), V(k, k), V(0.5 * k, 1.5 * k), V(0, k)];
    if (down) pts.reverse();
    const vs = [mesh.addVertex(pts[0])];
    for (let i = 1; i < pts.length; i++) vs.push(mesh.makeEdgeVertex(vs[i - 1], pts[i]).vertex);
    mesh.makeFaceEdge(vs[vs.length - 1], vs[0]);
    return mesh;
}

function run(mesh: HalfEdgeMesh, curves: Parameters<typeof imprint>[1], tol: number): string[] {
    const events: string[] = [];
    setEngineTally((e) => events.push(e));
    try {
        imprint(mesh, curves, [...mesh.faces.values()], { tol });
    } finally {
        setEngineTally(null);
    }
    return events;
}

describe('imprint on a flat face through the arrangement', () => {
    for (const k of [1, 1e-2, 100]) {
        it(`cuts two lines of one call where they cross (scale ${k})`, () => {
            const mesh = pentagon(k);
            const events = run(mesh, [
                { curve: LINE_CURVE, start: V(0.5 * k, 0), end: V(0.5 * k, 1.5 * k) },
                { curve: LINE_CURVE, start: V(0, 0.5 * k), end: V(k, 0.5 * k) },
            ], 1e-7 * k);
            expect(events).toContain('imprint:arrangement');
            expect(mesh.faces.size).toBe(4);
            expect(validateMesh(mesh)).toEqual([]);
        });
    }

    it('cuts a line and an arc of one call where they cross', () => {
        const mesh = pentagon(1);
        const arc: ArcCurve = {
            type: 'arc', center: V(0.5, 0), normal: V(0, 0, 1), radius: 0.4, startAngle: 0, sweepAngle: Math.PI,
            refAxis: V(1, 0, 0),
        };
        const events = run(mesh, [
            { curve: arc, start: V(0.9, 0), end: V(0.1, 0) },
            { curve: LINE_CURVE, start: V(0.5, 0), end: V(0.5, 1.5) },
        ], 1e-7);
        expect(events).toContain('imprint:arrangement');
        // The arc's half-disc split in two by the line, and the rest in two.
        expect(mesh.faces.size).toBe(4);
        expect(validateMesh(mesh)).toEqual([]);
    });

    for (const down of [false, true]) {
        for (const sweep of [2 * Math.PI, -2 * Math.PI]) {
            it(`stores a whole circle's sense on both halves (face ${down ? 'down' : 'up'}, sweep ${sweep > 0 ? '+' : '−'})`, () => {
                const mesh = pentagon(1, down);
                const circle: ArcCurve = { type: 'arc', center: V(0.5, 0.5), normal: V(0, 0, 1), radius: 0.2, startAngle: 0, sweepAngle: sweep, refAxis: V(1, 0, 0) };
                const events = run(mesh, [{ curve: circle, start: V(0.7, 0.5), end: V(0.7, 0.5) }], 1e-7);
                expect(events).toContain('imprint:arrangement');
                expect(mesh.faces.size).toBe(2);
                expect(validateMesh(mesh)).toEqual([]);
            });
        }
    }

    it('was not cut by the per-stretch imprint', () => {
        const was = setFlatImprintRoute(false);
        try {
            const mesh = pentagon(1);
            run(mesh, [
                { curve: LINE_CURVE, start: V(0.5, 0), end: V(0.5, 1.5) },
                { curve: LINE_CURVE, start: V(0, 0.5), end: V(1, 0.5) },
            ], 1e-7);
            expect(mesh.faces.size).not.toBe(4);
        } finally {
            setFlatImprintRoute(was);
        }
    });
});
