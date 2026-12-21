// An independent check of the civil alignment math (kernel issue
// https://github.com/commonplace-technologies/kernel/issues/661): each
// result is compared with a closed form from the railway and road design
// literature or with reference.testutil.ts, which rebuilds the curves from
// their definitions by a different method (closed-form headings, Romberg
// integration) without importing the package.
import { describe, expect, it } from 'vitest';
import { alignmentFromDesign, type Alignment, type HorizontalKind, type HorizontalSegment } from './index.testutil';
import { referenceSpiral, romberg, SHAPES, spiralCurveSpiral, type Shape } from './reference.testutil';

const close = (a: number, b: number, tol: number) => expect(Math.abs(a - b), `${a} vs ${b}`).toBeLessThan(tol);
const rad = (degrees: number) => (degrees * Math.PI) / 180;
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const heading = (al: Alignment, d: number) => rad(al.at(d).headingDegrees);

const KINDS: [HorizontalKind, Shape][] = [
    ['CLOTHOID', SHAPES.linear], ['HELMERTCURVE', SHAPES.helmert], ['BLOSSCURVE', SHAPES.bloss],
    ['COSINECURVE', SHAPES.cosine], ['SINECURVE', SHAPES.sine], ['VIENNESEBEND', SHAPES.viennese],
];
/** Straight to curve, curve to straight, compound both ways, reverse (through an inflection), right turns. */
const RADII: [number, number][] = [[0, 300], [300, 0], [200, 600], [600, 200], [-250, 0], [300, -300], [0, -150]];

describe('horizontal transitions against an independent integration of their curvature', () => {
    const L = 90, start: [number, number] = [12.5, -7], dir = 0.4;
    for (const [kind, shape] of KINDS) {
        it(kind, () => {
            for (const [r0, r1] of RADII) {
                const ref = referenceSpiral(shape, start, dir, r0, r1, L);
                const al = alignmentFromDesign({ horizontal: [{ kind, start, startDirection: dir, startRadius: r0, endRadius: r1, length: L }] });
                close(al.length, L, 1e-12);
                for (let i = 0; i <= 9; i++) {
                    const s = (L * i) / 9, q = al.at(s), [x, y] = ref.point(s);
                    close(q.point[0], x, 1e-9);
                    close(q.point[1], y, 1e-9);
                    close(wrap(rad(q.headingDegrees) - ref.heading(s)), 0, 1e-12);
                    close(q.curvature, ref.curvature(s), 1e-12);
                }
            }
        });
    }
    it('VIENNESEBEND with cant: the center-of-gravity term −h·ψ″', () => {
        for (const [r0, r1] of RADII) {
            const viennese = { gravityHeight: 1.8, cantStart: 0.02, cantEnd: 0.11 };
            const ref = referenceSpiral(SHAPES.viennese, start, dir, r0, r1, L, viennese);
            const al = alignmentFromDesign({
                horizontal: [{ kind: 'VIENNESEBEND', start, startDirection: dir, startRadius: r0, endRadius: r1, length: L, gravityCenterLineHeight: 1.8 }],
                vienneseCant: () => ({ start: 0.02, end: 0.11 }),
            });
            for (let i = 0; i <= 9; i++) {
                const s = (L * i) / 9, q = al.at(s), [x, y] = ref.point(s);
                close(q.point[0], x, 1e-9);
                close(q.point[1], y, 1e-9);
                close(q.curvature, ref.curvature(s), 1e-12);
            }
        }
    });
    it('CUBIC: a cubic parabola y = x³/(6RL) cut by arc length', () => {
        // Straight to R: the point at arc length s has x with ∫₀ˣ √(1 + y′²) = s.
        for (const R of [300, -150]) {
            const al = alignmentFromDesign({ horizontal: [{ kind: 'CUBIC', start: [0, 0], startDirection: 0, startRadius: 0, endRadius: R, length: L }] });
            const y = (x: number) => x ** 3 / (6 * R * L), dy = (x: number) => x * x / (2 * R * L);
            for (const s of [0, 30, 60, 90]) {
                let lo = 0, hi = s;
                for (let k = 0; k < 80; k++) { const m = (lo + hi) / 2; if (romberg((u) => Math.sqrt(1 + dy(u) ** 2), 0, m) < s) lo = m; else hi = m; }
                const q = al.at(s);
                close(q.point[0], lo, 1e-9);
                close(q.point[1], y(lo), 1e-9);
                close(q.curvature, (lo / (R * L)) / (1 + dy(lo) ** 2) ** 1.5, 1e-12);
            }
        }
    });
    it('a clothoid or CUBIC with one radius at both ends is read as that arc (or a straight), with a ledger entry', () => {
        for (const kind of ['CLOTHOID', 'CUBIC'] as const) {
            for (const R of [300, -300]) {
                const al = alignmentFromDesign({ horizontal: [{ kind, start: [0, 0], startDirection: 0, startRadius: R, endRadius: R, length: L }] });
                // The arc of radius |R| turning left for R > 0: center (0, R).
                for (const s of [0, 30, 60, L]) {
                    const q = al.at(s);
                    close(q.point[0], Math.abs(R) * Math.sin(s / Math.abs(R)), 1e-9);
                    close(q.point[1], R * (1 - Math.cos(s / Math.abs(R))), 1e-9);
                    close(q.curvature, 1 / R, 1e-12);
                }
                expect(al.ledger).toHaveLength(1);
                expect(al.ledger[0]).toMatchObject({ stage: 'build', effect: 'assumed', subject: 'segments', count: 1, reversible: 'from-source' });
                expect(al.ledger[0].detail).toBe(`Segment 0 is a ${kind === 'CLOTHOID' ? 'clothoid' : 'cubic parabola'} with the same radius at both ends, so it was read as a circular arc of that radius.`);
            }
            // Both straight is a straight.
            const flat = alignmentFromDesign({ horizontal: [{ kind, start: [0, 0], startDirection: 0, startRadius: 0, endRadius: 0, length: L }] });
            close(flat.at(L).point[0], L, 1e-12);
            close(flat.at(L).point[1], 0, 1e-15);
            expect(flat.ledger[0].detail).toContain('so it was read as a straight line.');
        }
        // A transition that changes radius writes nothing.
        expect(alignmentFromDesign({ horizontal: [{ kind: 'CLOTHOID', start: [0, 0], startDirection: 0, startRadius: 0, endRadius: 300, length: L }] }).ledger).toEqual([]);
    });
});

