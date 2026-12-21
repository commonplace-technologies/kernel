/**
 * A corner of one operand of the exact Boolean within the band of a flat
 * face of the other, inside it and clear of its edges, put exactly on that
 * face (ADR-309 stage 2: vertex–face coincidence, decided once). A box's
 * corner pushed 2e-6 into another box's top was cut there: the top took a
 * triangle of seams 5e-6 across, the corner's three faces cuts shorter
 * than the band, which they dropped, and every operation was refused
 * (https://github.com/commonplace-technologies/kernel/issues/742). On
 * the face, the corner is a point touch, as it is at no gap (ADR-110),
 * and an edge with both ends on it lies along the face.
 *
 * The band is the imprint's plus the corner's own and the face's own
 * tolerances, summed (ADR-309 D2). A corner pushed in past the band is put
 * on the face too while every cut its own faces would take lies within
 * `CUT_REACH` bands of it: the imprint keeps no cut that near a corner, so
 * the face took its triangle and the corner's faces took nothing, and the
 * Boolean was refused up to about 1.7 bands in (the lost cap is of the
 * order of the push cubed). A corner moves by at most that and
 * takes the move as its tolerance (ADR-126 D8), so each of its own faces
 * still holds it within the validator's band (D5). Only straight corners
 * on flat faces: a corner whose faces at it are not all flat, or whose
 * edges are not all straight, stays where it is. A corner whose face lies
 * wholly in the band of the other face is left to the coplanar overlap.
 *
 * Each corner put on a face, and each that lies on one exactly, is entered
 * in the Boolean's coincidence record (ADR-309 D1), which the classifier
 * reads instead of asking again (D4).
 *
 * @module
 */
import { Vector3 } from '../math/linear';
import type { Box3 } from '../math/CurveSurfaceSolve';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { overlappingBoxPairs } from '../math/BoxPairs';
import { faceModel } from '../math/CurveSurfaceIntersection';
import { invalidateFaceSimpleCache } from './MeshFaceSimple';
import { largestTolerance, loopTolerance, vertexBand, vertexTolerance } from './TouchBand';
import type { CoincidenceRecord } from '../bsp/CoincidenceRecord';

/** A face's model: the imprint's, read once per Boolean. */
type ModelOf = (mesh: HalfEdgeMesh, f: Face) => ReturnType<typeof faceModel>;
const ownModel: ModelOf = (mesh, f) => faceModel(f, { faces: mesh.faces });

/**
 * How near a corner, in bands, a cut of one of its own faces lies too near
 * it for the imprint to keep: the cut a face's plane makes through a
 * corner pushed in past the band, as far from the corner as the push over
 * the sine of the two faces' angle. Measured on a cube's corner and edge
 * pushed into a box's top: their faces lose the cut up to 2.1 bands from
 * the corner, and both answer from 2.2 on; the rest is margin.
 */
const CUT_REACH = 2.5;

interface FlatFace { face: Face; n: Vector3; d: number; loops: Vector3[][]; tol: number; box: Box3 }

/** A face's straight loops and plane, or null where it is not flat or not straight. */
function flatFaceOf(mesh: HalfEdgeMesh, f: Face, modelOf: ModelOf): FlatFace | null {
    const m = modelOf(mesh, f);
    if (typeof m === 'string' || !m.plane) return null;
    const loops: Vector3[][] = [];
    const hes: HalfEdge[] = [];
    for (const head of [f.outerLoop, ...f.innerLoops]) {
        const loop: Vector3[] = [];
        let h: HalfEdge | null = head;
        for (let k = 0; h && k <= mesh.halfEdges.size; k++) {
            if (h.curve.type !== 'line' || h.paramTrim) return null;
            hes.push(h);
            loop.push(h.vertex.position);
            h = h.next;
            if (h === head) break;
        }
        if (h !== head || loop.length < 3) return null;
        loops.push(loop);
    }
    const lo: [number, number, number] = [Infinity, Infinity, Infinity], hi: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (const p of loops[0]) for (const [i, x] of [p.x, p.y, p.z].entries()) { lo[i] = Math.min(lo[i], x); hi[i] = Math.max(hi[i], x); }
    return { face: f, n: m.plane.n, d: m.plane.d, loops, tol: loopTolerance(hes), box: { lo, hi } };
}

/** Does the box of `f`'s outer loop come within `pad` of the box `lo`–`hi`? */
function reaches(mesh: HalfEdgeMesh, f: Face, lo: readonly number[], hi: readonly number[], pad: number): boolean {
    const flo = [Infinity, Infinity, Infinity], fhi = [-Infinity, -Infinity, -Infinity];
    let h: HalfEdge | null = f.outerLoop;
    for (let k = 0; h && k <= mesh.halfEdges.size; k++) {
        const p = h.vertex.position;
        for (const [i, x] of [p.x, p.y, p.z].entries()) { flo[i] = Math.min(flo[i], x); fhi[i] = Math.max(fhi[i], x); }
        h = h.next;
        if (h === f.outerLoop) break;
    }
    return [0, 1, 2].every((i) => flo[i] <= hi[i] + pad && fhi[i] >= lo[i] - pad);
}

