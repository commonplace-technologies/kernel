/**
 * The nearest point of a `patch-intersection` edge reads the curve through
 * ONE prepared evaluator, and its bracketing samples (the curve at
 * `i / 64`) are solved once per curve, not again for every point asked.
 * ABC 00061923's push (2026-12-01): the exact imprint on a thread body asks
 * the nearest point of the same helical edges millions of times
 * (`onEdgeInterior`, the trim clip's bisection), and each search solved its
 * 65 samples afresh, re-checking the whole curve against its preparation
 * at every point. The answers must not change: the same `t`, the same
 * point, bit for bit.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge } from './HalfEdgeMesh';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { patchIntersectionImplOrNull } from './PatchIntersectionCore';
import type { PatchIntersectionCurve } from './EdgeCurve';
import type { RailPairValue } from '../math/RailPairEval';
import { TOLERANCES } from '../math/KernelTolerances';
import { nearestOnCurve, nearestOnHalfEdgeCurve, parametricCurveOf, pointOnFreeformEdgeInterior } from './CurvedEdgeOps';
import { rewriteEdgeCurve } from './EdgeCurveCopy';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

const P = (x: number, y: number, z: number): Vector3 => new Vector3(x, y, z);
const N = 9;
const ws = Array.from({ length: N }, (_, i) => i / (N - 1));

/** A level sheet z = 0.5 over [-1, 3]² meeting the half cylinder about (1, 1) of radius 1: a half circle. */
function halfCircle(): PatchIntersectionCurve {
    const sheet: RailPairValue = { railA: { type: 'segment', a: P(-1, -1, 0.5), b: P(3, -1, 0.5) }, railB: { type: 'segment', a: P(-1, 3, 0.5), b: P(3, 3, 0.5) } };
    const arc = (z: number) => ({ type: 'arc' as const, center: P(1, 1, z), radius: 1, normal: P(0, 0, 1), refAxis: P(1, 0, 0), startAngle: 0, sweepAngle: Math.PI });
    const cylinder: RailPairValue = { railA: arc(-3), railB: arc(3) };
    const points = ws.map((w) => P(1 + Math.cos(Math.PI * w), 1 + Math.sin(Math.PI * w), 0.5));
    return {
        type: 'patch-intersection',
        surfaces: [{ rails: sheet }, { rails: cylinder }],
        nodes: points.map((p, i) => [(p.x + 1) / 4, (p.y + 1) / 4, ws[i], (p.z + 3) / 6]),
        points,
    };
}

function edge(c: PatchIntersectionCurve): HalfEdge {
    const mesh = new HalfEdgeMesh();
    const v0 = mesh.addVertex(c.points[0].clone());
    const { edge: e } = mesh.makeEdgeVertex(v0, c.points[N - 1].clone());
    e.curve = c;
    e.twin!.curve = c;
    return e;
}

const probes = [P(2.3, 1.4, 0.7), P(0.2, 1.9, 0.5), P(1, 3, -1), P(-0.5, 0.9, 0.5), P(1.7071, 1.7071, 0.5)];

describe('nearest point on a patch-intersection edge', () => {
    it('gives the same answer as the plain search over the curve, bit for bit', () => {
        const c = halfCircle();
        const he = edge(c);
        const at = parametricCurveOf(c)!;
        for (const p of probes) {
            const plain = nearestOnCurve(at, p);
            const near = nearestOnHalfEdgeCurve(he, p)!;
            expect(near.t).toBe(plain.t);
            expect([near.point.x, near.point.y, near.point.z]).toEqual([plain.point.x, plain.point.y, plain.point.z]);
            expect(near.distance).toBe(plain.distance);
        }
    });

    it('solves its bracketing samples once per curve, not per search', () => {
        const c = halfCircle();
        const he = edge(c);
        const impl = patchIntersectionImplOrNull()!;
        nearestOnHalfEdgeCurve(he, probes[0]);
        let reads = 0;
        const pointsAt = vi.spyOn(impl, 'pointsAt');
        const evaluator = impl.evaluator.bind(impl);
        const spy = vi.spyOn(impl, 'evaluator').mockImplementation((curve) => {
            const at = evaluator(curve);
            return (t) => { reads++; return at(t); };
        });
        try {
            nearestOnHalfEdgeCurve(he, probes[1]);
            expect(pointsAt).not.toHaveBeenCalled();
            // The golden section, its midpoint and the two ends: none of the 65 samples.
            expect(reads).toBeGreaterThan(0);
            expect(reads).toBeLessThanOrEqual(80 + 2 + 3);
        } finally {
            spy.mockRestore();
            pointsAt.mockRestore();
        }
    });

    it('solves the samples afresh once the curve has moved', () => {
        const c = halfCircle();
        const he = edge(c);
        const before = nearestOnHalfEdgeCurve(he, probes[0])!;
        rewriteEdgeCurve<typeof c>(he, (m) => {
            for (const q of m.points) q.z += 1;
            for (const n of m.nodes) n[3] += 1 / 6;
            (m.surfaces[0] as { rails: RailPairValue }).rails = {
                railA: { type: 'segment', a: P(-1, -1, 1.5), b: P(3, -1, 1.5) },
                railB: { type: 'segment', a: P(-1, 3, 1.5), b: P(3, 3, 1.5) },
            };
        });
        const after = nearestOnHalfEdgeCurve(he, probes[0])!;
        expect(after.point.z).toBeCloseTo(before.point.z + 1, 9);
    });

    it('tells a point off the curve without searching it, with the answer the search gives', () => {
        const c = halfCircle();
        const he = edge(c);
        const impl = patchIntersectionImplOrNull()!;
        const at = parametricCurveOf(c)!;
        // A grid round the half circle, near it and far, at tolerances either side of the distances.
        let told = 0;
        for (let i = 0; i <= 24; i++) for (let j = 0; j <= 24; j++) for (const dz of [0, 1e-7, 0.01, 0.3]) {
            const p = P(-0.5 + i * 3 / 24, 0.5 + j * 3 / 24 * 0.9, 0.5 + dz);
            const plain = nearestOnCurve(at, p);
            for (const tol of [1e-6, 0.05, 0.5]) {
                if (impl.clearOf(c, p, tol)) { told++; expect(plain.distance).toBeGreaterThan(tol); }
                const got = pointOnFreeformEdgeInterior(he, p, tol);
                const inset = TOLERANCES.curveSplitParamInset;
                const want = plain.t <= inset || plain.t >= 1 - inset || plain.distance > tol ? false : plain;
                if (want === false) expect(got).toBe(false);
                else expect(got && [got.t, got.distance]).toEqual([want.t, want.distance]);
            }
        }
        expect(told).toBeGreaterThan(1000);
    });

    it('reads no point of the curve to tell off a far point', () => {
        const c = halfCircle();
        const he = edge(c);
        const impl = patchIntersectionImplOrNull()!;
        impl.clearOf(c, P(10, 10, 10), 1e-6);
        const evaluator = vi.spyOn(impl, 'evaluator');
        const samples = vi.spyOn(impl, 'uniformSamples');
        try {
            expect(pointOnFreeformEdgeInterior(he, P(1, 1, 0.5), 1e-6)).toBe(false);
            expect(evaluator).not.toHaveBeenCalled();
            expect(samples).not.toHaveBeenCalled();
        } finally {
            evaluator.mockRestore();
            samples.mockRestore();
        }
    });
});
