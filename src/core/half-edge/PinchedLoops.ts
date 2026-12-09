/**
 * Validator rule 32 — a pinched face.
 *
 * Since ADR-109 phase 4 a face's loops follow the vertex ring: at each
 * vertex, `h.next` is the next threaded half-edge after `h.twin` in the
 * ring. A loop that passes through one vertex twice is then the boundary
 * walk of a region whose closure touches itself there. That is right in
 * two cases and wrong in one:
 *
 * - **A hole touching the outline at a vertex.** A Boolean's coplanar
 *   merge leaves this whenever two fragments that share an edge also share
 *   a corner, and a closed triangle drawn from a corner of a face leaves it
 *   in the face around the triangle. The outline and the hole's ring are
 *   one loop through the corner twice. The region is one piece, and no
 *   other walk of the ring describes it: two loops sharing the vertex
 *   would break rule 25.
 * - **Two holes meeting at a corner**: their rings are one inner loop
 *   through the corner twice, both parts wound as holes.
 * - **Two regions joined only at a corner** (a box top and a triangle
 *   hanging off its corner threaded into one loop; a face closed
 *   over an opening that runs from a top face down a tunnel wall): the
 *   face is two pieces, or one piece folded through a vertex.
 *   ADR-110 ruling 5 keeps two fans that meet only at a vertex apart; this is what
 *   the rule reports. Rule 13 does not see it, because there is no twin
 *   pair.
 *
 * So a loop is cut at its repeated vertices into vertex-simple parts (a
 * part of two vertices is an edge run out and back, which rule 13 and
 * `faceHasDoubleSidedEdge` speak for, and a part of no area bounds
 * nothing; both are skipped). Each other part is read against the face's
 * normal. The loop is a pinched face when a part leaves the plane of the
 * face's outline, when a hole's ring holds a part wound as an outline, or
 * when an outer loop holds more than one part wound as an outline, or a
 * hole that is not inside its outline.
 *
 * Only straight-edged `planar` and `ruled` faces are read: a curved face
 * carries legitimate repeats (a closed band's seam, a decal's rim vertex
 * on its wall's loop) and has no single plane to read windings against.
 *
 * Loaded off the first-paint path; `PinchedLoopsCore.ts` is the eager seam.
 *
 * @module
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { flatFaceNormal } from './FaceRegion';
import { TOLERANCES } from '../math/KernelTolerances';
import { planarityBand, scaleFor } from '../math/ScaleRelativeTolerance';
import { getPlanarityRel } from './useExactTopology';
import { pointInLoop2D, type Point2D } from './PointInLoop2D';
import { registerPinchedLoopsImpl, type PinchedLoopsImpl } from './PinchedLoopsCore';

/**
 * Why a loop through a vertex twice is a pinched face.
 * @internal
 */
export type PinchReason =
    | 'face-not-flat'
    | 'part-off-plane'
    | 'two-outlines'
    | 'outline-in-hole'
    | 'hole-outside-outline';

/**
 * One pinched loop.
 * @internal
 */
export interface PinchFinding {
    face: Face;
    /** A vertex the loop passes through twice. */
    vertexId: string;
    loop: 'outer' | 'inner';
    reason: PinchReason;
}

/** Twice the vector area of a closed polygon. */
function vectorArea2(points: readonly Vector3[]): Vector3 {
    const n = new Vector3();
    const p0 = points[0];
    for (let i = 0; i < points.length; i++) {
        const a = points[i];
        const b = points[(i + 1) % points.length];
        const ax = a.x - p0.x, ay = a.y - p0.y, az = a.z - p0.z;
        const bx = b.x - p0.x, by = b.y - p0.y, bz = b.z - p0.z;
        n.x += ay * bz - az * by;
        n.y += az * bx - ax * bz;
        n.z += ax * by - ay * bx;
    }
    return n;
}

/**
 * Cuts a closed vertex walk into vertex-simple parts: walking it, a
 * vertex met again closes the part since its first visit. Each part is a
 * list of its vertices in walk order.
 */
