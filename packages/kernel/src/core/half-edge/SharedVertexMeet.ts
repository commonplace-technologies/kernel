/**
 * Two faces the commit imprint pairs that share a vertex (see
 * `CommitImprint.vertexIdsOf`) meet there already. They are solved like any
 * other pair only where they meet past it as well:
 *
 * - **crossing** (`crossesPastSharedVertex`): two flat faces of different
 *   planes, sharing one vertex, each reaching across the other's plane (a
 *   fin on a box's upright leaning in through the top face, plan 110 §4.3);
 * - **overlapping** (`overlapsPastSharedVertex`): two flat faces of one
 *   plane covering a common area at a vertex they share (a sheet lying
 *   partly under a box's bottom, one corner of the box on the sheet's
 *   outline; tool soak 2026-12-20, seed 19). The pair is then two faces
 *   lying on each other (`Imprint.imprintOverlap`), each taking the
 *   other's outline.
 *
 * Two faces of a solid that share a corner lie each on one side of the
 * other and cover no common area, and two sheets side by side in a plane
 * touch at the corner only: neither is solved. A curved face is not tried.
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { Vector3 } from '../math/linear';
import { TOLERANCES } from '../math/KernelTolerances';
import { activeWeldTolerance } from './Cutter';
import { flatFaceNormal } from './FaceRegion';
import { faceSize, loopEdges, loopPoints } from './FaceOutlineMeasure';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import * as libm from '../math/fdlibm';

const TAU = 2 * Math.PI;

/**
 * Do the faces with vertex ids `av` and `bv` meet anywhere but at a vertex
 * they share? `true` when they share none.
 * @internal
 */
export function meetPastSharedVertex(
    mesh: HalfEdgeMesh, a: Face, b: Face, av: Set<string>, bv: Set<string>,
): boolean {
    const shared: string[] = [];
    for (const id of av) if (bv.has(id)) shared.push(id);
    if (shared.length === 0) return true;
    return crossesPastSharedVertex(mesh, a, b, shared) || overlapsPastSharedVertex(mesh, a, b, shared);
}

/**
 * Do the flat faces `a` and `b`, which share exactly one vertex, cross
 * past it: each has outline points strictly on both sides of the other's
 * plane? Their planes then meet along a line from the shared vertex that
 * both faces reach across, and the imprint keeps the part of the crossing
 * that is more than the vertex. Two faces that share an edge share two
 * vertices, and are not tried.
 */
function crossesPastSharedVertex(mesh: HalfEdgeMesh, a: Face, b: Face, shared: readonly string[]): boolean {
    if (shared.length !== 1) return false;
    const na = flatFaceNormal(mesh, a);
    const nb = flatFaceNormal(mesh, b);
    if (!na || !nb || na.clone().cross(nb).length() <= TOLERANCES.sinThetaDegeneracy) return false;
    const straddles = (f: Face, host: Face, n: Vector3): boolean => {
        const o = mesh.getFaceVertices(host)[0]?.position;
        if (!o) return false;
        const tol = activeWeldTolerance() * Math.max(1, faceSize(mesh, f), faceSize(mesh, host));
        let above = false, below = false;
        for (const h0 of [f.outerLoop, ...f.innerLoops]) {
            if (!h0) continue;
            const loop: HalfEdge[] = [];
            let h: HalfEdge | null = h0;
            do { loop.push(h!); h = h!.next; } while (h && h !== h0 && loop.length <= mesh.halfEdges.size);
            for (const p of loopPoints(mesh, loop)) {
                const d = p.clone().sub(o).dot(n);
                if (d > tol) above = true;
                else if (d < -tol) below = true;
                if (above && below) return true;
            }
        }
        return false;
    };
    return straddles(a, b, nb) && straddles(b, a, na);
}

/** The direction `h` leaves its start in (its tangent there, read off a short sample). */
function leaving(h: HalfEdge, mesh: HalfEdgeMesh): Vector3 | null {
    const start = h.twin?.vertex.position;
    if (!start) return null;
    const p = h.curve.type === 'line' ? h.vertex.position : sampleHalfEdgeUniform(h, 9, mesh)[1];
    const d = p.clone().sub(start);
    return d.length() > 0 ? d.normalize() : null;
}

