/**
 * Unfolding a triangle soup where it folds flat onto itself.
 *
 * Some triangle meshes fold flat: two triangles that share an edge lie in
 * one plane on the same side of it, wound opposite ways, so one lies on
 * the other (a zero-dihedral fold, validator rule 20). An exporter that
 * rounds a sliver's corners to float32 can turn the sliver over among its
 * neighbors (Thingi10K 110356); a file can state a wall twice, facing
 * both ways and triangulated differently, so the surface runs up the wall
 * and folds back down it (108322). The coplanar merge joins coplanar
 * triangles wound one way into a face, and keeps a triangle folded onto
 * them as a face of its own lying on theirs, so the definition is
 * refused.
 *
 * What such a flat patch covers is decided by its outline alone: the
 * edges of its triangles that no other triangle of the patch runs back
 * along. Each point of the plane is covered as many times as the outline
 * winds round it, the folded triangles counting against the rest. Where
 * the outline is a set of simple loops (outlines wound with the patch,
 * holes against it), the patch covers exactly the region they bound, once,
 * and it is triangulated again from them: every neighbor keeps its edge,
 * no point moves, and the fold is gone.
 *
 * A patch whose outline is not a set of simple loops is left as it was:
 * it passes through a corner twice, covers some region twice or wound
 * the wrong way (a fin standing out of the surface, a bow tie), or has
 * no outline at all (a wall written twice and closed on itself). Those
 * need points moved or welded, which this pass never does.
 * @internal
 */
import { LINEAR_REL, PLANARITY_REL, scaleFor } from '../../math/ScaleRelativeTolerance';
import { ZERO_AREA_REL } from '../../half-edge/DegeneracyRules';
import { FOLD_PATCH_AREA_REL } from '../../math/tolerances/io';
import { hypot3 } from '../../math/hypot';
import * as libm from '../../math/fdlibm';
import { maxOf, pushAll } from '../../lists';

/** The soup arrays this pass reads and rewrites (`buildFromImportIR`'s `Soup`). */
interface FoldSoup {
    positions: number[];
    tris: number[];
    triFace: number[];
    triPlane: number[];
}

type V3 = [number, number, number];

/**
 * Triangulate rings given as `x, y` pairs (the outline first, then holes from `holeIdx`), every point used.
 * @internal
 */
export type Triangulate = (flat: number[], holeIdx: number[]) => number[];

/**
 * Triangulate again, from its outline, every flat patch of `s` in which
 * two triangles fold onto each other, where that outline is a set of
 * simple loops. A patch's triangles lie within `planeTol` of the plane
 * of the fold's larger triangle (the merge's own source-plane band), so
 * no face is made of points off one plane. `group`, when given, is each triangle's merge group: a
 * patch holds triangles of one group only, so source faces the caller
 * keeps apart (`keepSourceFaces`, a paper model folded shut) are never
 * joined. `s` is rewritten in place. Returns how many patches were
 * triangulated again.
 * @internal
 */
export function unfoldFlatPatches(s: FoldSoup, triangulate: Triangulate, planeTol: number, group?: ArrayLike<number>): number {
    let unfolded = 0;
    const P = s.positions, T = s.tris;
    const triCount = T.length / 3;
    if (triCount < 2) return 0;
    const n = P.length / 3;
    const rel = PLANARITY_REL;
    const cosRel = libm.cos(rel);

    const normals = new Float64Array(triCount * 3);
    const areas = new Float64Array(triCount);
    for (let t = 0; t < triCount; t++) {
        const a = T[t * 3], b = T[t * 3 + 1], c = T[t * 3 + 2];
        const ux = P[b * 3] - P[a * 3], uy = P[b * 3 + 1] - P[a * 3 + 1], uz = P[b * 3 + 2] - P[a * 3 + 2];
        const vx = P[c * 3] - P[a * 3], vy = P[c * 3 + 1] - P[a * 3 + 1], vz = P[c * 3 + 2] - P[a * 3 + 2];
        const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        const l = hypot3(nx, ny, nz);
        areas[t] = l / 2;
        if (l > 0) { normals[t * 3] = nx / l; normals[t * 3 + 1] = ny / l; normals[t * 3 + 2] = nz / l; }
    }
    const ndot = (t: number, u: V3) => normals[t * 3] * u[0] + normals[t * 3 + 1] * u[1] + normals[t * 3 + 2] * u[2];

    // Directed edge a→b → the triangle that runs it.
    const key = (a: number, b: number) => a * n + b;
    const byEdge = new Map<number, number>();
    for (let t = 0; t < triCount; t++) for (let k = 0; k < 3; k++) byEdge.set(key(T[t * 3 + k], T[t * 3 + ((k + 1) % 3)]), t);
    const across = (t: number, k: number): number | undefined => byEdge.get(key(T[t * 3 + ((k + 1) % 3)], T[t * 3 + k]));
    const sameGroup = (p: number, q: number) => !group || group[p] === group[q];

    const done = new Uint8Array(triCount);
    const removed = new Uint8Array(triCount);
    const added: { tris: number[]; face: number; plane: number[] }[] = [];

    for (let seed = 0; seed < triCount; seed++) {
        if (done[seed] || areas[seed] === 0) continue;
        // A fold at `seed`: a neighbor of its group wound against it in its plane.
        let partner = -1;
        for (let k = 0; k < 3 && partner < 0; k++) {
            const o = across(seed, k);
            if (o !== undefined && !done[o] && areas[o] > 0 && sameGroup(seed, o)) {
                const nn: V3 = [normals[o * 3], normals[o * 3 + 1], normals[o * 3 + 2]];
                if (ndot(seed, nn) < -cosRel) partner = o;
            }
        }
        if (partner < 0) continue;
        const big = areas[seed] >= areas[partner] ? seed : partner;
        const nr: V3 = [normals[big * 3], normals[big * 3 + 1], normals[big * 3 + 2]];
        const p0 = T[big * 3];
        const off = nr[0] * P[p0 * 3] + nr[1] * P[p0 * 3 + 1] + nr[2] * P[p0 * 3 + 2];
        const inPlane = (t: number): boolean => {
            if (areas[t] > 0 && Math.abs(ndot(t, nr)) < cosRel) return false;
            for (let k = 0; k < 3; k++) {
                const v = T[t * 3 + k];
                if (Math.abs(nr[0] * P[v * 3] + nr[1] * P[v * 3 + 1] + nr[2] * P[v * 3 + 2] - off) > planeTol) return false;
            }
            return true;
        };
        // The patch: triangles of the group joined across edges, in the plane.
        const patch: number[] = [seed];
        const inPatch = new Set<number>([seed]);
        for (let i = 0; i < patch.length; i++) {
            const t = patch[i];
            for (let k = 0; k < 3; k++) {
                const o = across(t, k);
                if (o === undefined || inPatch.has(o) || done[o] || !sameGroup(t, o) || !inPlane(o)) continue;
                inPatch.add(o);
                patch.push(o);
            }
        }
        for (const t of patch) done[t] = 1;
        const result = triangulateOutline(P, T, patch, inPatch, nr, byEdge, key, triangulate);
        if (!result) continue;
        for (const t of patch) removed[t] = 1;
        unfolded++;
        // The source face and plane of the patch's largest triangle wound as the new ones are.
        let from = -1;
        for (const t of patch) if (ndot(t, result.normal) > 0 && (from < 0 || areas[t] > areas[from])) from = t;
        added.push({ tris: result.tris, face: s.triFace[from], plane: s.triPlane.slice(from * 4, from * 4 + 4) });
    }
    if (!unfolded) return 0;

    const tris: number[] = [], triFace: number[] = [], triPlane: number[] = [];
    for (let t = 0; t < triCount; t++) {
        if (removed[t]) continue;
        tris.push(T[t * 3], T[t * 3 + 1], T[t * 3 + 2]);
        triFace.push(s.triFace[t]);
        for (let q = 0; q < 4; q++) triPlane.push(s.triPlane[t * 4 + q]);
    }
    for (const a of added) for (let k = 0; k < a.tris.length; k += 3) {
        tris.push(a.tris[k], a.tris[k + 1], a.tris[k + 2]);
        triFace.push(a.face);
        pushAll(triPlane, a.plane);
    }
    s.tris = tris;
    s.triFace = triFace;
    s.triPlane = triPlane;
    return unfolded;
}

