/**
 * ADR-108 D7 — geodesic sub-arcs: the circle through three points of a
 * wall that does not unroll, a geodesic ring or arc split as a sweep span,
 * the crossings of two geodesic circles (K1) and validator rule 15 for an
 * open arc.
 *
 * Walls: the hyperbolic paraboloid `z = x·y`, a general twisted quad and a
 * band between tilted circles, in three frames. Truth never comes from the
 * evaluator under test: geodesic distances are a discrete energy-minimizing
 * path's (`discreteGeodesicDistance`), points are on the wall by the chart
 * (`footOnWall`), areas the chart's quadrature.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import type { HalfEdge } from './HalfEdgeMesh';
import { bindSurfaceTrimHost, isGeodesicCircleTrim, type GeodesicCircleTrim } from './EdgeCurve';
import { developedArcImplOrNull, loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { RAIL_ACCESS } from './DevelopedArcTrim';
import { geodesicArcThrough, geodesicCircleUVAt } from './GeodesicCircleTrim';
import { imprintDevelopedCircle } from './DevelopedCircleImprint';
import { computeEulerPoincareCounts, validateMesh } from './MeshValidator';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { computeFaceSurfaceArea } from './FaceArea';
import { planOffset } from './OffsetPlan';
import { intersectCurves } from '../math/CurveIntersection';
import { tessellateMeshForBsp } from '../bsp/TessellationGateway';
import { openEdges, quantKey } from '../bsp/TessellationGateway.hostPatch.testutil';
import {
    FRAMES, discreteGeodesicDistance, enclosedArea, footOnWall, hyparSheet, tiltedBand, twistedQuad, type Frame, type GWall,
} from './GeodesicCircle.testutil';
import { rewriteCurveRecord } from './EdgeCurveCopy.testutil';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

const RULES = { checkLoopMembership: true, checkFaceLiveness: true, checkCoplanarFold: true } as const;
const impl = () => developedArcImplOrNull()!;

const WALLS: Array<{ make: (f: Frame) => GWall; r: number; solid: boolean }> = [
    { make: hyparSheet, r: 0.8, solid: false },
    { make: twistedQuad, r: 0.9, solid: false },
    { make: (f) => tiltedBand(f), r: 1.5, solid: true },
];

const relGap = (w: GWall, c: GeodesicCircleTrim, p: Vector3): number => {
    const ft = footOnWall(w.host, p)!;
    return Math.abs(discreteGeodesicDistance(w.host, c.uvCurve.center, [ft.u, ft.v]) - c.uvCurve.radius) / c.uvCurve.radius;
};

describe('ADR-108 D7 — the geodesic circle through three points', () => {
    for (const f of FRAMES) {
        for (const { make } of WALLS) {
            it(`[${make(f).name}] its center is at the same geodesic distance from all three; the sweep passes the middle one`, () => {
                const w = make(f);
                const [cu, cv] = w.center;
                const pts: [[number, number], [number, number], [number, number]] = [
                    [cu - 0.12, cv - 0.1], [cu + 0.03, cv + 0.15], [cu + 0.14, cv - 0.06],
                ];
                const res = geodesicArcThrough(w.host, pts, [cu, cv], RAIL_ACCESS);
                expect(res.ok).toBe(true);
                if (!res.ok) return;
                const c = res.uvCurve;
                for (const p of pts) {
                    const L = discreteGeodesicDistance(w.host, c.center, p);
                    expect(Math.abs(L - c.radius) / c.radius).toBeLessThan(1e-7);
                }
                // The sweep runs from the first through the second to the third.
                const trim: GeodesicCircleTrim = { type: 'surface-trim', hostFaceId: w.host.id, uvCurve: c };
                const uv = geodesicCircleUVAt(trim, w.host, RAIL_ACCESS, [0, 1]);
                expect(Math.hypot(uv[0][0] - pts[0][0], uv[0][1] - pts[0][1])).toBeLessThan(1e-9);
                expect(Math.hypot(uv[1][0] - pts[2][0], uv[1][1] - pts[2][1])).toBeLessThan(1e-9);
                const t = impl().geodesic.paramAt(trim, w.host, pts[1]);
                expect(t).not.toBeNull();
                expect(t!).toBeGreaterThan(0);
                expect(t!).toBeLessThan(1);
            }, 60_000);
        }
    }

    it('three points on one geodesic have no circle', () => {
        const w = hyparSheet(FRAMES[0]);
        // A ruling of the hypar is a straight line on it: a geodesic.
        const res = geodesicArcThrough(w.host, [[0.5, 0.2], [0.5, 0.5], [0.5, 0.8]], [0.6, 0.5], RAIL_ACCESS);
        expect(res.ok).toBe(false);
    });
});

describe('ADR-108 D7 — splitEdge on a geodesic ring and on a geodesic arc', () => {
    for (const f of FRAMES) {
        for (const { make, r, solid } of WALLS) {
            it(`[${make(f).name}] a ring split at a point is two arcs of the same circle; the disc keeps its area; the soups close`, () => {
                const w = make(f);
                const res = imprintDevelopedCircle(w.mesh, w.host, w.center, r * f.k);
                const ring = res.trim as GeodesicCircleTrim;
                const area0 = computeFaceSurfaceArea(w.mesh, res.disc);
                const before = computeEulerPoincareCounts(w.mesh);
                const p = impl().developedArcPoints(ring, w.host, [0.37])[0];
                const M = w.mesh.splitEdge(res.discEdge, p);
                expect(M.position.distanceTo(p)).toBeLessThan(1e-9 * w.scale);
                const after = computeEulerPoincareCounts(w.mesh);
                expect([after.V - before.V, after.E - before.E, after.F - before.F, after.H - before.H]).toEqual([1, 1, 0, 0]);
                const arcs = [...w.mesh.halfEdges.values()].filter((h) => isGeodesicCircleTrim(h.curve) && h.face === res.disc);
                expect(arcs).toHaveLength(2);
                const sweeps = arcs.map((h) => (h.curve as GeodesicCircleTrim).uvCurve.sweepAngle);
                expect(Math.abs(Math.abs(sweeps[0] + sweeps[1]) - 2 * Math.PI)).toBeLessThan(1e-12);
                for (const h of arcs) {
                    const c = h.curve as GeodesicCircleTrim;
                    expect(c.uvCurve.center).toEqual(ring.uvCurve.center);
                    expect(c.uvCurve.radius).toBe(ring.uvCurve.radius);
                    for (const q of sampleHalfEdgeUniform(h, 5, w.mesh).slice(1, -1)) expect(relGap(w, c, q)).toBeLessThan(1e-7);
                }
                expect(validateMesh(w.mesh, solid ? '+1' : undefined, { ...RULES, expectClosed: solid })).toEqual([]);
                expect(Math.abs(computeFaceSurfaceArea(w.mesh, res.disc) - area0) / area0).toBeLessThan(1e-6);
                const n = 256;
                const exact = enclosedArea(w.host, w.center, geodesicCircleUVAt(ring, w.host, RAIL_ACCESS, Array.from({ length: n }, (_, i) => i / n)));
                expect(Math.abs(computeFaceSurfaceArea(w.mesh, res.disc) - exact) / exact).toBeLessThan(1e-4);
                if (solid) {
                    const gl = halfEdgeToMeshGL(w.mesh, 0);
                    expect(openDirected(gl.triVerts)).toBe(0);
                    expect(openEdges(tessellateMeshForBsp(w.mesh, 'A'), quantKey(w.scale))).toBe(0);
                }
                // A circle split like this is raised as a piece (ADR-026 4c-X, `CirclePieceBump.ts`).
                expect(planOffset(w.mesh, res.disc, 0.1 * f.k).kind).not.toBe('reject');
                w.mesh.extrudeFace(res.disc, 0.1 * f.k);
                expect(validateMesh(w.mesh, solid ? '+1' : undefined, { ...RULES, expectClosed: solid })).toEqual([]);
                if (solid) {
                    expect(openDirected(halfEdgeToMeshGL(w.mesh, 0).triVerts)).toBe(0);
                    expect(openEdges(tessellateMeshForBsp(w.mesh, 'A'), quantKey(w.scale))).toBe(0);
                }
            }, 60_000);
        }

        it(`[hypar, ${f.name}] an open arc split at a point: two arcs, every point where it was`, () => {
            const w = hyparSheet(f);
            const res = geodesicArcThrough(w.host, [[0.35, 0.4], [0.5, 0.62], [0.62, 0.45]], w.center, RAIL_ACCESS);
            if (!res.ok) throw new Error('no arc');
            const trim: GeodesicCircleTrim = { type: 'surface-trim', hostFaceId: w.host.id, uvCurve: res.uvCurve };
            bindSurfaceTrimHost(trim, w.host);
            const [a, b] = impl().developedArcPoints(trim, w.host, [0, 1]);
            const v0 = w.mesh.addVertex(a), v1 = w.mesh.addVertex(b);
            const he = w.mesh.makeFaceEdge(v0, v1);
            he.curve = trim;
            he.twin!.curve = trim;
            const before = sampleHalfEdgeUniform(he, 33, w.mesh);
            const mid = impl().developedArcPoints(trim, w.host, [0.6])[0];
            w.mesh.splitEdge(he, mid);
            expect(validateMesh(w.mesh, undefined, RULES)).toEqual([]);
            const pieces = [...w.mesh.halfEdges.values()].filter((h) => isGeodesicCircleTrim(h.curve));
            expect(pieces).toHaveLength(4);
            // Every old sample is on one of the two pieces' polylines.
            const after = new Set<HalfEdge>();
            for (const h of pieces) if (!after.has(h.twin!)) after.add(h);
            const poly = [...after].flatMap((h) => sampleHalfEdgeUniform(h, 513, w.mesh));
            for (const p of before) expect(Math.min(...poly.map((q) => q.distanceTo(p)))).toBeLessThan(0.01 * res.uvCurve.radius);
            for (const h of after) {
                for (const q of sampleHalfEdgeUniform(h, 5, w.mesh)) expect(relGap(w, h.curve as GeodesicCircleTrim, q)).toBeLessThan(1e-7);
            }
        }, 60_000);
    }
});

/** Directed edges without a reverse partner. */
function openDirected(tri: Uint32Array): number {
    const count = new Map<string, number>();
    for (let i = 0; i < tri.length; i += 3) {
        for (let j = 0; j < 3; j++) {
            const e = `${tri[i + j]}>${tri[i + (j + 1) % 3]}`;
            count.set(e, (count.get(e) ?? 0) + 1);
        }
    }
    let open = 0;
    for (const [e, c] of count) {
        const [a, b] = e.split('>');
        open += Math.abs(c - (count.get(`${b}>${a}`) ?? 0));
    }
    return open;
}

