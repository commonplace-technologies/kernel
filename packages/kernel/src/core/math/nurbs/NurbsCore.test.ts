/**
 * The NURBS core against the evaluators and the decomposition it is to
 * replace (plan N1): random clamped curves and surfaces of
 * degrees 1 to 11, rational and not.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../linear';
import { nurbsCurvePoint, nurbsSurfacePoint } from '../../io/generated-import/importNurbs';
import type { ImportNurbsSurface } from '../../io/generated-import/ImportIR';
import { decomposeNurbsSurfaceToBezierPatches } from '../NurbsSurfaceMath';
import { decomposeReference } from './NurbsSurfaceDecompose.reference.testutil';
import { patchEvalInto, patchPointInto } from '../PatchEval';
import type { Hom } from '../CurveSurfaceSolve';
import {
    curveDerivs, decomposeCurve, decomposeSurface, insertKnot, surfaceDerivs, surfacePointInto, toHomogeneous, type HomSurface,
} from './NurbsCore';

/** A small deterministic generator (mulberry32). */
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

/** A clamped knot vector for `count` controls of degree `d` on `[t0, t1]`, with some repeated interior knots. */
function knots(r: () => number, count: number, d: number, t0: number, t1: number): number[] {
    const interior: number[] = [];
    const n = count - d - 1;
    while (interior.length < n) {
        const x = t0 + (t1 - t0) * (0.05 + 0.9 * r());
        const reps = r() < 0.2 ? Math.min(d, n - interior.length, 1 + Math.floor(r() * d)) : 1;
        for (let k = 0; k < reps; k++) interior.push(x);
    }
    interior.sort((x, y) => x - y);
    return [...new Array<number>(d + 1).fill(t0), ...interior, ...new Array<number>(d + 1).fill(t1)];
}

function randomSurface(seed: number): ImportNurbsSurface {
    const r = rng(seed);
    const degreeU = 1 + Math.floor(r() * 11), degreeV = 1 + Math.floor(r() * 11);
    const countU = degreeU + 1 + Math.floor(r() * 6), countV = degreeV + 1 + Math.floor(r() * 6);
    const rational = r() < 0.6;
    const controls: Array<[number, number, number]> = [], weights: number[] = [];
    for (let i = 0; i < countU; i++) for (let j = 0; j < countV; j++) {
        controls.push([i + r() * 0.5, j + r() * 0.5, 3 * (r() - 0.5)]);
        weights.push(rational ? 0.3 + 1.7 * r() : 1);
    }
    const t0 = r() < 0.5 ? 0 : -2 + r(), t1 = t0 + 0.5 + 3 * r();
    return {
        degreeU, degreeV, countU, countV, controls, weights,
        knotsU: knots(r, countU, degreeU, t0, t1), knotsV: knots(r, countV, degreeV, 0, 1),
    };
}

function hom(s: ImportNurbsSurface): HomSurface {
    return { ...s, hom: toHomogeneous(s.controls.flat(), s.weights) };
}

const close = (a: ArrayLike<number>, b: ArrayLike<number>, scale: number, rel = 1e-12) => {
    for (let k = 0; k < 3; k++) expect(Math.abs(a[k] - b[k]), `${a[k]} vs ${b[k]}`).toBeLessThanOrEqual(rel * scale);
};

const SEEDS = Array.from({ length: 60 }, (_, i) => 1000 + i);

