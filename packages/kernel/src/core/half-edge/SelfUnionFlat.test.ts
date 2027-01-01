/**
 * ADR-108 Layer 4 — `SelfUnionFlat.ts`: a closed result whose flat faces
 * overlap across an area or fold through themselves (a bow tie) is
 * resolved as the solid its surface encloses.
 *
 * Fixtures are sweeps round a U-turn narrower than the profile, in three
 * frames, with the legs uneven, the path skewed, a W path and an L-shaped
 * profile. Ground truth is independent of the code under test: the closed
 * form where the shape is two boxes (a 2 × 2 square swept 7 up, 1 across
 * and down is the box `[−1, 2] × [−1, 1] × [0, 7]`), and for every case,
 * 3,000 points through its bounding box, each read inside the result
 * exactly where the input shell's winding number is not zero (both read
 * off each face's corners: a fan, or a straight-edged ruled quad's
 * bilinear patch).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { loadCommitImprint } from './CommitImprintCore';
import { findSelfCrossings, resolveSelfCrossings } from './SelfCrossing';
import { sweepProfileAlongPath } from './Sweep';
import { computeSignedVolume, validateMesh } from './MeshValidator';
import { planeCells, type FlatPlane, type PlaneItem } from './SelfUnionFlat';
import { FRAMES, handFace, type Frame } from '../math/CurveSurfaceIntersection.testutil';
import type { ArcCurve } from './EdgeCurve';
import { LINE_CURVE } from './EdgeCurve';

const T = 600_000;
beforeAll(async () => { await loadCommitImprint(); }, T);

type V = [number, number, number];
const SQUARE: V[] = [[-1, -1, 0], [1, -1, 0], [1, 1, 0], [-1, 1, 0]];
const L_SHAPE: V[] = [[-1, -1, 0], [1, -1, 0], [1, 0, 0], [0, 0, 0], [0, 1, 0], [-1, 1, 0]];

/** `profile` (local) swept along the polyline `path` (local) in frame `f`, past its tight corners. */
function sweep(f: Frame, profile: V[], path: V[]): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const at = (p: V) => f.map(new Vector3(...p));
    const face = handFace(mesh, profile.map(at), () => ({ kind: 'planar' }));
    let v = mesh.addVertex(at(path[0]));
    const edges = [];
    for (const p of path.slice(1)) {
        const r = mesh.makeEdgeVertex(v, at(p));
        edges.push(r.edge);
        v = r.vertex;
    }
    sweepProfileAlongPath(mesh, face, edges, { tightPath: 'one-shell' });
    return mesh;
}

/** Triangles standing for each face of `mesh`: a fan of each loop's corners; a straight-edged ruled quad as its bilinear patch. */
function trianglesOf(mesh: HalfEdgeMesh): Vector3[][] {
    const tris: Vector3[][] = [];
    for (const f of mesh.faces.values()) {
        const loops = [mesh.getFaceHalfEdges(f, 'outer'), ...f.innerLoops.map((_, i) => mesh.getFaceHalfEdges(f, i))];
        for (const loop of loops) {
            const p = loop.map((h) => h.vertex.position.clone());
            if (p.length === 4 && f.innerLoops.length === 0 && f.surface.kind === 'ruled') {
                const at = (s: number, t: number) => p[0].clone().lerp(p[1], s).lerp(p[3].clone().lerp(p[2], s), t);
                const n = 8;
                for (let i = 0; i < n; i++) {
                    for (let j = 0; j < n; j++) {
                        const a = at(i / n, j / n), b = at((i + 1) / n, j / n), c = at((i + 1) / n, (j + 1) / n), d = at(i / n, (j + 1) / n);
                        tris.push([a, b, c], [a, c, d]);
                    }
                }
                continue;
            }
            for (let i = 1; i + 1 < p.length; i++) tris.push([p[0], p[i], p[i + 1]]);
        }
    }
    return tris;
}

