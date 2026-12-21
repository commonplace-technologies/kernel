/**
 * Plan 2026-11-24 slice N2: the NURBS modules evaluate and insert knots
 * through the core (`NurbsCore.ts`), with the results they had.
 *
 * - `NurbsMath.decomposeNurbsToRationalBeziers`: the core's Bézier
 *   extraction, bit for bit what repeated single insertion made.
 * - `StepNurbs.evalNurbs`: the core's span and basis, bit for bit.
 * - The core's knot insertion at the right end of an unclamped curve's
 *   domain (the import's clamping of a periodic curve), which leaves the
 *   curve as it was.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../linear';
import { decomposeNurbsToRationalBeziers } from '../NurbsMath';
import { decomposeCubicReference } from '../NurbsMath.reference.testutil';
import { evalNurbs, type Nurbs } from '../../../../../kernel-step/src/StepNurbs';
import { curveDerivs, insertKnot } from './NurbsCore';

function rng(seed: number): () => number {
    let s = seed;
    return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

/** A clamped knot vector for `count` controls of degree `p`, interior knots of multiplicity up to `maxMult`. */
function clampedKnots(r: () => number, count: number, p: number, maxMult: number): number[] {
    const interior: number[] = [];
    let t = 0;
    while (interior.length < count - p - 1) {
        t += 0.2 + r();
        const m = Math.min(1 + Math.floor(r() * maxMult), count - p - 1 - interior.length);
        for (let i = 0; i < m; i++) interior.push(t);
    }
    const end = t + 0.2 + r();
    return [...new Array(p + 1).fill(0), ...interior, ...new Array(p + 1).fill(end)];
}

/** `StepNurbs.evalNurbs` as it was before the core: linear span search and its own Cox–de Boor. */
function evalBefore(n: Nurbs, t: number): Vector3 {
    const p = n.degree;
    const U = n.knots;
    const last = n.controls.length - 1;
    let span = p;
    while (span < last && t >= U[span + 1]) span++;
    const N = new Array<number>(p + 1).fill(0);
    const left = new Array<number>(p + 1).fill(0);
    const right = new Array<number>(p + 1).fill(0);
    N[0] = 1;
    for (let j = 1; j <= p; j++) {
        left[j] = t - U[span + 1 - j];
        right[j] = U[span + j] - t;
        let saved = 0;
        for (let r = 0; r < j; r++) {
            const tmp = N[r] / (right[r + 1] + left[j - r]);
            N[r] = saved + right[r + 1] * tmp;
            saved = left[j - r] * tmp;
        }
        N[j] = saved;
    }
    const out = new Vector3();
    let ws = 0;
    for (let j = 0; j <= p; j++) {
        const i = span - p + j;
        const w = n.weights ? n.weights[i] : 1;
        out.addScaledVector(n.controls[i], N[j] * w);
        ws += N[j] * w;
    }
    return out.divideScalar(ws);
}

describe('N2: the NURBS modules through the core', () => {
    it('NurbsMath decomposes a cubic as repeated insertion did, bit for bit', () => {
        const r = rng(7);
        for (let k = 0; k < 80; k++) {
            const count = 4 + Math.floor(r() * 12);
            const nurbs = {
                degree: 3 as const,
                controls: Array.from({ length: count }, () => new Vector3(r() * 20 - 10, r() * 20 - 10, r() * 20 - 10)),
                weights: Array.from({ length: count }, () => (k % 2 ? 1 : 0.3 + 2 * r())),
                knots: clampedKnots(r, count, 3, 3),
            };
            const now = decomposeNurbsToRationalBeziers(nurbs);
            const before = decomposeCubicReference(nurbs);
            expect(now.length).toBe(before.length);
            now.forEach((piece, i) => {
                expect(piece.weights).toEqual(before[i].weights);
                piece.controls.forEach((c, j) => expect([c.x, c.y, c.z]).toEqual([before[i].controls[j].x, before[i].controls[j].y, before[i].controls[j].z]));
            });
        }
    });

    it('StepNurbs.evalNurbs reads the same points, bit for bit', () => {
        const r = rng(11);
        for (let k = 0; k < 60; k++) {
            const p = 1 + Math.floor(r() * 7);
            const count = p + 1 + Math.floor(r() * 10);
            const n: Nurbs = {
                degree: p,
                knots: clampedKnots(r, count, p, p),
                controls: Array.from({ length: count }, () => new Vector3(r() * 2 - 1, r() * 2 - 1, r() * 2 - 1)),
                weights: k % 3 === 0 ? null : Array.from({ length: count }, () => 0.2 + r()),
            };
            const end = n.knots[n.knots.length - 1];
            for (let i = 0; i <= 50; i++) {
                const t = (end * i) / 50;
                const a = evalNurbs(n, t), b = evalBefore(n, t);
                expect([a.x, a.y, a.z]).toEqual([b.x, b.y, b.z]);
            }
        }
    });

    it('inserting at the right end of an unclamped curve leaves the curve where it was', () => {
        const r = rng(3);
        for (const p of [2, 3, 5]) {
            const count = p + 6;
            // Uniform, unclamped: knots 0, 1, 2, …
            const knots = Array.from({ length: count + p + 1 }, (_, i) => i);
            const hom = new Float64Array(4 * count);
            for (let i = 0; i < count; i++) { const w = 0.5 + r(); hom.set([(r() - 0.5) * w, (r() - 0.5) * w, (r() - 0.5) * w, w], 4 * i); }
            const c = { degree: p, knots, hom, dim: 4 };
            const end = knots[count];
            const q = insertKnot(c, end, p - 1);
            expect(q.knots.filter((x) => x === end).length).toBe(p);
            // Short of the end itself, where the new knot is (a span of no length past it).
            for (let i = 0; i < 40; i++) {
                const t = knots[p] + ((end - knots[p]) * i) / 40;
                const a = curveDerivs(c, t, 0)[0], b = curveDerivs(q, t, 0)[0];
                for (let e = 0; e < 3; e++) expect(Math.abs(a[e] - b[e])).toBeLessThan(1e-12);
            }
        }
    });
});