/** The distance from `p` to the segment `a`–`b`. */
function toSegment(p: Vector3, a: Vector3, b: Vector3): number {
    const ab = b.clone().sub(a);
    const len2 = ab.lengthSq();
    const t = len2 > 0 ? Math.min(1, Math.max(0, p.clone().sub(a).dot(ab) / len2)) : 0;
    return p.distanceTo(a.clone().addScaledVector(ab, t));
}

/** Is `q` (on the face's plane) inside the face, by the even–odd rule over its loops? */
function inside(ff: FlatFace, q: Vector3): boolean {
    const ax = Math.abs(ff.n.x), ay = Math.abs(ff.n.y), az = Math.abs(ff.n.z);
    // Drop the axis the normal leans on most.
    const [i, j] = az >= ax && az >= ay ? ['x', 'y'] as const : ay >= ax ? ['x', 'z'] as const : ['y', 'z'] as const;
    let odd = false;
    for (const loop of ff.loops) {
        for (let k = 0, l = loop.length - 1; k < loop.length; l = k++) {
            const p = loop[k], r = loop[l];
            if ((p[j] > q[j]) !== (r[j] > q[j]) && q[i] < ((r[i] - p[i]) * (q[j] - p[j])) / (r[j] - p[j]) + p[i]) odd = !odd;
        }
    }
    return odd;
}

/** The faces at `v` and the far ends of its edges, or null where an edge at it is not straight or a face not flat. */
function cornerOf(mesh: HalfEdgeMesh, v: Vertex, into: ReadonlyMap<Vertex, HalfEdge[]>, modelOf: ModelOf): { faces: Face[]; normals: Vector3[]; ends: Vertex[] } | null {
    const faces = new Set<Face>();
    const normals: Vector3[] = [];
    const ends: Vertex[] = [];
    for (const h of into.get(v) ?? []) {
        if (h.curve.type !== 'line' || h.paramTrim || !h.twin) return null;
        for (const f of [h.face, h.twin.face]) {
            if (!f) continue;
            if (faces.has(f)) continue;
            const m = modelOf(mesh, f);
            if (typeof m === 'string' || !m.plane) return null;
            faces.add(f);
            normals.push(m.plane.n);
        }
        ends.push(h.twin.vertex);
    }
    return ends.length >= 2 ? { faces: [...faces], normals, ends } : null;
}

/**
 * Put each corner of `own` that lies within the band of a flat face of
 * `other` (inside it, clear of its edges) exactly on it (see the module
 * doc), and enter it in `record` on that face, as a corner already
 * exactly on one is. Changes `own` in place; returns the corners moved.
 * @internal
 */