describe('ADR-108 D7 — K1: two geodesic circles on one wall', () => {
    for (const f of FRAMES) {
        it(`[hypar, ${f.name}] intersectCurves solves them on the log map: each crossing on both circles`, () => {
            const w = hyparSheet(f);
            const mk = (center: [number, number], radius: number): { trim: GeodesicCircleTrim; start: Vector3 } => {
                const trim: GeodesicCircleTrim = {
                    type: 'surface-trim', hostFaceId: w.host.id,
                    uvCurve: { type: 'geodesic-circle', center, radius, startAngle: 0, sweepAngle: 2 * Math.PI },
                };
                return { trim, start: impl().developedArcPoints(trim, w.host, [0])[0] };
            };
            const a = mk([w.center[0] - 0.06, w.center[1]], 0.7 * f.k);
            const b = mk([w.center[0] + 0.06, w.center[1] + 0.03], 0.6 * f.k);
            const res = intersectCurves(
                { curve: a.trim, start: a.start, end: a.start },
                { curve: b.trim, start: b.start, end: b.start },
                { hostOf: () => w.host },
            );
            expect(res.kind).toBe('ok');
            if (res.kind !== 'ok') return;
            expect(res.method).toBe('geodesic');
            expect(res.crossings).toHaveLength(2);
            for (const c of res.crossings) {
                expect(footOnWall(w.host, c.point)!.point.distanceTo(c.point)).toBeLessThan(1e-9 * w.scale);
                expect(relGap(w, a.trim, c.point)).toBeLessThan(1e-7);
                expect(relGap(w, b.trim, c.point)).toBeLessThan(1e-7);
                expect(c.gap).toBeLessThan(1e-9 * w.scale);
            }
        }, 60_000);
    }
});

