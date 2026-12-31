/**
 * Chord caps for the curved edges of a flat face.
 *
 * `halfEdgeToMeshGL` fills a flat holed face with earcut over its loops'
 * chords. A loop that runs closer to another loop of the same face than
 * its chords' sag has chords that cross the other loop's, and earcut
 * over crossing rings covers ground outside the face: ABC-0007 00071830's
 * two disc faces at y = ±9.25 mm, whose hole comes within 0.014 mm of the
 * outer circle, filled twice their area (the outer circle's 71 chords sag
 * 0.028 mm). Every soup consumer read that fill: render, BSP, composer,
 * STL.
 *
 * {@link loopChordCaps} finds the curved edges whose chords, at the
 * converter's deviation, cross another of the same flat
 * face, and halves their deviation until none does. An outline runs that
 * close to itself too: a push that cuts the same disc open from its outer
 * circle to its hole joins both into one loop. A loop that still crosses
 * itself at the finest is not its chords' doing, and gets no cap for it.
 * The converter samples
 * those edges at the capped deviation everywhere it decides a count (the
 * ruled neighbor's grid included), so both faces on the edge still
 * share every sample. A face whose loops do not come that close gets no
 * cap and is tessellated as before.
 *
 * @internal
 */

import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { sampleHalfEdgeUniform, tessellateHalfEdge } from './EdgeTessellation';

/** Halvings of an edge's deviation before giving up (1/64 of it: eight times the samples on an arc). */
const MAX_HALVINGS = 6;

interface LoopSegs {
    /** x1, y1, x2, y2 per segment, in the face's projected plane. */
    readonly xy: number[];
    /** The curved edge each segment samples, or `null` for a straight edge. */
    readonly owner: Array<HalfEdge | null>;
    minX: number; minY: number; maxX: number; maxY: number;
}

/**
 * The deviation caps for `faces`' curved loop edges: half-edge id (both
 * halves of each capped edge) → the deviation to sample it at. Only flat
 * faces {@link mayRunClose} says so of are read; `devOf` is the deviation the
 * converter would use for an edge.
 * @internal
 */
export function loopChordCaps(
    mesh: HalfEdgeMesh,
    faces: Iterable<Face>,
    devOf: (he: HalfEdge) => number,
): Map<string, number> {
    const out = new Map<string, number>();
    for (const face of faces) {
        if (!mayRunClose(mesh, face)) continue;
        const loops = [mesh.getFaceHalfEdges(face), ...face.innerLoops.map((_, li) => mesh.getFaceHalfEdges(face, li))];
        const cap = new Map<HalfEdge, number>();
        for (const loop of loops) for (const he of loop) if (he.curve.type !== 'line') cap.set(he, devOf(he));
        if (cap.size === 0) continue;
        let axis = -1, itself = new Set<HalfEdge>();
        for (let round = 0; round <= MAX_HALVINGS; round++) {
            const pts = loops.map((loop) => loopPoints(loop, cap, mesh));
            if (axis < 0) axis = dropAxis(pts[0]);
            const segs = pts.map((p) => toSegs(p, axis));
            const crossing = crossingEdges(segs);
            itself = new Set(segs.flatMap((s) => [...crossingItself(s)]).filter((he) => !crossing.has(he)));
            if (crossing.size + itself.size === 0 || round === MAX_HALVINGS) break;
            for (const he of [...crossing, ...itself]) cap.set(he, cap.get(he)! / 2);
        }
        for (const [he, d] of cap) {
            if (!(d < devOf(he)) || itself.has(he)) continue;
            out.set(he.id, d);
            if (he.twin) out.set(he.twin.id, d);
        }
    }
    return out;
}

/**
 * Whether the chords of `face`'s loops may cross: a flat face with a hole, or
 * with a curved edge among three or more (two make a lens, which its chords keep).
 * @internal
 */
export function mayRunClose(mesh: HalfEdgeMesh, face: Face): boolean {
    if (face.surface.kind !== 'planar') return false;
    if (face.innerLoops.length > 0) return true;
    const outer = mesh.getFaceHalfEdges(face);
    return outer.length > 2 && outer.some((he) => he.curve.type !== 'line');
}

/** A loop's points as the converter would sample it: each curved edge at its capped count. */
function loopPoints(loop: readonly HalfEdge[], cap: ReadonlyMap<HalfEdge, number>, mesh: HalfEdgeMesh): Array<{ x: number; y: number; z: number; owner: HalfEdge | null }> {
    const out: Array<{ x: number; y: number; z: number; owner: HalfEdge | null }> = [];
    for (const he of loop) {
        const d = cap.get(he);
        const origin = he.twin?.vertex.position ?? he.prev?.vertex.position;
        if (d === undefined || !origin) {
            if (origin) out.push({ x: origin.x, y: origin.y, z: origin.z, owner: null });
            continue;
        }
        const n = Math.max(2, tessellateHalfEdge(he, d, mesh).length);
        const s = sampleHalfEdgeUniform(he, n, mesh);
        for (let i = 0; i < s.length - 1; i++) out.push({ x: s[i].x, y: s[i].y, z: s[i].z, owner: he });
    }
    return out;
}

