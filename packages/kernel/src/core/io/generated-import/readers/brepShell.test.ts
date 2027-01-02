/**
 * `assembleShell` on tables written by hand: the parts of a Brep's topology
 * rhino3dm cannot write (it cannot add a face, loop or trim).
 */
import { describe, expect, it } from 'vitest';
import type { Vec3 } from '../ImportIR';
import { assembleShell, type ShellEdgeCurve, type ShellTrim } from './brepShell';
import { nurbsSurfacePoint } from '../importNurbs';
import { chainCrosses } from './brepShellTrims';
import { shellProblem } from '../oracle';
import { withoutOwnSeams } from './shellSeams';

const line = (a: number[], b: number[]): ShellEdgeCurve => ({
    domain: [0, 1],
    pointAt: (t) => a.map((x, k) => x + (b[k] - x) * t),
    isLinear: () => true,
});

describe('assembleShell', () => {
    // A flat square annulus whose one loop runs out along a seam to the
    // inner square and back, as a revolved disc's does.
    const V: Vec3[] = [[0, 0, 0], [4, 0, 0], [4, 4, 0], [0, 4, 0], [1, 1, 0], [3, 1, 0], [3, 3, 0], [1, 3, 0]];
    const ends: [number, number][] = [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4]];
    const edges = ends.map(([a, b]) => line(V[a], V[b]));
    const tr = (edge: number, rev: boolean): ShellTrim => {
        const [a, b] = ends[edge];
        return { edge, rev, sv: rev ? b : a, ev: rev ? a : b };
    };
    const trims = [tr(0, false), tr(1, false), tr(2, false), tr(3, false), tr(8, false), tr(7, true), tr(6, true), tr(5, true), tr(4, true), tr(8, true)];

    it('drops a flat face\'s seam and parts its loop into an outline and a hole', () => {
        for (const rot of [0, 3, 6]) {
            const loop = [...trims.slice(rot), ...trims.slice(0, rot)];
            const r = assembleShell({
                faces: [{ reversed: false, loops: [{ outer: true, trims: loop }] }],
                edges, edgeEnds: ends, vertices: V, tol: 1e-6, fitTol: 1e-6,
            });
            expect(r).not.toBeNull();
            const { shell } = r!;
            expect(shell.edges).toHaveLength(8);
            expect(shell.faces).toHaveLength(1);
            const [outer, hole] = shell.faces[0].loops;
            expect(outer).toHaveLength(4);
            expect(hole).toHaveLength(4);
            const from = (u: number) => (u >= 0 ? shell.edges[u].from : shell.edges[-(u + 1)].to);
            // The outline is the outer square, run forward; the hole the inner one, run back.
            expect(outer.map(from).every((v) => [0, 1, 2, 3].includes(v))).toBe(true);
            expect(outer.every((u) => u >= 0)).toBe(true);
            expect(hole.map(from).every((v) => [4, 5, 6, 7].includes(v))).toBe(true);
            expect(hole.every((u) => u < 0)).toBe(true);
        }
    });

    it('keeps an edge two faces share, even one a loop runs both ways', () => {
        // The same table with a second face over the seam: it is no longer
        // the one face's alone, so it is not dropped (and the table is not
        // a shell: the assembly refuses it).
        const r = assembleShell({
            faces: [
                { reversed: false, loops: [{ outer: true, trims }] },
                { reversed: false, loops: [{ outer: true, trims: [tr(8, false), tr(8, true)] }] },
            ],
            edges, edgeEnds: ends, vertices: V, tol: 1e-6, fitTol: 1e-6,
        });
        expect(r).toBeNull();
    });

    it('closes a gap in (u, v) between neighboring trims that the surface takes as one point', () => {
        // A flat bicubic patch, (u, v) ↦ (4u, 4v, 0), trimmed to the square
        // (1, 1)–(3, 3): one trim per edge, the first ending 1e-4 (in u)
        // short of where the second starts, as a loose file's pcurves do.
        const knots = [0, 0, 0, 0, 1, 1, 1, 1];
        // Controls u-major: index i · countV + j.
        const controls: Vec3[][] = [0, 1, 2, 3].map((i) => [0, 1, 2, 3].map((j) => [(4 * i) / 3, (4 * j) / 3, 0] as Vec3));
        const nurbs = { degreeU: 3 as const, degreeV: 3 as const, countU: 4, countV: 4, controls: controls.flat(), weights: Array(16).fill(1), knotsU: knots, knotsV: knots };
        const P: Vec3[] = [[1, 1, 0], [3, 1, 0], [3, 3, 0], [1, 3, 0]];
        const ends: [number, number][] = [[0, 1], [1, 2], [2, 3], [3, 0]];
        const uv = (p: Vec3): Vec3 => [p[0] / 4, p[1] / 4, 0];
        const seg = (a: Vec3, b: Vec3) => ({
            controls: [0, 1, 2, 3].map((k) => [a[0] + ((b[0] - a[0]) * k) / 3, a[1] + ((b[1] - a[1]) * k) / 3, 0]) as [Vec3, Vec3, Vec3, Vec3],
            weights: [1, 1, 1, 1] as [number, number, number, number],
        });
        const gap = 1e-4;
        const chains = ends.map(([a, b], k) => [seg(uv(P[a]), k === 0 ? [uv(P[b])[0] - gap, uv(P[b])[1], 0] : uv(P[b]))]);
        const r = assembleShell({
            faces: [{
                reversed: false, nurbs, at: (u, v) => [4 * u, 4 * v, 0],
                loops: [{ outer: true, trims: ends.map(([a, b], k) => ({ edge: k, rev: false, sv: a, ev: b })) }],
                trimChains: [chains],
            }],
            edges: ends.map(([a, b]) => line(P[a], P[b])), edgeEnds: ends, vertices: P, tol: 1e-6, fitTol: 1e-3,
        });
        expect(r).not.toBeNull();
        const [loop] = r!.shell.faces[0].trims!;
        for (let k = 0; k < loop.length; k++) {
            const end = loop[k].pieces[loop[k].pieces.length - 1].controls[3], start = loop[(k + 1) % loop.length].pieces[0].controls[0];
            expect(end[0]).toBe(start[0]);
            expect(end[1]).toBe(start[1]);
        }
        // Closed at the midpoint, and the move paid for in the trims' tolerances.
        expect(loop[0].pieces[0].controls[3][0]).toBeCloseTo(0.75 - gap / 2, 12);
        expect(loop[0].tolerance).toBeGreaterThanOrEqual(1.5 * 4 * (gap / 2) * 0.99);
    });
    it('pays in its tolerance for the end a run of one-point pieces dropped from a trim moved', () => {
        // The square (1, 1)–(3, 3) on the flat patch (u, v) ↦ (4u, 4v, 0), its first trim ending in five
        // pieces each a hair long in (u, v): each is one point to the reader and dropped, but together they
        // run 2.5e-6 along the edge, so the trim ends that far short of its corner (ABC 00061595's thread).
        const knots = [0, 0, 0, 0, 1, 1, 1, 1];
        const controls: Vec3[][] = [0, 1, 2, 3].map((i) => [0, 1, 2, 3].map((j) => [(4 * i) / 3, (4 * j) / 3, 0] as Vec3));
        const nurbs = { degreeU: 3 as const, degreeV: 3 as const, countU: 4, countV: 4, controls: controls.flat(), weights: Array(16).fill(1), knotsU: knots, knotsV: knots };
        const P: Vec3[] = [[1, 1, 0], [3, 1, 0], [3, 3, 0], [1, 3, 0]];
        const ends: [number, number][] = [[0, 1], [1, 2], [2, 3], [3, 0]];
        const uv = (p: Vec3): Vec3 => [p[0] / 4, p[1] / 4, 0];
        const seg = (a: Vec3, b: Vec3) => ({
            controls: [0, 1, 2, 3].map((k) => [a[0] + ((b[0] - a[0]) * k) / 3, a[1] + ((b[1] - a[1]) * k) / 3, 0]) as [Vec3, Vec3, Vec3, Vec3],
            weights: [1, 1, 1, 1] as [number, number, number, number],
        });
        const hair = 0.125e-6, run = 5 * hair;
        const end = uv(P[1]);
        const first = [seg(uv(P[0]), [end[0] - run, end[1], 0]), ...[0, 1, 2, 3, 4].map((i) => seg([end[0] - run + i * hair, end[1], 0], [end[0] - run + (i + 1) * hair, end[1], 0]))];
        const chains = ends.map(([a, b], k) => (k === 0 ? first : [seg(uv(P[a]), uv(P[b]))]));
        const r = assembleShell({
            faces: [{
                reversed: false, nurbs, at: (u, v) => [4 * u, 4 * v, 0],
                loops: [{ outer: true, trims: ends.map(([a, b], k) => ({ edge: k, rev: false, sv: a, ev: b })) }],
                trimChains: [chains],
            }],
            edges: ends.map(([a, b]) => line(P[a], P[b])), edgeEnds: ends, vertices: P, tol: 1e-9, fitTol: 1e-3,
        });
        expect(r).not.toBeNull();
        const { shell } = r!;
        const [loop] = shell.faces[0].trims!;
        // Each trim's ends lie on its corners within its tolerance, as the import check reads them.
        loop.forEach((t, k) => {
            const [a, b] = ends[k];
            const s = t.pieces[0].controls[0], e = t.pieces[t.pieces.length - 1].controls[3];
            const at = (q: readonly number[]): Vec3 => [4 * q[0], 4 * q[1], 0];
            const gap = Math.max(Math.hypot(...at(s).map((x, i) => x - P[a][i])), Math.hypot(...at(e).map((x, i) => x - P[b][i])));
            expect(gap).toBeLessThanOrEqual(t.tolerance);
        });
    });
    it('pays in its tolerance for a trim\'s end off its corner where the edge comes back to it', () => {
        // The square (1, 1)–(3, 3) on the flat patch again, its first corner written twice with a hair of an edge
        // between: out along `u` by 4e-4 and back. The hair's trim starts 8e-4 out, closed halfway to the one before it:
        // every point of it is then on the edge, but its start is 4e-4 from the corner it leaves (ABC 00067825).
        const knots = [0, 0, 0, 0, 1, 1, 1, 1];
        const controls: Vec3[][] = [0, 1, 2, 3].map((i) => [0, 1, 2, 3].map((j) => [(4 * i) / 3, (4 * j) / 3, 0] as Vec3));
        const nurbs = { degreeU: 3 as const, degreeV: 3 as const, countU: 4, countV: 4, controls: controls.flat(), weights: Array(16).fill(1), knotsU: knots, knotsV: knots };
        const P: Vec3[] = [[1, 1, 0], [3, 1, 0], [3, 3, 0], [1, 3, 0], [1, 1, 0]];
        const ends: [number, number][] = [[0, 1], [1, 2], [2, 3], [3, 4], [4, 0]];
        const uv = (p: Vec3): Vec3 => [p[0] / 4, p[1] / 4, 0];
        const seg = (a: Vec3, b: Vec3) => ({
            controls: [0, 1, 2, 3].map((k) => [a[0] + ((b[0] - a[0]) * k) / 3, a[1] + ((b[1] - a[1]) * k) / 3, 0]) as [Vec3, Vec3, Vec3, Vec3],
            weights: [1, 1, 1, 1] as [number, number, number, number],
        });
        const out = 4e-4, far: Vec3 = [1 + out / 0.75, 1, 0];
        const hair: ShellEdgeCurve = {
            domain: [0, 1], pointAt: (t) => [1 + 4 * out * t * (1 - t), 1, 0], isLinear: () => false,
            nurbs: { degree: 3, knots, controls: [P[4], far, far, P[0]], weights: [1, 1, 1, 1] },
        };
        const chains = ends.map(([a, b], k) => [seg(k === 4 ? [(1 + 2 * out) / 4, 0.25, 0] : uv(P[a]), uv(P[b]))]);
        const r = assembleShell({
            faces: [{
                reversed: false, nurbs, at: (u, v) => [4 * u, 4 * v, 0],
                loops: [{ outer: true, trims: ends.map(([a, b], k) => ({ edge: k, rev: false, sv: a, ev: b })) }],
                trimChains: [chains],
            }],
            edges: ends.map(([a, b], k) => (k === 4 ? hair : line(P[a], P[b]))), edgeEnds: ends, vertices: P, tol: 1e-6, fitTol: 1e-3,
        });
        expect(r).not.toBeNull();
        expect(shellProblem(r!.shell, 1e-6)).toBeNull();
    });
});