/** The winding number of `tris` round `q` (Van Oosterom–Strackee solid angles). */
function winding(tris: readonly Vector3[][], q: Vector3): number {
    let w = 0;
    for (const [a, b, c] of tris) {
        const x = a.clone().sub(q), y = b.clone().sub(q), z = c.clone().sub(q);
        const lx = x.length(), ly = y.length(), lz = z.length();
        w += 2 * Math.atan2(x.dot(y.clone().cross(z)), lx * ly * lz + x.dot(y) * lz + y.dot(z) * lx + z.dot(x) * ly);
    }
    return Math.round(w / (4 * Math.PI));
}

/** `count` points spread through the bounding box of `mesh` (a fixed sequence: mulberry32). */
function boxPoints(mesh: HalfEdgeMesh, count: number): Vector3[] {
    const lo = new Vector3(Infinity, Infinity, Infinity), hi = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const v of mesh.vertices.values()) { lo.min(v.position); hi.max(v.position); }
    let seed = 12345;
    const rnd = () => {
        seed = (seed + 0x6d2b79f5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    return Array.from({ length: count }, () => new Vector3(lo.x + (hi.x - lo.x) * rnd(), lo.y + (hi.y - lo.y) * rnd(), lo.z + (hi.z - lo.z) * rnd()));
}

const CASES: Array<{ name: string; profile: V[]; path: V[]; exact?: number }> = [
    { name: 'U-turn 1 across', profile: SQUARE, path: [[0, 0, 0], [0, 0, 10], [1, 0, 10], [1, 0, 0]], exact: 42 },
    { name: 'U-turn 0.5 across', profile: SQUARE, path: [[0, 0, 0], [0, 0, 10], [0.5, 0, 10], [0.5, 0, 0]] },
    { name: 'U-turn 1.5 across', profile: SQUARE, path: [[0, 0, 0], [0, 0, 10], [1.5, 0, 10], [1.5, 0, 0]] },
    { name: 'U-turn, legs uneven', profile: SQUARE, path: [[0, 0, 0], [0, 0, 10], [1, 0, 10], [1, 0, 4]] },
    { name: 'U-turn, skewed', profile: SQUARE, path: [[0, 0, 0], [0, 0, 10], [1, 0.5, 10], [1, 0.5, 0]] },
    { name: 'W path', profile: SQUARE, path: [[0, 0, 0], [0, 0, 10], [1, 0, 10], [1, 0, 0], [2, 0, 0], [2, 0, 10]] },
    { name: 'U-turn, L-shaped profile', profile: L_SHAPE, path: [[0, 0, 0], [0, 0, 10], [1, 0, 10], [1, 0, 0]] },
];

describe.each(FRAMES)('SelfUnionFlat — $name', (f: Frame) => {
    it.each(CASES)('$name: resolved as the solid its surface encloses', ({ profile, path, exact }) => {
        const mesh = sweep(f, profile, path);
        const points = boxPoints(mesh, 3000);
        const before = trianglesOf(mesh);
        const inside = points.map((q) => winding(before, q) !== 0);
        const r = resolveSelfCrossings(mesh, [...mesh.faces.values()]);
        expect(r.found.some((c) => c.kind === 'overlap' || c.kind === 'rulings')).toBe(true);
        expect(r.resolvedShells).toBe(1);
        expect(r.reported).toEqual([]);
        expect(validateMesh(mesh)).toEqual([]);
        expect(findSelfCrossings(mesh, [...mesh.faces.values()])).toEqual([]);
        // The result bounds exactly where the shell as built winds round.
        const after = trianglesOf(mesh);
        expect(points.filter((q, k) => (winding(after, q) === 1) !== inside[k])).toEqual([]);
        expect(points.every((q) => winding(after, q) >= 0 && winding(after, q) <= 1)).toBe(true);
        const vol = computeSignedVolume(mesh);
        expect(vol).toBeGreaterThan(0);
        if (exact !== undefined && f.name === FRAMES[0].name) {
            expect(vol).toBeCloseTo(exact, 9);
            expect(mesh.faces.size).toBe(6);
        }
    }, T);
});

describe('SelfUnionFlat — plane drawings', () => {
    const plane: FlatPlane = { origin: new Vector3(0, 0, 0), normal: new Vector3(0, 0, 1), u: new Vector3(1, 0, 0), v: new Vector3(0, 1, 0) };
    const area = (ring: { x: number; y: number }[]) => ring.reduce((s, p, i) => {
        const q = ring[(i + 1) % ring.length];
        return s + (p.x * q.y - p.y * q.x) / 2;
    }, 0);

    it('two squares overlapping and a bow tie: each region once, the bow tie split where it crosses', () => {
        const ring = (pts: V[]): PlaneItem[] => pts.map((p, i) => {
            const q = pts[(i + 1) % pts.length];
            return { a: new Vector3(...p), b: new Vector3(...q), curve: LINE_CURVE };
        });
        const items = [...ring([[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]]), ...ring([[1, 0, 0], [3, 0, 0], [3, 2, 0], [1, 2, 0]]),
            ...ring([[4, 0, 0], [6, 2, 0], [6, 0, 0], [4, 2, 0]])];
        const cells = planeCells(plane, items, 1e-9);
        if (typeof cells === 'string') throw new Error(cells);
        const areas = cells.map((c) => area(c.ring2)).sort((a, b) => a - b);
        // Squares: [0,1], [1,2], [2,3] by 2; bow tie: two triangles of area 1.
        expect(areas.map((a) => +a.toFixed(9))).toEqual([1, 1, 2, 2, 2]);
    });

    it('a line with a loose end, and a square island, bound nothing more; an end near a line splits it', () => {
        const seg = (p: V, q: V): PlaneItem => ({ a: new Vector3(...p), b: new Vector3(...q), curve: LINE_CURVE });
        const ring = (pts: V[]): PlaneItem[] => pts.map((p, i) => seg(p, pts[(i + 1) % pts.length]));
        const tol = 1e-4;
        const items = [
            ...ring([[0, 0, 0], [4, 0, 0], [4, 4, 0], [0, 4, 0]]),
            // From the bottom edge into the square, drawn twice; it ends inside.
            seg([2, 0, 0], [2, 1, 0]), seg([2, 1, 0], [2, 0, 0]),
            // A square island.
            ...ring([[1, 2, 0], [3, 2, 0], [3, 3, 0], [1, 3, 0]]),
            // A line across the right part whose lower end stops a hair short of the bottom edge.
            seg([3.5, 0.5 * tol, 0], [3.5, 4, 0]),
        ];
        const cells = planeCells(plane, items, tol);
        if (typeof cells === 'string') throw new Error(cells);
        const read = cells.map((c) => ({ area: area(c.ring2) - c.holes2.reduce((s, h) => s - area(h), 0), corners: c.ring2.length, holes: c.holes.length }))
            .sort((a, b) => a.area - b.area);
        expect(read.map((r) => +r.area.toFixed(3))).toEqual([2, 2, 12]);
        // The big region: three of the outline's corners, the spur's foot and the line's two ends; the island its hole.
        expect(read[2]).toMatchObject({ corners: 5, holes: 1 });
        for (const c of cells) for (const [i, e] of c.outer.entries()) expect(e.key).not.toBe(c.outer[(i + 1) % c.outer.length].key);
    });

    it('two overlapping discs: a lens and two crescents, bounded by arcs', () => {
        const disc = (cx: number): PlaneItem => {
            const arc: ArcCurve = { type: 'arc', center: new Vector3(cx, 0, 0), normal: new Vector3(0, 0, 1), radius: 1, startAngle: 0, sweepAngle: 2 * Math.PI, refAxis: new Vector3(1, 0, 0) };
            const p = new Vector3(cx + 1, 0, 0);
            return { a: p, b: p.clone(), curve: arc };
        };
        const cells = planeCells(plane, [disc(0), disc(1)], 1e-9);
        if (typeof cells === 'string') throw new Error(cells);
        expect(cells).toHaveLength(3);
        const th = Math.acos(0.5);
        const lens = 2 * (th - Math.sin(2 * th) / 2);
        const areas = cells.map((c) => area(c.ring2)).sort((a, b) => a - b);
        expect(areas[0]).toBeCloseTo(lens, 2);
        expect(areas[1]).toBeCloseTo(Math.PI - lens, 2);
        expect(areas[2]).toBeCloseTo(Math.PI - lens, 2);
        for (const c of cells) for (const e of c.outer) expect(e.curve.type).toBe('arc');
    });
});
