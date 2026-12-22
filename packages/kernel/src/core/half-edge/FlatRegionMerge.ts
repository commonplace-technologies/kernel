/**
 * ADR-007 Phase 4b — build each flat face of a triangle soup in one step.
 *
 * Without it, `meshGLToHalfEdge` makes a face per triangle and the
 * coplanar merge (`MergeController.mergeCoplanarFaces`) joins them back a
 * triangle at a time. Each join reads every corner of the face it grows,
 * so a flat face of N triangles costs on the order of N². This plan comes
 * first: it finds each edge-connected run of triangles that lie in one
 * plane, well inside the merge's own sag budget, and the converter builds
 * the run as one face whose loops are the run's boundary, without making
 * its interior edges. The merge then has only the joins between such
 * faces left (curved facets, faces of two operands that meet in one
 * plane, slivers), which it decides as before.
 *
 * Membership is strict on purpose. A triangle joins a region only when all
 * of its corners are within `eps` of the region's seed plane (the seed is
 * the largest triangle not yet taken) and it faces the same way; anything
 * less certain is left as a triangle for the merge. A zero-area sliver
 * joins only when the region surrounds it on all three sides.
 *
 * Gated by `useGroupedRebuild` (default ON since 2026-10-17).
 *
 * @internal
 */

import { TOLERANCES } from '../math/KernelTolerances';
import { AREA_REL, WELD_REL } from '../math/ScaleRelativeTolerance';
import { renderDeviationFor } from './RenderDeviation';
import { ANGULAR_RESOLUTION } from '../math/tolerances/basis';
import * as libm from '../math/fdlibm';

/** Same-facing: unit normals closer than this are one orientation. */
const SAME_FACING_DOT = 0.9999;

/** A full turn, and the angular resolution past it that reads as more. */
const FULL_TURN = 2 * Math.PI + ANGULAR_RESOLUTION;

/**
 * The flat regions of a soup, decided on its arrays before any half-edge
 * exists, so the caller builds each region as its face directly and never
 * makes the region's interior edges.
 *
 * Edge `e = 3t + k` of soup triangle `t` runs from its corner `k` to its
 * corner `k + 1` (mod 3), as `meshGLToHalfEdge` threads them. The plan
 * reproduces the merge exactly: the same regions, the same outline and
 * holes, the same starting edge of each loop, and the same outgoing edge
 * at each vertex.
 *
 * @internal
 */
export interface FlatRegionPlan {
    /** Per soup triangle: the region (index into {@link regions}) it is built into, or -1 to build it as a triangle. */
    regionOf: Int32Array;
    regions: FlatRegionFace[];
    /** Per soup edge: 1 when it is built (every edge of a triangle, the boundary edges of a region). */
    built: Uint8Array;
    /** Per soup edge: the next edge of its loop, for a built edge of a region. */
    next: Int32Array;
    /** Per vertex: the edge `vertex.halfEdge` names, or -1. */
    vertexEdge: Int32Array;
}

/**
 * One region of a {@link FlatRegionPlan}.
 *
 * @internal
 */
export interface FlatRegionFace {
    /** Its lowest-numbered triangle: where the face is inserted, and whose source plane it keeps. */
    first: number;
    /** The first edge of its outline. */
    outer: number;
    /** The first edge of each hole, in order. */
    inner: number[];
}

/**
 * Plan the flat regions of a triangle soup. `null` when there is nothing
 * to merge (fewer than two triangles, or no region of two or more that
 * reads as one outline and holes).
 *
 * @internal
 */