function simpleParts(walk: readonly Vertex[]): Vertex[][] {
    const out: Vertex[][] = [];
    const stack: Vertex[] = [];
    const at = new Map<Vertex, number>();
    for (const v of walk) {
        const k = at.get(v);
        if (k === undefined) {
            at.set(v, stack.length);
            stack.push(v);
            continue;
        }
        const part = stack.splice(k + 1);
        part.unshift(v);
        for (let i = 1; i < part.length; i++) at.delete(part[i]);
        out.push(part);
    }
    if (stack.length > 0) out.push(stack);
    return out;
}

/** The loop's half-edges (bounded), or `null` when it does not close. */
function loopOf(mesh: HalfEdgeMesh, start: HalfEdge): HalfEdge[] | null {
    const out: HalfEdge[] = [];
    let h: HalfEdge | null = start;
    const bound = mesh.halfEdges.size;
    do {
        out.push(h);
        h = h.next;
        if (!h || out.length > bound) return null;
    } while (h !== start);
    return out;
}

/** The unit normal of a polygon's vector area, or `null` when it has none. */
function unitNormal(points: readonly Vector3[]): Vector3 | null {
    if (points.length < 3) return null;
    const a = vectorArea2(points);
    const len = a.length();
    return len > 0 && Number.isFinite(len) ? a.divideScalar(len) : null;
}

/**
 * The face's normal: its flat normal where the kernel calls it flat, else
 * the vector area of its outer loop's corners. A Boolean's merged face is
 * flat only to the merge's sag budget, which is coarser than the planarity
 * test; its parts are still read against one direction.
 */
function faceNormal(mesh: HalfEdgeMesh, face: Face): Vector3 | null {
    const flat = flatFaceNormal(mesh, face);
    if (flat) return flat;
    const outer = face.outerLoop ? loopOf(mesh, face.outerLoop) : null;
    return outer ? unitNormal(outer.map((h) => h.vertex.position)) : null;
}