describe('curvature continuity', () => {
    /** Straight, transition into R = 400, arc, transition out, straight; every start computed from the one before. */
    function layout(kind: HorizontalKind, R = 400, Ls = 80, Lc = 120): { al: Alignment; joins: number[] } {
        const segs: HorizontalSegment[] = [];
        let at: [number, number] = [1000, 2000], dir = -0.3;
        const plan: [HorizontalKind, number, number, number][] = [['LINE', 0, 0, 60], [kind, 0, R, Ls], ['CIRCULARARC', R, R, Lc], [kind, R, 0, Ls], ['LINE', 0, 0, 60]];
        const joins: number[] = [];
        let d = 0;
        for (const [k, r0, r1, len] of plan) {
            segs.push({ kind: k, start: at, startDirection: dir, startRadius: r0, endRadius: r1, length: len });
            const end = alignmentFromDesign({ horizontal: [segs[segs.length - 1]] }).at(len);
            at = [end.point[0], end.point[1]];
            dir = rad(end.headingDegrees);
            d += len;
            joins.push(d);
        }
        joins.pop();
        return { al: alignmentFromDesign({ horizontal: segs }), joins };
    }
    for (const [kind] of KINDS) {
        it(`${kind}: position, heading and curvature run on across every join`, () => {
            const { al, joins } = layout(kind);
            expect(al.gaps).toEqual([]);
            for (const j of joins) {
                const e = 1e-7, a = al.at(j - e), b = al.at(j);
                close(wrap(rad(b.headingDegrees) - rad(a.headingDegrees)), 0, 1e-8);
                close(b.curvature, a.curvature, kind === 'CLOTHOID' || kind === 'HELMERTCURVE' ? 1e-9 : 1e-12);
            }
            close(al.at(60 + 80 + 60).curvature, 1 / 400, 1e-15);
        });
    }
    it('the smooth kinds also start and end with zero rate of change of curvature; the Viennese bend with zero second rate', () => {
        for (const [kind, shape] of KINDS) {
            if (kind === 'CLOTHOID' || kind === 'HELMERTCURVE') continue;
            expect(shape.dg(0)).toBe(0);
            close(shape.dg(1), 0, 1e-12);
            const al = alignmentFromDesign({ horizontal: [{ kind, start: [0, 0], startDirection: 0, startRadius: 0, endRadius: 250, length: 100 }] });
            const h = 1e-3;
            const rate = (s: number) => (al.at(s + h).curvature - al.at(s - h).curvature) / (2 * h);
            close(rate(h), 0, 1e-6);
            close(rate(100 - h), 0, 1e-6);
            close(rate(50), (1 / 250) * shape.dg(0.5) / 100, 1e-9);
        }
        const v = alignmentFromDesign({ horizontal: [{ kind: 'VIENNESEBEND', start: [0, 0], startDirection: 0, startRadius: 0, endRadius: 250, length: 100 }] });
        const second = (s: number, h = 0.01) => (v.at(s + h).curvature - 2 * v.at(s).curvature + v.at(s - h).curvature) / (h * h);
        close(second(0.01), 0, 1e-9);
        close(second(99.99), 0, 1e-9);
    });
    it('HELMERTCURVE: the two halves meet at the middle with half the change of curvature and the same rate', () => {
        const al = alignmentFromDesign({ horizontal: [{ kind: 'HELMERTCURVE', start: [0, 0], startDirection: 0, startRadius: 0, endRadius: 250, length: 100 }] });
        expect(al.gaps).toEqual([]);
        close(al.at(50).curvature, 0.5 / 250, 1e-15);
        const h = 1e-4;
        close((al.at(50).curvature - al.at(50 - h).curvature) / h, (al.at(50 + h).curvature - al.at(50).curvature) / h, 1e-9);
    });
});

