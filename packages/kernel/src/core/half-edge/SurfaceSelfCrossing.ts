/**
 * Whether a closed shell's surface passes through or folds onto itself:
 * the shell then bounds no one volume, and no Boolean or carve can be
 * taken from it (a mesh read from a file, Thingi10K 2026-11-19;
 * `bsp/OperandRepair.ts`, `OffsetSelfCrossing.ts`). Asked only after an
 * operation on the shell has failed, to say why.
 */
import { earcut } from '../math/earcut';
import type { HalfEdgeMesh } from './HalfEdgeMesh';
import { coincidentFacesImplOrNull } from './CoincidentFacesCore';
import { hypot3 } from '../math/hypot';
import * as libm from '../math/fdlibm';

/**
 * Two flat faces of one shell overlapping in one plane, or coincident
 * (validator rule 36; its flat overlap, 36c, is opt-in): a fold of the
 * surface onto itself; with `sameShell`, only a pair it accepts counts.
 * `false` until rule 36 has loaded.
 * @internal
 */
export function overlapsItself(shell: HalfEdgeMesh, sameShell: (f: string, g: string) => boolean = () => true): boolean {
    const errors = coincidentFacesImplOrNull()?.checkCoincidentFaces(shell, { flatOverlap: true }) ?? [];
    return errors.some((e) => {
        const m = /^Faces (\S+) and (\S+): \[rule36\] (overlap|coincident)/.exec(e);
        return !!m && sameShell(m[1], m[2]);
    });
}

/**
 * The triangles of a shell whose faces are all flat (nine numbers a
 * triangle, each face ear-clipped in its own plane, holes left out), or
 * `null` when a face is curved.
 * @internal
 */
export function flatShellTriangles(mesh: HalfEdgeMesh): Float64Array | null {
    const out: number[] = [];
    for (const face of mesh.faces.values()) {
        if (face.surface && face.surface.kind !== 'planar') return null;
        const loops = [face.outerLoop, ...face.innerLoops].filter((h): h is NonNullable<typeof h> => !!h).map((start) => {
            const pts: number[][] = [];
            let h = start, steps = 0;
            do { pts.push(h.vertex.position.toArray()); h = h.next!; } while (h && h !== start && ++steps < 1_000_000);
            return pts;
        });
        if (loops.length === 0 || loops[0].length < 3) continue;
        // Drop the axis the face's normal (Newell) leans on most.
        const nrm = [0, 0, 0];
        const outer = loops[0];
        for (let i = 0; i < outer.length; i++) {
            const a = outer[i], b = outer[(i + 1) % outer.length];
            nrm[0] += (a[1] - b[1]) * (a[2] + b[2]); nrm[1] += (a[2] - b[2]) * (a[0] + b[0]); nrm[2] += (a[0] - b[0]) * (a[1] + b[1]);
        }
        const drop = [0, 1, 2].reduce((m, k) => (Math.abs(nrm[k]) > Math.abs(nrm[m]) ? k : m), 0);
        const [u, v] = [0, 1, 2].filter((k) => k !== drop);
        const flat: number[] = [], all: number[][] = [], holes: number[] = [];
        for (const [k, loop] of loops.entries()) {
            if (k > 0) holes.push(all.length);
            for (const p of loop) { flat.push(p[u], p[v]); all.push(p); }
        }
        const idx = earcut(flat, holes, 2);
        for (const i of idx) out.push(...all[i]);
    }
    return Float64Array.from(out);
}

/**
 * Whether two triangles of `P` (nine numbers a triangle) that share no corner pass through each
 * other: each has corners on both sides of the other's plane, farther
 * than `band`, and the two spans where each crosses the other's plane
 * overlap by more than `band`. Triangles that only touch (along an edge,
 * at a corner, or lying in one plane) do not count. A uniform grid over
 * the triangles' boxes finds the pairs to test.
 * @internal
 */