/** In-plane coordinates about `n`, for the point test. */
function planeBasis(n: Vector3): [Vector3, Vector3] {
    const ref = Math.abs(n.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
    const u = new Vector3().crossVectors(n, ref).normalize();
    return [u, new Vector3().crossVectors(n, u)];
}

/**
 * Reads a closed vertex walk that passes through a vertex twice (module
 * doc): `null` when it is an outline with holes touching it (an outer
 * loop) or holes meeting at corners (a hole's ring), else why it is a
 * pinched face. `normal` is the face's; `outline` is the outer loop's
 * corners, the plane a hole's ring must lie in (unused for an outer loop,
 * whose own outline part gives the plane).
 * @internal
 */
export function classifyPinchedWalk(
    walk: readonly Vertex[],
    normal: Vector3 | null,
    which: 'outer' | 'inner',
    outline?: readonly Vector3[],
): PinchReason | null {
    if (!normal) return 'face-not-flat';
    const outlines: { verts: Vertex[]; pts: Vector3[]; s: number }[] = [];
    const holes: { verts: Vertex[]; pts: Vector3[]; s: number }[] = [];
    for (const verts of simpleParts(walk)) {
        // An edge run out and back (two vertices) bounds nothing.
        if (verts.length < 3) continue;
        const pts = verts.map((v) => v.position);
        const a = vectorArea2(pts);
        const ext = scaleFor(pts);
        // Nor does a part of no area (a needle the loop runs round): it
        // has no winding to read.
        if (!(a.length() > TOLERANCES.facePlanarity * ext * ext)) continue;
        const s = a.dot(normal);
        (s > 0 ? outlines : holes).push({ verts, pts, s });
    }
    // Every part lies in the plane of the face's outline (the outer loop's
    // largest part wound with the face, or the outer loop for a hole's
    // ring), to the outline's own spread off that plane (a Boolean's merged
    // face is flat only to the merge's sag budget) or the kernel's
    // planarity band.
    const largest = outlines.reduce<(typeof outlines)[number] | null>((b, p) => (!b || p.s > b.s ? p : b), null);
    const ref = which === 'outer' ? largest?.pts : outline;
    if (!ref || ref.length === 0) return which === 'outer' && holes.length === 0 ? null : 'face-not-flat';
    const c = new Vector3();
    for (const p of ref) c.add(p);
    c.divideScalar(ref.length);
    const off = (p: Vector3) =>
        Math.abs(normal.x * (p.x - c.x) + normal.y * (p.y - c.y) + normal.z * (p.z - c.z));
    let band = planarityBand(scaleFor(ref), getPlanarityRel());
    for (const p of ref) band = Math.max(band, off(p));
    for (const part of [...outlines, ...holes]) {
        for (const p of part.pts) if (off(p) > band) return 'part-off-plane';
    }
    if (which === 'inner' && outlines.length > 0) return 'outline-in-hole';
    if (which === 'outer' && outlines.length > 1) return 'two-outlines';

    if (which === 'outer' && outlines.length === 1 && holes.length > 0) {
        const [u, v] = planeBasis(normal);
        const poly: Point2D[] = outlines[0].pts.map((p) => [p.dot(u), p.dot(v)]);
        const onOutline = new Set(outlines[0].verts);
        for (const hole of holes) {
            const probe = hole.verts.find((x) => !onOutline.has(x));
            if (!probe || !pointInLoop2D(probe.position.dot(u), probe.position.dot(v), poly)) {
                return 'hole-outside-outline';
            }
        }
    }
    return null;
}

/**
 * Would a new face whose outer loop is `path` be a pinched face? `null`
 * when `path` passes through no vertex twice, or does so as an outline
 * with holes touching it. Read by `detectFace` before it closes a loop.
 * @internal
 */
export function candidateLoopPinch(path: readonly HalfEdge[]): PinchReason | null {
    if (path.some((h) => h.curve.type !== 'line')) return null;
    const walk = path.map((h) => h.vertex);
    if (new Set(walk).size === walk.length) return null;
    return classifyPinchedWalk(walk, unitNormal(walk.map((v) => v.position)), 'outer');
}

/**
 * Every pinched loop of the mesh's straight-edged flat and ruled faces
 * (module doc). O(H): a loop is cut into parts only when it repeats a
 * vertex.
 * @internal
 */
export function findPinchedLoops(mesh: HalfEdgeMesh): PinchFinding[] {
    const findings: PinchFinding[] = [];
    // One stamp per loop, so a loop with no repeat costs one map write per
    // half-edge and no allocation.
    const stamp = new Map<Vertex, number>();
    let loopId = 0;
    for (const face of mesh.faces.values()) {
        if (face.surface.kind !== 'planar' && face.surface.kind !== 'ruled') continue;
        let normal: Vector3 | null | undefined;
        for (let li = -1; li < face.innerLoops.length; li++) {
            const root = li < 0 ? face.outerLoop : face.innerLoops[li];
            if (!root) continue;
            const id = ++loopId;
            let repeat: Vertex | null = null;
            let straight = true;
            let h: HalfEdge = root;
            let steps = 0;
            do {
                if (h.curve.type !== 'line') { straight = false; break; }
                if (stamp.get(h.vertex) === id) repeat ??= h.vertex;
                else stamp.set(h.vertex, id);
                if (!h.next) break;
                h = h.next;
            } while (h !== root && ++steps <= mesh.halfEdges.size);
            if (!straight || !repeat) continue;
            const loop = loopOf(mesh, root);
            if (!loop) continue; // rule 2 reports it
            const which = li < 0 ? 'outer' : 'inner';
            if (normal === undefined) normal = faceNormal(mesh, face);
            const outline = which === 'inner' && face.outerLoop
                ? loopOf(mesh, face.outerLoop)?.map((x) => x.vertex.position)
                : undefined;
            const reason = classifyPinchedWalk(loop.map((x) => x.vertex), normal, which, outline);
            if (reason) findings.push({ face, vertexId: repeat.id, loop: which, reason });
        }
    }
    return findings;
}

/**
 * Rule 32's messages, one per pinched loop.
 * @internal
 */
export function checkPinchedLoops(mesh: HalfEdgeMesh): string[] {
    return findPinchedLoops(mesh).map((f) =>
        `Face ${f.face.id}: a loop passes through vertex ${f.vertexId} twice (a pinched face: ${f.reason})`);
}

/**
 * What this module registers with `PinchedLoopsCore`.
 * @internal
 */
export const PINCHED_LOOPS_IMPL: PinchedLoopsImpl = { checkPinchedLoops, candidateLoopPinch };

registerPinchedLoopsImpl(PINCHED_LOOPS_IMPL);
