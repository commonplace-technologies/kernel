/**
 * `classifyVertexAgainstPlane` past the band.
 *
 * Where the chord band is narrower than the floating dot product's
 * rounding (coordinates around 1e7 times the band and up), the side used
 * to be asked of `orient3d(anchor, anchor + b, anchor + c, p)`; the two
 * sums round at those coordinates, so the exact predicate answered for a
 * tilted plane and was wrong about half the time. It is now the exact
 * sign of `(p − anchor) · normal` (`planeSide`), checked here against
 * BigInt arithmetic.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { classifyVertexAgainstPlane } from './BspTree';

/** A double as an exact BigInt scaled by 2^1100 (every double used here is ≥ 2^-1074). */
function big(x: number): bigint {
    if (x === 0) return 0n;
    let e = 0;
    let m = x;
    while (!Number.isInteger(m)) { m *= 2; e--; }
    return BigInt(m) * 2n ** BigInt(1100 + e);
}

function exactSide(p: Vector3, a: Vector3, n: Vector3): 'front' | 'back' | 'on' {
    const d = (big(p.x) - big(a.x)) * big(n.x) + (big(p.y) - big(a.y)) * big(n.y) + (big(p.z) - big(a.z)) * big(n.z);
    return d > 0n ? 'front' : d < 0n ? 'back' : 'on';
}

/** A small deterministic generator (mulberry32). */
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

describe('classifyVertexAgainstPlane: the exact side past the band', () => {
    it('the case the orient3d basis got wrong', () => {
        const p = new Vector3(151108346.14234602, 47765542.90174048, 47219810.335858956);
        const a = new Vector3(65975009.58210365, 94622940.20365812, 70814286.8973498);
        const n = new Vector3(-0.09401634308464199, -0.5787237118181162, 0.8100862871401125);
        expect(exactSide(p, a, n)).toBe('front');
        expect(classifyVertexAgainstPlane(p, a, n)).toBe('front');
    });

    it('agrees with BigInt on every point between the band and the dot product rounding', () => {
        const r = rng(20261124);
        let reached = 0;
        for (let i = 0; i < 20000; i++) {
            const a = new Vector3(r() * 1e8, r() * 1e8, r() * 1e8);
            const n = new Vector3(r() - 0.5, r() - 0.5, r() - 0.5).normalize();
            const t = new Vector3(r() - 0.5, r() - 0.5, r() - 0.5).cross(n).normalize().multiplyScalar(1e8);
            const dist = (1 + 0.4 * r()) * 1e-6 * (r() < 0.5 ? -1 : 1);
            const p = a.clone().add(t).addScaledVector(n, dist);
            const side = classifyVertexAgainstPlane(p, a, n);
            if (side === 'on') continue;
            reached++;
            expect(side).toBe(exactSide(p, a, n));
        }
        expect(reached).toBeGreaterThan(10000);
    });
});
