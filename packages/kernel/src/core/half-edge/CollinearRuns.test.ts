import { describe, expect, it } from 'vitest';
import { Quaternion, Vector3 } from '../math/linear';
import { fanWayPoints, reduceCollinearRuns, type WayPoints } from './CollinearRuns';

const ROT = new Quaternion().setFromAxisAngle(new Vector3(0.6, 0.2, 0.77).normalize(), 0.4);
const OFF = new Vector3(250, -130, 12);
/** Building scale, tilted, off-origin: rounding leaves no run exactly straight. */
const placeB = (x: number, y: number) => new Vector3(x, y, 0).multiplyScalar(12).applyQuaternion(ROT).add(OFF);

/** A 4 × 3 rectangle whose top edge carries `n` samples, placed by `at`. */
function rectWithSamples(n: number, at: (x: number, y: number) => Vector3): Vector3[] {
    const pts = [at(0, 0), at(4, 0), at(4, 3)];
    for (let i = 1; i < n; i++) pts.push(at(4 - (4 * i) / n, 3));
    pts.push(at(0, 3));
    return pts;
}

function area(tris: readonly number[], p: readonly Vector3[]): number {
    let s = 0;
    for (let t = 0; t < tris.length; t += 3) {
        s += new Vector3().subVectors(p[tris[t + 1]], p[tris[t]])
            .cross(new Vector3().subVectors(p[tris[t + 2]], p[tris[t]])).length() / 2;
    }
    return s;
}

/** Directed edges of `tris` that are not boundary edges of `ring` and have no reverse. */
function unmatched(tris: readonly number[], ring: readonly number[]): number {
    const edges = new Map<string, number>();
    for (let t = 0; t < tris.length; t += 3) {
        for (let e = 0; e < 3; e++) {
            const k = `${tris[t + e]}>${tris[t + (e + 1) % 3]}`;
            edges.set(k, (edges.get(k) ?? 0) + 1);
        }
    }
    const boundary = new Set(ring.map((r, i) => `${r}>${ring[(i + 1) % ring.length]}`));
    let open = 0;
    for (const [k, n] of edges) {
        const [a, b] = k.split('>');
        if (boundary.has(k) || boundary.has(`${b}>${a}`)) {
            if (n !== 1) open++;
            continue;
        }
        if (n !== (edges.get(`${b}>${a}`) ?? 0)) open++;
    }
    // Every boundary edge used exactly once, in one direction.
    for (const k of boundary) {
        const [a, b] = k.split('>');
        if ((edges.get(k) ?? 0) + (edges.get(`${b}>${a}`) ?? 0) !== 1) open++;
    }
    return open;
}

describe('CollinearRuns', () => {
    it('a ring with no straight run comes back as it is, and nothing is fanned', () => {
        const ring = [0, 1, 2, 3, 4];
        const pts = [placeB(0, 0), placeB(4, 0), placeB(5, 2), placeB(2, 4), placeB(-1, 2)];
        const w: WayPoints = new Map();
        expect(reduceCollinearRuns(ring, pts, w).corners).toEqual(ring);
        expect(w.size).toBe(0);
        expect(fanWayPoints([0, 1, 2, 0, 2, 3], w)).toEqual([0, 1, 2, 0, 2, 3]);
    });

    it('samples along a straight edge are taken out and fanned back in, at building scale off the axes', () => {
        const pts = rectWithSamples(64, placeB);
        const ring = pts.map((_, i) => i);
        const w: WayPoints = new Map();
        const { corners } = reduceCollinearRuns(ring, pts, w);
        expect(corners).toEqual([0, 1, 2, pts.length - 1]);
        expect(w.get(`2>${pts.length - 1}`)).toHaveLength(63);
        // Corners triangulated either way, then the samples fanned back.
        for (const coarse of [[0, 1, 2, 0, 2, pts.length - 1], [0, 1, pts.length - 1, 1, 2, pts.length - 1]]) {
            const tris = fanWayPoints(coarse, w);
            expect(tris.length / 3).toBe(65);
            expect(unmatched(tris, ring)).toBe(0);
            expect(Math.abs(area(tris, pts) - 12 * 144)).toBeLessThan(1e-9 * 12 * 144);
            for (let t = 0; t < tris.length; t += 3) {
                expect(area([tris[t], tris[t + 1], tris[t + 2]], pts)).toBeGreaterThan(1e-3);
            }
        }
    });

    it('runs on two edges of one triangle are both fanned back in', () => {
        const pts = [placeB(0, 0), placeB(1, 0), placeB(2, 0), placeB(3, 0), placeB(3, 1), placeB(3, 2), placeB(0, 2)];
        const ring = pts.map((_, i) => i);
        const w: WayPoints = new Map();
        expect(reduceCollinearRuns(ring, pts, w).corners).toEqual([0, 3, 5, 6]);
        const tris = fanWayPoints([0, 3, 5, 0, 5, 6], w);
        expect(tris.length / 3).toBe(5);
        expect(unmatched(tris, ring)).toBe(0);
        expect(Math.abs(area(tris, pts) - 6 * 144)).toBeLessThan(1e-9 * 6 * 144);
    });

    it('an arc is not straightened, and a slow turn does not drift off its chord', () => {
        // Samples of a circle of radius 5: every sample is a corner.
        const arc: Vector3[] = [];
        for (let i = 0; i <= 64; i++) arc.push(placeB(5 * Math.cos((Math.PI * i) / 64), 5 * Math.sin((Math.PI * i) / 64)));
        const w: WayPoints = new Map();
        expect(reduceCollinearRuns(arc.map((_, i) => i), arc, w).corners).toHaveLength(65);
        // A circle so large each sample is within the test of its
        // neighbors' chord: what is taken out stays on its run's chord.
        const R = 1e7;
        const big: Vector3[] = [new Vector3(0, -10, 0)];
        for (let i = 0; i <= 400; i++) {
            const x = -2 + (4 * i) / 400;
            big.push(new Vector3(x, R - Math.sqrt(R * R - x * x), 0));
        }
        const w2: WayPoints = new Map();
        const { corners } = reduceCollinearRuns(big.map((_, i) => i), big, w2);
        expect(corners.length).toBeGreaterThan(2);
        for (const [key, between] of w2) {
            const [a, b] = key.split('>').map(Number);
            const d = new Vector3().subVectors(big[b], big[a]);
            for (const m of between) {
                const off = new Vector3().subVectors(big[m], big[a]).cross(d).length() / d.length();
                expect(off).toBeLessThanOrEqual(1e-9 * d.length());
            }
        }
    });

    it('a spike that runs out and back along one line keeps its tip', () => {
        const pts = [new Vector3(0, 0, 0), new Vector3(2, 0, 0), new Vector3(4, 0, 0), new Vector3(2, 0, 0), new Vector3(0, 2, 0)];
        const w: WayPoints = new Map();
        expect(reduceCollinearRuns(pts.map((_, i) => i), pts, w).corners).toContain(2);
    });
});
