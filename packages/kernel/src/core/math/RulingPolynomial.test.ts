/**
 * ADR-108 K2 — the ruling equation in closed form (`RulingPolynomial.ts`).
 *
 * The faces with polynomial rulings (a twisted quad, a developable Bézier,
 * a tangent developable over a cubic Bézier), in three frames:
 *
 *  - random lines through the face's box: every pierce is on the line and
 *    on the surface (its `(u, v)` read through an independent evaluator),
 *    and the transversal pierces are the ones the generic subdivision solve
 *    finds on the same surface;
 *  - a line touching the surface (in the tangent plane at a point, not
 *    along a ruling): one tangent pierce there;
 *  - a line along a ruling: one stretch of overlap, not pierces;
 *  - a line along every ruling of a developable Bézier (its extrusion
 *    direction): the equation vanishes, and the generic solve answers.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { surfaceAt } from '../bsp/TessellationGateway.hostPatch.testutil';
import { pointOnTangentDevelopable } from './TangentDevelopableMath';
import { faceModel, intersectCurveFace, type CurveFaceIntersection } from './CurveSurfaceIntersection';
import { bernsteinCurve, genericCurveSurface } from './CurveSurfaceSolve';
import { TOLERANCES } from './KernelTolerances';
import { FRAMES, developableBezier, tangentDevelopable, twistedQuad, type Fixture } from './CurveSurfaceIntersection.testutil';

beforeAll(async () => { await loadHostPatchImpl(); });

function rng(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
        s = (s + 0x6d2b79f5) >>> 0;
        let t = s;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

interface Kind {
    name: string;
    make: (f: (typeof FRAMES)[number]) => Fixture;
    /** The surface at the reported `(u, v)`, by an evaluator that is not the solver's. */
    at: (fx: Fixture) => (u: number, v: number) => Vector3;
}

const KINDS: Kind[] = [
    { name: 'twisted quad', make: twistedQuad, at: (fx) => (u, v) => surfaceAt(fx.face, u, v) },
    { name: 'developable bezier', make: developableBezier, at: (fx) => (u, v) => surfaceAt(fx.face, u, v) },
    {
        name: 'tangent developable', make: tangentDevelopable,
        at: (fx) => {
            const s = fx.face.surface;
            if (s.kind !== 'tangent-developable') throw new Error('kind');
            const m = { type: 'tangent-developable' as const, directrix: s.directrix, sRange: s.rulingRange };
            return (t, sv) => pointOnTangentDevelopable(m, Math.min(1, Math.max(0, t)), sv);
        },
    },
];

function points(res: CurveFaceIntersection) {
    if (res.kind !== 'intersection') throw new Error(`refused: ${res.message}`);
    return res;
}

