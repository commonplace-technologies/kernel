import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { homogeneousBezierDerivative } from './TrimRimRail';

/** The array-per-level form `homogeneousBezierDerivative` had before it read a scratch array. */
function byArrays(controls: readonly Vector3[], weights: readonly number[] | null, t: number): Vector3 {
    const n = controls.length - 1;
    if (n < 1) return new Vector3();
    let level = controls.map((p, i) => { const w = weights ? weights[i] : 1; return [p.x * w, p.y * w, p.z * w, w]; });
    const s = 1 - t;
    while (level.length > 2) {
        const next: number[][] = [];
        for (let i = 0; i + 1 < level.length; i++) {
            const a = level[i], b = level[i + 1];
            next.push([s * a[0] + t * b[0], s * a[1] + t * b[1], s * a[2] + t * b[2], s * a[3] + t * b[3]]);
        }
        level = next;
    }
    const [a, b] = level;
    const H = [s * a[0] + t * b[0], s * a[1] + t * b[1], s * a[2] + t * b[2], s * a[3] + t * b[3]];
    const dH = [n * (b[0] - a[0]), n * (b[1] - a[1]), n * (b[2] - a[2]), n * (b[3] - a[3])];
    const D = H[3];
    if (!(Math.abs(D) > 0)) return new Vector3();
    const D2 = D * D;
    return new Vector3((dH[0] * D - H[0] * dH[3]) / D2, (dH[1] * D - H[1] * dH[3]) / D2, (dH[2] * D - H[2] * dH[3]) / D2);
}

describe('homogeneousBezierDerivative', () => {
    it('reads bit for bit as the array-per-level form, every degree to 9, rational or not', () => {
        let seed = 99;
        const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
        for (let trial = 0; trial < 3000; trial++) {
            const n = 1 + (trial % 9);
            const controls = Array.from({ length: n + 1 }, () => new Vector3((rand() - 0.5) * 100, (rand() - 0.5) * 100, (rand() - 0.5) * 100));
            const weights = trial % 2 === 0 ? null : controls.map(() => 0.2 + 2 * rand());
            const t = trial % 7 === 0 ? [0, 1, 0.5][trial % 3] : rand();
            const got = homogeneousBezierDerivative(controls, weights, t), want = byArrays(controls, weights, t);
            expect([got.x, got.y, got.z].every((v, i) => Object.is(v, [want.x, want.y, want.z][i]))).toBe(true);
        }
    });
});