describe('NURBS core (plan N1)', () => {
    it('a surface point is importNurbs’s, to 1e-12 of the net', () => {
        const out = new Float64Array(3);
        for (const seed of SEEDS) {
            const s = randomSurface(seed), h = hom(s);
            const r = rng(seed + 7);
            const [u0, u1] = [s.knotsU[0], s.knotsU[s.knotsU.length - 1]];
            for (let k = 0; k < 40; k++) {
                // Interior points, knots themselves, and the domain's ends.
                const u = k < 4 ? [u0, u1, s.knotsU[s.degreeU + 1], u0 - 1][k] : u0 + (u1 - u0) * r();
                const v = k < 4 ? [0, 1, s.knotsV[s.degreeV + 1], 2][k] : r();
                close(surfacePointInto(h, u, v, out), nurbsSurfacePoint(s, u, v), 10);
            }
        }
    });

    it('decomposes a surface bit for bit as repeated knot insertion does', () => {
        for (const seed of SEEDS) {
            const s = randomSurface(seed);
            const ref = decomposeReference(s);
            const { patches, breaksU, breaksV } = decomposeSurface(hom(s));
            expect(patches.length).toBe(ref.length);
            expect(patches[0].length).toBe(ref[0].length);
            expect(breaksU.length).toBe(ref.length + 1);
            expect(breaksV.length).toBe(ref[0].length + 1);
            for (let i = 0; i < ref.length; i++) for (let j = 0; j < ref[0].length; j++) {
                expect(Array.from(patches[i][j])).toEqual(ref[i][j]);
            }
        }
    });

    it('NurbsSurfaceMath’s decomposition is the core’s', () => {
        for (const seed of SEEDS.slice(0, 20)) {
            const s = randomSurface(seed);
            const got = decomposeNurbsSurfaceToBezierPatches({ ...s, uCount: s.countU, vCount: s.countV, controls: s.controls.map((c) => new Vector3(...c)) });
            const ref = decomposeReference(s);
            for (let i = 0; i < ref.length; i++) for (let j = 0; j < ref[0].length; j++) {
                const flat: number[] = [];
                got[i][j].controls.forEach((c, k) => {
                    const w = got[i][j].weights[k];
                    flat.push(c.x, c.y, c.z, w);
                });
                const want = ref[i][j];
                for (let k = 0; k < want.length; k += 4) {
                    expect(flat[k + 3]).toBe(want[k + 3]);
                    expect(flat.slice(k, k + 3)).toEqual([want[k] / want[k + 3], want[k + 1] / want[k + 3], want[k + 2] / want[k + 3]]);
                }
            }
        }
    });

    it('each Bézier patch reads the surface’s points over its rectangle', () => {
        const out = new Float64Array(3), p = new Vector3();
        for (const seed of SEEDS.slice(0, 30)) {
            const s = randomSurface(seed), h = hom(s);
            const { patches, breaksU, breaksV } = decomposeSurface(h);
            const r = rng(seed);
            for (let i = 0; i < patches.length; i++) for (let j = 0; j < patches[i].length; j++) {
                const net: Hom[] = [];
                for (let k = 0; k < patches[i][j].length; k += 4) net.push([...patches[i][j].subarray(k, k + 4)] as Hom);
                for (let n = 0; n < 3; n++) {
                    const a = r(), b = r();
                    const u = breaksU[i] + a * (breaksU[i + 1] - breaksU[i]), v = breaksV[j] + b * (breaksV[j + 1] - breaksV[j]);
                    patchPointInto(net, a, b, s.degreeU, s.degreeV, p);
                    close([p.x, p.y, p.z], surfacePointInto(h, u, v, out), 10, 1e-10);
                }
            }
        }
    });

    it('surface partials are the decomposed patch’s, and second partials match differences', () => {
        const p = new Vector3(), su = new Vector3(), sv = new Vector3();
        for (const seed of SEEDS.slice(0, 30)) {
            const s = randomSurface(seed), h = hom(s);
            const { patches, breaksU, breaksV } = decomposeSurface(h);
            const r = rng(seed + 3);
            const i = Math.floor(r() * patches.length), j = Math.floor(r() * patches[0].length);
            const net: Hom[] = [];
            for (let k = 0; k < patches[i][j].length; k += 4) net.push([...patches[i][j].subarray(k, k + 4)] as Hom);
            const a = 0.2 + 0.6 * r(), b = 0.2 + 0.6 * r();
            const du = breaksU[i + 1] - breaksU[i], dv = breaksV[j + 1] - breaksV[j];
            const u = breaksU[i] + a * du, v = breaksV[j] + b * dv;
            patchEvalInto(net, a, b, s.degreeU, s.degreeV, p, su, sv);
            const d = surfaceDerivs(h, u, v, 2);
            const mag = 10 * Math.max(1, su.length() / du, sv.length() / dv);
            close([p.x, p.y, p.z], d[0][0], 10, 1e-10);
            close([su.x / du, su.y / du, su.z / du], d[1][0], mag, 1e-9);
            close([sv.x / dv, sv.y / dv, sv.z / dv], d[0][1], mag, 1e-9);
            // Second partials by central differences of the first.
            const hstep = 1e-5 * Math.min(du, dv);
            const fu = (x: number) => surfaceDerivs(h, x, v, 1)[1][0];
            const fv = (y: number) => surfaceDerivs(h, u, y, 1)[0][1];
            const suu = fu(u + hstep).map((x, k) => (x - fu(u - hstep)[k]) / (2 * hstep));
            const svv = fv(v + hstep).map((x, k) => (x - fv(v - hstep)[k]) / (2 * hstep));
            const suv = [0, 0, 0];
            const fuv = (x: number) => surfaceDerivs(h, x, v, 1)[0][1];
            for (let k = 0; k < 3; k++) suv[k] = (fuv(u + hstep)[k] - fuv(u - hstep)[k]) / (2 * hstep);
            const big = Math.max(1, ...d[2][0].map(Math.abs), ...d[0][2].map(Math.abs), ...d[1][1].map(Math.abs));
            close(d[2][0], suu, big, 1e-4);
            close(d[0][2], svv, big, 1e-4);
            close(d[1][1], suv, big, 1e-4);
        }
    });

    it('a curve’s point and derivatives are importNurbs’s point and its differences', () => {
        for (const seed of SEEDS.slice(0, 40)) {
            const r = rng(seed);
            const degree = 1 + Math.floor(r() * 11), count = degree + 1 + Math.floor(r() * 8);
            const controls: Array<[number, number, number]> = [], weights: number[] = [];
            for (let i = 0; i < count; i++) { controls.push([i + r(), 2 * r(), r()]); weights.push(r() < 0.5 ? 1 : 0.4 + r()); }
            const kn = knots(r, count, degree, 0, 1);
            const c = { degree, knots: kn, hom: toHomogeneous(controls.flat(), weights), dim: 4 };
            for (let n = 0; n < 10; n++) {
                const t = 0.02 + 0.96 * r();
                const d = curveDerivs(c, t, 1);
                close(d[0], nurbsCurvePoint({ degree, knots: kn, controls, weights }, t), 10);
                const h = 1e-6;
                const fd = [0, 1, 2].map((k) => (curveDerivs(c, t + h, 0)[0][k] - curveDerivs(c, t - h, 0)[0][k]) / (2 * h));
                close(d[1], fd, Math.max(1, ...d[1].map(Math.abs)), 1e-5);
            }
            // Knot insertion keeps the curve.
            const t = 0.1 + 0.8 * r();
            const ins = insertKnot(c, t, degree);
            for (let n = 0; n < 5; n++) {
                const x = r();
                close(curveDerivs(ins, x, 0)[0], curveDerivs(c, x, 0)[0], 10);
            }
            // Decomposition gives as many pieces as distinct interior knots plus one.
            const distinct = new Set(kn.slice(degree + 1, count)).size;
            expect(decomposeCurve(c).pieces.length).toBe(distinct + 1);
        }
    });

    it('evaluates a surface point no slower than importNurbs', () => {
        const s = randomSurface(4242);
        const big: ImportNurbsSurface = { ...s };
        const h = hom(big), out = new Float64Array(3);
        const pts = Array.from({ length: 2000 }, (_, i) => [s.knotsU[0] + ((s.knotsU[s.knotsU.length - 1] - s.knotsU[0]) * ((i * 0.618) % 1)), (i * 0.377) % 1]);
        const time = (f: () => void) => { const t0 = performance.now(); for (let k = 0; k < 10; k++) f(); return performance.now() - t0; };
        const runCore = () => { for (const [u, v] of pts) surfacePointInto(h, u, v, out); };
        const runRef = () => { for (const [u, v] of pts) nurbsSurfacePoint(s, u, v); };
        // Warm both, then time the two back to back in each round, swapping
        // which goes first, and compare the median of the rounds' ratios: a
        // stall from another worker on a shared runner lands on one round,
        // not on one side.
        time(runCore);
        time(runRef);
        const ratios: number[] = [];
        let core = Infinity, ref = Infinity;
        for (let round = 0; round < 9; round++) {
            let c: number, r: number;
            if (round % 2 === 0) { c = time(runCore); r = time(runRef); } else { r = time(runRef); c = time(runCore); }
            ratios.push(c / r);
            core = Math.min(core, c);
            ref = Math.min(ref, r);
        }
        const median = ratios.sort((x, y) => x - y)[Math.floor(ratios.length / 2)];
        console.log(`surface point: core ${core.toFixed(1)} ms, importNurbs ${ref.toFixed(1)} ms (best rounds; median ratio ${median.toFixed(2)}; 20,000 points, degree ${s.degreeU}×${s.degreeV})`);
        expect(median).toBeLessThan(1.5);
    });
});