describe('spiral–curve–spiral control points (textbook layout)', () => {
    // A left-turning curve, PI on a projected grid far from the origin.
    const PI: [number, number] = [512_345.678, 4_403_210.987];
    const R = 400, Ls = 90, delta = rad(38.5), back = rad(61.25);
    const t = spiralCurveSpiral(R, Ls, delta);
    const u = (a: number): [number, number] => [Math.cos(a), Math.sin(a)];
    const n = (a: number): [number, number] => [-Math.sin(a), Math.cos(a)];
    const ahead = back + delta;
    const TS: [number, number] = [PI[0] - t.Ts * u(back)[0], PI[1] - t.Ts * u(back)[1]];
    const ST: [number, number] = [PI[0] + t.Ts * u(ahead)[0], PI[1] + t.Ts * u(ahead)[1]];
    const SC: [number, number] = [TS[0] + t.Xs * u(back)[0] + t.Ys * n(back)[0], TS[1] + t.Xs * u(back)[1] + t.Ys * n(back)[1]];
    const CS: [number, number] = [ST[0] - t.Xs * u(ahead)[0] + t.Ys * n(ahead)[0], ST[1] - t.Xs * u(ahead)[1] + t.Ys * n(ahead)[1]];
    const lead = 150;
    const start: [number, number] = [TS[0] - lead * u(back)[0], TS[1] - lead * u(back)[1]];
    const al = alignmentFromDesign({
        startStation: 10_000,
        horizontal: [
            { kind: 'LINE', start, startDirection: back, length: lead },
            { kind: 'CLOTHOID', start: TS, startDirection: back, startRadius: 0, endRadius: R, length: Ls },
            { kind: 'CIRCULARARC', start: SC, startDirection: back + t.th, startRadius: R, endRadius: R, length: t.Lc },
            { kind: 'CLOTHOID', start: CS, startDirection: ahead - t.th, startRadius: R, endRadius: 0, length: Ls },
            { kind: 'LINE', start: ST, startDirection: ahead, length: 100 },
        ],
    });
    const total = lead + 2 * Ls + t.Lc;
    it('the segments built from the textbook points meet (no gaps) and end on them', () => {
        expect(al.gaps).toEqual([]);
        for (const [d, p] of [[lead, TS], [lead + Ls, SC], [lead + Ls + t.Lc, CS], [total, ST]] as const) {
            const q = al.at(d).point;
            close(q[0], p[0], 1e-7);
            close(q[1], p[1], 1e-7);
        }
        close(heading(al, total), ahead, 1e-12);
    });
    it('the PI lies Es right of the curve\'s middle, at the middle station', () => {
        const h = al.nearest(PI);
        close(h.distanceAlong, lead + Ls + t.Lc / 2, 1e-7);
        close(h.station, 10_000 + lead + Ls + t.Lc / 2, 1e-7);
        close(h.offset, -t.Es, 1e-7);
    });
    it('the circle\'s center is R + p from the PI–center line\'s foot, and R from every arc point', () => {
        const bis = back + delta / 2 + Math.PI / 2; // toward the center, from the PI
        const dist = (R + t.p) / Math.cos(delta / 2);
        const C: [number, number] = [PI[0] + dist * Math.cos(bis), PI[1] + dist * Math.sin(bis)];
        for (let i = 0; i <= 6; i++) {
            const q = al.at(lead + Ls + (t.Lc * i) / 6).point;
            close(Math.hypot(q[0] - C[0], q[1] - C[1]), R, 1e-7);
        }
        // A control point 25 m inside the curve at its middle is 25 m left.
        const mid = al.at(lead + Ls + t.Lc / 2).point;
        const toC = [(C[0] - mid[0]) / R, (C[1] - mid[1]) / R];
        const hit = al.nearest([mid[0] + 25 * toC[0], mid[1] + 25 * toC[1]]);
        close(hit.offset, 25, 1e-7);
    });
});