/** The axis earcut's projection drops: the largest component of the loop's Newell normal (ties to the earlier axis). */
function dropAxis(p: ReadonlyArray<{ x: number; y: number; z: number }>): number {
    let nx = 0, ny = 0, nz = 0;
    for (let i = 0; i < p.length; i++) {
        const a = p[i], b = p[(i + 1) % p.length];
        nx += (a.y - b.y) * (a.z + b.z);
        ny += (a.z - b.z) * (a.x + b.x);
        nz += (a.x - b.x) * (a.y + b.y);
    }
    const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz);
    return ax >= ay && ax >= az ? 0 : ay >= az ? 1 : 2;
}

function toSegs(p: ReadonlyArray<{ x: number; y: number; z: number; owner: HalfEdge | null }>, axis: number): LoopSegs {
    const u = (q: { x: number; y: number; z: number }): number => (axis === 0 ? q.y : q.x);
    const v = (q: { x: number; y: number; z: number }): number => (axis === 2 ? q.y : q.z);
    const segs: LoopSegs = { xy: [], owner: [], minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    for (let i = 0; i < p.length; i++) {
        const a = p[i], b = p[(i + 1) % p.length];
        const x1 = u(a), y1 = v(a);
        segs.xy.push(x1, y1, u(b), v(b));
        // The segment from `a` samples `a`'s edge, unless `a` is a corner
        // that starts a straight edge.
        segs.owner.push(a.owner);
        if (x1 < segs.minX) segs.minX = x1;
        if (x1 > segs.maxX) segs.maxX = x1;
        if (y1 < segs.minY) segs.minY = y1;
        if (y1 > segs.maxY) segs.maxY = y1;
    }
    return segs;
}

/** The curved edges with a chord that properly crosses a chord of another loop. */
function crossingEdges(loops: readonly LoopSegs[]): Set<HalfEdge> {
    const out = new Set<HalfEdge>();
    for (let i = 0; i < loops.length; i++) {
        for (let j = i + 1; j < loops.length; j++) {
            const A = loops[i], B = loops[j];
            if (A.maxX < B.minX || B.maxX < A.minX || A.maxY < B.minY || B.maxY < A.minY) continue;
            for (let a = 0; a < A.owner.length; a++) {
                const ax1 = A.xy[4 * a], ay1 = A.xy[4 * a + 1], ax2 = A.xy[4 * a + 2], ay2 = A.xy[4 * a + 3];
                if (Math.max(ax1, ax2) < B.minX || Math.min(ax1, ax2) > B.maxX || Math.max(ay1, ay2) < B.minY || Math.min(ay1, ay2) > B.maxY) continue;
                for (let b = 0; b < B.owner.length; b++) {
                    const bx1 = B.xy[4 * b], by1 = B.xy[4 * b + 1], bx2 = B.xy[4 * b + 2], by2 = B.xy[4 * b + 3];
                    if (Math.max(ax1, ax2) < Math.min(bx1, bx2) || Math.max(bx1, bx2) < Math.min(ax1, ax2)) continue;
                    if (Math.max(ay1, ay2) < Math.min(by1, by2) || Math.max(by1, by2) < Math.min(ay1, ay2)) continue;
                    if (!properlyCross(ax1, ay1, ax2, ay2, bx1, by1, bx2, by2)) continue;
                    const oa = A.owner[a], ob = B.owner[b];
                    if (oa) out.add(oa);
                    if (ob) out.add(ob);
                }
            }
        }
    }
    return out;
}

/** The curved edges with a chord that properly crosses another of its own loop. */
function crossingItself({ xy, owner }: LoopSegs): Set<HalfEdge> {
    const out = new Set<HalfEdge>();
    const lo = (a: number, k: 0 | 1) => Math.min(xy[4 * a + k], xy[4 * a + 2 + k]), hi = (a: number, k: 0 | 1) => Math.max(xy[4 * a + k], xy[4 * a + 2 + k]);
    // By their least x: a chord meets only those that begin before it ends.
    const order = owner.map((_, a) => a).sort((a, b) => lo(a, 0) - lo(b, 0));
    for (let i = 0; i < order.length; i++) {
        const a = order[i], end = hi(a, 0), y0 = lo(a, 1), y1 = hi(a, 1);
        for (let j = i + 1; j < order.length && lo(order[j], 0) <= end; j++) {
            const b = order[j], [oa, ob] = [owner[a], owner[b]];
            if ((!oa && !ob) || lo(b, 1) > y1 || hi(b, 1) < y0) continue;
            if (!properlyCross(xy[4 * a], xy[4 * a + 1], xy[4 * a + 2], xy[4 * a + 3], xy[4 * b], xy[4 * b + 1], xy[4 * b + 2], xy[4 * b + 3])) continue;
            if (oa) out.add(oa);
            if (ob) out.add(ob);
        }
    }
    return out;
}

/** Whether segments p1p2 and q1q2 cross at a point interior to both (a shared end or a touch is not a crossing). */
function properlyCross(px1: number, py1: number, px2: number, py2: number, qx1: number, qy1: number, qx2: number, qy2: number): boolean {
    const d1 = (px2 - px1) * (qy1 - py1) - (py2 - py1) * (qx1 - px1);
    const d2 = (px2 - px1) * (qy2 - py1) - (py2 - py1) * (qx2 - px1);
    const d3 = (qx2 - qx1) * (py1 - qy1) - (qy2 - qy1) * (px1 - qx1);
    const d4 = (qx2 - qx1) * (py2 - qy1) - (qy2 - qy1) * (px2 - qx1);
    return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}
