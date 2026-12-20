/**
 * Where a face's loops cross a plane, read for many planes of one face:
 * the loops' points are read once per face model, the roots come out the
 * same as sampling each plane afresh, bit for bit, and a piece the plane
 * stays clear of costs no read of the surface at all. ABC 00061923's push
 * carve cut each winding patch of a thread body by hundreds of planes and
 * read every loop piece of the patch at five resolutions, with a
 * golden-section search for a touch at each, for each plane.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import { piecePoint, type Region } from './FaceTrimRegion';
import { keptLoopPlaneCrossings } from './MarchLoopCuts';
import { sampledRoots } from './SampledRoots';

/** A unit square's outline in (u, v) and a holed square inside it, as path pieces. */
function region(): Region {
    const seg = (a: [number, number], b: [number, number]) => ({ kind: 'seg', a, b });
    const loop = (pts: Array<[number, number]>) => ({ kind: 'path', pieces: pts.map((p, i) => seg(p, pts[(i + 1) % pts.length])) });
    return {
        outer: loop([[0, 0], [1, 0], [1, 1], [0, 1]]),
        holes: [loop([[0.4, 0.4], [0.4, 0.6], [0.6, 0.6], [0.6, 0.4]])],
    } as unknown as Region;
}

/** A dome over the square: `z = sin(πu)·sin(πv)`. */
const dome = (u: number, v: number) => new Vector3(u, v, Math.sin(Math.PI * u) * Math.sin(Math.PI * v));

/** The crossings as sampled afresh for one plane, with no grid. */
function plain(r: Region, n: Vector3, d: number, tol: number): Vector3[] {
    const out: Vector3[] = [];
    for (const loop of [r.outer!, ...r.holes]) {
        if (loop.kind === 'disc') continue;
        for (const piece of loop.pieces) {
            const p = (s: number) => { const w = piecePoint(piece, s); return dome(w[0], w[1]); };
            for (const root of sampledRoots((s) => n.dot(p(s)) - d, 0, 1, tol).roots) out.push(p(root.t));
        }
    }
    return out;
}

const tol = 1e-9;
const planes: Array<[Vector3, number]> = [];
for (const z of [0.05, 0.3, 0.587785252292473, 0.9, 1.2]) planes.push([new Vector3(0, 0, 1), z]);
for (const x of [0.1, 0.4, 0.5, 0.75]) planes.push([new Vector3(1, 0, 0), x]);
planes.push([new Vector3(1, 1, 1).normalize(), 0.8], [new Vector3(0.3, -0.2, 0.9).normalize(), 0.4]);

describe('a face\'s loops crossed by many planes', () => {
    it('gives the crossings each plane gets alone, bit for bit', () => {
        const r = region();
        const key = { region: r };
        let some = 0;
        for (const [n, d] of planes) {
            const got = keptLoopPlaneCrossings(key, dome, n, d, (f, grid) => sampledRoots(f, 0, 1, tol, 16, grid).roots.map((x) => x.t));
            const want = plain(r, n, d, tol);
            expect(got.map((p) => p.toArray())).toEqual(want.map((p) => p.toArray()));
            some += got.length;
        }
        expect(some).toBeGreaterThan(10);
    });

    it('reads the loops once, and nothing more for a plane clear of them', () => {
        const key = { region: region() };
        let reads = 0;
        const at = (u: number, v: number) => { reads++; return dome(u, v); };
        const roots = (f: (s: number) => number, grid: Parameters<Parameters<typeof keptLoopPlaneCrossings>[4]>[1]) =>
            sampledRoots(f, 0, 1, tol, 16, grid).roots.map((x) => x.t);
        keptLoopPlaneCrossings(key, at, new Vector3(0, 0, 1), 0.3, roots);
        reads = 0;
        // Above the dome: no piece comes near.
        expect(keptLoopPlaneCrossings(key, at, new Vector3(0, 0, 1), 1.5, roots)).toEqual([]);
        expect(reads).toBe(0);
    });

    it('gives the two ends of a piece lying in the plane, and searches it for no root', () => {
        // A surface flat (z = 0) below v = 0.6: the outline's bottom side
        // and three of the hole's sides lie in the plane z = 0.
        const flat = (u: number, v: number) => new Vector3(u, v, v <= 0.6 ? 0 : (v - 0.6) ** 2);
        const roots = (f: (s: number) => number, grid: Parameters<Parameters<typeof keptLoopPlaneCrossings>[4]>[1]) =>
            sampledRoots(f, 0, 1, tol, 16, grid).roots.map((x) => x.t);
        const read = (inPlane?: number) => {
            const key = { region: region() };
            let reads = 0;
            const at = (u: number, v: number) => { reads++; return flat(u, v); };
            keptLoopPlaneCrossings(key, at, new Vector3(0, 0, 1), 0.5, roots, inPlane);
            reads = 0;
            const got = keptLoopPlaneCrossings(key, at, new Vector3(0, 0, 1), 0, roots, inPlane);
            return { got, reads };
        };
        const searched = read(), kept = read(tol);
        const has = (got: Vector3[], u: number, v: number) => got.some((p) => p.distanceTo(new Vector3(u, v, 0)) <= 1e-12);
        // Every corner in the plane is a crossing either way.
        for (const [u, v] of [[0, 0], [1, 0], [0.4, 0.4], [0.6, 0.4], [0.4, 0.6], [0.6, 0.6]]) {
            expect(has(searched.got, u, v)).toBe(true);
            expect(has(kept.got, u, v)).toBe(true);
        }
        expect(kept.got.every((p) => Math.abs(p.z) <= tol)).toBe(true);
        // The searched answer adds a point at every grid step along the
        // in-plane pieces, each a golden-section search; the kept one only
        // their ends (the upright sides, half in the plane, still search).
        expect(kept.got.length).toBeLessThan(searched.got.length);
        expect(kept.reads).toBeLessThan(searched.reads / 2);
    });
});
