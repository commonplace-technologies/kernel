/**
 * ADR-026 Phase 4c, slice 4c-0 — short curved loops.
 *
 * A face boundary loop normally needs at least three edges: two straight
 * edges between two vertices enclose no area, and one straight self-loop is
 * a point. A CURVED edge changes that. A single full-circle arc on one vertex
 * (the `makeCircleEdge` monogon) bounds a disc; two semicircles on two
 * vertices bound one too, and so does a line closed by an arc (a
 * half-disc). This module is the one place that says which short loops
 * are admissible, and the one place that turns a loop into the polyline
 * a Newell normal / point-in-polygon test can read when its corners cannot
 * (a one-vertex loop has no Newell normal; a two-vertex loop's is zero).
 *
 * Shared by `HalfEdgeMesh.punchHole` / `fillHole` (admission), validator
 * rules 8a / 8c / 8d (admission + densified winding and containment), and
 * `imprintMonogon` (host plane and admissibility).
 */

import { Vector3 } from '../math/linear';
import { facePlanarityBand, scaleFor } from '../math/ScaleRelativeTolerance';
import { FACE_PLANARITY } from '../math/tolerances/halfEdge';
import type { HalfEdge } from './HalfEdgeMesh';
import { SurfaceTrimUnresolved } from './EdgeCurve';
import { tessellateHalfEdge } from './EdgeTessellation';
import { OWN_SIZE_DEVIATION, type ChordDeviation } from './RenderDeviation';

/**
 * Is a closed loop of `edges.length` half-edges long enough to bound a
 * region? Three or more edges always are (the historical rule). One edge
 * is when it is not a line: a straight self-loop is a point, an arc
 * self-loop is a circle. Two edges are when at least one is not a line: a
 * straight digon is a doubled segment, but an arc digon is a lens and a
 * line closed by an arc is a half-disc or a circular segment (a cutter
 * sketched as a semicircle on its diameter).
 *
 * Zero edges is never admissible.
 *
 * @internal
 */
export function isAdmissibleLoopLength(edges: readonly HalfEdge[]): boolean {
    if (edges.length >= 3) return true;
    if (edges.length === 0) return false;
    return edges.some((e) => !!e.curve && e.curve.type !== 'line');
}

/**
 * True when a loop has fewer than three corners, i.e. its corner polygon
 * cannot carry a Newell normal and it has to be read through
 * {@link densifyLoop}.
 *
 * @internal
 */
export function isShortLoop(edges: readonly HalfEdge[]): boolean {
    return edges.length > 0 && edges.length < 3;
}

/**
 * The ordered boundary polyline of a closed loop: every half-edge
 * contributes its interior samples (curved edges only, direction already
 * resolved by {@link tessellateHalfEdge}) and its destination. The closing
 * point is NOT repeated. A self-loop arc yields its full ring.
 *
 * @param edges - The loop's half-edges in `.next` order.
 * @param maxDeviation - Chord budget for curved edges.
 * @internal
 */
export function densifyLoop(
    edges: readonly HalfEdge[],
    maxDeviation: ChordDeviation = OWN_SIZE_DEVIATION,
): Vector3[] {
    const out: Vector3[] = [];
    for (const h of edges) {
        if (h.curve && h.curve.type !== 'line') {
            const s = tessellateHalfEdge(h, maxDeviation);
            // s[0] is the origin, which the previous edge already emitted
            // as its destination (or, for the first edge, the last edge
            // will emit it as ITS destination).
            for (let i = 1; i < s.length; i++) out.push(s[i]);
            if (s.length === 1) out.push(s[0]);
        } else {
            out.push(h.vertex.position.clone());
        }
    }
    return out;
}

/**
 * Newell normal of a closed polyline, taken relative to its first point
 * (the `(y_i − y_j)(z_i + z_j)` form loses digits far from the origin).
 * Not normalized: `|N| = 2 · area`. Returns the zero vector for fewer than
 * three points.
 *
 * @internal
 */
export function newellNormal(points: readonly Vector3[]): Vector3 {
    const n = new Vector3();
    const m = points.length;
    if (m < 3) return n;
    const p0 = points[0];
    for (let i = 0; i < m; i++) {
        const a = points[i];
        const b = points[(i + 1) % m];
        const ax = a.x - p0.x, ay = a.y - p0.y, az = a.z - p0.z;
        const bx = b.x - p0.x, by = b.y - p0.y, bz = b.z - p0.z;
        n.x += (ay - by) * (az + bz);
        n.y += (az - bz) * (ax + bx);
        n.z += (ax - bx) * (ay + by);
    }
    return n;
}