describe('coordinate systems: a rigid motion or a mirror of the design moves every result with it', () => {
    const base: HorizontalSegment[] = [];
    {
        let at: [number, number] = [0, 0], dir = 0;
        const plan: [HorizontalKind, number, number, number][] = [
            ['LINE', 0, 0, 40], ['CLOTHOID', 0, 300, 50], ['CIRCULARARC', 300, 300, 60], ['BLOSSCURVE', 300, -500, 70],
            ['COSINECURVE', -500, 0, 40], ['SINECURVE', 0, 250, 45], ['HELMERTCURVE', 250, 0, 55], ['VIENNESEBEND', 0, -200, 50], ['CUBIC', -200, 0, 40],
        ];
        for (const [kind, r0, r1, length] of plan) {
            base.push({ kind, start: at, startDirection: dir, startRadius: r0, endRadius: r1, length });
            const e = alignmentFromDesign({ horizontal: [base[base.length - 1]] }).at(length);
            at = [e.point[0], e.point[1]];
            dir = rad(e.headingDegrees);
        }
    }
    const a0 = alignmentFromDesign({ horizontal: base });
    it('the base design has no gaps', () => expect(a0.gaps).toEqual([]));
    it('rotated by β and moved to grid coordinates', () => {
        const beta = 2.1, E = 487_654.321, N = 4_401_234.567, c = Math.cos(beta), s = Math.sin(beta);
        const move = (p: readonly [number, number]): [number, number] => [E + c * p[0] - s * p[1], N + s * p[0] + c * p[1]];
        const a1 = alignmentFromDesign({ horizontal: base.map((h) => ({ ...h, start: move(h.start), startDirection: h.startDirection + beta })) });
        expect(a1.gaps).toEqual([]);
        for (let d = 0; d <= a0.length; d += 13.7) {
            const p = a0.at(d), q = a1.at(d), m = move(p.point);
            close(q.point[0], m[0], 1e-8);
            close(q.point[1], m[1], 1e-8);
            close(wrap(rad(q.headingDegrees) - rad(p.headingDegrees) - beta), 0, 1e-12);
            close(q.curvature, p.curvature, 1e-12);
        }
        for (const x of [[30, 5], [120, 40], [260, -30], [380, 10]] as const) {
            const h0 = a0.nearest(x), h1 = a1.nearest(move(x));
            close(h1.distanceAlong, h0.distanceAlong, 1e-7);
            close(h1.offset, h0.offset, 1e-7);
        }
    });
    it('mirrored across the x axis: radii and offsets change sign', () => {
        const a1 = alignmentFromDesign({
            horizontal: base.map((h) => ({ ...h, start: [h.start[0], -h.start[1]] as [number, number], startDirection: -h.startDirection, startRadius: -(h.startRadius ?? 0), endRadius: -(h.endRadius ?? 0) })),
        });
        expect(a1.gaps).toEqual([]);
        for (let d = 0; d <= a0.length; d += 13.7) {
            const p = a0.at(d), q = a1.at(d);
            close(q.point[0], p.point[0], 1e-9);
            close(q.point[1], -p.point[1], 1e-9);
            close(q.curvature, -p.curvature, 1e-12);
        }
        const h0 = a0.nearest([200, 30]), h1 = a1.nearest([200, -30]);
        close(h1.offset, -h0.offset, 1e-7);
    });
});