describe('the ruling equation in closed form', () => {
    for (const f of FRAMES) {
        for (const k of KINDS) {
            const extruded = k.name === 'developable bezier';
            it(`[${f.name}] ${k.name}: 40 random lines — exact, and the subdivision solve agrees`, () => {
                const fx = k.make(f);
                const at = k.at(fx);
                const model = faceModel(fx.face, {});
                if (typeof model === 'string' || !model.surf) throw new Error('no model');
                expect(model.rulings).toBeTruthy();
                const { lo, hi } = model.bounds;
                const rand = rng(0x5eed + f.k);
                const inBox = () => new Vector3(...[0, 1, 2].map((i) => lo[i] + rand() * (hi[i] - lo[i])) as [number, number, number]);
                let pierced = 0;
                for (let n = 0; n < 40; n++) {
                    const a = inBox(), b = inBox();
                    const d = b.clone().sub(a);
                    const start = a.clone().addScaledVector(d, -1), end = b.clone().addScaledVector(d, 1);
                    const res = points(intersectCurveFace({ type: 'line', start, end }, fx.face));
                    expect(res.method).toBe('ruling-equation');
                    expect(res.certified).toBe(true);
                    const line = end.clone().sub(start);
                    for (const p of res.points) {
                        const q = start.clone().addScaledVector(line, p.t);
                        expect(q.distanceTo(p.point)).toBeLessThanOrEqual(1e-9 * fx.scale);
                        expect(at(p.u, p.v).distanceTo(p.point)).toBeLessThanOrEqual(1e-7 * fx.scale);
                    }
                    // The subdivision solve on the same surface: the same transversal points.
                    const scale = Math.max(model.surf.scale, line.length());
                    const g = genericCurveSurface(bernsteinCurve([start, end]), model.surf, TOLERANCES.railSurfaceIncidenceRel * scale);
                    const mine = res.points.filter((p) => !p.tangent).map((p) => p.point);
                    const theirs = g.points.filter((p) => !p.tangent).map((p) => p.point);
                    expect(mine.length).toBe(theirs.length);
                    for (const p of mine) expect(Math.min(...theirs.map((q) => q.distanceTo(p)))).toBeLessThanOrEqual(1e-7 * fx.scale);
                    pierced += mine.length;
                }
                expect(pierced).toBeGreaterThan(5);
            });

            it(`[${f.name}] ${k.name}: a line in the tangent plane, off the ruling, touches`, () => {
                const fx = k.make(f);
                const at = k.at(fx);
                const s = fx.face.surface;
                const [v0, v1] = s.kind === 'tangent-developable' ? s.rulingRange : [0, 1];
                const u = 0.45, v = v0 + 0.55 * (v1 - v0), h = 1e-5;
                const P = at(u, v);
                const Su = at(u + h, v).sub(at(u - h, v)).divideScalar(2 * h);
                const Sv = at(u, v + h).sub(at(u, v - h)).divideScalar(2 * h);
                // A developable surface is flat along its rulings and curved
                // across them: the line along S_u touches it.
                const dir = Su.clone().addScaledVector(Sv, -Su.dot(Sv) / Sv.lengthSq()).normalize().multiplyScalar(0.3 * fx.scale);
                const res = points(intersectCurveFace({ type: 'line', start: P.clone().sub(dir), end: P.clone().add(dir) }, fx.face));
                expect(res.method).toBe('ruling-equation');
                const near = res.points.filter((p) => p.point.distanceTo(P) <= 1e-4 * fx.scale);
                expect(near.length).toBe(1);
                expect(near[0].tangent).toBe(true);
            });

            // (A developable Bézier's rulings are all parallel: see the last test.)
            if (!extruded) it(`[${f.name}] ${k.name}: a line along a ruling is a stretch of overlap`, () => {
                const fx = k.make(f);
                const at = k.at(fx);
                const s = fx.face.surface;
                const [v0, v1] = s.kind === 'tangent-developable' ? s.rulingRange : [0, 1];
                const A = at(0.4, v0), B = at(0.4, v1);
                const d = B.clone().sub(A);
                const res = points(intersectCurveFace({ type: 'line', start: A.clone().addScaledVector(d, -0.5), end: B.clone().addScaledVector(d, 0.5) }, fx.face));
                expect(res.method).toBe('ruling-equation');
                expect(res.points).toEqual([]);
                expect(res.overlaps.filter((o) => o.inside).length).toBe(1);
                const o = res.overlaps.find((x) => x.inside)!;
                expect(o.t0).toBeCloseTo(0.25, 6);
                expect(o.t1).toBeCloseTo(0.75, 6);
            });
        }

        it(`[${f.name}] developable bezier: a line along every ruling (its extrusion) — the generic solve answers`, () => {
            const fx = developableBezier(f);
            const A = surfaceAt(fx.face, 0.3, 0), B = surfaceAt(fx.face, 0.3, 1);
            const d = B.clone().sub(A);
            const res = points(intersectCurveFace({ type: 'line', start: A.clone().addScaledVector(d, -0.5), end: B.clone().addScaledVector(d, 0.5) }, fx.face));
            expect(res.method).toBe('subdivision');
            expect(res.overlaps.some((o) => o.inside)).toBe(true);
        });
    }
});
