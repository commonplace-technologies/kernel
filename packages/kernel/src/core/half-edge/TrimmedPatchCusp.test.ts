/**
 * Rule 27(d) at a tangent cusp (`TrimmedPatchCusp.ts`). ABC 00069966: a
 * gear tooth's flank and root curve meet at the tip with 2.5e-7 rad
 * between them, so the face narrows to a point there. Each edge was
 * sampled for its own deviation; the coarse side's last chord sagged
 * across the fine side's chords near the tip, and the face was refused as
 * self-intersecting in (u, v) and came in faceted, though its trims keep
 * to their sides. Here: a flat patch whose loop runs into a point along
 * two concave curves, `v = 0.5 − b s²` above and `v = 0.5 − a s²` below
 * (`s = u − 0.1`, `a > b`), sampled 4 and 32 chords.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import type { HalfEdge } from './HalfEdgeMesh';
import type { GridSurfaceValue } from '../math/GridSurface';
import type { ParametricTrimCurve } from './ParametricTrim';
import type { UvPoint } from '../math/RuledStripTrim';
import { trimAt } from './ParametricTrimEval';
import { bandPairs, cuspPairs, ringIsSimple, tangentCusps, untangleRing } from './TrimmedPatchCusp';

/** The flat patch `S(u, v) = (u, v, 0)` on the unit square. */
const flat: GridSurfaceValue = {
    kind: 'rational-bezier-bicubic-patch',
    controls: Array.from({ length: 16 }, (_, k) => new Vector3(Math.floor(k / 4) / 3, (k % 4) / 3, 0)),
    weights: new Array(16).fill(1),
} as GridSurfaceValue;

const TIP: UvPoint = [0.1, 0.5];
const SPAN = 0.8;

/** The cubic `v = 0.5 + q s² + c s³` over `s ∈ [0, 0.8]`, as one Bézier piece from the tip (reversed: to it). */
function graph(q: number, c: number, toTip: boolean): ParametricTrimCurve {
    // Power basis in t (s = 0.8 t): v = 0.5 + q·0.64 t² + c·0.512 t³; u = 0.1 + 0.8 t.
    const q2 = q * SPAN * SPAN, c3 = c * SPAN ** 3;
    const v = [0.5, 0.5, 0.5 + q2 / 3, 0.5 + q2 + c3];
    const pts = [0, 1, 2, 3].map((i) => [TIP[0] + (SPAN * i) / 3, v[i]] as [number, number]);
    return { pieces: [{ controls: toTip ? pts.reverse() : pts, weights: [1, 1, 1, 1] }], tolerance: 1e-9 } as unknown as ParametricTrimCurve;
}

function line(a: readonly [number, number], b: readonly [number, number]): ParametricTrimCurve {
    const p = (t: number) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t] as [number, number];
    return { pieces: [{ controls: [p(0), p(1 / 3), p(2 / 3), p(1)], weights: [1, 1, 1, 1] }], tolerance: 1e-9 } as unknown as ParametricTrimCurve;
}

/** A loop of stand-in half-edges, each with its trim, on a trimmed patch of {@link flat}. */
function loopOf(trims: ParametricTrimCurve[]): HalfEdge[] {
    const face = { surface: { kind: 'trimmed-patch', patch: flat } };
    const at = (uv: readonly [number, number]) => ({ position: new Vector3(uv[0], uv[1], 0) });
    return trims.map((t) => ({ paramTrim: t, face, vertex: at(trimAt(t, 1)), twin: { vertex: at(trimAt(t, 0)) } })) as unknown as HalfEdge[];
}

/** The loop's ring, each trim sampled in `chords` equal steps; `edgeOf` maps a ring segment to its trim. */
function ringOf(trims: ParametricTrimCurve[], chords: number[]): { ring: UvPoint[]; edgeOf: (k: number) => number } {
    const ring: UvPoint[] = [], owner: number[] = [];
    trims.forEach((t, e) => {
        for (let i = 0; i < chords[e]; i++) { ring.push(trimAt(t, i / chords[e])); owner.push(e); }
    });
    return { ring, edgeOf: (k) => owner[k] };
}

describe('rule 27(d) at a tangent cusp', () => {
    it('a loop narrowing to a point along two trims that keep to their sides: simple, though its chords cross', () => {
        const above = graph(-0.45, 0, true), below = graph(-0.5, 0, false);
        const trims = [above, below, line(trimAt(below, 1), trimAt(above, 0))];
        const { ring, edgeOf } = ringOf(trims, [4, 32, 4]);
        expect(ringIsSimple(ring)).toBe(false); // the coarse side's last chord sags across the fine side
        const cusps = tangentCusps(flat, loopOf(trims));
        expect([...cusps]).toEqual([0]);
        expect(ringIsSimple(ring, cuspPairs(cusps, trims.length, edgeOf))).toBe(true);
    });

    it('the same loop whose lower trim crosses the upper one past the tip: refused', () => {
        // v = 0.5 − 0.5 s² + s³/6 meets v = 0.5 − 0.45 s² at s = 0.3.
        const above = graph(-0.45, 0, true), below = graph(-0.5, 1 / 6, false);
        const trims = [above, below, line(trimAt(below, 1), trimAt(above, 0))];
        const { ring, edgeOf } = ringOf(trims, [4, 32, 4]);
        const cusps = tangentCusps(flat, loopOf(trims));
        expect(cusps.size).toBe(0);
        expect(ringIsSimple(ring, cuspPairs(cusps, trims.length, edgeOf))).toBe(false);
    });

    it('a vertex with an angle between its edges is no cusp', () => {
        const above = graph(-0.45, 0, true);
        const steep: ParametricTrimCurve = line(TIP, [0.9, 0.1]);
        const trims = [above, steep, line([0.9, 0.1], trimAt(above, 0))];
        expect(tangentCusps(flat, loopOf(trims)).size).toBe(0);
    });
});

