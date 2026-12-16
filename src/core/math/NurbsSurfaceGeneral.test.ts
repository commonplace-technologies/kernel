/**
 * ADR-127 G1 — NURBS surfaces of any degree: the decomposition at the
 * surface's own degrees, and `patchSurface` on its (p + 1) × (q + 1)
 * Bézier nets, checked against Cox–de Boor evaluation.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import {
    decomposeNurbsSurfaceToBezierPatches,
    decomposeNurbsSurfaceToRationalBezierPatches,
    type NurbsSurface,
    type NurbsSurfaceBicubic,
} from './NurbsSurfaceMath';
import { patchSurface } from './CurveSurfaceSolve';

/** Cox–de Boor basis N_{i,p}(t) on a clamped vector (the last span closed). */
function basis(knots: readonly number[], i: number, p: number, t: number): number {
    if (p === 0) {
        const last = knots[knots.length - 1];
        if (t === last) return knots[i] < t && knots[i + 1] === t ? 1 : 0;
        return knots[i] <= t && t < knots[i + 1] ? 1 : 0;
    }
    const a = knots[i + p] - knots[i], b = knots[i + p + 1] - knots[i + 1];
    return (a > 0 ? ((t - knots[i]) / a) * basis(knots, i, p - 1, t) : 0)
        + (b > 0 ? ((knots[i + p + 1] - t) / b) * basis(knots, i + 1, p - 1, t) : 0);
}

function deBoor(s: NurbsSurface, u: number, v: number): Vector3 {
    const out = new Vector3();
    let w = 0;
    for (let i = 0; i < s.uCount; i++) {
        const nu = basis(s.knotsU, i, s.degreeU, u);
        if (nu === 0) continue;
        for (let j = 0; j < s.vCount; j++) {
            const k = nu * basis(s.knotsV, j, s.degreeV, v) * s.weights[i * s.vCount + j];
            out.addScaledVector(s.controls[i * s.vCount + j], k);
            w += k;
        }
    }
    return out.divideScalar(w);
}

/** A seeded wavy net of degree (p, q) with interior knots and, optionally, weights off 1. */
function surface(p: number, q: number, countU: number, countV: number, rational: boolean): NurbsSurface {
    let seed = 7 + p * 13 + q;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const clamped = (n: number, d: number) => {
        const inner = n - d - 1;
        const k = [...Array(d + 1).fill(0)];
        for (let i = 1; i <= inner; i++) k.push(i / (inner + 1) + (rnd() - 0.5) * 0.1 / (inner + 1));
        return [...k, ...Array(d + 1).fill(1)];
    };
    const controls: Vector3[] = [], weights: number[] = [];
    for (let i = 0; i < countU; i++) {
        for (let j = 0; j < countV; j++) {
            controls.push(new Vector3(i * 10, j * 10, 5 * Math.sin(i + 2 * j) + rnd()));
            weights.push(rational ? 0.5 + rnd() : 1);
        }
    }
    return { degreeU: p, degreeV: q, uCount: countU, vCount: countV, controls, weights, knotsU: clamped(countU, p), knotsV: clamped(countV, q) };
}

/** The decomposition as `patchSurface` pieces, each on its knot rectangle. */
function evaluator(s: NurbsSurface) {
    const breaks = (k: readonly number[], d: number, n: number) => {
        const out: number[] = [];
        for (let i = d; i <= n; i++) if (out.length === 0 || k[i] > out[out.length - 1]) out.push(k[i]);
        return out;
    };
    const bu = breaks(s.knotsU, s.degreeU, s.uCount), bv = breaks(s.knotsV, s.degreeV, s.vCount);
    const pieces = decomposeNurbsSurfaceToBezierPatches(s);
    return patchSurface(pieces.flatMap((row, i) => row.map((b, j) => ({
        controls: b.controls, weights: b.weights, degreeU: b.degreeU, degreeV: b.degreeV,
        u0: bu[i], u1: bu[i + 1], v0: bv[j], v1: bv[j + 1],
    }))));
}

