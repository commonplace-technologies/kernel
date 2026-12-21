/**
 * Flat crease patterns for the folding tests, built the way a person
 * draws them: the outline first, then each crease as a line across the
 * sheet, every line splitting the face it crosses.
 */
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Vertex } from '../half-edge/HalfEdgeMesh';
import { kernelQuery, type KernelQuery } from '../half-edge/KernelQuery';
import { readFoldSheet, type FoldSheet } from './FoldSheet';

/** @internal */
export interface PatternFixture {
    mesh: HalfEdgeMesh;
    q: KernelQuery;
    vertices: Vertex[];
    sheet: FoldSheet;
}

/**
 * A pattern from points in the plane z = 0: `outline` (indices, counter-
 * clockwise seen from +z) and `creases` (index pairs), drawn creases in
 * the order given. Each crease must join two points that lie on the
 * sheet's current faces, as a line tool draws it.
 * @internal
 */
export function drawPattern(
    points: readonly (readonly [number, number])[],
    outline: readonly number[],
    creases: readonly (readonly [number, number])[],
): PatternFixture {
    const mesh = new HalfEdgeMesh();
    const vertices = points.map(([x, y]) => mesh.addVertex(new Vector3(x, y, 0)));
    for (let i = 0; i < outline.length; i++) {
        mesh.makeFaceEdge(vertices[outline[i]], vertices[outline[(i + 1) % outline.length]]);
    }
    for (const [a, b] of creases) mesh.makeFaceEdge(vertices[a], vertices[b]);
    const q = kernelQuery(mesh)!;
    const read = readFoldSheet(q, q.faceIds());
    if (!read.ok) throw new Error(`not a sheet: ${read.reason} ${read.detail ?? ''}`);
    return { mesh, q, vertices, sheet: read.sheet };
}

/**
 * A square of side 2 halved by one crease along x = 0.
 * @internal
 */
export function halvedSquare(): PatternFixture {
    return drawPattern(
        [[-1, -1], [0, -1], [1, -1], [1, 1], [0, 1], [-1, 1]],
        [0, 1, 2, 3, 4, 5],
        [[1, 4]],
    );
}

/**
 * One interior vertex at the origin with creases at the given directions
 * (degrees, increasing). The default is flat-foldable (Kawasaki): sectors
 * 60°, 100°, 120°, 80°, alternate sums 180°.
 * @internal
 */
export function singleVertex(directions: readonly number[] = [0, 60, 160, 280]): PatternFixture {
    const r = 2;
    const dir = (deg: number): [number, number] => [r * Math.cos((deg * Math.PI) / 180), r * Math.sin((deg * Math.PI) / 180)];
    // Outline: a square big enough to hold the crease ends on its sides.
    const pts: [number, number][] = [[0, 0]];
    // crease ends on the square [-2,2]²
    const ends = directions.map((deg) => {
        const [x, y] = dir(deg);
        const k = 2 / Math.max(Math.abs(x), Math.abs(y));
        return [x * k, y * k] as [number, number];
    });
    // Square corners and crease ends, counter-clockwise from angle 0.
    const ring: { p: [number, number]; a: number }[] = [
        ...ends.map((p) => ({ p, a: Math.atan2(p[1], p[0]) })),
        ...([[2, 2], [-2, 2], [-2, -2], [2, -2]] as [number, number][]).map((p) => ({ p, a: Math.atan2(p[1], p[0]) })),
    ].map((e) => ({ ...e, a: e.a < 0 ? e.a + 2 * Math.PI : e.a }));
    ring.sort((a, b) => a.a - b.a);
    const outline: number[] = [];
    const endIndex: number[] = [];
    for (const e of ring) {
        pts.push(e.p);
        outline.push(pts.length - 1);
        const k = ends.indexOf(e.p);
        if (k >= 0) endIndex[k] = pts.length - 1;
    }
    return drawPattern(pts, outline, endIndex.map((i) => [0, i] as [number, number]));
}

/**
 * A Miura-ori sheet of `nx × ny` parallelogram panels: zig-zag lines along
 * x (amplitude `shift`), straight lines along y.
 * @internal
 */
export function miuraSheet(nx: number, ny: number, shift = 0.4): PatternFixture {
    const points: [number, number][] = [];
    const at = (i: number, j: number) => i * (ny + 1) + j;
    for (let i = 0; i <= nx; i++) {
        for (let j = 0; j <= ny; j++) points.push([i + (j % 2 === 1 ? shift : 0), j]);
    }
    const outline: number[] = [];
    for (let i = 0; i <= nx; i++) outline.push(at(i, 0));
    for (let j = 1; j <= ny; j++) outline.push(at(nx, j));
    for (let i = nx - 1; i >= 0; i--) outline.push(at(i, ny));
    for (let j = ny - 1; j >= 1; j--) outline.push(at(0, j));
    const creases: [number, number][] = [];
    // Zig-zag rows first (each crosses the sheet end to end), then the
    // short vertical pieces between them.
    for (let j = 1; j < ny; j++) {
        for (let i = 0; i < nx; i++) creases.push([at(i, j), at(i + 1, j)]);
    }
    for (let i = 1; i < nx; i++) {
        for (let j = 0; j < ny; j++) creases.push([at(i, j), at(i, j + 1)]);
    }
    return drawPattern(points, outline, creases);
}