describe('chainCrosses', () => {
    const loop = (...p: [number, number][]) => p.map((a, i) => {
        const b = p[(i + 1) % p.length];
        return {
            controls: [0, 1, 2, 3].map((k) => [a[0] + ((b[0] - a[0]) * k) / 3, a[1] + ((b[1] - a[1]) * k) / 3, 0]) as [Vec3, Vec3, Vec3, Vec3],
            weights: [1, 1, 1, 1] as [number, number, number, number],
        };
    });

    it('tells a loop that crosses itself from one that does not', () => {
        expect(chainCrosses(loop([0, 0], [1, 0], [1, 1], [0, 1]))).toBe(false);
        expect(chainCrosses(loop([0, 0], [1, 0], [0, 1], [0.9, 0.95]))).toBe(true);
        // A hook a hundredth long, back across the side before it.
        expect(chainCrosses(loop([0, 0], [1, 0], [1, 1], [0.5, 1], [0.507, 1.01], [0.51, 0.985], [0, 0.98]))).toBe(true);
    });
});

describe('withoutOwnSeams', () => {
    // A tube's wall as a trimmed face (ABC 00067460): its outer loop the bottom rim, the seam up, the top rim back and
    // the seam down; a hole beside it. The seam is the face's alone (two uses), so it is let go: the rims become loops
    // of their own, each with its chain, and the hole is kept.
    const z = (u0: number, u1: number, v: number) => [{
        controls: [0, 1, 2, 3].map((k) => [u0 + ((u1 - u0) * k) / 3, v, 0]) as [Vec3, Vec3, Vec3, Vec3],
        weights: [1, 1, 1, 1] as [number, number, number, number],
    }];
    const loops = [
        { outer: true, trims: [{ edge: 0, rev: false, sv: 0, ev: 0 }, { edge: 2, rev: false, sv: 0, ev: 1 }, { edge: 1, rev: true, sv: 1, ev: 1 }, { edge: 2, rev: true, sv: 1, ev: 0 }] },
        { outer: false, trims: [{ edge: 3, rev: false, sv: 2, ev: 2 }] },
    ];
    const chains = [[z(0, 4, 0), z(4, 4, 1), z(4, 0, 2), z(0, 0, 3)], [z(1, 2, 0.5)]];
    const face = { reversed: false, loops, trimChains: chains };

    it('lets go of a seam the face alone runs both ways, parting its loop at it', () => {
        const r = withoutOwnSeams(face, new Map([[0, 1], [1, 1], [2, 2], [3, 1]]));
        expect(r?.seams).toEqual([2]);
        expect(r!.face.loops.map((l) => [l.outer, l.trims.map((t) => t.edge)])).toEqual([[true, [0]], [false, [1]], [false, [3]]]);
        expect(r!.face.trimChains).toEqual([[chains[0][0]], [chains[0][2]], chains[1]]);
    });

    it('keeps a seam another face uses too', () => {
        expect(withoutOwnSeams(face, new Map([[0, 1], [1, 1], [2, 3], [3, 1]]))).toBeNull();
    });
});