describe('station equations and discontinuities', () => {
    const straight: HorizontalSegment[] = [{ kind: 'LINE', start: [0, 0], startDirection: 0, length: 600 }];
    // Ahead of 200 stations jump forward 50 (a gap in stationing); ahead of 400 they fall back 30 (an overlap).
    const al = alignmentFromDesign({
        horizontal: straight, startStation: 1000,
        stationEquations: [{ distanceAlong: 400, incomingStation: 1450, station: 1420 }, { distanceAlong: 200, incomingStation: 1200, station: 1250 }],
    });
    it('stations count on from each equation (given out of order)', () => {
        close(al.stationAt(0), 1000, 1e-12);
        close(al.stationAt(199.5), 1199.5, 1e-12);
        close(al.stationAt(200), 1250, 1e-12);
        close(al.stationAt(399.5), 1449.5, 1e-12);
        close(al.stationAt(400), 1420, 1e-12);
        close(al.stationAt(600), 1620, 1e-12);
    });
    it('a station in a forward jump is nowhere; one in an overlap is in two places; the equation point carries both its stations', () => {
        expect(al.distancesAt(1225)).toEqual([]);
        expect(al.distancesAt(1435).map((d) => +d.toFixed(9))).toEqual([385, 415]);
        expect(al.distancesAt(1200).map((d) => +d.toFixed(9))).toEqual([200]);
        expect(al.distancesAt(1250).map((d) => +d.toFixed(9))).toEqual([200]);
        expect(al.distancesAt(999)).toEqual([]);
        expect(al.distancesAt(1621)).toEqual([]);
    });
    it('every distance is among the distances of its own station', () => {
        for (let d = 0; d <= 600; d += 7.3) expect(al.distancesAt(al.stationAt(d)).some((x) => Math.abs(x - d) < 1e-9)).toBe(true);
    });
    it('an equation at distance 0 replaces the start station everywhere', () => {
        const z = alignmentFromDesign({ horizontal: straight, startStation: 1000, stationEquations: [{ distanceAlong: 0, station: 5000 }] });
        close(z.stationAt(0), 5000, 1e-12);
        expect(z.distancesAt(5010).map((d) => +d.toFixed(9))).toEqual([10]);
        expect(z.distancesAt(1000)).toEqual([]);
    });
    it('two equations at one distance: the later one holds there', () => {
        const z = alignmentFromDesign({ horizontal: straight, stationEquations: [{ distanceAlong: 100, station: 700 }, { distanceAlong: 100, station: 900 }] });
        close(z.stationAt(100), 900, 1e-12);
        expect(z.distancesAt(700)).toEqual([]);
        expect(z.distancesAt(950).map((d) => +d.toFixed(9))).toEqual([150]);
    });
    it('an equation past the end changes no station on the alignment', () => {
        const z = alignmentFromDesign({ horizontal: straight, startStation: 1000, stationEquations: [{ distanceAlong: 700, station: 3000 }] });
        close(z.stationAt(600), 1600, 1e-12);
        expect(z.distancesAt(1650)).toEqual([]);
        expect(z.distancesAt(3000)).toEqual([]);
        expect(z.distancesAt(1600).map((d) => +d.toFixed(9))).toEqual([600]);
    });
    it('an equation at the very end gives the end its ahead station as well as its back station', () => {
        const z = alignmentFromDesign({ horizontal: straight, startStation: 0, stationEquations: [{ distanceAlong: 600, station: 2000 }] });
        close(z.stationAt(600), 2000, 1e-12);
        expect(z.distancesAt(600).map((d) => +d.toFixed(9))).toEqual([600]);
        expect(z.distancesAt(2000).map((d) => +d.toFixed(9))).toEqual([600]);
    });
});