describe('ADR-127 G1 — general-degree NURBS surfaces', () => {
    const cases: [number, number, number, number, boolean][] = [
        [3, 5, 7, 9, false],
        [3, 5, 6, 8, true],
        [2, 4, 5, 7, true],
        [5, 5, 8, 8, true],
        [1, 5, 3, 9, false],
        [3, 3, 6, 6, true],
    ];
    for (const [p, q, nu, nv, rational] of cases) {
        it(`degree (${p}, ${q})${rational ? ', rational' : ''}: the Bézier pieces evaluate to the NURBS surface`, () => {
            const s = surface(p, q, nu, nv, rational);
            const pieces = decomposeNurbsSurfaceToBezierPatches(s);
            const spans = (k: readonly number[], d: number, n: number) => new Set(k.slice(d, n + 1)).size - 1;
            expect(pieces.length).toBe(spans(s.knotsU, p, nu));
            expect(pieces[0].length).toBe(spans(s.knotsV, q, nv));
            for (const row of pieces) for (const b of row) expect(b.controls.length).toBe((p + 1) * (q + 1));
            const surf = evaluator(s);
            for (let a = 0; a <= 12; a++) {
                for (let c = 0; c <= 12; c++) {
                    const u = a / 12, v = c / 12;
                    expect(surf.point(u, v).distanceTo(deBoor(s, u, v))).toBeLessThan(1e-9);
                }
            }
        });
    }

    it('partials match central differences of the point', () => {
        const s = surface(3, 5, 7, 9, true);
        const surf = evaluator(s);
        const h = 1e-6;
        for (const [u, v] of [[0.21, 0.37], [0.5, 0.5], [0.83, 0.11]]) {
            const { su, sv } = surf.partials(u, v);
            const fu = deBoor(s, u + h, v).sub(deBoor(s, u - h, v)).divideScalar(2 * h);
            const fv = deBoor(s, u, v + h).sub(deBoor(s, u, v - h)).divideScalar(2 * h);
            expect(su.distanceTo(fu)).toBeLessThan(1e-4 * fu.length());
            expect(sv.distanceTo(fv)).toBeLessThan(1e-4 * fv.length());
        }
    });

    it('a subdivision node\'s box holds the surface over its rectangle, at every depth', () => {
        const s = surface(3, 5, 6, 8, true);
        const surf = evaluator(s);
        let nodes = surf.nodes();
        for (let depth = 0; depth < 3; depth++) {
            for (const n of nodes) {
                for (let a = 0; a <= 4; a++) {
                    for (let c = 0; c <= 4; c++) {
                        const q = surf.point(n.u0 + (a / 4) * (n.u1 - n.u0), n.v0 + (c / 4) * (n.v1 - n.v0));
                        const x = q.toArray();
                        for (let k = 0; k < 3; k++) expect(n.box.lo[k] - 1e-9 <= x[k] && x[k] <= n.box.hi[k] + 1e-9).toBe(true);
                    }
                }
            }
            nodes = nodes.flatMap((n) => n.split());
        }
    });

    it('a bicubic surface decomposes the same through either function', () => {
        const s = surface(3, 3, 6, 6, true) as NurbsSurfaceBicubic;
        const a = decomposeNurbsSurfaceToRationalBezierPatches(s);
        const b = decomposeNurbsSurfaceToBezierPatches(s);
        expect(a.map((r) => r.map((x) => [x.controls.map((c) => c.toArray()), x.weights])))
            .toEqual(b.map((r) => r.map((x) => [x.controls.map((c) => c.toArray()), x.weights])));
    });

    it('refuses a degree above 11 or below 1', () => {
        for (const d of [0, 12, 2.5]) {
            const s = { ...surface(3, 3, 6, 6, false), degreeV: d };
            expect(() => decomposeNurbsSurfaceToBezierPatches(s)).toThrow(/degreeV must be an integer from 1 to 11/);
        }
    });
});