export function snapCornersOntoFaces(own: HalfEdgeMesh, other: HalfEdgeMesh, tol: number, modelOf: ModelOf = ownModel, record?: CoincidenceRecord): number {
    const into = new Map<Vertex, HalfEdge[]>();
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    // The widest vertex band of `own` is at most twice its widest trim tube plus its widest tolerance.
    let tube = 0;
    for (const h of own.halfEdges.values()) {
        const list = into.get(h.vertex);
        if (list) list.push(h); else into.set(h.vertex, [h]);
        const p = h.vertex.position;
        if (p.x < lo[0]) lo[0] = p.x; if (p.x > hi[0]) hi[0] = p.x;
        if (p.y < lo[1]) lo[1] = p.y; if (p.y > hi[1]) hi[1] = p.y;
        if (p.z < lo[2]) lo[2] = p.z; if (p.z > hi[2]) hi[2] = p.z;
        if (h.paramTrim && h.paramTrim.tolerance > tube) tube = h.paramTrim.tolerance;
    }
    const reach = 2 * tube + largestTolerance([own]);
    const widestOther = largestTolerance([other]);
    // Only the faces of `other` that `own`'s box reaches, grown by every band it may need.
    const flats: FlatFace[] = [];
    for (const f of other.faces.values()) {
        const ff = reaches(other, f, lo, hi, CUT_REACH * (tol + reach + widestOther)) ? flatFaceOf(other, f, modelOf) : null;
        if (ff) flats.push(ff);
    }
    if (flats.length === 0) return 0;
    // Only the corners of `own` inside the box of those faces, grown the same way.
    const flo = [Infinity, Infinity, Infinity], fhi = [-Infinity, -Infinity, -Infinity];
    for (const f of flats) for (let i = 0; i < 3; i++) { flo[i] = Math.min(flo[i], f.box.lo[i]); fhi[i] = Math.max(fhi[i], f.box.hi[i]); }
    const pad = CUT_REACH * (tol + reach + widestOther);
    const verts = [...into.keys()].filter((v) => {
        const p = [v.position.x, v.position.y, v.position.z];
        return p.every((x, i) => x >= flo[i] - pad && x <= fhi[i] + pad);
    });
    if (verts.length === 0) return 0;
    const boxes = verts.map((v) => {
        const p = v.position;
        return { lo: [p.x - pad, p.y - pad, p.z - pad], hi: [p.x + pad, p.y + pad, p.z + pad] } as Box3;
    });
    const near = overlappingBoxPairs(boxes, flats.map((f) => f.box), 0);
    const moved = new Set<Vertex>();
    for (const [k, v] of verts.entries()) {
        if (near[k].length === 0) continue;
        let corner: ReturnType<typeof cornerOf> | undefined;
        let best: { q: Vector3; gap: number; face: Face } | null = null;
        for (const j of near[k]) {
            const ff = flats[j];
            const band = tol + vertexBand(v) + ff.tol;
            const off = ff.n.dot(v.position) - ff.d;
            const gap = Math.abs(off);
            // A corner exactly on the face is not moved, only recorded there.
            if (gap > CUT_REACH * band || (gap === 0 && !record)) continue;
            corner ??= cornerOf(own, v, into, modelOf);
            if (!corner) break;
            // Past the band, only a corner pushed in whose every cut would lie too near it to be kept.
            if (gap > band && !(off < 0 && corner.normals.every((m) => gap <= CUT_REACH * band * Math.sqrt(Math.max(0, 1 - m.dot(ff.n) ** 2))))) continue;
            // One of its own faces lying in the band is the coplanar overlap's.
            if (corner.faces.some((g) => own.getFaceHalfEdges(g, 'outer').every((h) => Math.abs(ff.n.dot(h.vertex.position) - ff.d) <= band))) continue;
            const q = v.position.clone().addScaledVector(ff.n, -off);
            if (!inside(ff, q)) continue;
            if (ff.loops.some((loop) => loop.some((p, i) => toSegment(q, p, loop[(i + 1) % loop.length]) <= band))) continue;
            if (!best || gap < best.gap) best = { q, gap, face: ff.face };
        }
        if (!best || !corner) continue;
        record?.placeOnFace(v, best.face);
        if (best.gap === 0) continue;
        v.position.copy(best.q);
        // Its edges' tolerance may cover the move already; a vertex's own is only ever wider than theirs.
        if (best.gap > vertexTolerance(v)) v.tol = best.gap;
        // Its faces were flat; a flat face read by its rails is now a twisted ruled one, which a
        // tolerant edge may not border: such a face is a plane, holding the corner within its tolerance.
        for (const g of corner.faces) {
            if (g.surface.kind !== 'planar' && own.getFaceHalfEdges(g, 'all').some((h) => h.tol !== undefined)) g.surface = { kind: 'planar' };
        }
        moved.add(v);
    }
    if (moved.size > 0) reindex(own, moved);
    return moved.size;
}

/**
 * {@link snapCornersOntoFaces} both ways: `a`'s corners onto `b`'s faces,
 * then `b`'s onto `a`'s, each entered in `record`. `models` holds each
 * face's model as the caller read it; a face of `a` is read again once its
 * corners moved. Returns the corners moved.
 * @internal
 */
export function snapCornersBothWays(a: HalfEdgeMesh, b: HalfEdgeMesh, tol: number, models: Map<Face, ReturnType<typeof faceModel>>, record?: CoincidenceRecord): number {
    const modelOf: ModelOf = (mesh, f) => models.get(f) ?? faceModel(f, { faces: mesh.faces });
    const movedA = snapCornersOntoFaces(a, b, tol, modelOf, record);
    if (movedA > 0) for (const f of a.faces.values()) models.delete(f);
    return movedA + snapCornersOntoFaces(b, a, tol, modelOf, record);
}

/** Re-index what the moves touched. */
function reindex(mesh: HalfEdgeMesh, moved: ReadonlySet<Vertex>): void {
    const faces = new Set<Face>();
    for (const h of mesh.halfEdges.values()) {
        if (!h.twin) continue;
        const start = h.twin.vertex, end = h.vertex;
        if (!moved.has(start) && !moved.has(end)) continue;
        mesh.spatialIndex.update({ id: h.id, position: start.position, type: 'edge', start: start.position, end: end.position });
        if (h.face) faces.add(h.face);
    }
    for (const v of moved) mesh.spatialIndex.update({ id: v.id, position: v.position, type: 'vertex' });
    for (const f of faces) {
        invalidateFaceSimpleCache(mesh, f);
        mesh.reindexFace(f);
    }
}