describe('vertical profile against textbook closed forms', () => {
    const line: HorizontalSegment[] = [{ kind: 'LINE', start: [0, 0], startDirection: 0, length: 400 }];
    for (const [g0, g1, name] of [[0.03, -0.02, 'crest'], [-0.025, 0.015, 'sag']] as const) {
        it(`parabolic ${name}: PVI offset (g1 − g0)L/8, the turning point, the integral of the grade`, () => {
            const L = 240, h0 = 150, x0 = 80;
            const al = alignmentFromDesign({ horizontal: line, vertical: [{ kind: 'PARABOLICARC', startDistAlong: x0, horizontalLength: L, startHeight: h0, startGradient: g0, endGradient: g1 }] });
            // The PVI is L/2 along at h0 + g0·L/2; the curve passes (g1 − g0)L/8 from it.
            close(al.heightAt(x0 + L / 2).height - (h0 + (g0 * L) / 2), ((g1 - g0) * L) / 8, 1e-12);
            // Turning point at x* = −g0·L/(g1 − g0), height h0 − g0²L/(2(g1 − g0)).
            const xs = (-g0 * L) / (g1 - g0);
            close(al.heightAt(x0 + xs).grade, 0, 1e-15);
            close(al.heightAt(x0 + xs).height, h0 - (g0 * g0 * L) / (2 * (g1 - g0)), 1e-12);
            for (const x of [0, 37, 120, 199, 240]) {
                const g = (u: number) => g0 + ((g1 - g0) * u) / L;
                close(al.heightAt(x0 + x).height, h0 + romberg(g, 0, x), 1e-11);
                const k = (g1 - g0) / L / (1 + g(x) ** 2) ** 1.5;
                close(al.heightAt(x0 + x).curvature, k, 1e-15);
                expect(Math.sign(al.heightAt(x0 + x).curvature)).toBe(name === 'sag' ? 1 : -1);
            }
            close(al.heightAt(x0 + L).grade, g1, 1e-15);
        });
    }
    it('circular arc: every point R from one center, the end grade met, the arc length R·Δα', () => {
        for (const [g0, g1] of [[0.04, -0.03], [-0.05, 0.02]] as const) {
            const L = 200, h0 = 90, x0 = 50;
            const al = alignmentFromDesign({ horizontal: line, vertical: [{ kind: 'CIRCULARARC', startDistAlong: x0, horizontalLength: L, startHeight: h0, startGradient: g0, endGradient: g1 }] });
            const a0 = Math.atan(g0), a1 = Math.atan(g1);
            // A circle through (0, h0) with slope angle a0 and through (L, ·) with a1: the horizontal span is R·(sin a1 − sin a0).
            const R = L / (Math.sin(a1) - Math.sin(a0));
            const C = [-R * Math.sin(a0), h0 + R * Math.cos(a0)];
            for (const x of [0, 33, 100, 170, 200]) {
                const v = al.heightAt(x0 + x);
                close(Math.hypot(x - C[0], v.height - C[1]), Math.abs(R), 1e-9);
                close(v.curvature, 1 / R, 1e-15);
            }
            close(al.heightAt(x0 + L).grade, g1, 1e-12);
            const arc = romberg((x) => Math.sqrt(1 + al.heightAt(x0 + x).grade ** 2), 0, L, 1e-13);
            close(arc, Math.abs(R * (a1 - a0)), 1e-8);
        }
    });
});

describe('cant against its transition shapes', () => {
    const line: HorizontalSegment[] = [{ kind: 'LINE', start: [0, 0], startDirection: 0, length: 300 }];
    const cantShapes = [['LINEARTRANSITION', SHAPES.linear], ['HELMERTCURVE', SHAPES.helmert], ['BLOSSCURVE', SHAPES.bloss], ['COSINECURVE', SHAPES.cosine], ['SINECURVE', SHAPES.sine], ['VIENNESEBEND', SHAPES.viennese]] as const;
    it('each transition follows its shape between its end values, left and right alike', () => {
        for (const [kind, shape] of cantShapes) {
            const x0 = 40, L = 120;
            const al = alignmentFromDesign({ horizontal: line, cant: { railHeadDistance: 1.5, segments: [{ kind, startDistAlong: x0, horizontalLength: L, startCantLeft: 0.01, endCantLeft: -0.02, startCantRight: 0.005, endCantRight: 0.12 }] } });
            for (let i = 0; i <= 12; i++) {
                const x = (L * i) / 12, c = al.cantAt(x0 + x), g = shape.g(x / L);
                close(c.left, 0.01 + (-0.02 - 0.01) * g, 1e-15);
                close(c.right, 0.005 + (0.12 - 0.005) * g, 1e-15);
                close(c.degrees, (Math.asin((c.right - c.left) / 1.5) * 180) / Math.PI, 1e-12);
            }
            // Symmetric about the middle: g(t) + g(1 − t) = 1.
            for (const t of [0.1, 0.3, 0.45]) close(shape.g(t) + shape.g(1 - t), 1, 1e-14);
        }
    });
    it('on the level, a frame puts the rails rhd apart with the cant\'s difference in height', () => {
        const al = alignmentFromDesign({ horizontal: line, cant: { railHeadDistance: 1.435, segments: [{ kind: 'CONSTANTCANT', startDistAlong: 0, horizontalLength: 300, startCantLeft: -0.04, startCantRight: 0.11 }] } });
        const f = al.frameAt(100);
        const half = 1.435 / 2;
        const left = f.left.map((v, k) => f.origin[k] + half * v), right = f.left.map((v, k) => f.origin[k] - half * v);
        close(right[2] - left[2], 0.15, 1e-15);
        close(Math.hypot(right[0] - left[0], right[1] - left[1], right[2] - left[2]), 1.435, 1e-15);
    });
});
