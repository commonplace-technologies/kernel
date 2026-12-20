/**
 * ADR-036 — crack reconciliation of the recombined soup
 * (`ResolveTJunctions.ts`), the corner-aware triangulation, and the two
 * through `assembleBrep`. The end-to-end sweep is
 * `DecalPlacementSweep.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import type { BspPolygon } from './BspTree';
import { assembleBrep } from './AssembleBrep';
import { resolveTJunctions, triangulateReconciled, type ReconciledPolygon } from './ResolveTJunctions';
import { createVertexWeld } from './VertexWeld';
import { validateMesh, computeEulerPoincareCounts } from '../half-edge/MeshValidator';
import { TOLERANCES } from '../math/KernelTolerances';

const BAND = TOLERANCES.booleanTessellationChord;
const Z = new Vector3(0, 0, 1);
const v = (x: number, y: number, z = 0) => new Vector3(x, y, z);
const poly = (...vertices: Vector3[]): BspPolygon => ({ vertices, normal: Z });

/** Directed edges without a reverse partner, under the assembly's weld. */
function openEdges(polygons: readonly BspPolygon[]): number {
    const weld = createVertexWeld(BAND);
    const count = new Map<string, number>();
    for (const p of polygons) {
        const k = p.vertices.map(weld.indexOf);
        for (let i = 0; i < k.length; i++) {
            const e = `${k[i]}>${k[(i + 1) % k.length]}`;
            count.set(e, (count.get(e) ?? 0) + 1);
        }
    }
    let open = 0;
    for (const [e, n] of count) {
        const [a, b] = e.split('>');
        open += Math.max(0, n - (count.get(`${b}>${a}`) ?? 0));
    }
    return open;
}

/** The way-points a polygon gained, as indices into `named`. */
const waypointsOf = (p: ReconciledPolygon, named: Record<string, Vector3>): string[] =>
    p.vertices.filter((_, i) => p.waypoint?.[i]).map((w) => Object.keys(named).find((k) => named[k] === w)!);