export function planFlatRegions(
    numVerts: number,
    positions: ArrayLike<number>,
    triVerts: ArrayLike<number>,
    unitRoundoff: number,
): FlatRegionPlan | null {
    const n = triVerts.length / 3;
    if (n < 2) return null;
    const origin = (e: number) => triVerts[e];
    const head = (e: number) => triVerts[e - (e % 3) + ((e % 3) + 1) % 3];

    // The twin of each edge, as the converter links them: the edge stored
    // last for its direction, paired with the one stored for the reverse.
    const byDir = new Map<number, number>();
    for (let e = 0; e < 3 * n; e++) byDir.set(origin(e) * numVerts + head(e), e);
    const twin = new Int32Array(3 * n).fill(-1);
    for (const [key, e] of byDir) {
        if (twin[e] >= 0) continue;
        const r = byDir.get((key % numVerts) * numVerts + Math.floor(key / numVerts));
        if (r === undefined) continue;
        twin[e] = r;
        twin[r] = e;
    }

    const P = new Float64Array(n * 9);
    const N = new Float64Array(n * 3);
    const area = new Float64Array(n);
    const sliver = new Uint8Array(n);
    let minC = Infinity;
    let maxC = -Infinity;
    let maxAbs = 0;
    for (let t = 0; t < n; t++) {
        const o = t * 9;
        for (let k = 0; k < 3; k++) {
            const v = triVerts[t * 3 + k];
            for (let j = 0; j < 3; j++) {
                const c = positions[v * 3 + j];
                P[o + k * 3 + j] = c;
                if (c < minC) minC = c;
                if (c > maxC) maxC = c;
                const ac = Math.abs(c);
                if (ac > maxAbs) maxAbs = ac;
            }
        }
        const ux = P[o + 3] - P[o], uy = P[o + 4] - P[o + 1], uz = P[o + 5] - P[o + 2];
        const vx = P[o + 6] - P[o], vy = P[o + 7] - P[o + 1], vz = P[o + 8] - P[o + 2];
        const nx = uy * vz - uz * vy;
        const ny = uz * vx - ux * vz;
        const nz = ux * vy - uy * vx;
        const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
        const wx = P[o + 6] - P[o + 3], wy = P[o + 7] - P[o + 4], wz = P[o + 8] - P[o + 5];
        const longest = Math.max(ux * ux + uy * uy + uz * uz, vx * vx + vy * vy + vz * vz, wx * wx + wy * wy + wz * wz);
        area[t] = len * 0.5;
        if (!(len > TOLERANCES.sinThetaDegeneracy * longest) || longest === 0) {
            sliver[t] = 1;
            continue;
        }
        N[t * 3] = nx / len; N[t * 3 + 1] = ny / len; N[t * 3 + 2] = nz / len;
    }
    const eps = Math.min(
        Math.max(16 * unitRoundoff * maxAbs, WELD_REL * (maxC - minC)),
        // Below the sag of a curved facet: the soup's chords are each
        // surface's own render deviation (`RenderDeviation.ts`).
        renderDeviationFor(maxC - minC) / 4,
    );

    const region = new Int32Array(n).fill(-1);
    const neighbor = (t: number, k: number): number => {
        const w = twin[t * 3 + k];
        return w < 0 ? -1 : (w - (w % 3)) / 3;
    };
    const onPlane = (u: number, sx: number, sy: number, sz: number, d: number): boolean => {
        const o = u * 9;
        for (let k = 0; k < 3; k++) {
            const dist = P[o + k * 3] * sx + P[o + k * 3 + 1] * sy + P[o + k * 3 + 2] * sz - d;
            if (Math.abs(dist) > eps) return false;
        }
        return true;
    };

    const order: number[] = [];
    for (let t = 0; t < n; t++) if (!sliver[t]) order.push(t);
    order.sort((x, y) => area[y] - area[x]);

    const found: { members: number[]; nx: number; ny: number; nz: number }[] = [];
    const stack: number[] = [];
    for (const seed of order) {
        if (region[seed] >= 0) continue;
        const r = found.length;
        const sx = N[seed * 3], sy = N[seed * 3 + 1], sz = N[seed * 3 + 2];
        const d = (P[seed * 9] * sx + P[seed * 9 + 1] * sy + P[seed * 9 + 2] * sz
            + P[seed * 9 + 3] * sx + P[seed * 9 + 4] * sy + P[seed * 9 + 5] * sz
            + P[seed * 9 + 6] * sx + P[seed * 9 + 7] * sy + P[seed * 9 + 8] * sz) / 3;
        const members = [seed];
        region[seed] = r;
        stack.push(seed);
        while (stack.length) {
            const t = stack.pop()!;
            for (let k = 0; k < 3; k++) {
                const u = neighbor(t, k);
                if (u < 0 || region[u] >= 0 || sliver[u]) continue;
                if (N[u * 3] * sx + N[u * 3 + 1] * sy + N[u * 3 + 2] * sz <= SAME_FACING_DOT) continue;
                if (!onPlane(u, sx, sy, sz, d)) continue;
                region[u] = r;
                members.push(u);
                stack.push(u);
            }
        }
        for (let i = 0; i < members.length; i++) {
            const t = members[i];
            for (let k = 0; k < 3; k++) {
                const u = neighbor(t, k);
                if (u < 0 || !sliver[u] || region[u] >= 0) continue;
                let enclosed = true;
                for (let j = 0; j < 3 && enclosed; j++) {
                    const w = neighbor(u, j);
                    enclosed = w >= 0 && region[w] === r;
                }
                if (enclosed && onPlane(u, sx, sy, sz, d)) {
                    region[u] = r;
                    members.push(u);
                }
            }
        }
        found.push({ members, nx: sx, ny: sy, nz: sz });
    }

    // Each region's boundary cycles: the outline is the one with the
    // largest signed area about the region's normal, the rest are holes,
    // and a region whose cycles do not read that way is left as
    // triangles. The boundary edge after `e` is found by turning about
    // its head through the region's triangles. The vertex
    // pointers follow the merge too: each starts at the first outgoing
    // edge in triangle order, and a region that removes it re-seats it on
    // its first boundary edge from that vertex.
    const regionOf = new Int32Array(n).fill(-1);
    const built = new Uint8Array(3 * n).fill(1);
    const next = new Int32Array(3 * n).fill(-1);
    const vertexEdge = new Int32Array(numVerts).fill(-1);
    for (let t = 0; t < n; t++) {
        for (let k = 0; k < 3; k++) {
            const v = triVerts[t * 3 + k];
            if (vertexEdge[v] < 0) vertexEdge[v] = t * 3 + k;
        }
    }
    const regions: FlatRegionFace[] = [];
    const inRegion = (e: number, r: number) => e >= 0 && region[(e - (e % 3)) / 3] === r;
    const succ = new Map<number, number>();
    const taken = new Set<number>();
    const seen = new Set<number>();
    for (let r = 0; r < found.length; r++) {
        const { members, nx, ny, nz } = found[r];
        if (members.length < 2) continue;
        succ.clear();
        taken.clear();
        seen.clear();
        const boundary: number[] = [];
        let interiorCount = 0;
        for (const t of members) {
            for (let k = 0; k < 3; k++) {
                const e = t * 3 + k;
                if (inRegion(twin[e], r)) interiorCount++;
                else boundary.push(e);
            }
        }
        if (boundary.length < 3) continue;
        const limit = interiorCount + 3;
        const nextInTri = (e: number) => e - (e % 3) + ((e % 3) + 1) % 3;
        const after = (e: number): number => {
            let g = nextInTri(e);
            let steps = 0;
            while (inRegion(twin[g], r)) {
                g = nextInTri(twin[g]);
                if (++steps > limit) return -1;
            }
            return g;
        };
        // The region's angle at the head of boundary edge `e`: its
        // triangles' corners there, turning from `e` to the edge after it.
        // More than a full turn is a region lying over itself (a near-flat
        // sliver folded back along a tangent rim, NIST CTC 02), which as
        // one face has an outline that crosses itself: it is left to the
        // merge, which refuses the fold (`MergeController`).
        const fanTurn = (e: number): number => {
            let sum = 0;
            for (let g = nextInTri(e); ; g = nextInTri(twin[g])) {
                const o = origin(g) * 3, a = head(g) * 3, b = origin(g - (g % 3) + ((g % 3) + 2) % 3) * 3;
                const ux = positions[a] - positions[o], uy = positions[a + 1] - positions[o + 1], uz = positions[a + 2] - positions[o + 2];
                const wx = positions[b] - positions[o], wy = positions[b + 1] - positions[o + 1], wz = positions[b + 2] - positions[o + 2];
                const cx = uy * wz - uz * wy, cy = uz * wx - ux * wz, cz = ux * wy - uy * wx;
                sum += libm.atan2(Math.sqrt(cx * cx + cy * cy + cz * cz), ux * wx + uy * wy + uz * wz);
                if (!inRegion(twin[g], r)) return sum;
            }
        };
        let ok = true;
        for (const e of boundary) {
            const g = after(e);
            if (g < 0 || taken.has(g) || fanTurn(e) > FULL_TURN) { ok = false; break; }
            taken.add(g);
            succ.set(e, g);
        }
        if (!ok) continue;
        const cycles: { start: number; area: number }[] = [];
        for (const e0 of boundary) {
            if (seen.has(e0)) continue;
            let e = e0;
            let ax = 0, ay = 0, az = 0;
            let steps = 0;
            do {
                seen.add(e);
                const p = origin(e) * 3;
                const q = head(e) * 3;
                const px = positions[p], py = positions[p + 1], pz = positions[p + 2];
                const qx = positions[q], qy = positions[q + 1], qz = positions[q + 2];
                ax += (py - qy) * (pz + qz);
                ay += (pz - qz) * (px + qx);
                az += (px - qx) * (py + qy);
                e = succ.get(e)!;
                if (e === undefined || ++steps > boundary.length) { ok = false; break; }
            } while (e !== e0);
            if (!ok) break;
            cycles.push({ start: e0, area: 0.5 * (ax * nx + ay * ny + az * nz) });
        }
        if (!ok) continue;
        let outer = 0;
        for (let i = 1; i < cycles.length; i++) if (cycles[i].area > cycles[outer].area) outer = i;
        const outerArea = cycles[outer].area;
        if (!(outerArea > 0)) continue;
        if (cycles.some((c, i) => i !== outer && c.area > AREA_REL * outerArea)) continue;

        // Commit.
        let first = members[0];
        for (const t of members) if (t < first) first = t;
        const index = regions.length;
        for (const t of members) {
            regionOf[t] = index;
            for (let k = 0; k < 3; k++) built[t * 3 + k] = 0;
        }
        for (const e of boundary) {
            built[e] = 1;
            next[e] = succ.get(e)!;
        }
        for (const e of boundary) {
            const v = origin(e);
            const s = vertexEdge[v];
            if (s >= 0 && !built[s]) vertexEdge[v] = e;
        }
        regions.push({ first, outer: cycles[outer].start, inner: cycles.filter((_, i) => i !== outer).map((c) => c.start) });
    }
    return regions.length > 0 ? { regionOf, regions, built, next, vertexEdge } : null;
}
