/**
 * The `…Into` reads of a surface give, bit for bit, what `point` and
 * `partials` give, in any order of calls (the patch evaluator keeps its
 * last full evaluation, and a point read at the same `(u, v)` copies it).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import { patchSurface, sampledSurface, type PatchPiece, type SurfaceEval } from './CurveSurfaceSolve';
import { surfacePartialsInto, surfacePointInto } from './SurfaceEvalInto';
import { trimAt, trimPieceAt } from '../half-edge/ParametricTrimEval';
import type { ParametricTrimCurve, ParametricTrimPiece } from '../half-edge/ParametricTrim';

/** A deterministic generator (mulberry32). */
function rng(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const same = (a: Vector3, b: Vector3): boolean => Object.is(a.x, b.x) && Object.is(a.y, b.y) && Object.is(a.z, b.z);

/** A 2 × 3 grid of rational pieces, bicubic and one of degree 2 × 4. */
function pieces(r: () => number): PatchPiece[] {
    const out: PatchPiece[] = [];
    const us = [0, 0.4, 1], vs = [0, 0.3, 0.55, 1];
    for (let i = 0; i < 2; i++) {
        for (let j = 0; j < 3; j++) {
            const [du, dv] = i === 1 && j === 2 ? [2, 4] : [3, 3];
            const n = (du + 1) * (dv + 1);
            out.push({
                controls: Array.from({ length: n }, () => new Vector3(r() * 10 - 5, r() * 10 - 5, r() * 10 - 5)),
                weights: Array.from({ length: n }, () => 0.5 + r()),
                degreeU: du, degreeV: dv,
                u0: us[i], u1: us[i + 1], v0: vs[j], v1: vs[j + 1],
            });
        }
    }
    return out;
}

describe('surface reads into the caller\'s vectors', () => {
    it('patch surface: pointInto and partialsInto equal point and partials bit for bit', () => {
        const r = rng(3279);
        // Two evaluators of one surface, read in the same order: one through the
        // allocating reads, one through the `…Into` reads.
        const ps = pieces(r);
        const a = patchSurface(ps), b = patchSurface(ps);
        const p = new Vector3(), su = new Vector3(), sv = new Vector3();
        let prev: [number, number] = [0.5, 0.5];
        for (let k = 0; k < 4000; k++) {
            // Repeat the last (u, v) a third of the time, as a Newton step does.
            const uv: [number, number] = r() < 0.33 ? prev : [r() * 1.1 - 0.05, r() * 1.1 - 0.05];
            if (r() < 0.5) {
                const d = a.partials(uv[0], uv[1]);
                surfacePartialsInto(b, uv[0], uv[1], su, sv);
                expect(same(d.su, su) && same(d.sv, sv)).toBe(true);
            }
            expect(same(a.point(uv[0], uv[1]), surfacePointInto(b, uv[0], uv[1], p))).toBe(true);
            prev = uv;
        }
    });

    it('a surface without pointInto is read through point', () => {
        const s: SurfaceEval = sampledSurface((u, v) => new Vector3(u, v, u * v), { u0: 0, u1: 1, v0: 0, v1: 1 });
        expect(s.pointInto).toBeUndefined();
        const p = surfacePointInto(s, 0.25, 0.75, new Vector3());
        expect(same(p, s.point(0.25, 0.75))).toBe(true);
        const su = new Vector3(), sv = new Vector3();
        surfacePartialsInto(s, 0.25, 0.75, su, sv);
        const d = s.partials(0.25, 0.75);
        expect(same(su, d.su) && same(sv, d.sv)).toBe(true);
    });
});

/** The trim piece evaluation as it was written before it read into scratch. */
function referencePieceAt(p: ParametricTrimPiece, t: number): [number, number] {
    const s = 1 - t;
    const b = [s * s * s, 3 * s * s * t, 3 * s * t * t, t * t * t];
    let u = 0, v = 0, w = 0;
    for (let i = 0; i < 4; i++) {
        const k = b[i] * p.weights[i];
        u += k * p.controls[i][0];
        v += k * p.controls[i][1];
        w += k;
    }
    return [u / w, v / w];
}

describe('trim evaluation', () => {
    it('trimPieceAt and trimAt are bit for bit the reference sums', () => {
        const r = rng(42);
        for (let k = 0; k < 200; k++) {
            const pcs: ParametricTrimPiece[] = Array.from({ length: 1 + Math.floor(r() * 4) }, () => ({
                controls: [[r(), r()], [r(), r()], [r(), r()], [r(), r()]],
                weights: [0.5 + r(), 0.5 + r(), 0.5 + r(), 0.5 + r()],
            }));
            const trim: ParametricTrimCurve = { type: 'parametric-rational-bezier-cubic', pieces: pcs, tolerance: 0 };
            for (let j = 0; j < 20; j++) {
                const t = r();
                const ref = referencePieceAt(pcs[0], t);
                const got = trimPieceAt(pcs[0], t);
                expect(Object.is(got[0], ref[0]) && Object.is(got[1], ref[1])).toBe(true);
                const s = r() * 1.2 - 0.1;
                const n = pcs.length, x = Math.min(1, Math.max(0, s)) * n, i = Math.min(n - 1, Math.floor(x));
                const refAt = referencePieceAt(pcs[i], x - i);
                const at = trimAt(trim, s);
                expect(Object.is(at[0], refAt[0]) && Object.is(at[1], refAt[1])).toBe(true);
            }
        }
    });
});