describe('resolveTJunctions — zips cracks from their tips', () => {
    it('a T-junction: the long edge gains the vertex the other side split at', () => {
        const P = { A: v(0, 0), B: v(2, 0), M: v(1, 0), C: v(1, 1), D: v(1, -1) };
        const soup = [poly(P.A, P.B, P.C), poly(P.B, P.M, P.D), poly(P.M, P.A, P.D)];
        const out = resolveTJunctions(soup);
        expect(out[0].vertices).toEqual([P.A, P.M, P.B, P.C]);
        expect(out[0].waypoint).toEqual([false, true, false, false]);
        // The short side is returned by identity.
        expect(out[1]).toBe(soup[1]);
        expect(out[2]).toBe(soup[2]);
    });

    it('both sides split differently: each gains the other\'s vertex', () => {
        const P = { A: v(0, 0), B: v(3, 0), M1: v(2, 0), M2: v(1, 0), C: v(1, 1), D: v(2, -1) };
        const soup = [
            poly(P.A, P.M1, P.C), poly(P.M1, P.B, P.C),
            poly(P.B, P.M2, P.D), poly(P.M2, P.A, P.D),
        ];
        const out = resolveTJunctions(soup);
        expect(waypointsOf(out[0], P)).toEqual(['M2']);
        expect(waypointsOf(out[2], P)).toEqual(['M1']);
        // Only the outline is left open: three edges above the seam, three below.
        expect(openEdges(out)).toBe(openEdges(soup) - 4);
    });

    it('an edge that already has its partner is left alone, whatever lies near it', () => {
        // Q → P2 is twinned by P2 → Q. P1 sits a third of the band off it
        // (near the sharp corner at P2) and belongs to the crack along
        // P2 … P3. A distance test alone inserts P1 on both.
        const P = {
            P2: v(0, 0), P3: v(1, 0), Q: v(0.6, -0.001),
            P1: v(0.0002, 0), X: v(0.5, 1), Y: v(0.3, -1),
        };
        const soup = [
            poly(P.P3, P.Q, P.P2),            // P2 → P3 is open: it needs P1
            poly(P.P2, P.Q, P.Y),             // twins Q → P2
            poly(P.P3, P.P1, P.X), poly(P.P1, P.P2, P.X),
        ];
        const out = resolveTJunctions(soup);
        expect(out[0].vertices).toEqual([P.P3, P.Q, P.P2, P.P1]);
        expect(out[1]).toBe(soup[1]);
    });

    it('a vertex a hair over the band off the edge still zips (the band disagreement)', () => {
        // The reported u = 0.30411 placement: P1 was 1.05 bands off P2 … P3.
        const P = { P2: v(0, 0), P3: v(1, 0), P1: v(0.3, 1.05 * BAND), X: v(0.5, 1), Y: v(0.5, -1) };
        const soup = [poly(P.P2, P.P3, P.Y), poly(P.P3, P.P1, P.X), poly(P.P1, P.P2, P.X)];
        const out = resolveTJunctions(soup);
        expect(waypointsOf(out[0], P)).toEqual(['P1']);
        expect(openEdges(out)).toBe(openEdges(soup) - 3);
    });

    it('the two sides put a bend at different points along the seam: both are inserted', () => {
        // Seam A … K … B bent at K by 0.05 rad. One side read the bend at
        // K1, the other at K2, 60 bands further along the second leg: K1
        // is then three bands off the edge A … K2.
        const bend = 0.05;
        const leg = v(Math.cos(bend), Math.sin(bend));
        const P = {
            A: v(-1, 0), K1: v(0, 0), K2: leg.clone().multiplyScalar(60 * BAND),
            B: leg.clone().multiplyScalar(1), X: v(0, 1), Y: v(0, -1),
        };
        const soup = [
            poly(P.B, P.K1, P.X), poly(P.K1, P.A, P.X),
            poly(P.A, P.K2, P.Y), poly(P.K2, P.B, P.Y),
        ];
        const out = resolveTJunctions(soup);
        expect(waypointsOf(out[0], P)).toEqual(['K2']);
        expect(waypointsOf(out[2], P)).toEqual(['K1']);
        expect(openEdges(out)).toBe(openEdges(soup) - 4);
    });

    it('two cracks meeting at a small angle each take their own vertices', () => {
        // Crack 1 along the x axis, crack 2 at 0.04 rad to it, sharing O.
        // N is 8 bands from O on crack 1: within the width of crack 2's
        // edge as well.
        const dir = v(Math.cos(0.04), Math.sin(0.04));
        const P = {
            O: v(0, 0), E1: v(1, 0), N: v(8 * BAND, 0),
            E2: dir.clone(), S: dir.clone().multiplyScalar(0.5),
            X: v(0.5, -1), Y: v(0.9, 0.02), W: v(0, 1),
        };
        const soup = [
            poly(P.O, P.E1, P.X),                                // crack 1, long side
            poly(P.E1, P.N, P.Y), poly(P.N, P.O, P.Y),           // crack 1, split side
            poly(P.E2, P.O, P.W),                                // crack 2, long side
            poly(P.O, P.S, P.Y), poly(P.S, P.E2, P.Y),           // crack 2, split side
        ];
        const out = resolveTJunctions(soup);
        expect(waypointsOf(out[0], P)).toEqual(['N']);
        expect(waypointsOf(out[3], P)).toEqual(['S']);
    });

    it('a hole with real area is not closed', () => {
        const P = { A: v(0, 0), B: v(1, 0), C: v(0.5, 100 * BAND), X: v(0.5, 1), Y: v(0.5, -1) };
        const soup = [poly(P.A, P.B, P.Y), poly(P.B, P.C, P.X), poly(P.C, P.A, P.X)];
        const out = resolveTJunctions(soup);
        expect(out.every((p, i) => p === soup[i])).toBe(true);
    });

    it('a watertight soup is returned as it came', () => {
        const a = v(0, 0, 0), b = v(1, 0, 0), c = v(0, 1, 0), d = v(0, 0, 1);
        const soup = [poly(a, c, b), poly(a, b, d), poly(b, c, d), poly(c, a, d)];
        expect(resolveTJunctions(soup)).toBe(soup);
    });
});

describe('triangulateReconciled — no triangle on one side', () => {
    /** Which side each position is on: a corner is on two. */
    function sidesOf(waypoint: readonly boolean[]): Array<Set<number>> {
        const n = waypoint.length;
        const first = waypoint.indexOf(false);
        const sides: Array<Set<number>> = waypoint.map(() => new Set<number>());
        let side = -1;
        let corners = 0;
        for (let s = 0; s < n; s++) if (!waypoint[(first + s) % n]) corners++;
        for (let s = 0; s < n; s++) {
            const i = (first + s) % n;
            if (!waypoint[i]) {
                side++;
                sides[i].add(side).add((side + corners - 1) % corners);
            } else {
                sides[i].add(side);
            }
        }
        return sides;
    }
    const onOneSide = (tri: readonly number[], sides: Array<Set<number>>): boolean =>
        [...sides[tri[0]]].some((s) => sides[tri[1]].has(s) && sides[tri[2]].has(s));

    it('a fragment with no way-point is fanned from vertex 0', () => {
        expect(triangulateReconciled(5, undefined)).toEqual([[0, 1, 2], [0, 2, 3], [0, 3, 4]]);
        expect(triangulateReconciled(4, [false, false, false, false])).toEqual([[0, 1, 2], [0, 2, 3]]);
    });

    it('a triangle with one way-point: two triangles, neither flat', () => {
        // A, M, B, C with M on A → B. The fan from A would emit (A, M, B).
        const waypoint = [false, true, false, false];
        const tris = triangulateReconciled(4, waypoint);
        expect(tris).toHaveLength(2);
        for (const t of tris) expect(onOneSide(t, sidesOf(waypoint))).toBe(false);
    });

    it('every pattern of corners and way-points: n − 2 triangles, none on one side, every edge used once', () => {
        let seed = 12345;
        const rand = (k: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % k; };
        for (let round = 0; round < 400; round++) {
            const corners = 3 + rand(4);
            const waypoint: boolean[] = [];
            for (let c = 0; c < corners; c++) {
                waypoint.push(false);
                for (let w = rand(4); w > 0; w--) waypoint.push(true);
            }
            // Start anywhere on the loop, as a real fragment does.
            const shift = rand(waypoint.length);
            const rotated = waypoint.map((_, i) => waypoint[(i + shift) % waypoint.length]);
            if (!rotated.some(Boolean)) continue;
            const n = rotated.length;
            const sides = sidesOf(rotated);
            const tris = triangulateReconciled(n, rotated);
            expect(tris).toHaveLength(n - 2);
            const directed = new Map<string, number>();
            for (const t of tris) {
                expect(onOneSide(t, sides)).toBe(false);
                for (let i = 0; i < 3; i++) {
                    const e = `${t[i]}>${t[(i + 1) % 3]}`;
                    directed.set(e, (directed.get(e) ?? 0) + 1);
                }
            }
            for (const [e, count] of directed) {
                expect(count).toBe(1);
                const [a, b] = e.split('>').map(Number);
                // A boundary edge has no reverse; a diagonal has exactly one.
                const boundary = b === (a + 1) % n;
                expect(directed.get(`${b}>${a}`) ?? 0).toBe(boundary ? 0 : 1);
            }
        }
    });
});

