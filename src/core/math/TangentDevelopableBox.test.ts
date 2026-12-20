/**
 * https://github.com/commonplace-technologies/kernel/issues/665: a box read off samples of a surface can miss a bulge
 * between them, and a subdivision solver cannot recover a crossing its box
 * test ruled out. The tangent developable's boxes are now the hull of its
 * exact rational Bézier form; these tests hold them against dense samples,
 * and show a sampled estimate missing a bulge.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import { pointOnTangentDevelopable, type TangentDevelopableSurface } from './TangentDevelopableMath';
import { tangentDevelopableBoxes } from './TangentDevelopableBox';
import { sampledSurface } from './CurveSurfaceSolve';

const v = (x: number, y: number, z: number) => new Vector3(x, y, z);

/** A deterministic pseudo-random stream (a linear congruential generator). */
function rng(seed: number): () => number {
    let s = seed >>> 0;
    return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}

/** How far the dense samples of `m` over the rectangle stand outside `box` (0 when inside). */
function overshoot(m: TangentDevelopableSurface, box: { lo: number[]; hi: number[] }, t0: number, t1: number, s0: number, s1: number): number {
    let worst = 0;
    for (let i = 0; i <= 60; i++) {
        for (let j = 0; j <= 4; j++) {
            const p = pointOnTangentDevelopable(m, t0 + ((t1 - t0) * i) / 60, s0 + ((s1 - s0) * j) / 4);
            const xs = [p.x, p.y, p.z];
            for (let k = 0; k < 3; k++) worst = Math.max(worst, box.lo[k] - xs[k], xs[k] - box.hi[k]);
        }
    }
    return worst;
}

function randomSurface(next: () => number, kind: 'bezier' | 'rational' | 'nurbs'): TangentDevelopableSurface {
    const pt = () => v(next() * 4 - 2, next() * 4 - 2, next() * 4 - 2);
    const sRange = [next() * 0.5, 0.5 + next()] as const;
    if (kind === 'bezier') return { type: 'tangent-developable', directrix: { type: 'bezier-cubic', controls: [pt(), pt(), pt(), pt()] }, sRange };
    if (kind === 'rational') {
        return { type: 'tangent-developable', sRange, directrix: {
            type: 'rational-bezier-cubic', controls: [pt(), pt(), pt(), pt()],
            weights: [0.2 + next() * 3, 0.2 + next() * 3, 0.2 + next() * 3, 0.2 + next() * 3],
        } };
    }
    const n = 6;
    return { type: 'tangent-developable', sRange, directrix: {
        degree: 3, controls: Array.from({ length: n }, pt), weights: Array.from({ length: n }, () => 0.3 + next() * 2),
        knots: [0, 0, 0, 0, 0.3, 0.55, 1, 1, 1, 1],
    } };
}

describe('tangent developable boxes', () => {
    it('hold every sample of the surface over any sub-rectangle, for every directrix form', () => {
        const next = rng(665);
        const misses: string[] = [];
        for (const kind of ['bezier', 'rational', 'nurbs'] as const) {
            for (let n = 0; n < 40; n++) {
                const m = randomSurface(next, kind);
                const boxes = tangentDevelopableBoxes(m)!;
                for (let r = 0; r < 6; r++) {
                    const a = next(), b = next();
                    const [t0, t1] = r === 0 ? [0, 1] : [Math.min(a, b), Math.max(a, b)];
                    const [s0, s1] = m.sRange;
                    const box = boxes(t0, t1, s0, s1);
                    const size = Math.hypot(box.hi[0] - box.lo[0], box.hi[1] - box.lo[1], box.hi[2] - box.lo[2]);
                    const out = overshoot(m, box, t0, t1, s0, s1);
                    if (out > 1e-12 * Math.max(1, size)) misses.push(`${kind} ${n} [${t0}, ${t1}] by ${out}`);
                }
            }
        }
        expect(misses).toEqual([]);
    });

    it('decline a directrix with a weight that is not positive', () => {
        const m: TangentDevelopableSurface = { type: 'tangent-developable', sRange: [0, 1], directrix: {
            type: 'rational-bezier-cubic', controls: [v(0, 0, 0), v(1, 0, 0), v(1, 1, 0), v(0, 1, 1)], weights: [1, -1, 1, 1],
        } };
        expect(tangentDevelopableBoxes(m)).toBeNull();
    });

    it('where a sampled estimate misses a bulge narrower than its samples', () => {
        // Why a box read off samples is not used where an exact bound
        // exists: a bump between two of the estimate's samples (here 1/100
        // wide, the samples 1/24 apart) is outside its box, and a solver
        // pruning by it would never look for a crossing there.
        const bump = (u: number) => Math.exp(-(((u - 0.1) / 0.01) ** 2));
        const point = (u: number, w: number) => v(u, w, bump(u));
        const nodes = sampledSurface(point, { u0: 0, u1: 1, v0: 0, v1: 1 }, { linearInV: true }).nodes();
        const first = nodes.find((n) => n.u0 <= 0.1 && n.u1 >= 0.1)!;
        expect(first.box.hi[2]).toBeLessThan(0.5);
        // The same surface boxed by a bound the caller supplies holds it.
        const held = sampledSurface(point, { u0: 0, u1: 1, v0: 0, v1: 1 }, {
            linearInV: true,
            box: (a0, a1, b0, b1) => ({ lo: [a0, b0, 0], hi: [a1, b1, 1] }),
        }).nodes().find((n) => n.u0 <= 0.1 && n.u1 >= 0.1)!;
        expect(held.box.hi[2]).toBeGreaterThanOrEqual(1);
    });
});
