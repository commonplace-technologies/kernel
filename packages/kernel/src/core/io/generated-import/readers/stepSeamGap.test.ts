/**
 * Trims carried onto a B-spline surface by inversion where the inversion
 * jumps (`stepSeamCrossing.ts`, `stepTrimChains.ts` `invertOn`).
 *
 * - ABC 0007 00076800: offset surfaces of a surface that closes on itself at
 *   a slight angle, so the offset's two sides miss each other at the seam by
 *   the distance times that angle (2 µm). Five faces were left out of the
 *   part, which came in open.
 * - ABC 00067825: a corner patch with a side that is a point. The first step
 *   of a trim leaving that point stayed at it, 45 µm off, inside the loose
 *   file's fit tolerance, and the patch was laid as facets.
 *
 * And two faces lost for smaller reasons, on the same round wall:
 * - ABC 00061859: a swept face with a `VERTEX_LOOP` beside its edge loops,
 *   a point that bounds nothing, was refused where the point is read.
 * - ABC 00063715: an edge farther off its B-spline face at a joint between
 *   its pieces than anywhere it was measured, by less than a trim may be.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { validateMesh } from '../../../half-edge/MeshValidator';
import { kernelQuery } from '../../../half-edge/KernelQuery';
import { loadMassProperties } from '../../../half-edge/MassPropertiesCore';
import { meshOf } from '../../../half-edge/ModelTable';
import { readStepBodies } from '../stepBodies';
import { nurbsSurfacePoint } from '../importNurbs';
import { chainEnd, chainStart, invertOn } from './stepTrimChains';
import { bridgedToSeam } from './stepSeamCrossing';
import { fitUvChain } from './stepUvFit';
import { StepTestFile } from './stepReader.testFile.testutil';

beforeAll(async () => { await loadMassProperties(); }, 60_000);

const PIECES = 48, H = 6;
/** The crease where the profile closes on itself, in radians: the distance times it is the gap (or, inward, the overlap) in its offset. */
const CREASE = 2e-4;

type P2 = [number, number];
/** A round profile whose radius leaves and comes back to its start at a slight angle, `t` from 0 to 1, and its derivative. */
const A = (CREASE * 10) / (4 * Math.PI);
const profile = (t: number): { p: P2; d: P2 } => {
    const a = 2 * Math.PI * t, r = 10 + A * a * (2 * Math.PI - a), dr = A * (2 * Math.PI - 2 * a);
    const k = 2 * Math.PI;
    return { p: [r * Math.cos(a), r * Math.sin(a)], d: [k * (dr * Math.cos(a) - r * Math.sin(a)), k * (dr * Math.sin(a) + r * Math.cos(a))] };
};
/** The profile set off by `D`, outward when positive. */
const offsetBy = (D: number) => (t: number): P2 => { const { p, d } = profile(t), n = Math.hypot(...d); return [p[0] + (D * d[1]) / n, p[1] - (D * d[0]) / n]; };

/** The controls of a run of points and derivatives as cubic Hermite pieces of equal length. */
function hermite(at: { p: P2; d: P2 }[]): P2[] {
    const h = 1 / (at.length - 1), c: P2[] = [at[0].p];
    for (let i = 0; i + 1 < at.length; i++) {
        const a = at[i], b = at[i + 1];
        c.push([a.p[0] + (h / 3) * a.d[0], a.p[1] + (h / 3) * a.d[1]], [b.p[0] - (h / 3) * b.d[0], b.p[1] - (h / 3) * b.d[1]], b.p);
    }
    return c;
}
const mults = `(${[4, ...Array.from({ length: PIECES - 1 }, () => 3), 4].join(',')})`;
const knots = `(${Array.from({ length: PIECES + 1 }, (_, i) => `${i}.`).join(',')})`;

/** The offset's outline from `start` of the way round, closed onto its own first point across the gap. */
function outline(out: (t: number) => P2, start: number): P2[] {
    const wrap = (t: number) => t - Math.floor(t);
    const mid = (t: number): P2 => { const w = wrap(t); if (w > 0) return out(w); const a = out(0), b = out(1); return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; };
    const pts = Array.from({ length: PIECES + 1 }, (_, i) => mid(start + (i % PIECES) / PIECES));
    const e = 1e-4;
    return hermite(pts.map((p, i) => {
        const t = wrap(start + i / PIECES), a = out(Math.max(0, t - e)), b = out(Math.min(1, t + e)), w = Math.min(1, t + e) - Math.max(0, t - e);
        return { p, d: [(b[0] - a[0]) / w, (b[1] - a[1]) / w] as P2 };
    }));
}

