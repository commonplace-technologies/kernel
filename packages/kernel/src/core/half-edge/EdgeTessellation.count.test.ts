/**
 * The BSP rim sampler counts an edge's
 * samples without making them (`tessellateHalfEdgeCount`). The count must
 * be the length `tessellateHalfEdge` gives, edge for edge, or two faces
 * on one edge would sample it differently.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge } from './HalfEdgeMesh';
import { meshFromJSON } from './HalfEdgeMeshIO';
import { tessellateHalfEdge, tessellateHalfEdgeCount } from './EdgeTessellation';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { loadHostPatchImpl } from './HostPatchCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import type { EdgeCurve } from './EdgeCurve';
import coaxial from '../bsp/ExactBoolean.coaxialWalls.fixture.json';
import monogon from '../bsp/ExactBoolean.monogonSense.fixture.json';
import seam from '../bsp/ExactBoolean.reversedRailSeam.fixture.json';
import stacked from '../bsp/ExactBoolean.stackedWalls.fixture.json';
import conic from '../bsp/ExactBoolean.conicSeamEnd.fixture.json';
import corner from '../bsp/ExactBoolean.cornerClip.fixture.json';

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadHostPatchImpl(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver()]);
});

/** Every mesh snapshot in `x`, however deep. */
function snapshots(x: unknown, out: unknown[] = []): unknown[] {
    if (!x || typeof x !== 'object') return out;
    if ('vertices' in x && 'halfEdges' in x && 'faces' in x) out.push(x);
    else for (const v of Object.values(x)) snapshots(v, out);
    return out;
}

const DEVIATIONS = [1e-9, 1e-7, 1e-6, 1e-4, 1e-2, 0.5, 10];

function expectSame(he: HalfEdge, mesh: HalfEdgeMesh, deviation: number): void {
    expect(tessellateHalfEdgeCount(he, deviation, mesh), `${he.curve.type} at ${deviation}`).toBe(tessellateHalfEdge(he, deviation, mesh).length);
}

describe('tessellateHalfEdgeCount is the length of tessellateHalfEdge', () => {
    it('on every half-edge of the exact-Boolean fixtures, at chords from 1e-9 to 10', () => {
        const kinds = new Set<string>();
        for (const json of snapshots([coaxial, monogon, seam, stacked, conic, corner])) {
            const m = new HalfEdgeMesh();
            meshFromJSON(m, json as never);
            for (const he of m.halfEdges.values()) {
                kinds.add(he.curve.type);
                for (const d of DEVIATIONS) expectSame(he, m, d);
            }
        }
        expect([...kinds]).toEqual(expect.arrayContaining(['line', 'arc', 'ellipse']));
    });

    it('on arcs and ellipses of any radius and sweep, a whole circle among them', () => {
        const m = new HalfEdgeMesh();
        const a = m.addVertex(new Vector3(1, 0, 0));
        const b = m.addVertex(new Vector3(0, 1, 0));
        const he = m.makeFaceEdge(a, b);
        const set = (c: EdgeCurve) => { he.curve = c; he.twin!.curve = c; };
        let seed = 7;
        const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
        for (let i = 0; i < 400; i++) {
            const radius = 10 ** (8 * rand() - 4);
            const sweep = (i % 5 === 0 ? 2 * Math.PI : 2 * Math.PI * rand()) * (rand() < 0.5 ? -1 : 1);
            const d = 10 ** (10 * rand() - 9) * radius;
            set({ type: 'arc', center: new Vector3(), normal: new Vector3(0, 0, 1), radius, startAngle: rand(), sweepAngle: sweep, refAxis: new Vector3(1, 0, 0) });
            expectSame(he, m, d);
            set({ type: 'ellipse', center: new Vector3(), axisU: new Vector3(radius, 0, 0), axisV: new Vector3(0, radius * rand(), 0), startAngle: rand(), sweepAngle: sweep } as EdgeCurve);
            expectSame(he, m, d);
        }
        // A deviation over the radius is one chord.
        set({ type: 'arc', center: new Vector3(), normal: new Vector3(0, 0, 1), radius: 1, startAngle: 0, sweepAngle: 1, refAxis: new Vector3(1, 0, 0) });
        expect(tessellateHalfEdgeCount(he, 2, m)).toBe(2);
        // A deviation of zero is refused as `tessellateHalfEdge` refuses it.
        expect(() => tessellateHalfEdgeCount(he, 0, m)).toThrow();
    });

    it('a 1 m circle at the Boolean chord of 1e-6: the count, made without the samples', () => {
        const m = new HalfEdgeMesh();
        const { face } = m.makeCircleEdge(new Vector3(), 1, new Vector3(0, 0, 1));
        const he = face.outerLoop!;
        expect(tessellateHalfEdgeCount(he, 1e-6, m)).toBe(tessellateHalfEdge(he, 1e-6, m).length);
        expect(tessellateHalfEdgeCount(he, 1e-6, m)).toBeGreaterThan(2000);
    });
});