/** The direction back along `h` from its end (its reversed tangent there, read off a short sample). */
function arrivingBack(h: HalfEdge, mesh: HalfEdgeMesh): Vector3 | null {
    const end = h.vertex.position;
    const p = h.curve.type === 'line' ? h.twin?.vertex.position : sampleHalfEdgeUniform(h, 9, mesh)[7];
    if (!p) return null;
    const d = p.clone().sub(end);
    return d.length() > 0 ? d.normalize() : null;
}

/**
 * The face's wedges at `v`, each as its two bounding directions: the loop
 * edge leaving `v`, then the one arriving there, read back from `v`. The
 * face lies counterclockwise from the first to the second, about its
 * normal (the outline is wound counterclockwise about it, a hole the
 * other way, so the face is on each loop edge's left).
 */
function wedgesAt(mesh: HalfEdgeMesh, f: Face, v: Vertex): Array<[Vector3, Vector3]> {
    const out: Array<[Vector3, Vector3]> = [];
    for (const h of loopEdges(mesh, f)) {
        if (h.twin?.vertex !== v || !h.prev) continue;
        const from = leaving(h, mesh);
        const back = arrivingBack(h.prev, mesh);
        if (from && back) out.push([from, back]);
    }
    return out;
}

/** The angle from `ref` to `d`, counterclockwise about `n`, in [0, 2π). */
function angleAbout(ref: Vector3, d: Vector3, n: Vector3): number {
    const t = libm.atan2(ref.clone().cross(d).dot(n), ref.dot(d));
    return t < 0 ? t + TAU : t;
}

/**
 * Do the flat faces `a` and `b` lie in one plane and cover a common area
 * at a vertex they share: do their wedges there have an angle in common?
 */
function overlapsPastSharedVertex(mesh: HalfEdgeMesh, a: Face, b: Face, shared: readonly string[]): boolean {
    const na = flatFaceNormal(mesh, a);
    const nb = flatFaceNormal(mesh, b);
    if (!na || !nb || na.clone().cross(nb).length() > TOLERANCES.sinThetaDegeneracy) return false;
    const vs = shared.map((id) => mesh.vertices.get(id)).filter((v): v is Vertex => !!v);
    if (vs.length === 0) return false;
    const o = vs[0].position;
    const tol = activeWeldTolerance() * Math.max(1, faceSize(mesh, a), faceSize(mesh, b));
    for (const v of mesh.getFaceVertices(b, 'all')) if (Math.abs(v.position.clone().sub(o).dot(na)) > tol) return false;
    const margin = TOLERANCES.sinThetaDegeneracy;
    const within = (from: Vector3, span: number, n: Vector3, d: Vector3): boolean => {
        const t = angleAbout(from, d, n);
        return t > margin && t < span - margin;
    };
    for (const v of vs) {
        for (const [aFrom, aBack] of wedgesAt(mesh, a, v)) {
            const aSpan = angleAbout(aFrom, aBack, na);
            for (const [bFrom, bBack] of wedgesAt(mesh, b, v)) {
                const bSpan = angleAbout(bFrom, bBack, nb);
                // The four bounding angles, about `na`: the wedges share an
                // angle exactly when one of the gaps between them does, at
                // its middle.
                const bounds = [0, aSpan, angleAbout(aFrom, bFrom, na), angleAbout(aFrom, bBack, na)].sort((x, y) => x - y);
                for (let i = 0; i < bounds.length; i++) {
                    const hi = i + 1 < bounds.length ? bounds[i + 1] : bounds[0] + TAU;
                    const d = aFrom.clone().applyAxisAngle(na, 0.5 * (bounds[i] + hi));
                    if (within(aFrom, aSpan, na, d) && within(bFrom, bSpan, nb, d)) return true;
                }
            }
        }
    }
    return false;
}