/** A solid whose wall is the offset of an extruded profile, its rims starting `start` of the way round. */
const drum = (D: number, start: number) => StepTestFile.solid((b) => {
    const rim = outline(offsetBy(D), start);
    const ring = (z: number) => {
        const v = b.vertex([...rim[0], z]);
        const c = b.add(`B_SPLINE_CURVE_WITH_KNOTS('',3,(${rim.map((p) => `#${b.point([...p, z])}`).join(',')}),.UNSPECIFIED.,.T.,.F.,${mults},${knots},.UNSPECIFIED.)`);
        return b.add(`EDGE_CURVE('',#${v},#${v},#${c},.T.)`);
    };
    const foot = ring(0), top = ring(H);
    const net = hermite(Array.from({ length: PIECES + 1 }, (_, i) => profile(i / PIECES)));
    const base = b.add(`B_SPLINE_SURFACE_WITH_KNOTS('',3,1,(${net.map((p) => `(#${b.point([...p, 0])},#${b.point([...p, H])})`).join(',')}),.UNSPECIFIED.,.T.,.F.,.F.,${mults},(2,2),${knots},(0.,1.),.UNSPECIFIED.)`);
    const wall = b.add(`OFFSET_SURFACE('',#${base},${D}.,.F.)`);
    const plane = (z: number, up: number) => b.add(`PLANE('',#${b.frame([0, 0, z], [0, 0, up], [1, 0, 0])})`);
    return [
        b.face([b.bound(b.loop([[foot, false]]), true)], plane(0, -1), true),
        b.face([b.bound(b.loop([[top, true]]), true)], plane(H, 1), true),
        b.face([b.bound(b.loop([[foot, true]]), true), b.bound(b.loop([[top, false]]))], wall, true),
    ];
}, { uncertainty: '1.E-04' });

/** The drum's volume, from its outline's area. */
const drumVolume = (D: number): number => {
    const out = offsetBy(D), n = 200_000;
    let a = 0;
    for (let i = 0, p = out(0); i < n; i++) { const q = out(((i + 1) % n) / n); a += (p[0] * q[1] - q[0] * p[1]) / 2; p = q; }
    return a * H;
};

describe('an offset surface whose sides miss each other at the seam', () => {
    const starts = [['partway round', 0.3], ['at the seam', 0], ['a hair past the seam', 6e-6], ['a hair short of the seam', 1 - 6e-6]] as const;
    for (const [side, D] of [['a gap', 2], ['an overlap', -2]] as const) for (const [name, start] of starts) {
        it(`${side}, its rims starting ${name}: read exact and closed`, async () => {
            const r = await readStepBodies(drum(D, start));
            if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
            expect(r.ledger.filter((e) => e.effect === 'lost' || e.subject === 'faceted faces' || e.subject === 'faceted bodies')).toEqual([]);
            expect(r.bodies).toHaveLength(1);
            const mesh = meshOf(r.bodies[0].model);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            const volume = (kernelQuery(mesh)!.massProperties() as { volume: number }).volume * 1e9;
            expect(Math.abs(volume / drumVolume(D) - 1)).toBeLessThan(1e-4);
        }, 60_000);
    }

    it('takes a run that jumps, or stands still, beside the seam straight onto it', () => {
        const flat = {
            degreeU: 1, degreeV: 1, countU: 2, countV: 2, knotsU: [0, 0, 1, 1], knotsV: [0, 0, 1, 1],
            controls: [[0, 0, 0], [0, 1, 0], [1, 0, 0], [1, 1, 0]] as [number, number, number][], weights: [1, 1, 1, 1],
        };
        const J = 2e-3, tol = 2e-3, spans = [0, 0.5, 1];
        const jumps = (g: number): [number, number] => [g === 1 ? 1 : 0.2 + (0.8 - J) * g, 0.5 + 0.1 * g * g];
        const stands = (g: number): [number, number] => [Math.min(1, 0.2 + (0.8 + J) * g), 0.5 + 0.1 * g * g];
        const at = (uv: (g: number) => [number, number]) => (g: number): [number, number, number] => { const [u, v] = uv(g); return [u, v, 0]; };
        expect(fitUvChain(jumps, at(jumps), flat, spans, tol, 1e-9)).toBeNull();
        for (const run of [jumps, stands]) {
            const b = bridgedToSeam(run, spans, 0, 1 / 64);
            expect(b.breaks).toEqual([0, 0.5, 63 / 64, 1]);
            const chain = fitUvChain(b.uvAt, at(b.uvAt), flat, b.breaks, tol, 1e-9)!;
            expect([chainStart(chain), chainEnd(chain)]).toEqual([[0.2, 0.5], [1, 0.6]].map((q) => q.map((x) => expect.closeTo(x, 9))));
            for (let g = 0; g <= 1; g += 1 / 512) expect(Math.hypot(b.uvAt(g)[0] - run(g)[0], b.uvAt(g)[1] - run(g)[1])).toBeLessThanOrEqual(g <= 63 / 64 ? 0 : J * 1.01);
        }
    });
});

describe('inverting beside a side of a surface that is a point', () => {
    it('leaves the point, whichever way rounding there would step', () => {
        // A corner patch: (v·R(u), 1 − v²) for a curve R of degree 2, its side v = 0 the point (0, 0, 1). Its sides leave
        // that point more than a right angle apart, so a step off it along the wrong one goes into the side. Placed away
        // from the origin, where the point's row, all one point, evaluates to different last bits along `u`.
        const R: P2[] = [[2, 0], [0, 3], [-1.8, 0.5]];
        let worst = 0;
        for (let i = 0; i < 200; i++) {
            const o = [-8.713547817134 + i * 0.137, -89.402546187122 + i * 0.311, 6.35 + i * 0.0713];
            const at = (x: number, y: number, z: number) => [(o[0] + x) / 1000, (o[1] + y) / 1000, (o[2] + z) / 1000] as [number, number, number];
            /** The wall as a B-spline surface that runs on past both rims, so that they trim it. */
const patch = {
                degreeU: 2, degreeV: 2, countU: 3, countV: 3, knotsU: [0, 0, 0, 1, 1, 1], knotsV: [0, 0, 0, 1, 1, 1],
                controls: R.flatMap((x) => [at(0, 0, 1), at(x[0] / 2, x[1] / 2, 1), at(x[0], x[1], 0)]), weights: Array<number>(9).fill(1),
            };
            for (const u of [0, 1]) for (const start of [0, 0.3, 0.499992, 1]) worst = Math.max(worst, invertOn(patch, nurbsSurfacePoint(patch, u, 0.02), [start, 0]).d);
        }
        expect(worst).toBeLessThan(1e-12);
    });
});

/** A drum whose wall is `wall`'s surface, its rims the profile moved off it by `stray` of the way through each piece's controls, `marked` with a point that bounds nothing. */
const plainDrum = (wall: (b: StepTestFile, net: P2[]) => number, stray: (i: number) => number, marked: boolean) => StepTestFile.solid((b) => {
    const net = hermite(Array.from({ length: PIECES + 1 }, (_, i) => profile(i / PIECES)));
    const rim = net.map((p, i): P2 => { const r = Math.hypot(...p), k = (r + stray(i)) / r; return [p[0] * k, p[1] * k]; });
    const ring = (z: number) => {
        const v = b.vertex([...rim[0], z]);
        return b.add(`EDGE_CURVE('',#${v},#${v},#${spline(b, rim, z)},.T.)`);
    };
    const foot = ring(0), top = ring(H);
    const plane = (z: number, up: number) => b.add(`PLANE('',#${b.frame([0, 0, z], [0, 0, up], [1, 0, 0])})`);
    const mark = marked ? [b.bound(b.add(`VERTEX_LOOP('',#${b.vertex([...net[PIECES], H / 2])})`))] : [];
    return [
        b.face([b.bound(b.loop([[foot, false]]), true)], plane(0, -1), true),
        b.face([b.bound(b.loop([[top, true]]), true)], plane(H, 1), true),
        b.face([...mark, b.bound(b.loop([[foot, true]]), true), b.bound(b.loop([[top, false]]))], wall(b, net), true),
    ];
}, { uncertainty: '1.E-05' });
const spline = (b: StepTestFile, c: P2[], z: number) => b.add(`B_SPLINE_CURVE_WITH_KNOTS('',3,(${c.map((p) => `#${b.point([...p, z])}`).join(',')}),.UNSPECIFIED.,.T.,.F.,${mults},${knots},.UNSPECIFIED.)`);
const swept = (b: StepTestFile, net: P2[]) => b.add(`SURFACE_OF_LINEAR_EXTRUSION('',#${spline(b, net, 0)},#${b.add(`VECTOR('',#${b.add("DIRECTION('',(0.,0.,1.))")},1.)`)})`);
const patch = (b: StepTestFile, net: P2[]) => b.add(`B_SPLINE_SURFACE_WITH_KNOTS('',3,1,(${net.map((p) => `(#${b.point([...p, -1])},#${b.point([...p, H + 1])})`).join(',')}),.UNSPECIFIED.,.T.,.F.,.F.,${mults},(2,2),${knots},(0.,1.),.UNSPECIFIED.)`);

describe('a face lost to a point or a hair', () => {
    // Off the wall by 1.5 µm at every other joint and by 45% of that midway between, where it is measured.
    const joint = (i: number) => { const k = i % 6; return 1.5e-3 * (k === 3 ? 1 : k === 2 || k === 4 ? 0.8667 : 0); };
    const cases: [string, Uint8Array][] = [
        ['a swept face with a VERTEX_LOOP beside its rims', plainDrum(swept, () => 0, true)],
        ['an edge farthest off its face at the joints of its pieces', plainDrum(patch, joint, false)],
    ];
    for (const [name, file] of cases) it(`${name}: read exact and closed`, async () => {
        const r = await readStepBodies(file);
        if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
        expect(r.ledger.filter((e) => e.effect === 'lost' || e.subject === 'faceted faces' || e.subject === 'faceted bodies')).toEqual([]);
        expect(r.bodies).toHaveLength(1);
        const mesh = meshOf(r.bodies[0].model);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        const volume = (kernelQuery(mesh)!.massProperties() as { volume: number }).volume * 1e9;
        expect(Math.abs(volume / drumVolume(0) - 1)).toBeLessThan(1e-3);
    }, 60_000);
});