describe('assembleBrep — a seam with way-points on both sides', () => {
    /** A unit-height prism over the triangle `a b c`, its side over `a b` in two pieces split at `m`. */
    function prism(splitTop: boolean): BspPolygon[] {
        const lift = (p: Vector3) => p.clone().setZ(1);
        const a = v(0, 0), b = v(2, 0), c = v(1, 2), m = v(1, 0);
        const A = lift(a), B = lift(b), C = lift(c), M = lift(m);
        const up = (...vs: Vector3[]): BspPolygon => ({ vertices: vs, normal: new Vector3(0, 0, 1) });
        const down = (...vs: Vector3[]): BspPolygon => ({ vertices: vs, normal: new Vector3(0, 0, -1) });
        const side = (n: Vector3, ...vs: Vector3[]): BspPolygon => ({ vertices: vs, normal: n });
        const front = new Vector3(0, -1, 0);
        return [
            // Top: one triangle, or already split at M.
            ...(splitTop ? [up(A, M, C), up(M, B, C)] : [up(A, B, C)]),
            down(a, c, b),
            // The side over a … b, in two pieces: it carries m and M.
            side(front, a, m, M, A), side(front, m, b, B, M),
            side(new Vector3(2, 1, 0).normalize(), b, c, C, B),
            side(new Vector3(-2, 1, 0).normalize(), c, a, A, C),
        ];
    }

    it('assembles to a closed solid when the top and the bottom each miss the split vertex', () => {
        const mesh = assembleBrep(prism(false));
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        const { C, G } = computeEulerPoincareCounts(mesh);
        expect(C).toBe(1);
        expect(G).toBe(0);
    });

    it('and merges back to the five faces of the prism', () => {
        const mesh = assembleBrep(prism(false), { mergeCoplanar: true });
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(mesh.faces.size).toBe(5);
        expect(mesh.vertices.size).toBe(6);
    });

    it('a fragment with a way-point beside one with its own collinear vertex: no edge carries four half-edges', () => {
        // The side over a … b is ONE fragment that already carries W on its
        // top edge, listed from B, so its vertex-0 fan emits the flat
        // triangle (B, W, A) and the diagonal A … B. The top gains W as a
        // way-point; fanned from A it emitted (A, W, B) and the same
        // diagonal, which the weld then could not twin.
        const a = v(0, 0), b = v(2, 0), c = v(1, 2);
        const A = v(0, 0, 1), B = v(2, 0, 1), C = v(1, 2, 1), W = v(1, 0, 1);
        const face = (n: Vector3, ...vs: Vector3[]): BspPolygon => ({ vertices: vs, normal: n });
        const soup = [
            face(new Vector3(0, 0, 1), A, B, C),
            face(new Vector3(0, 0, -1), a, c, b),
            face(new Vector3(0, -1, 0), B, W, A, a, b),
            face(new Vector3(2, 1, 0).normalize(), b, c, C, B),
            face(new Vector3(-2, 1, 0).normalize(), c, a, A, C),
        ];
        const mesh = assembleBrep(soup);
        // One face per triangle, as the Boolean's reference assembly is:
        // the flat (B, W, A) is in it as a face with no area (rule 34),
        // which the merged assembly below absorbs.
        expect(validateMesh(mesh, '+1', { expectClosed: true, checkZeroArea: false })).toEqual([]);
        const merged = assembleBrep(soup, { mergeCoplanar: true });
        expect(validateMesh(merged, '+1', { expectClosed: true })).toEqual([]);
        expect(merged.faces.size).toBe(5);
    });
});
