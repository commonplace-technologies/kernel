/**
 * ADR-309 D3: the record's answer does not depend on the order in which
 * the joins are offered. Every join is checked against every member of
 * both classes, so a set of joins whose groups each fit within the band
 * is taken in any order, with the same classes, and a set with one group
 * that does not fit is refused in every order: the merge that would put
 * the two far members in one class is refused whenever it comes. The
 * test offers random joins over clusters of points (some within the
 * band, some chained past it) in many orders and frames, and compares.
 */
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Vertex } from '../half-edge/HalfEdgeMesh';
import { CoincidenceRecord } from './CoincidenceRecord';

const BAND = 1e-6;

interface Case { points: Array<[number, number, number]>; joins: Array<[number, number]> }

/** Points in a few clusters a band or two wide, and joins between points of one cluster. */
const arbCase: fc.Arbitrary<Case> = fc.integer({ min: 1, max: 4 }).chain((clusters) =>
    fc.array(fc.tuple(fc.integer({ min: 0, max: clusters - 1 }), fc.double({ min: -1.2, max: 1.2, noNaN: true }), fc.double({ min: -1.2, max: 1.2, noNaN: true }), fc.double({ min: -1.2, max: 1.2, noNaN: true })), { minLength: 2, maxLength: 9 })
        .chain((pts) => {
            const points = pts.map(([c, x, y, z]) => [c * 10 + x * BAND, y * BAND, z * BAND] as [number, number, number]);
            const byCluster = pts.map(([c]) => c);
            const pairs: Array<[number, number]> = [];
            for (let i = 0; i < points.length; i++) for (let j = i + 1; j < points.length; j++) if (byCluster[i] === byCluster[j]) pairs.push([i, j]);
            return pairs.length === 0
                ? fc.constant({ points, joins: [] })
                : fc.subarray(pairs, { minLength: 1 }).map((joins) => ({ points, joins }));
        }));

/** Offer `joins` in `order`, in a frame turned by `turn` about z and moved by `off`; the classes as index sets, or 'refused'. */
function decide(c: Case, order: readonly number[], turn: number, off: Vector3, least: number): string {
    const m = new HalfEdgeMesh();
    const cs = Math.cos(turn), sn = Math.sin(turn);
    const v: Vertex[] = c.points.map(([x, y, z]) => m.addVertex(new Vector3(x * cs - y * sn, x * sn + y * cs, z).add(off)));
    const r = new CoincidenceRecord(() => BAND, least);
    for (const k of order) {
        const [i, j] = c.joins[k];
        if (r.join(v[i], v[j], `j${k}`)) return 'refused';
    }
    const index = new Map(v.map((x, i) => [x, i]));
    return JSON.stringify(r.classes().map((cl) => cl.map((x) => index.get(x)!).sort((a, b) => a - b)).sort((a, b) => a[0] - b[0]));
}

describe('CoincidenceRecord: the order of the joins', () => {
    it('gives the same classes, or the same refusal, in every order and frame', () => {
        fc.assert(fc.property(arbCase, fc.integer({ min: 0, max: 2 ** 31 - 1 }), (c, seed) => {
            const ids = c.joins.map((_, k) => k);
            const want = decide(c, ids, 0, new Vector3(), 0);
            // Orders: as given, reversed, and four shuffles; frames: turned and moved far off the origin.
            let s = seed;
            const next = (): number => { s = (Math.imul(s, 1103515245) + 12345) >>> 0; return s / 2 ** 32; };
            const orders = [ids.slice().reverse()];
            for (let n = 0; n < 4; n++) {
                const o = ids.slice();
                for (let i = o.length - 1; i > 0; i--) { const j = Math.floor(next() * (i + 1)); [o[i], o[j]] = [o[j], o[i]]; }
                orders.push(o);
            }
            for (const o of orders) expect(decide(c, o, 0, new Vector3(), 0)).toBe(want);
            // The fast path (a least band) decides as the pairwise check does.
            expect(decide(c, ids, 0, new Vector3(), BAND)).toBe(want);
            // Turned and moved 1e3 off the origin, positions round off by about 1e-13: far inside the band,
            // so only a gap within that of the band could read differently. None is drawn there.
            const near = c.points.some((p, i) => c.points.some((q, j) => j > i && Math.abs(Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) - BAND) < 1e-11));
            if (!near) expect(decide(c, orders[1], 1.1, new Vector3(1e3, -2e3, 7), BAND)).toBe(want);
        }), { numRuns: 400, seed: 309 });
    });

    it('refuses a chain past the band whichever link is offered last', () => {
        // a–b and b–c each within the band, a–c past it: three orders, one refusal.
        const c: Case = { points: [[0, 0, 0], [8e-7, 0, 0], [1.6e-6, 0, 0]], joins: [[0, 1], [1, 2]] };
        expect(decide(c, [0, 1], 0, new Vector3(), 0)).toBe('refused');
        expect(decide(c, [1, 0], 0, new Vector3(), 0)).toBe('refused');
        expect(decide(c, [1, 0], 0, new Vector3(), BAND)).toBe('refused');
    });
});
