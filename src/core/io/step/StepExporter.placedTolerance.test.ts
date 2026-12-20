/**
 * ADR-126 D8 — a placement's tolerance is its mesh's largest tolerance
 * times the largest stretch of the placement: the largest singular value
 * of its linear part, not its largest column norm, which a shear exceeds.
 */
import { describe, expect, it } from 'vitest';
import { Matrix4, Vector3 } from '@commonplace-technologies/kernel/step-support';
import { HalfEdgeMesh } from '@commonplace-technologies/kernel/step-support';
import { largestStretch, placedTolerance } from './StepExporter';

/** √λmax(AᵀA) by power iteration: an oracle that shares no code with the closed form. */
function powerStretch(m: Matrix4): number {
    const e = m.elements;
    const A = [[e[0], e[4], e[8]], [e[1], e[5], e[9]], [e[2], e[6], e[10]]];
    const G = [0, 1, 2].map((i) => [0, 1, 2].map((j) => A[0][i] * A[0][j] + A[1][i] * A[1][j] + A[2][i] * A[2][j]));
    let x = [1, 0.7, 0.3];
    let lambda = 0;
    for (let k = 0; k < 2000; k++) {
        const y = G.map((row) => row[0] * x[0] + row[1] * x[1] + row[2] * x[2]);
        const n = Math.hypot(y[0], y[1], y[2]);
        if (n === 0) return 0;
        lambda = n / Math.hypot(x[0], x[1], x[2]);
        x = y.map((v) => v / n);
    }
    return Math.sqrt(lambda);
}

function seeded(seed: number): () => number {
    let s = seed >>> 0;
    return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}

describe('placedTolerance', () => {
    it('bounds the stretch of a shear (the golden ratio, not √2)', () => {
        const mesh = new HalfEdgeMesh();
        const v = mesh.addVertex(new Vector3());
        v.tol = 1;
        const world = new Matrix4().set(1, 1, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);
        expect(placedTolerance({ mesh, world })).toBeCloseTo((1 + Math.sqrt(5)) / 2, 12);
    });

    it('keeps the column norm for a rotation, a mirror and a scale along the axes', () => {
        const cases: Array<[Matrix4, number]> = [
            [new Matrix4(), 1],
            [new Matrix4().makeRotationAxis(new Vector3(1, 2, 3).normalize(), 0.8).setPosition(5, -2, 9), 1],
            [new Matrix4().makeScale(-1, 1, 1), 1],
            [new Matrix4().makeScale(2, 0.5, 3), 3],
            [new Matrix4().makeRotationZ(0.3).multiply(new Matrix4().makeScale(4, 1, 2)), 4],
        ];
        for (const [m, want] of cases) expect(largestStretch(m)).toBeCloseTo(want, 12);
    });

    it('agrees with power iteration and bounds every image of a unit vector', () => {
        const rnd = seeded(33);
        for (let i = 0; i < 200; i++) {
            const m = new Matrix4().set(
                rnd() * 4 - 2, rnd() * 4 - 2, rnd() * 4 - 2, 0,
                rnd() * 4 - 2, rnd() * 4 - 2, rnd() * 4 - 2, 0,
                rnd() * 4 - 2, rnd() * 4 - 2, rnd() * 4 - 2, 0,
                0, 0, 0, 1,
            );
            const s = largestStretch(m);
            expect(s).toBeGreaterThanOrEqual(powerStretch(m) * (1 - 1e-9));
            expect(s).toBeLessThanOrEqual(powerStretch(m) * (1 + 1e-9));
            for (let k = 0; k < 20; k++) {
                const u = new Vector3(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).normalize();
                expect(u.clone().applyMatrix4(m.clone().setPosition(0, 0, 0)).length()).toBeLessThanOrEqual(s * (1 + 1e-12));
            }
        }
    });
});
