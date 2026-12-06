/**
 * ADR-026 4c-X — a circle on a curved wall that only TOUCHES what is drawn
 * there (another circle, a window's jamb, the wall's rim) is imprinted
 * through the point it touches, as on a flat face (ADR-108 D4, the
 * arrangement's tangent star): the edge it touches is split there, the
 * circle is cut there, and the region it bounds is a face of its own whose
 * loop passes the point twice where the touch closes it against another
 * loop (rule 32).
 *
 * The touching radius is computed independently of the imprint: in the
 * wall's development a developed circle is `|P − C| = r` and a ruling a
 * straight line, so the circle touching another is `|C₂ − C₁| ∓ r₁`, and
 * the one touching a jamb the distance from the center to the jamb's line.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { computeEulerPoincareCounts, validateMesh } from './MeshValidator';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { checkCircleOnWall, imprintCircleOnWall } from './DevelopedCircleCrossing';
import { imprintDevelopedCircle } from './DevelopedCircleImprint';
import { developSurfaceTrimHost } from './DevelopedArcTrim';
import { developPoint } from '../math/RuledDevelopment';
import { addWindow, CROSS_FRAMES, CROSS_KINDS, crossWall, WINDOW, type CrossWall } from './DevelopedCircleCrossing.testutil';
import { geodesicRadiusTo } from './GeodesicCircleTrim';
import { RAIL_ACCESS } from './DevelopedArcTrim';
import { FRAMES, hyparSheet } from './GeodesicCircle.testutil';
import { addWindowOnWall } from './GeodesicCircleCrossing.testutil';
import { railHostOf } from './RailHostView';

const STRICT = { checkLoopMembership: true, checkFaceLiveness: true } as const;

function counts(mesh: HalfEdgeMesh, before: ReturnType<typeof computeEulerPoincareCounts>): number[] {
    const a = computeEulerPoincareCounts(mesh);
    return [a.V - before.V, a.E - before.E, a.F - before.F, a.H - before.H];
}

/** The wall's development (independent of the imprint's reading of it only in that it is the closed form / quadrature the ADR defines). */
function dev(w: CrossWall) {
    const hd = developSurfaceTrimHost(railHostOf(w.mesh.faces.get(w.wall.id))!);
    if (!hd.ok) throw new Error('no development');
    return (u: number, v: number) => developPoint(hd.development, u, v);
}

/** Save, load, validate. */
function roundTrips(mesh: HalfEdgeMesh): string[] {
    const m = new HalfEdgeMesh();
    m.fromJSON(JSON.parse(JSON.stringify(mesh.toJSON())));
    return validateMesh(m, undefined, STRICT);
}

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