/**
 * A LONGER loop with a curved edge, as its dense boundary (rule 8f reads
 * it so when a short loop is checked against it, as 8d reads the outer
 * loop): its corner polygon cuts each arc at its chord, so a hole beside
 * an arc bulging toward it would test "inside" (a pocket scalloped round
 * its bolt holes, NIST FTC 08). `null` for a straight loop, or one whose
 * surface trim cannot be resolved (rule 15 reports that).
 * @internal
 */
export function curvedLoopRing(edges: readonly HalfEdge[]): Vector3[] | null {
    if (!edges.some((e) => e.curve && e.curve.type !== 'line')) return null;
    try {
        const dense = densifyLoop(edges);
        return dense.length >= 3 ? dense : null;
    } catch (err) {
        if (err instanceof SurfaceTrimUnresolved) return null;
        throw err;
    }
}

/**
 * Validator rule 8e reads a flat face's curved holes as drawn, not by
 * their chords (a wide arc's chord can cross a neighbor the arc never
 * meets: ABC 0007 00077468), when this holds: some inner loop has a curved
 * edge, and every inner loop's drawn boundary is in the outer loop's
 * plane (`inPlane`, given the inner loop's samples). A trim that cannot be
 * evaluated reads as not in the plane.
 * @internal
 */
export function curvedHolesInPlane(
    innerLoops: readonly (readonly HalfEdge[])[],
    inPlane: (points: { position: Vector3 }[]) => boolean,
): boolean {
    if (!innerLoops.some((edges) => edges.some((e) => e.curve && e.curve.type !== 'line'))) return false;
    return innerLoops.every((edges) => {
        try {
            return inPlane(densifyLoop(edges).map((position) => ({ position })));
        } catch (err) {
            if (err instanceof SurfaceTrimUnresolved) return false;
            throw err;
        }
    });
}

/**
 * Validator rule 8d on a FLAT face: the inner loops that do not lie in the
 * outer loop's plane (`inPlane`, given a loop's samples), by index. The
 * containment tests read a hole projected onto the plane, so a hole lifted
 * off its face reads as inside. A face is flat when it is `planar`, or
 * `ruled` with an outer loop whose drawn boundary is in one plane
 * (`outerCurvedFlat`, or every edge a line): a ruling between two points of
 * a plane lies in it. Any other face (a curved wall whose corners are
 * coplanar, a patch) gives none. A developed loop (`skip`) is read by rule
 * 15 instead; a short loop is read through its ring (`rings`), a longer
 * curved one through its dense boundary, a straight one by its corners.
 *
 * An imported part is placed only to within the tolerances its file's edges
 * and corners were given: a hole no farther off the plane (`normal`) than
 * the widest of them (`placed`, read once per model by the caller) lies on it
 * (NIST FTC 11: lettering cut 3.75 microns off its plate, in a file that
 * misses by up to 21). The flatness band comes on top, and is read from the
 * highest and lowest corners of the outer loop, which need not be quite flat
 * either (Thingi10K 295749, 110717: corners in single precision).
 * @internal
 */
export function holesOffFlatFace(
    placed: () => number,
    kind: string,
    outerEdges: readonly HalfEdge[],
    outerCurvedFlat: boolean,
    innerLoops: readonly (readonly HalfEdge[])[],
    rings: readonly (Vector3[] | undefined)[],
    skip: readonly boolean[],
    normal: Vector3,
    inPlane: (points: { position: Vector3 }[]) => boolean,
): number[] {
    const straight = outerEdges.every((e) => !e.curve || e.curve.type === 'line');
    if (kind !== 'planar' && !(kind === 'ruled' && (straight || outerCurvedFlat))) return [];
    const off: number[] = [];
    const at = outerEdges[0].vertex.position, n = normal.clone().normalize();
    innerLoops.forEach((edges, li) => {
        if (skip[li]) return;
        const points = rings[li] ?? curvedLoopRing(edges) ?? edges.map((e) => e.vertex.position);
        if (points.length === 0 || inPlane(points.map((position) => ({ position })))) return;
        const outer = outerEdges.map((e) => e.vertex.position), heights = outer.map((p) => n.dot(p) - n.dot(at));
        const within = placed() + facePlanarityBand(scaleFor([...outer, ...points]), FACE_PLANARITY, FACE_PLANARITY);
        const lo = Math.min(...heights) - within, hi = Math.max(...heights) + within;
        if (!points.every((p) => { const h = n.dot(p) - n.dot(at); return h >= lo && h <= hi; })) off.push(li);
    });
    return off;
}