export function surfaceCrossesItself(P: Float64Array, band: number): boolean {
    const n = Math.floor(P.length / 9);
    if (n < 4) return false;
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < 3 * n; i++) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], P[3 * i + k]); hi[k] = Math.max(hi[k], P[3 * i + k]); }
    const keyOf = (i: number, c: number) => `${P[9 * i + 3 * c]},${P[9 * i + 3 * c + 1]},${P[9 * i + 3 * c + 2]}`;
    const corner = new Map<string, number>();
    const ids = new Int32Array(3 * n);
    for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) {
        const key = keyOf(i, c);
        let id = corner.get(key);
        if (id === undefined) corner.set(key, (id = corner.size));
        ids[3 * i + c] = id;
    }
    const cellsPerAxis = Math.max(1, Math.min(64, Math.round(libm.cbrt(n))));
    const size = [0, 1, 2].map((k) => Math.max(hi[k] - lo[k], band) / cellsPerAxis);
    const cell = (x: number, k: number) => Math.min(cellsPerAxis - 1, Math.max(0, Math.floor((x - lo[k]) / size[k])));
    const grid = new Map<number, number[]>();
    for (let i = 0; i < n; i++) {
        const r = [0, 1, 2].map((k) => {
            const xs = [P[9 * i + k], P[9 * i + 3 + k], P[9 * i + 6 + k]];
            return [cell(Math.min(...xs) - band, k), cell(Math.max(...xs) + band, k)];
        });
        for (let x = r[0][0]; x <= r[0][1]; x++) for (let y = r[1][0]; y <= r[1][1]; y++) for (let z = r[2][0]; z <= r[2][1]; z++) {
            const key = (x * cellsPerAxis + y) * cellsPerAxis + z;
            let list = grid.get(key);
            if (!list) grid.set(key, (list = []));
            list.push(i);
        }
    }
    const tested = new Set<number>();
    for (const list of grid.values()) {
        for (let s = 0; s < list.length; s++) {
            for (let t = s + 1; t < list.length; t++) {
                const i = list[s], j = list[t];
                const pair = i < j ? i * n + j : j * n + i;
                if (tested.has(pair)) continue;
                tested.add(pair);
                if (sharesCorner(ids, i, j)) continue;
                if (trianglesCross(P, i, j, band)) return true;
            }
        }
    }
    return false;
}

function sharesCorner(ids: Int32Array, i: number, j: number): boolean {
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) if (ids[3 * i + a] === ids[3 * j + b]) return true;
    return false;
}

const sub = (P: Float64Array, i: number, a: number, b: number) =>
    [P[9 * i + 3 * a] - P[9 * i + 3 * b], P[9 * i + 3 * a + 1] - P[9 * i + 3 * b + 1], P[9 * i + 3 * a + 2] - P[9 * i + 3 * b + 2]];
const cross = (u: number[], v: number[]) => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
const dot = (u: number[], v: number[]) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];

/** The unit normal of triangle `i`, or null for a sliver. */
function unitNormal(P: Float64Array, i: number): number[] | null {
    const nrm = cross(sub(P, i, 1, 0), sub(P, i, 2, 0));
    const len = hypot3(nrm[0], nrm[1], nrm[2]);
    return len > 0 ? nrm.map((x) => x / len) : null;
}

/** Signed distances of triangle `j`'s corners from the plane of triangle `i` (unit normal `nrm`). */
function distances(P: Float64Array, nrm: number[], i: number, j: number): number[] {
    const o = [P[9 * i], P[9 * i + 1], P[9 * i + 2]];
    return [0, 1, 2].map((c) => dot(nrm, [P[9 * j + 3 * c] - o[0], P[9 * j + 3 * c + 1] - o[1], P[9 * j + 3 * c + 2] - o[2]]));
}

/** The span along `dir` where triangle `i`, its corners at signed distances `d` from a plane, crosses that plane. */
function span(P: Float64Array, i: number, d: number[], dir: number[]): [number, number] {
    const ts: number[] = [];
    for (let a = 0; a < 3; a++) {
        const b = (a + 1) % 3;
        if ((d[a] > 0) === (d[b] > 0)) continue;
        const s = d[a] / (d[a] - d[b]);
        const p = [0, 1, 2].map((k) => P[9 * i + 3 * a + k] + s * (P[9 * i + 3 * b + k] - P[9 * i + 3 * a + k]));
        ts.push(dot(p, dir));
    }
    return ts.length < 2 ? [0, -1] : [Math.min(...ts), Math.max(...ts)];
}

/**
 * Whether triangles `i` and `j` of `P` (nine numbers a triangle) pass
 * through each other deeper than `band` (see {@link surfaceCrossesItself}).
 * @internal
 */
export function trianglesCross(P: Float64Array, i: number, j: number, band: number): boolean {
    const ni = unitNormal(P, i), nj = unitNormal(P, j);
    if (!ni || !nj) return false;
    const dj = distances(P, ni, i, j);
    if (!(dj.some((x) => x > band) && dj.some((x) => x < -band))) return false;
    const di = distances(P, nj, j, i);
    if (!(di.some((x) => x > band) && di.some((x) => x < -band))) return false;
    const line = cross(ni, nj);
    const len = hypot3(line[0], line[1], line[2]);
    if (!(len > 0)) return false;
    const dir = line.map((x) => x / len);
    const [a0, a1] = span(P, i, di, dir);
    const [b0, b1] = span(P, j, dj, dir);
    return Math.min(a1, b1) - Math.max(a0, b0) > band;
}
