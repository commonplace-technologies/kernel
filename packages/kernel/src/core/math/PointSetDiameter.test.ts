import { describe, expect, it } from 'vitest';
import { ALL_PAIRS_LIMIT, pointSetDiameter } from './PointSetDiameter';
import { scaleFor } from './ScaleRelativeTolerance';
import { hypot2, hypot3 } from './hypot';

type P = { x: number; y: number; z: number };

/** A seeded linear congruential generator, so the sets are the same every run. */
function lcg(seed: number): () => number {
    let s = seed >>> 0;
    return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}

function bruteDiameter(ps: readonly P[]): number {
    let best = 0;
    for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) {
        best = Math.max(best, Math.hypot(ps[i].x - ps[j].x, ps[i].y - ps[j].y, ps[i].z - ps[j].z));
    }
    return best;
}

/** `p` turned about the axis (ax, ay, az) by `angle`, then shifted by `t` (Rodrigues' rotation formula). */
function turn(ps: readonly P[], axis: P, angle: number, t: P): P[] {
    const l = Math.hypot(axis.x, axis.y, axis.z);
    const k = { x: axis.x / l, y: axis.y / l, z: axis.z / l };
    const c = Math.cos(angle), s = Math.sin(angle);
    return ps.map((p) => {
        const kp = k.x * p.x + k.y * p.y + k.z * p.z;
        const cx = k.y * p.z - k.z * p.y, cy = k.z * p.x - k.x * p.z, cz = k.x * p.y - k.y * p.x;
        return {
            x: p.x * c + cx * s + k.x * kp * (1 - c) + t.x,
            y: p.y * c + cy * s + k.y * kp * (1 - c) + t.y,
            z: p.z * c + cz * s + k.z * kp * (1 - c) + t.z,
        };
    });
}

function cloud(n: number, seed: number, shape: 'box' | 'sphere' | 'lopsided'): P[] {
    const r = lcg(seed);
    const out: P[] = [];
    for (let i = 0; i < n; i++) {
        if (shape === 'box') out.push({ x: r() * 3, y: r() * 2, z: r() });
        else if (shape === 'sphere') {
            const u = 2 * r() - 1, a = 2 * Math.PI * r(), q = Math.sqrt(1 - u * u);
            out.push({ x: q * Math.cos(a), y: q * Math.sin(a), z: u });
        } else out.push(i === 0 ? { x: 5, y: 0, z: 0 } : { x: r() * 0.1, y: r() * 0.1, z: r() * 0.1 });
    }
    return out;
}

describe('pointSetDiameter', () => {
    it('is 0 for no point and for one point', () => {
        expect(pointSetDiameter([])).toBe(0);
        expect(pointSetDiameter([{ x: 3, y: 4, z: 5 }])).toBe(0);
    });

    it('equals the old box diagonal on two points, to the bit', () => {
        const a = { x: 0.1, y: -2.7, z: 13 }, b = { x: 4.4, y: 1e-3, z: -0.25 };
        expect(scaleFor([a, b])).toBe(hypot3(Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.z - b.z)));
        expect(scaleFor([{ x: 1, y: 2 }, { x: -3, y: 0.5 }])).toBe(hypot2(4, 1.5));
    });

    it('equals the diagonal on the corners of an axis-aligned box', () => {
        const corners: P[] = [];
        for (const x of [0, 2]) for (const y of [0, 3]) for (const z of [0, 6]) corners.push({ x, y, z });
        expect(scaleFor(corners)).toBeCloseTo(7, 14);
    });

    it('is the same in every frame (the axis-aligned box diagonal was not)', () => {
        const square: P[] = [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 1, y: 1, z: 0 }, { x: 0, y: 1, z: 0 }];
        const turned = turn(square, { x: 0, y: 0, z: 1 }, Math.PI / 4, { x: 0, y: 0, z: 0 });
        expect(scaleFor(turned)).toBeCloseTo(scaleFor(square), 14);
        for (const [n, shape] of [[20, 'box'], [500, 'box'], [3000, 'sphere'], [400, 'lopsided']] as const) {
            const ps = cloud(n, n, shape);
            const d = pointSetDiameter(ps);
            for (let k = 0; k < 5; k++) {
                const r = lcg(100 + k);
                const moved = turn(ps, { x: r() - 0.5, y: r() - 0.5, z: r() - 0.5 }, 6 * r(), { x: 1e3 * r(), y: -50 * r(), z: 7 * r() });
                expect(Math.abs(pointSetDiameter(moved) - d)).toBeLessThan(1e-12 * (1 + 1e3));
            }
        }
    });

    it('is the exact diameter past the all-pairs limit, whenever the pair budget settles it', () => {
        for (const [n, shape] of [[ALL_PAIRS_LIMIT + 1, 'box'], [800, 'box'], [600, 'lopsided'], [90, 'sphere']] as const) {
            const ps = cloud(n, 7 * n, shape);
            expect(pointSetDiameter(ps)).toBeCloseTo(bruteDiameter(ps), 13);
        }
    });

    it('never exceeds the diameter nor falls under half of it when the pair budget runs out', () => {
        const ps = cloud(4096, 3, 'sphere');
        const d = bruteDiameter(ps);
        const got = pointSetDiameter(ps);
        expect(got).toBeLessThanOrEqual(d);
        expect(got).toBeGreaterThan(0.99 * d);
    });

    it('takes an iterable that measures inside its own iteration', () => {
        function* nested(): Generator<P> {
            yield { x: 0, y: 0, z: 0 };
            expect(pointSetDiameter([{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 9 }])).toBe(9);
            yield { x: 2, y: 0, z: 0 };
        }
        expect(pointSetDiameter(nested())).toBe(2);
    });
});