/**
 * The patch's triangles made again from its outline, and the normal they
 * are wound along (`nr` or its reverse, as most of the patch's area is):
 * `null` when the outline is not a set of simple loops or the new
 * triangles would run an edge the soup already has elsewhere.
 */
function triangulateOutline(
    P: readonly number[], T: readonly number[], patch: readonly number[], inPatch: ReadonlySet<number>,
    nr: V3, byEdge: ReadonlyMap<number, number>, key: (a: number, b: number) => number, triangulate: Triangulate,
): { tris: number[]; normal: V3 } | null {
    // Outline: directed edges of the patch whose reverse no patch triangle runs.
    const from = new Map<number, number>();
    let edges = 0;
    for (const t of patch) for (let k = 0; k < 3; k++) {
        const a = T[t * 3 + k], b = T[t * 3 + ((k + 1) % 3)];
        const o = byEdge.get(key(b, a));
        if (o !== undefined && inPatch.has(o)) continue;
        if (from.has(a)) return null; // the outline passes through a corner twice
        from.set(a, b);
        edges++;
    }
    if (edges === 0) return null;
    // Loops.
    const loops: number[][] = [];
    const seen = new Set<number>();
    for (const start of from.keys()) {
        if (seen.has(start)) continue;
        const loop: number[] = [];
        let v = start;
        while (!seen.has(v)) {
            seen.add(v);
            loop.push(v);
            const w = from.get(v);
            if (w === undefined) return null;
            v = w;
        }
        if (v !== start) return null;
        loops.push(loop);
    }
    // The patch is wound the way most of its area is, which need not be the fold's larger triangle's way.
    if (signedArea(P, T, patch, nr) < 0) nr = [-nr[0], -nr[1], -nr[2]];
    // A frame in the plane, x × y = nr, so a loop wound with the patch has positive area.
    const ax: V3 = Math.abs(nr[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const ex = normalize(cross(ax, nr));
    const ey = cross(nr, ex);
    const xy = (v: number): [number, number] => {
        const x = P[v * 3], y = P[v * 3 + 1], z = P[v * 3 + 2];
        return [x * ex[0] + y * ex[1] + z * ex[2], x * ey[0] + y * ey[1] + z * ey[2]];
    };
    const flat = loops.map((l) => l.map(xy));
    const loopArea = flat.map(area2);
    const outers: number[] = [], holes: number[] = [];
    loopArea.forEach((a, i) => (a > 0 ? outers : holes).push(i));
    if (!outers.length) return null;
    // Simple loops that cross neither themselves nor each other.
    if (segmentsCross(flat)) return null;
    // Each hole in the smallest outline it lies inside.
    const holesOf = new Map<number, number[]>(outers.map((o) => [o, []]));
    for (const h of holes) {
        let best = -1;
        for (const o of outers) {
            if (!flat[h].every((p) => pointInLoop(p, flat[o]) !== false)) continue;
            if (!flat[h].some((p) => pointInLoop(p, flat[o]) === true)) continue;
            if (best < 0 || loopArea[o] < loopArea[best]) best = o;
        }
        if (best < 0) return null;
        holesOf.get(best)!.push(h);
    }
    // The loops must cover what the triangles did, counted with winding.
    const total = loopArea.reduce((x, y) => x + y, 0) / 2;
    const covered = signedArea(P, T, patch, nr);
    if (Math.abs(total - covered) > FOLD_PATCH_AREA_REL * Math.abs(total)) return null;
    const outline = new Set<number>();
    for (const [a, b] of from) outline.add(key(a, b));
    const result: number[] = [];
    const inner = new Set<number>();
    for (const [o, hs] of holesOf) {
        const ring = [o, ...hs];
        const want = ring.reduce((x, r) => x + loopArea[r], 0) / 2;
        // Earcut's diagonals depend on where each ring starts: a choice
        // that runs an edge the soup already has is tried again from
        // another start.
        let made: number[] | null = null;
        for (let turn = 0; turn < RING_STARTS && !made; turn++) {
            const coords: number[] = [], ids: number[] = [], holeIdx: number[] = [];
            for (let r = 0; r < ring.length; r++) {
                if (r > 0) holeIdx.push(coords.length / 2);
                const l = flat[ring[r]], m = l.length;
                const shift = r === 0 ? Math.floor((turn * m) / RING_STARTS) : 0;
                for (let i = 0; i < m; i++) {
                    const j = (i + shift) % m;
                    coords.push(l[j][0], l[j][1]);
                    ids.push(loops[ring[r]][j]);
                }
            }
            made = ringTriangles(coords, ids, holeIdx, want, triangulate, (a, b) => {
                const d = key(a, b);
                if (outline.has(d)) return true;
                if (inner.has(d)) return false;
                const t = byEdge.get(d) ?? byEdge.get(key(b, a));
                return t === undefined || inPatch.has(t);
            });
        }
        if (!made) return null;
        for (let k = 0; k < made.length; k += 3) for (let e = 0; e < 3; e++) {
            const d = key(made[k + e], made[k + ((e + 1) % 3)]);
            if (!outline.has(d)) inner.add(d);
        }
        for (const v of made) result.push(v);
    }
    return { tris: result, normal: nr };
}

/** Starts tried per outline when earcut's diagonals run an edge the soup has. */
const RING_STARTS = 8;

/**
 * One outline and its holes triangulated, wound with the patch, or `null`
 * when a point is left out, the triangles do not cover `want`, or a side
 * fails `edgeFree` (or two triangles run one side the same way).
 */
function ringTriangles(
    coords: number[], ids: readonly number[], holeIdx: number[], want: number,
    triangulate: Triangulate, edgeFree: (a: number, b: number) => boolean,
): number[] | null {
    const tris = triangulate(coords, holeIdx);
    if (new Set(tris).size !== ids.length) return null;
    const out: number[] = [];
    const sides = new Set<string>();
    let area = 0;
    for (let k = 0; k < tris.length; k += 3) {
        const [a, b, c] = [tris[k], tris[k + 1], tris[k + 2]];
        const s2 = (coords[b * 2] - coords[a * 2]) * (coords[c * 2 + 1] - coords[a * 2 + 1])
            - (coords[b * 2 + 1] - coords[a * 2 + 1]) * (coords[c * 2] - coords[a * 2]);
        area += Math.abs(s2) / 2;
        const t = s2 >= 0 ? [ids[a], ids[b], ids[c]] : [ids[a], ids[c], ids[b]];
        for (let e = 0; e < 3; e++) {
            const x = t[e], y = t[(e + 1) % 3];
            if (sides.has(`${x}|${y}`) || !edgeFree(x, y)) return null;
            sides.add(`${x}|${y}`);
        }
        pushAll(out, t);
    }
    if (Math.abs(area - want) > FOLD_PATCH_AREA_REL * Math.abs(want)) return null;
    return out;
}

function triArea(P: readonly number[], T: readonly number[], t: number, nr: V3): number {
    const a = T[t * 3], b = T[t * 3 + 1], c = T[t * 3 + 2];
    const u: V3 = [P[b * 3] - P[a * 3], P[b * 3 + 1] - P[a * 3 + 1], P[b * 3 + 2] - P[a * 3 + 2]];
    const v: V3 = [P[c * 3] - P[a * 3], P[c * 3 + 1] - P[a * 3 + 1], P[c * 3 + 2] - P[a * 3 + 2]];
    const x = cross(u, v);
    return (x[0] * nr[0] + x[1] * nr[1] + x[2] * nr[2]) / 2;
}

function signedArea(P: readonly number[], T: readonly number[], patch: readonly number[], nr: V3): number {
    let s = 0;
    for (const t of patch) s += triArea(P, T, t, nr);
    return s;
}

function cross(u: V3, v: V3): V3 {
    return [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
}

function normalize(u: V3): V3 {
    const l = hypot3(u[0], u[1], u[2]);
    return [u[0] / l, u[1] / l, u[2] / l];
}

/** Twice the loop's signed area. */
function area2(l: readonly [number, number][]): number {
    let s = 0;
    for (let i = 0; i < l.length; i++) {
        const [x0, y0] = l[i], [x1, y1] = l[(i + 1) % l.length];
        s += x0 * y1 - x1 * y0;
    }
    return s;
}

/** Inside (`true`), outside (`false`) or on the loop's outline (`null`). */
function pointInLoop(p: readonly [number, number], l: readonly [number, number][]): boolean | null {
    let inside = false;
    for (let i = 0, j = l.length - 1; i < l.length; j = i++) {
        const [xi, yi] = l[i], [xj, yj] = l[j];
        if (xi === p[0] && yi === p[1]) return null;
        if ((yi > p[1]) !== (yj > p[1])) {
            const x = xj + ((p[1] - yj) * (xi - xj)) / (yi - yj);
            if (x === p[0]) return null;
            if (x > p[0]) inside = !inside;
        }
    }
    return inside;
}

/** Whether two sides of the loops cross, or touch other than at a shared end. */
function segmentsCross(loops: readonly (readonly [number, number][])[]): boolean {
    const segs: [number, number, number, number][] = [];
    for (const l of loops) for (let i = 0; i < l.length; i++) {
        const [x0, y0] = l[i], [x1, y1] = l[(i + 1) % l.length];
        segs.push([x0, y0, x1, y1]);
    }
    // Sweep along x: sort by left end.
    const order = segs.map((_, i) => i).sort((i, j) => Math.min(segs[i][0], segs[i][2]) - Math.min(segs[j][0], segs[j][2]));
    const active: number[] = [];
    for (const i of order) {
        const s = segs[i];
        const lo = Math.min(s[0], s[2]);
        for (let k = active.length - 1; k >= 0; k--) {
            const a = segs[active[k]];
            if (Math.max(a[0], a[2]) < lo) { active.splice(k, 1); continue; }
            if (cross2(a, s)) return true;
        }
        active.push(i);
    }
    return false;
}

function orient(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
    return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

/** Two segments meet at a point that is not an end both share. */
function cross2(a: readonly number[], b: readonly number[]): boolean {
    const sharesEnd = (a[0] === b[0] && a[1] === b[1]) || (a[0] === b[2] && a[1] === b[3])
        || (a[2] === b[0] && a[3] === b[1]) || (a[2] === b[2] && a[3] === b[3]);
    const d1 = orient(a[0], a[1], a[2], a[3], b[0], b[1]);
    const d2 = orient(a[0], a[1], a[2], a[3], b[2], b[3]);
    const d3 = orient(b[0], b[1], b[2], b[3], a[0], a[1]);
    const d4 = orient(b[0], b[1], b[2], b[3], a[2], a[3]);
    if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
    if (sharesEnd) return false;
    // An end of one on the other.
    const on = (px: number, py: number, s: readonly number[], d: number) => d === 0
        && Math.min(s[0], s[2]) <= px && px <= Math.max(s[0], s[2]) && Math.min(s[1], s[3]) <= py && py <= Math.max(s[1], s[3]);
    return on(b[0], b[1], a, d1) || on(b[2], b[3], a, d2) || on(a[0], a[1], b, d3) || on(a[2], a[3], b, d4);
}

/** A triangle's normal, unnormalized (twice its area long). */
function triCross(P: readonly number[], a: number, b: number, c: number): V3 {
    const ux = P[b * 3] - P[a * 3], uy = P[b * 3 + 1] - P[a * 3 + 1], uz = P[b * 3 + 2] - P[a * 3 + 2];
    const vx = P[c * 3] - P[a * 3], vy = P[c * 3 + 1] - P[a * 3 + 1], vz = P[c * 3 + 2] - P[a * 3 + 2];
    return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
}

const dot3 = (u: readonly number[], v: readonly number[]) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];

/** Whether triangle `a b c` has area past rule 34's band. */
function hasArea(P: readonly number[], a: number, b: number, c: number): boolean {
    const n = triCross(P, a, b, c);
    let ext = 0;
    for (const [p, q] of [[a, b], [b, c], [c, a]]) {
        ext = Math.max(ext, hypot3(P[q * 3] - P[p * 3], P[q * 3 + 1] - P[p * 3 + 1], P[q * 3 + 2] - P[p * 3 + 2]));
    }
    return hypot3(n[0], n[1], n[2]) > ZERO_AREA_REL * ext * ext;
}

/**
 * Rule 20 mended where it is local, curved surfaces too: two triangles of
 * one group across an edge `a b`, wound against each other in one plane
 * (antiparallel within the planarity band, the far corner of one within
 * `planeTol` of the other's plane).
 *
 * - The quad's other diagonal, `a d c` and `d b c`, where those are wound
 *   alike and with the triangles around the quad, have area, and add no
 *   edge the soup has. No point moves.
 * - Else, where `a b` is shorter than the linear tolerance (`LINEAR_REL`
 *   of the soup's size: its two ends are one point to the kernel), the
 *   edge is collapsed onto `a` and the two triangles go. A needle where
 *   three cylinders meet (`TrimmedRailOffset.twoNeighbors.test.ts`), or
 *   a NIST part's facets (`shellFacets.test.ts`): `c` and `d` run on
 *   along the edge, so neither diagonal is wound alike. Only where `a`
 *   and `b` share no neighbor but `c` and `d`, so the soup stays
 *   manifold; `b` is then used by no triangle.
 * - Else, a lens: both triangles slivers on `a b`, each tip within
 *   `planeTol` of it ({@link lensOf}); both go and each side's run is
 *   split at the other's tip.
 * - Else, a cap: one of the two stands inside out on a base its tip lies
 *   on ({@link capOf}); it goes and the triangle across its base is split
 *   at the tip. A noisy outline the BSP soup's weld left zigzagging across
 *   a line (ABC 63008, 67133).
 * - Else, a needle: a side of either triangle shorter than `planeTol` is
 *   collapsed as above (two points a wider weld would have joined).
 *
 * First, a strip of no width along a line is zipped ({@link zipFlatStrips}):
 * two readings of one cut line, each zigzagging across it, with a fan of
 * slivers between that no single flip, lens or cap undoes.
 *
 * Flips keep to one `group`; the other mends keep every triangle's group
 * and may cross between groups (the two operands' faces in one plane).
 * Along a run of slivers the cap and lens mends can undo each other, so
 * each triangle is mended again only a few times; two limits are tried
 * and the one that leaves fewer folds is kept.
 *
 * The flat patches {@link unfoldFlatPatches} triangulates again are its
 * to mend; this pass takes what is left. A pass repeats while it mends (a chain of
 * folds), at most a few times. `s` is rewritten in place. Returns how many
 * folds were mended.
 * @internal
 */
export function mendFoldedEdges(s: FoldSoup, planeTol: number, group?: ArrayLike<number>): number {
    if (countFolds(s, planeTol) === 0) return 0;
    const groups = group ? Array.from(group) : undefined;
    let zipped = 0;
    for (let pass = 0; pass < ZIP_PASSES; pass++) {
        const z = zipFlatStrips(s, planeTol, groups);
        if (z === 0) break;
        zipped += z;
    }
    if (zipped > 0) {
        group = groups;
        if (countFolds(s, planeTol) === 0) return zipped;
    }
    // Along a run of slivers the cap and lens mends can undo each other;
    // how often one triangle may be mended again decides where the run
    // settles. Both limits are tried, and the one that leaves fewer folds
    // kept (ABC 63008 settles under the tight one, ABC 67133 the loose).
    let best: { soup: FoldSoup; mended: number; left: number } | null = null;
    for (const bornMax of [1, 6]) {
        const soup: FoldSoup = { positions: s.positions, tris: [...s.tris], triFace: [...s.triFace], triPlane: [...s.triPlane] };
        const mended = mendFoldedEdgesWith(soup, planeTol, group, bornMax);
        const left = countFolds(soup, planeTol);
        if (!best || left < best.left) best = { soup, mended, left };
        if (left === 0) break;
    }
    s.tris = best!.soup.tris;
    s.triFace = best!.soup.triFace;
    s.triPlane = best!.soup.triPlane;
    return zipped + best!.mended;
}

/**
 * A strip of no width: triangles joined across edges, each with its three
 * corners within `planeTol` of one line, one of them folded over its
 * neighbor. Its outline runs out along the line and back, the two runs
 * through different points (a BSP soup's weld left two readings of one
 * cut line, each zigzagging across it by a few micrometers: Thingi 363052,
 * a fan of seven slivers 0.3 long and 2e-6 wide). The strip goes and the
 * two runs are zipped: each triangle across one run is split at the other
 * run's points along its edge, so the faces on either side meet edge to
 * edge. Skipped where a run doubles back along the line, a triangle
 * across is missing or borders the strip twice, or two points of the runs
 * lie within `planeTol` of each other along the line. `s` (and `groups`,
 * one per triangle) are rewritten in place. Returns how many strips were
 * zipped.
 */
/** How many times {@link zipFlatStrips} runs: a zip can leave a strip beside it that it split. */
const ZIP_PASSES = 4;

function zipFlatStrips(s: FoldSoup, planeTol: number, groups?: number[]): number {
    const P = s.positions, n = P.length / 3;
    const T = s.tris;
    const count = T.length / 3;
    const pt = (v: number): V3 => [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]];
    const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    const len = (a: V3) => hypot3(a[0], a[1], a[2]);
    // The line a triangle lies along: its longest side, when every corner is within planeTol of it.
    const lineOf = (t: number): [number, number] | null => {
        let best: [number, number] | null = null, bl = 0;
        for (let k = 0; k < 3; k++) {
            const a = T[t * 3 + k], b = T[t * 3 + ((k + 1) % 3)];
            const l = len(sub(pt(b), pt(a)));
            if (l > bl) { bl = l; best = [a, b]; }
        }
        if (!best || !(bl > planeTol)) return null;
        const c = thirdOf(T, t, best[0], best[1]);
        return offLine(best[0], best[1], c) <= planeTol ? best : null;
    };
    const offLine = (a: number, b: number, v: number): number => {
        const d = sub(pt(b), pt(a)), w = sub(pt(v), pt(a));
        const l2 = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
        const t = (w[0] * d[0] + w[1] * d[1] + w[2] * d[2]) / l2;
        return len([w[0] - t * d[0], w[1] - t * d[1], w[2] - t * d[2]]);
    };
    const byEdge = new Map<number, number>();
    for (let t = 0; t < count; t++) for (let k = 0; k < 3; k++) byEdge.set(T[t * 3 + k] * n + T[t * 3 + ((k + 1) % 3)], t);
    const cosRel = libm.cos(PLANARITY_REL);
    const folded = (t: number): boolean => {
        for (let k = 0; k < 3; k++) {
            const a = T[t * 3 + k], b = T[t * 3 + ((k + 1) % 3)], c = T[t * 3 + ((k + 2) % 3)];
            const o = byEdge.get(b * n + a);
            if (o === undefined || o === t) continue;
            const d = thirdOf(T, o, a, b);
            if (d < 0 || d === c) continue;
            const nt = triCross(P, a, b, c), no = triCross(P, b, a, d);
            const lt = len(nt), lo = len(no);
            if (lt > 0 && lo > 0 && dot3(nt, no) < -cosRel * lt * lo) return true;
        }
        return false;
    };
    const drop = new Uint8Array(count);
    const taken = new Uint8Array(count);
    const added: { tri: V3; from: number }[] = [];
    let zipped = 0;
    for (let seed = 0; seed < count; seed++) {
        if (taken[seed]) continue;
        const line = lineOf(seed);
        if (!line || !folded(seed)) continue;
        const [la, lb] = line;
        const onLine = (t: number) => [0, 1, 2].every((k) => offLine(la, lb, T[t * 3 + k]) <= planeTol);
        // The strip: triangles across edges lying along the seed's line.
        const strip = [seed];
        const inStrip = new Set([seed]);
        for (let i = 0; i < strip.length; i++) {
            const t = strip[i];
            for (let k = 0; k < 3; k++) {
                const o = byEdge.get(T[t * 3 + ((k + 1) % 3)] * n + T[t * 3 + k]);
                if (o === undefined || inStrip.has(o) || taken[o] || !lineOf(o) || !onLine(o)) continue;
                inStrip.add(o);
                strip.push(o);
            }
        }
        for (const t of strip) taken[t] = 1;
        // The outline, by its directed edges, and each point's place along the line.
        const d = sub(pt(lb), pt(la));
        const along = (v: number) => { const w = sub(pt(v), pt(la)); return w[0] * d[0] + w[1] * d[1] + w[2] * d[2]; };
        const next = new Map<number, number>();
        let ok = true;
        for (const t of strip) for (let k = 0; k < 3; k++) {
            const a = T[t * 3 + k], b = T[t * 3 + ((k + 1) % 3)];
            const o = byEdge.get(b * n + a);
            if (o !== undefined && inStrip.has(o)) continue;
            if (next.has(a)) ok = false;
            next.set(a, b);
        }
        if (!ok || next.size < 3) continue;
        // One loop, split at its ends along the line into two runs, each moving one way.
        const start = [...next.keys()].reduce((m, v) => (along(v) < along(m) ? v : m));
        const loop = [start];
        for (let v = next.get(start)!; v !== start; v = next.get(v)!) {
            if (v === undefined || loop.length > next.size) { ok = false; break; }
            loop.push(v);
        }
        if (!ok || loop.length !== next.size) continue;
        const endAt = loop.reduce((m, v, i) => (along(v) > along(loop[m]) ? i : m), 0);
        const runA = loop.slice(0, endAt + 1), runB = [...loop.slice(endAt), start];
        const monotone = (run: number[], up: boolean) => run.every((v, i) => i === 0 || (up ? along(v) > along(run[i - 1]) : along(v) < along(run[i - 1])));
        if (!monotone(runA, true) || !monotone(runB, false)) continue;
        const dl = len(d);
        const inner = [...runA.slice(1, -1), ...runB.slice(1, -1)].map(along).sort((x, y) => x - y);
        if (inner.some((x, i) => i > 0 && (x - inner[i - 1]) / dl <= planeTol)) continue;
        // Each triangle across an outline edge `a → b`, split at the other run's points between.
        const splits: { x: number; tri: V3[] }[] = [];
        const across = new Set<number>();
        for (const [run, other] of [[runA, runB], [runB, runA]] as const) {
            for (let i = 0; i + 1 < run.length; i++) {
                const a = run[i], b = run[i + 1];
                const x = byEdge.get(b * n + a);
                if (x === undefined || inStrip.has(x) || across.has(x) || drop[x]) { ok = false; break; }
                across.add(x);
                const w = thirdOf(T, x, a, b);
                const lo = Math.min(along(a), along(b)), hi = Math.max(along(a), along(b));
                const mid = other.filter((v) => along(v) > lo && along(v) < hi)
                    .sort((p, q) => (along(a) < along(b) ? along(p) - along(q) : along(q) - along(p)));
                // x runs b → a: from b, the points toward a, then a.
                const seq = [b, ...[...mid].reverse(), a];
                splits.push({ x, tri: seq.slice(0, -1).map((v, k) => [v, seq[k + 1], w] as V3) });
            }
            if (!ok) break;
        }
        if (!ok) continue;
        for (const t of strip) drop[t] = 1;
        for (const { x, tri } of splits) {
            drop[x] = 1;
            for (const t of tri) added.push({ tri: t, from: x });
        }
        zipped++;
    }
    if (zipped === 0) return 0;
    const tris: number[] = [], triFace: number[] = [], triPlane: number[] = [], g: number[] = [];
    const keep = (t: number, v: readonly number[]) => {
        tris.push(v[0], v[1], v[2]);
        triFace.push(s.triFace[t]);
        for (let k = 0; k < 4; k++) triPlane.push(s.triPlane[t * 4 + k]);
        if (groups) g.push(groups[t]);
    };
    for (let t = 0; t < count; t++) if (!drop[t]) keep(t, [T[t * 3], T[t * 3 + 1], T[t * 3 + 2]]);
    for (const { tri, from } of added) keep(from, tri);
    s.tris = tris;
    s.triFace = triFace;
    s.triPlane = triPlane;
    if (groups) { groups.length = g.length; for (let i = 0; i < g.length; i++) groups[i] = g[i]; }
    return zipped;
}

/** The folded pairs {@link mendFoldedEdges} reads: antiparallel within the planarity band across an edge, a far corner within `planeTol` of the other's plane. */
function countFolds(s: FoldSoup, planeTol: number): number {
    const P = s.positions, n = P.length / 3, T = s.tris;
    const cosRel = libm.cos(PLANARITY_REL);
    const byEdge = new Map<number, number>();
    for (let t = 0; t < T.length / 3; t++) for (let k = 0; k < 3; k++) byEdge.set(T[t * 3 + k] * n + T[t * 3 + ((k + 1) % 3)], t);
    let folds = 0;
    for (let t = 0; t < T.length / 3; t++) for (let k = 0; k < 3; k++) {
        const a = T[t * 3 + k], b = T[t * 3 + ((k + 1) % 3)], c = T[t * 3 + ((k + 2) % 3)];
        if (a > b) continue; // each edge once
        const o = byEdge.get(b * n + a);
        if (o === undefined || o === t) continue;
        const d = thirdOf(T, o, a, b);
        if (d < 0 || d === c) continue;
        const nt = triCross(P, a, b, c), no = triCross(P, b, a, d);
        const lt = hypot3(nt[0], nt[1], nt[2]), lo = hypot3(no[0], no[1], no[2]);
        if (lt === 0 || lo === 0 || dot3(nt, no) >= -cosRel * lt * lo) continue;
        const off = (nn: readonly number[], l: number, v: number) =>
            Math.abs((P[v * 3] - P[a * 3]) * nn[0] + (P[v * 3 + 1] - P[a * 3 + 1]) * nn[1] + (P[v * 3 + 2] - P[a * 3 + 2]) * nn[2]) / l;
        if (Math.min(off(nt, lt, d), off(no, lo, c)) <= planeTol) folds++;
    }
    return folds;
}

function mendFoldedEdgesWith(s: FoldSoup, planeTol: number, group: ArrayLike<number> | undefined, bornMax: number): number {
    const P = s.positions, n = P.length / 3;
    const cosRel = libm.cos(PLANARITY_REL);
    let linear = -1;
    const linearTol = () => {
        if (linear < 0) {
            const pts: { x: number; y: number; z: number }[] = [];
            for (let i = 0; i < n; i++) pts.push({ x: P[i * 3], y: P[i * 3 + 1], z: P[i * 3 + 2] });
            linear = LINEAR_REL * scaleFor(pts);
        }
        return linear;
    };
    const T = s.tris;
    let triCount = T.length / 3;
    const g = group ? Array.from(group) : null;
    const gone: number[] = new Array<number>(triCount).fill(0);
    // How many cap or lens mends made each triangle: past a few it is not
    // split or removed again by one, so along a run of slivers the mends
    // cannot undo each other for ever.
    const born: number[] = new Array<number>(triCount).fill(0);
    const spent = (x: number) => born[x] >= bornMax;
    let added = false;
    let total = 0;
    for (let pass = 0; pass < 4; pass++) {
        const byEdge = new Map<number, number>();
        for (let t = 0; t < triCount; t++) if (!gone[t]) for (let k = 0; k < 3; k++) byEdge.set(T[t * 3 + k] * n + T[t * 3 + ((k + 1) % 3)], t);
        const touched = new Uint8Array(triCount);
        const extra: number[] = [];
        let mended = 0;
        for (let t = 0; t < triCount; t++) for (let k = 0; k < 3; k++) {
            if (touched[t] || gone[t]) break;
            const a = T[t * 3 + k], b = T[t * 3 + ((k + 1) % 3)], c = T[t * 3 + ((k + 2) % 3)];
            const o = byEdge.get(b * n + a);
            if (o === undefined || o === t || touched[o]) continue;
            // A flip moves area from one group to the other: only within one.
            const oneGroup = !g || g[o] === g[t];
            let d = -1;
            for (let q = 0; q < 3; q++) if (T[o * 3 + q] !== a && T[o * 3 + q] !== b) d = T[o * 3 + q];
            if (d < 0 || d === c) continue;
            const nt = triCross(P, a, b, c), no = triCross(P, b, a, d);
            const lt = hypot3(nt[0], nt[1], nt[2]), lo = hypot3(no[0], no[1], no[2]);
            if (lt === 0 || lo === 0 || dot3(nt, no) >= -cosRel * lt * lo) continue;
            // Rule 20's separation: a far corner within the band of the other's plane.
            const off = (nn: readonly number[], l: number, v: number) =>
                Math.abs((P[v * 3] - P[a * 3]) * nn[0] + (P[v * 3 + 1] - P[a * 3 + 1]) * nn[1] + (P[v * 3 + 2] - P[a * 3 + 2]) * nn[2]) / l;
            if (Math.min(off(nt, lt, d), off(no, lo, c)) > planeTol) continue;
            if (oneGroup && flipsClean(P, T, byEdge, n, t, o, a, b, c, d)) {
                T[t * 3] = a; T[t * 3 + 1] = d; T[t * 3 + 2] = c;
                T[o * 3] = d; T[o * 3 + 1] = b; T[o * 3 + 2] = c;
                touched[t] = touched[o] = 1;
                mended++;
                continue;
            }
            // The triangle across a split side may be neither removed, spent, nor already mended this pass.
            const blocked = (x: number) => touched[x] === 1 || gone[x] === 1 || spent(x);
            const gen = (...xs: number[]) => maxOf(xs.map((x) => born[x])) + 1;
            const lens = spent(t) || spent(o) ? null : lensOf(P, T, byEdge, n, blocked, planeTol, t, o, a, b, c, d);
            if (lens) {
                // Two slivers along one line, each tip on the other's base:
                // both go, and each side's run takes the other's tip.
                gone[t] = gone[o] = 1;
                for (const [x, p0, q0, v] of lens) {
                    const w = thirdOf(T, x, p0, q0);
                    T[x * 3] = p0; T[x * 3 + 1] = v; T[x * 3 + 2] = w;
                    born[x] = gen(x, t, o);
                    extra.push(x, v, q0, w);
                    touched[x] = 1;
                }
                touched[t] = touched[o] = 1;
                mended++;
                continue;
            }
            const cap = (spent(t) ? null : capOf(P, T, byEdge, n, blocked, planeTol, t))
                ?? (spent(o) ? null : capOf(P, T, byEdge, n, blocked, planeTol, o));
            if (cap) {
                // The cap goes; the triangle across its base takes its tip.
                const [q0, p0, w, v, x] = cap.split;
                gone[cap.tri] = 1;
                T[x * 3] = q0; T[x * 3 + 1] = v; T[x * 3 + 2] = w;
                born[x] = gen(x, cap.tri);
                extra.push(x, v, p0, w);
                touched[t] = touched[o] = touched[x] = 1;
                mended++;
                continue;
            }
            const fan = (v: number) => {
                const r: number[] = [];
                for (let q = 0; q < triCount; q++) if (!gone[q] && (T[q * 3] === v || T[q * 3 + 1] === v || T[q * 3 + 2] === v)) r.push(q);
                return r;
            };
            const ring = (f: number[], v: number) => {
                const r = new Set<number>();
                for (const q of f) for (let i = 0; i < 3; i++) if (T[q * 3 + i] !== v) r.add(T[q * 3 + i]);
                return r;
            };
            const length = (p: number, q: number) => hypot3(P[q * 3] - P[p * 3], P[q * 3 + 1] - P[p * 3 + 1], P[q * 3 + 2] - P[p * 3 + 2]);
            // Collapse `p q` onto `p` (`t1` holds p -> q, `t2` q -> p): both go.
            const collapse = (p: number, q: number, t1: number, t2: number): boolean => {
                const r1 = thirdOf(T, t1, p, q), r2 = thirdOf(T, t2, p, q);
                if (r1 < 0 || r2 < 0 || r1 === r2) return false;
                const fp = fan(p), fq = fan(q);
                if ([...fp, ...fq].some((x) => touched[x])) return false;
                const rp = ring(fp, p), rq = ring(fq, q);
                let shared = 0;
                for (const v of rp) if (v !== q && rq.has(v)) shared++;
                if (shared !== 2 || !rp.has(r1) || !rp.has(r2) || !rq.has(r1) || !rq.has(r2)) return false;
                gone[t1] = gone[t2] = 1;
                for (const x of fq) {
                    touched[x] = 1;
                    if (x !== t1 && x !== t2) for (let i = 0; i < 3; i++) if (T[x * 3 + i] === q) T[x * 3 + i] = p;
                }
                for (const x of fp) touched[x] = 1;
                return true;
            };
            if (length(a, b) <= linearTol()) {
                if (collapse(a, b, t, o)) mended++;
                continue;
            }
            // A needle of the pair: a side shorter than the band the fold is
            // read in, its two ends one point a wider weld would have joined.
            let best: [number, number, number] | null = null;
            for (const x of [t, o]) for (let i = 0; i < 3; i++) {
                const p = T[x * 3 + i], q = T[x * 3 + ((i + 1) % 3)];
                if ((p === a && q === b) || (p === b && q === a)) continue;
                const l = length(p, q);
                if (l <= planeTol && (!best || l < length(best[0], best[1]))) best = [p, q, x];
            }
            if (best) {
                const [p, q, x] = best;
                const y = byEdge.get(q * n + p);
                if (y !== undefined && y !== x && !gone[y] && collapse(p, q, x, y)) mended++;
            }
        }
        for (let e = 0; e < extra.length; e += 4) {
            const x = extra[e];
            T.push(extra[e + 1], extra[e + 2], extra[e + 3]);
            s.triFace.push(s.triFace[x]);
            for (let q = 0; q < 4; q++) s.triPlane.push(s.triPlane[x * 4 + q]);
            if (g) g.push(g[x]);
            gone.push(0);
            born.push(born[x]);
            triCount++;
            added = true;
        }
        total += mended;
        if (!mended) break;
    }
    if (added || gone.some((x) => x)) {
        const tris: number[] = [], triFace: number[] = [], triPlane: number[] = [];
        for (let t = 0; t < triCount; t++) {
            if (gone[t]) continue;
            tris.push(T[t * 3], T[t * 3 + 1], T[t * 3 + 2]);
            triFace.push(s.triFace[t]);
            for (let q = 0; q < 4; q++) triPlane.push(s.triPlane[t * 4 + q]);
        }
        s.tris = tris;
        s.triFace = triFace;
        s.triPlane = triPlane;
    }
    return total;
}

/** Whether the quad of `t` (`a b c`) and `o` (`b a d`) flips to `a d c`, `d b c` cleanly (see {@link mendFoldedEdges}). */
function flipsClean(
    P: readonly number[], T: readonly number[], byEdge: ReadonlyMap<number, number>, n: number,
    t: number, o: number, a: number, b: number, c: number, d: number,
): boolean {
    if (byEdge.has(c * n + d) || byEdge.has(d * n + c)) return false;
    if (!hasArea(P, a, d, c) || !hasArea(P, d, b, c)) return false;
    const n1 = triCross(P, a, d, c), n2 = triCross(P, d, b, c);
    if (dot3(n1, n2) <= 0) return false;
    // The way the quad's neighbors face.
    const around = [0, 0, 0];
    for (const [p, q] of [[b, c], [c, a], [a, d], [d, b]]) {
        const m = byEdge.get(q * n + p);
        if (m === undefined || m === t || m === o) continue;
        const nm = triCross(P, T[m * 3], T[m * 3 + 1], T[m * 3 + 2]);
        const l = hypot3(nm[0], nm[1], nm[2]);
        if (l > 0) for (let i = 0; i < 3; i++) around[i] += nm[i] / l;
    }
    return dot3(n1, around) > 0 && dot3(n2, around) > 0;
}

/**
 * A cap among the folded pair `t`, `o`: a triangle of the pair whose tip
 * lies on its base edge, within `planeTol` of it or within the planarity
 * angle (`PLANARITY_REL`) of it seen from each end, and strictly between
 * its ends (a point of a noisy outline the weld left beside the edge it
 * lies on, so the cap stands on the edge inside out; or a tip a writer
 * left a few thousandths of a degree off the edge where two walls meet,
 * Thingi10K 45138). It is mended by removing
 * the cap and splitting the triangle across its base at the tip: the
 * tip's two sides then pair with that triangle's two halves, and the soup
 * stays closed. Returns the cap and the split (`q p w` across the base
 * `p q`, tip `v`, its index `x`), or null.
 */
function capOf(
    P: readonly number[], T: readonly number[], byEdge: ReadonlyMap<number, number>, n: number,
    blocked: (x: number) => boolean, planeTol: number, cap: number,
): { tri: number; split: [number, number, number, number, number] } | null {
    for (let k = 0; k < 3; k++) {
        const p = T[cap * 3 + k], q = T[cap * 3 + ((k + 1) % 3)], v = T[cap * 3 + ((k + 2) % 3)];
        const ex = P[q * 3] - P[p * 3], ey = P[q * 3 + 1] - P[p * 3 + 1], ez = P[q * 3 + 2] - P[p * 3 + 2];
        const len2 = ex * ex + ey * ey + ez * ez;
        if (!(len2 > 0)) continue;
        const wx = P[v * 3] - P[p * 3], wy = P[v * 3 + 1] - P[p * 3 + 1], wz = P[v * 3 + 2] - P[p * 3 + 2];
        const t = (wx * ex + wy * ey + wz * ez) / len2;
        const len = Math.sqrt(len2);
        if (t * len <= planeTol || (1 - t) * len <= planeTol) continue;
        const dx = wx - t * ex, dy = wy - t * ey, dz = wz - t * ez;
        // On the base: within `planeTol` of it, or within the planarity
        // angle of it seen from either end, so the triangle split at the
        // tip bends by less than rule 20 reads as flat.
        const off = hypot3(dx, dy, dz);
        if (off > planeTol && off > PLANARITY_REL * Math.min(t, 1 - t) * len) continue;
        const x = byEdge.get(q * n + p);
        if (x === undefined || x === cap || blocked(x)) continue;
        let w = -1;
        for (let i = 0; i < 3; i++) if (T[x * 3 + i] !== p && T[x * 3 + i] !== q) w = T[x * 3 + i];
        if (w < 0 || w === v || samePoint(P, v, w, planeTol)) continue;
        if (byEdge.has(v * n + w) || byEdge.has(w * n + v)) continue;
        return { tri: cap, split: [q, p, w, v, x] };
    }
    return null;
}

/**
 * Whether corners `v` and `w` are one point within `tol`: two indices the
 * soup keeps apart at one place (a corner split between two fans,
 * `splitVertexFans`). A split at `v` of a triangle whose third corner is
 * `w` would make a triangle with two corners at one point, whose face then
 * runs back along itself (validator rule 43; Thingi10K 41713, three needle
 * triangles left out of the import as a refused piece).
 */
function samePoint(P: readonly number[], v: number, w: number, tol: number): boolean {
    return hypot3(P[w * 3] - P[v * 3], P[w * 3 + 1] - P[v * 3 + 1], P[w * 3 + 2] - P[v * 3 + 2]) <= tol;
}

/** The corner of triangle `x` that is neither `p` nor `q`. */
function thirdOf(T: readonly number[], x: number, p: number, q: number): number {
    for (let i = 0; i < 3; i++) if (T[x * 3 + i] !== p && T[x * 3 + i] !== q) return T[x * 3 + i];
    return -1;
}

/**
 * A lens: the folded pair `t` (`a b c`) and `o` (`b a d`) both slivers on
 * the line `a b`, `c` and `d` each within `planeTol` of it and strictly
 * between `a` and `b` (two runs of a noisy outline the weld left on either
 * side of one line). Removing both leaves the run `a c b` on `t`'s side
 * and `a d b` on `o`'s; each is split at the other's tip so both read
 * `a`, the nearer tip, the farther, `b`. Returns the two splits, each
 * `[x, p, q, v]`: triangle `x` split on its edge `p q` at `v`; or null.
 */
function lensOf(
    P: readonly number[], T: readonly number[], byEdge: ReadonlyMap<number, number>, n: number,
    blocked: (x: number) => boolean, planeTol: number,
    t: number, o: number, a: number, b: number, c: number, d: number,
): [number, number, number, number][] | null {
    const ex = P[b * 3] - P[a * 3], ey = P[b * 3 + 1] - P[a * 3 + 1], ez = P[b * 3 + 2] - P[a * 3 + 2];
    const len2 = ex * ex + ey * ey + ez * ez;
    if (!(len2 > 0)) return null;
    const len = Math.sqrt(len2);
    const along = (v: number): number | null => {
        const wx = P[v * 3] - P[a * 3], wy = P[v * 3 + 1] - P[a * 3 + 1], wz = P[v * 3 + 2] - P[a * 3 + 2];
        const s = (wx * ex + wy * ey + wz * ez) / len2;
        if (s * len <= planeTol || (1 - s) * len <= planeTol) return null;
        return hypot3(wx - s * ex, wy - s * ey, wz - s * ez) <= planeTol ? s : null;
    };
    const sc = along(c), sd = along(d);
    if (sc === null || sd === null || Math.abs(sc - sd) * len <= planeTol) return null;
    // t's sides run b -> c -> a; o's run a -> d -> b. The triangles across them hold the reverse.
    const across = (p: number, q: number) => {
        const x = byEdge.get(q * n + p);
        return x === undefined || x === t || x === o || blocked(x) ? null : x;
    };
    // [x, p, q, v]: x holds p -> q, split at v.
    const splits: [number, number, number, number][] = sd < sc
        ? [[across(c, a) ?? -1, a, c, d], [across(d, b) ?? -1, b, d, c]]
        : [[across(b, c) ?? -1, c, b, d], [across(a, d) ?? -1, d, a, c]];
    if (splits.some(([x]) => x < 0) || splits[0][0] === splits[1][0]) return null;
    for (const [x, p, q, v] of splits) {
        const w = thirdOf(T, x, p, q);
        if (w < 0 || w === v || samePoint(P, v, w, planeTol) || byEdge.has(v * n + w) || byEdge.has(w * n + v)) return null;
    }
    return splits;
}