describe('assembleShell: an untrimmed face', () => {
    // A band round a helix of many turns, (u, v) ↦ the helix at u, from radius
    // 1 (v = 0) to 2 (v = 1), as cubic Bézier pieces, eight a turn: its
    // inner side turns back past every point on it many times over. Its
    // corners along that side (one per piece) are each on the side; 32
    // samples of a side 10 turns long fall on other turns, and the search for
    // a corner's place from them had led to a turn beside it. The openNURBS
    // example of a spherical spiral's sweep is one (#1614).
    it('finds each corner on a side that turns back on itself many times', () => {
        const turns = 10, per = 8, pitch = 0.05, pieces = turns * per;
        const dt = (2 * Math.PI) / per, k = (4 / 3) * Math.tan(dt / 4);
        const at = (t: number, r: number): Vec3 => [r * Math.cos(t), r * Math.sin(t), (pitch * t) / (2 * Math.PI)];
        const d = (t: number, r: number): Vec3 => [-r * Math.sin(t), r * Math.cos(t), pitch / (2 * Math.PI)];
        // Each piece's four controls at radius r: its ends and the tangent-length handles of a circular arc.
        const row = (r: number): Vec3[] => {
            const out: Vec3[] = [at(0, r)];
            for (let i = 0; i < pieces; i++) {
                const t0 = i * dt, t1 = t0 + dt, a = at(t0, r), b = at(t1, r), da = d(t0, r), db = d(t1, r);
                out.push(a.map((x, c) => x + k * da[c]) as Vec3, b.map((x, c) => x - k * db[c]) as Vec3, b);
            }
            return out;
        };
        const inner = row(1), outer = row(2), countU = inner.length;
        const knotsU = [0, 0, 0, 0];
        for (let i = 1; i < pieces; i++) knotsU.push(i, i, i);
        knotsU.push(pieces, pieces, pieces, pieces);
        const nurbs = {
            degreeU: 3, degreeV: 1, countU, countV: 2,
            controls: inner.flatMap((p, i) => [p, outer[i]]), weights: Array(2 * countU).fill(1), knotsU, knotsV: [0, 0, 1, 1],
        };
        const S = (u: number, v: number) => nurbsSurfacePoint(nurbs, u, v);
        // Vertices: the inner side's piece ends, then the outer side's two ends.
        const V: Vec3[] = [...Array.from({ length: pieces + 1 }, (_, i) => S(i, 0)), S(pieces, 1), S(0, 1)];
        const top = pieces + 1, start = pieces + 2;
        const curve = (f: (t: number) => Vec3): ShellEdgeCurve => ({ domain: [0, 1], pointAt: f, isLinear: () => false });
        const edges: ShellEdgeCurve[] = [], ends: [number, number][] = [];
        for (let i = 0; i < pieces; i++) { edges.push(curve((t) => S(i + t, 0))); ends.push([i, i + 1]); }
        edges.push(line(V[pieces], V[top])); ends.push([pieces, top]);
        edges.push(curve((t) => S(pieces * (1 - t), 1))); ends.push([top, start]);
        edges.push(line(V[start], V[0])); ends.push([start, 0]);
        const r = assembleShell({
            faces: [{ reversed: false, nurbs, at: S, loops: [{ outer: true, trims: ends.map(([a, b], e) => ({ edge: e, rev: false, sv: a, ev: b })) }] }],
            edges, edgeEnds: ends, vertices: V, tol: 1e-6, fitTol: 1e-5,
        });
        expect(r).not.toBeNull();
        expect(r!.shell.faces).toHaveLength(1);
    });
});