describe('ADR-108 D7 — rule 15 on an open geodesic arc', () => {
    function arcOnHypar(): { w: GWall; he: HalfEdge; trim: GeodesicCircleTrim } {
        const w = hyparSheet(FRAMES[0]);
        const res = geodesicArcThrough(w.host, [[0.35, 0.4], [0.5, 0.62], [0.62, 0.45]], w.center, RAIL_ACCESS);
        if (!res.ok) throw new Error('no arc');
        const trim: GeodesicCircleTrim = { type: 'surface-trim', hostFaceId: w.host.id, uvCurve: res.uvCurve };
        bindSurfaceTrimHost(trim, w.host);
        const [a, b] = impl().developedArcPoints(trim, w.host, [0, 1]);
        const he = w.mesh.makeFaceEdge(w.mesh.addVertex(a), w.mesh.addVertex(b));
        he.curve = trim;
        he.twin!.curve = trim;
        return { w, he, trim };
    }

    it('positive: an open arc wire on the wall is clean', () => {
        expect(validateMesh(arcOnHypar().w.mesh, undefined, RULES)).toEqual([]);
    });

    it('(e) an open edge carrying a full sweep is reported', () => {
        const { w, trim } = arcOnHypar();
        rewriteCurveRecord(w.mesh, trim, (t) => { t.uvCurve = { ...trim.uvCurve, sweepAngle: 2 * Math.PI }; });
        expect(validateMesh(w.mesh).some((e) => /15\(e\)/.test(e))).toBe(true);
    });

    it('(f) an arc that runs off the face is reported', () => {
        const { w, trim } = arcOnHypar();
        // Its center moved to the face's edge: the arc dips off it.
        rewriteCurveRecord(w.mesh, trim, (t) => { t.uvCurve = { ...trim.uvCurve, center: [trim.uvCurve.center[0], 0.02] }; });
        const errs = validateMesh(w.mesh);
        expect(errs.some((e) => /15\(f\).*geodesic arc is not on its host/.test(e)), errs.join('\n')).toBe(true);
    });
});