describe('ADR-026 4c-X — a circle that only touches what is on its wall is imprinted through the touch', () => {
    for (const kind of CROSS_KINDS) {
        for (const f of CROSS_FRAMES) {
            const name = `${kind}, ${f.name}`;

            it(`two circles touching from outside: the second is a disc of its own, through the touch (${name})`, () => {
                const w = crossWall(kind, f);
                const r1 = 0.9 * f.k;
                const c1: [number, number] = [0.3, 0.45];
                imprintDevelopedCircle(w.mesh, w.wall, c1, r1);
                const D = dev(w);
                const c2: [number, number] = [0.33, 0.7];
                const a = D(...c1), b = D(...c2);
                const r2 = Math.hypot(b.x - a.x, b.y - a.y) - r1;
                expect(checkCircleOnWall(w.mesh, w.wall, c2, r2)).toBeNull();
                const before = computeEulerPoincareCounts(w.mesh);
                const res = imprintCircleOnWall(w.mesh, w.wall, c2, r2);
                expect(validateMesh(w.mesh, '+1', { expectClosed: true, ...STRICT })).toEqual([]);
                // The touch splits the first ring (V+1, E+1); the second is two
                // arcs through the touch and its half-way point (V+1, E+2): one new face.
                expect(counts(w.mesh, before)).toEqual([2, 3, 1, 0]);
                expect(res.inside).toHaveLength(1);
                expect(res.inside[0].surface.kind).toBe('host-patch');
                expect(roundTrips(w.mesh)).toEqual([]);
            });

            it(`a small circle touching a larger one from inside (${name})`, () => {
                const w = crossWall(kind, f);
                const r1 = 1.2 * f.k;
                const c1: [number, number] = [0.3, 0.45];
                imprintDevelopedCircle(w.mesh, w.wall, c1, r1);
                const D = dev(w);
                const c2: [number, number] = [0.31, 0.5];
                const a = D(...c1), b = D(...c2);
                const r2 = r1 - Math.hypot(b.x - a.x, b.y - a.y);
                const before = computeEulerPoincareCounts(w.mesh);
                const res = imprintCircleOnWall(w.mesh, w.wall, c2, r2);
                expect(validateMesh(w.mesh, '+1', { expectClosed: true, ...STRICT })).toEqual([]);
                expect(counts(w.mesh, before)).toEqual([2, 3, 1, 0]);
                expect(res.inside).toHaveLength(1);
                expect(roundTrips(w.mesh)).toEqual([]);
            });

            it(`a large circle round a smaller one, touching it: the crescent is a face (${name})`, () => {
                const w = crossWall(kind, f);
                const r1 = 0.5 * f.k;
                const c1: [number, number] = [0.3, 0.45];
                imprintDevelopedCircle(w.mesh, w.wall, c1, r1);
                const D = dev(w);
                const c2: [number, number] = [0.29, 0.42];
                const a = D(...c1), b = D(...c2);
                const r2 = r1 + Math.hypot(b.x - a.x, b.y - a.y);
                const before = computeEulerPoincareCounts(w.mesh);
                const res = imprintCircleOnWall(w.mesh, w.wall, c2, r2);
                expect(validateMesh(w.mesh, '+1', { expectClosed: true, ...STRICT })).toEqual([]);
                expect(counts(w.mesh, before)).toEqual([2, 3, 1, 0]);
                expect(res.inside).toHaveLength(1);
                expect(roundTrips(w.mesh)).toEqual([]);
            });

            it(`a circle touching a window's jamb from outside the window (${name})`, () => {
                const w = crossWall(kind, f);
                addWindow(w);
                const D = dev(w);
                const c: [number, number] = [WINDOW.u1 + 0.06, 0.38];
                const p = D(WINDOW.u1, 0), q = D(WINDOW.u1, 1), o = D(...c);
                const r = Math.abs((q.x - p.x) * (o.y - p.y) - (q.y - p.y) * (o.x - p.x)) / Math.hypot(q.x - p.x, q.y - p.y);
                const before = computeEulerPoincareCounts(w.mesh);
                const res = imprintCircleOnWall(w.mesh, w.wall, c, r);
                expect(validateMesh(w.mesh, '+1', { expectClosed: true, ...STRICT })).toEqual([]);
                expect(counts(w.mesh, before)).toEqual([2, 3, 1, 0]);
                expect(res.inside).toHaveLength(1);
                expect(roundTrips(w.mesh)).toEqual([]);
            });

            it(`a circle inside a window touching its jamb (${name})`, () => {
                const w = crossWall(kind, f);
                addWindow(w);
                const D = dev(w);
                const c: [number, number] = [WINDOW.u1 - 0.03, 0.38];
                const p = D(WINDOW.u1, 0), q = D(WINDOW.u1, 1), o = D(...c);
                const r = Math.abs((q.x - p.x) * (o.y - p.y) - (q.y - p.y) * (o.x - p.x)) / Math.hypot(q.x - p.x, q.y - p.y);
                const before = computeEulerPoincareCounts(w.mesh);
                const res = imprintCircleOnWall(w.mesh, w.wall, c, r);
                expect(validateMesh(w.mesh, '+1', { expectClosed: true, ...STRICT })).toEqual([]);
                expect(counts(w.mesh, before)).toEqual([2, 3, 1, 0]);
                expect(res.inside).toHaveLength(1);
                expect(roundTrips(w.mesh)).toEqual([]);
            });
        }
    }

    for (const f of CROSS_FRAMES) {
        it(`a circle touching the wall's rim from below: its disc is a piece of the wall, through the touch (cylinder, ${f.name})`, () => {
            const w = crossWall('cylinder', f);
            const c: [number, number] = [0.3, 0.8];
            const r = 0.2 * 8 * f.k; // the rim is v = 1, the wall 8·k high
            const before = computeEulerPoincareCounts(w.mesh);
            const res = imprintCircleOnWall(w.mesh, w.wall, c, r);
            expect(validateMesh(w.mesh, '+1', { expectClosed: true, ...STRICT })).toEqual([]);
            expect(counts(w.mesh, before)).toEqual([2, 3, 1, 0]);
            expect(res.inside).toHaveLength(1);
            expect(roundTrips(w.mesh)).toEqual([]);
        });

        it(`a circle crossing one circle and touching another (cylinder, ${f.name})`, () => {
            const w = crossWall('cylinder', f);
            const D = dev(w);
            const c1: [number, number] = [0.3, 0.3], c3: [number, number] = [0.3, 0.75];
            imprintDevelopedCircle(w.mesh, w.wall, c1, 0.8 * f.k);
            imprintDevelopedCircle(w.mesh, w.wall, c3, 0.8 * f.k);
            const c2: [number, number] = [0.3, 0.52];
            const a = D(...c3), b = D(...c2);
            const r2 = Math.hypot(b.x - a.x, b.y - a.y) - 0.8 * f.k; // touches the upper, crosses the lower
            const before = computeEulerPoincareCounts(w.mesh);
            imprintCircleOnWall(w.mesh, w.wall, c2, r2);
            expect(validateMesh(w.mesh, '+1', { expectClosed: true, ...STRICT })).toEqual([]);
            // Two crossings with the lower ring (V+2, its ring E+2, the new
            // ring through both and the touch), the touch (V+1, E+1): three
            // arcs of the new ring; the lens and the rest of the new disc.
            // The wall's two holes are now one (joined at the touch): H − 1.
            const d = counts(w.mesh, before);
            expect(d[0]).toBe(3);
            expect(d[2]).toBe(2);
            expect(d[3]).toBe(-1);
            expect(roundTrips(w.mesh)).toEqual([]);
        });
    }

    it.each(FRAMES.map((f) => [f.name, f] as const))('on a wall that does not unroll: a geodesic circle touching a window\'s jamb (%s)', (_n, f) => {
        const w = hyparSheet(f);
        const win = { u0: 0.3, u1: 0.5, v0: 0.35, v1: 0.65 };
        addWindowOnWall(w, win);
        const c: [number, number] = [win.u1 + 0.05, 0.5];
        let lo = win.v0 + 0.05, hi = win.v1 - 0.05;
        const d = (v: number) => geodesicRadiusTo(w.host, c, [win.u1, v], RAIL_ACCESS)!;
        for (let k = 0; k < 200; k++) {
            const m1 = hi - 0.618 * (hi - lo), m2 = lo + 0.618 * (hi - lo);
            if (d(m1) <= d(m2)) hi = m2; else lo = m1;
        }
        const touch = d(0.5 * (lo + hi));
        expect(checkCircleOnWall(w.mesh, w.host, c, touch)).toBeNull();
        const before = computeEulerPoincareCounts(w.mesh);
        const res = imprintCircleOnWall(w.mesh, w.host, c, touch);
        expect(validateMesh(w.mesh, undefined, STRICT)).toEqual([]);
        expect(counts(w.mesh, before)).toEqual([2, 3, 1, 0]);
        expect(res.inside).toHaveLength(1);
        expect(roundTrips(w.mesh)).toEqual([]);
    });
});

void ({} as Face);