describe('ringIsSimple sweeps the pairs whose boxes meet', () => {
    /** Every pair, as the test read before the sweep. */
    const everyPair = (ring: readonly UvPoint[], allowed?: (i: number, j: number) => boolean): boolean => {
        const n = ring.length;
        const o = (p: UvPoint, q: UvPoint, r: UvPoint) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
        const e = 64 * Number.EPSILON;
        const cross = (a: UvPoint, b: UvPoint, c: UvPoint, d: UvPoint) => {
            const d1 = o(a, b, c), d2 = o(a, b, d), d3 = o(c, d, a), d4 = o(c, d, b);
            return ((d1 > e && d2 < -e) || (d1 < -e && d2 > e)) && ((d3 > e && d4 < -e) || (d3 < -e && d4 > e));
        };
        for (let i = 0; i < n; i++) {
            for (let j = i + 2; j < n; j++) {
                if (i === 0 && j === n - 1) continue;
                if (cross(ring[i], ring[(i + 1) % n], ring[j], ring[(j + 1) % n]) && !allowed?.(i, j)) return false;
            }
        }
        return true;
    };

    it('answers as testing every pair does, on rings that cross and rings that do not', () => {
        let seed = 12345;
        const rnd = () => ((seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) >>> 0) / 2 ** 32);
        let crossed = 0, simple = 0;
        for (let k = 0; k < 400; k++) {
            const n = 3 + Math.floor(rnd() * 40);
            // A star-shaped ring (simple), its radii jittered hard on half the rings (they cross).
            const jitter = k % 2 ? 0.9 : 0.2;
            const ring: UvPoint[] = Array.from({ length: n }, (_, i) => {
                const a = (2 * Math.PI * (i + (k % 2 ? rnd() * 3 : 0))) / n, r = 0.4 * (1 - jitter * rnd());
                return [0.5 + r * Math.cos(a), 0.5 + r * Math.sin(a)];
            });
            const allowed = k % 5 === 0 ? (i: number, j: number) => (i + j) % 3 === 0 : undefined;
            const want = everyPair(ring, allowed);
            expect(ringIsSimple(ring, allowed)).toBe(want);
            if (want) simple++; else crossed++;
        }
        expect(crossed).toBeGreaterThan(50);
        expect(simple).toBeGreaterThan(50);
    });

    it('reads a ring with a non-finite point as testing every pair does', () => {
        const ring: UvPoint[] = [[0, 0], [1, 0], [NaN, 0.5], [1, 1], [0, 1]];
        expect(ringIsSimple(ring)).toBe(everyPair(ring));
    });
});

describe('rule 27(d): two sides a hair the wrong way round (ABC 00072932, 00074482)', () => {
    // A ribbon on the flat patch narrowing to a point at u = 0.1: its lower side runs out along v = 0.5 and its
    // upper side comes back along v = 0.5 + w(u), w = 1e-3 (u − 0.3), so near the tip, for u < 0.3, the upper side
    // is below the lower one by up to 1e-4 (it crosses back near u = 0.2).
    const n = 20;
    const lower: UvPoint[] = Array.from({ length: n + 1 }, (_, k) => [0.1 + (0.8 * k) / n, 0.5]);
    const upper: UvPoint[] = Array.from({ length: n + 1 }, (_, k) => { const u = 0.9 - (0.8 * k) / n; return [u, 0.5 + 1e-3 * (u - 0.3) + 0.002 * (u - 0.1) * (0.9 - u)]; });
    const ring: UvPoint[] = [...lower, ...upper.slice(1, -1)];
    const at = (k: number) => new Vector3(ring[k][0], ring[k][1], 0);

    it('reads the crossing as one curve within the band, and not beyond it', () => {
        expect(ringIsSimple(ring)).toBe(false);
        expect(ringIsSimple(ring, bandPairs(ring, at, 1e-3))).toBe(true);
        expect(ringIsSimple(ring, bandPairs(ring, at, 1e-5))).toBe(false);
    });

    it('traces the region from the ring with the crossing undone, its winding kept', () => {
        const area = (r: readonly UvPoint[]) => { let a = 0; for (let i = 0; i < r.length; i++) { const p = r[i], q = r[(i + 1) % r.length]; a += p[0] * q[1] - q[0] * p[1]; } return a / 2; };
        const out = untangleRing(ring, (p) => p);
        expect(ringIsSimple(out)).toBe(true);
        expect(out).toHaveLength(ring.length);
        expect(new Set(out)).toEqual(new Set(ring));
        expect(Math.sign(area(out))).toBe(Math.sign(area(ring)));
        // The fold counted in, not out: the area grows by about the fold's.
        expect(area(out)).toBeGreaterThan(area(ring));
        expect(area(out) - area(ring)).toBeLessThan(1e-4);
        // A ring that does not cross comes back as it was.
        expect(untangleRing(lower.concat([[0.5, 0.8]]), (p) => p)).toEqual(lower.concat([[0.5, 0.8]]));
    });
});
