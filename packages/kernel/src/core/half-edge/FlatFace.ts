/**
 * FlatFace — whether a face is flat, whatever its surface kind, and the
 * points of a loop traced along its edges (curved ones chorded), for the
 * reads that need a flat face's plane and front.
 *
 * Moved out of `FaceArea.ts` (a lazy chunk) so `KernelQuery` reads the
 * same answer eagerly: a flat end of a thickened vault (a `trimmed-rail`
 * region of two rails in one plane) reported `flat: false` and a surface
 * of `other` while its area was measured as flat.
 * @internal
 */
import { Vector3 } from '../math/linear';
import { pointOnArc } from '../math/ArcMath';
import { planarityBand, scaleFor } from '../math/ScaleRelativeTolerance';
import { getPlanarityRel } from './useExactTopology';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { densifiedLoop, vectorArea2 } from './FaceRegionLoop';
import { hasRails } from './FaceSurface';
import { sampleHalfEdgeUniform, tessellateHalfEdge } from './EdgeTessellation';
import { isEffectivelyPlanar } from './RuledSurface';
import { railPoint } from '../math/RailPairScale';
import { TOLERANCES } from '../math/KernelTolerances';

/** Samples per rail {@link isFlatFace} reads. */
const FLAT_RAIL_SAMPLES = 17;

/**
 * A flat face: what `FaceArea`'s planar route measures and
 * `kernelQuery(…).face(id).flat` reports: a `planar` face, or a face on a rail
 * pair whose two rails lie in one plane, so the surface between them is
 * that plane: a `ruled` or `developable-bezier` face, or a `trimmed-rail`
 * region of such a pair (a Boolean's re-fit of one). Both rails straight
 * on a rail-pair face is `isEffectivelyPlanar`'s case (read off the
 * corners); otherwise the rails are sampled, and every sample must lie
 * within the rail on-surface tolerance of their span from the plane
 * through them. The rail and trimmed routes are wrong on such a face
 * whenever it folds: a D-shaped cap ruled from an arc to a line has
 * rulings that cross, and `∬ |S_u × S_v|` counts the folded part twice
 * (+2.4 % on DeepCAD 0041's 130° cap, as a ruled face and as its re-fit
 * after a Union alike). The flux and the volume, being signed, were right.
 * @internal
 */
export function isFlatFace(mesh: HalfEdgeMesh, face: Face): boolean {
    const s = face.surface;
    if (!s || s.kind === 'planar') return true;
    let walk: Vector3[];
    if (s.kind === 'trimmed-rail') {
        // railA out (`v = 0`), railB back (`v = 1`, paired with railA).
        const u = Array.from({ length: FLAT_RAIL_SAMPLES }, (_, i) => i / (FLAT_RAIL_SAMPLES - 1));
        walk = [...u.map((t) => railPoint(s.rails.railA, t)), ...u.reverse().map((t) => railPoint(s.rails.railB, t))];
    } else {
        if (!hasRails(s)) return false;
        if (isEffectivelyPlanar(mesh, face)) return true;
        if (s.railA.curve.type === 'line' && s.railB.curve.type === 'line') return false;
        if (!s.railA.twin || !s.railB.twin) return false;
        // The rail edges in their walk directions, which run opposite
        // ways round the face: railA out, railB back.
        walk = [
            ...sampleHalfEdgeUniform(s.railA, FLAT_RAIL_SAMPLES, mesh),
            ...sampleHalfEdgeUniform(s.railB, FLAT_RAIL_SAMPLES, mesh),
        ];
    }
    return liesInOnePlane(walk);
}

/** Whether a closed walk lies in one plane: every point within the rail
 * on-surface tolerance of its span from the plane through its mean with
 * Newell's normal. A normal gone wrong only fails the test. */
function liesInOnePlane(walk: readonly Vector3[]): boolean {
    const n = new Vector3();
    const c = new Vector3();
    let span = 0;
    for (let i = 0; i < walk.length; i++) {
        const p = walk[i], q = walk[(i + 1) % walk.length];
        n.x += (p.y - q.y) * (p.z + q.z);
        n.y += (p.z - q.z) * (p.x + q.x);
        n.z += (p.x - q.x) * (p.y + q.y);
        c.add(p);
        span = Math.max(span, p.distanceTo(walk[0]));
    }
    if (!(n.lengthSq() > 0) || !(span > 0)) return false;
    n.normalize();
    c.divideScalar(walk.length);
    const tol = TOLERANCES.railSurfaceIncidenceRel * span;
    return walk.every((p) => Math.abs(p.clone().sub(c).dot(n)) <= tol);
}

/**
 * A loop's points, traced along its edges in walk order: a straight edge
 * gives its start, a curved one its chorded points (end left to the next
 * edge). A circle bounded by one edge gives the points round it; a
 * curve that cannot be evaluated yet gives its start, as a straight edge.
 * @internal
 */
export function loopTrace(mesh: HalfEdgeMesh, edges: readonly HalfEdge[]): Vector3[] {
    const out: Vector3[] = [];
    for (const h of edges) {
        const start = h.twin?.vertex.position;
        if (h.curve.type === 'line') {
            if (start) out.push(start);
            continue;
        }
        let pts: Vector3[];
        try {
            pts = tessellateHalfEdge(h, undefined, mesh);
        } catch {
            // A curve whose evaluator has not loaded (a Bézier from the
            // `./core` entry before `loadKernel()`): its chord. A read
            // never throws.
            pts = [];
        }
        if (pts.length >= 2) for (let i = 0; i < pts.length - 1; i++) out.push(pts[i]);
        else if (start) out.push(start);
    }
    return out;
}

/**
 * Whether `w` is an arc whose middle is off the plane of the flat face
 * `face` (its normal from `normalOf`): no part of the face, wherever its
 * ends are.
 * @internal
 */
export function arcLeavesPlane(w: HalfEdge, face: Face, normalOf: () => Vector3 | null): boolean {
    if (w.curve.type !== 'arc' || !face.outerLoop) return false;
    const n = normalOf();
    if (!n) return false;
    const origin = face.outerLoop.vertex.position;
    const band = planarityBand(Math.max(2 * w.curve.radius, scaleFor([origin, w.vertex.position])), getPlanarityRel());
    return Math.abs(pointOnArc(w.curve, 0.5).sub(origin).dot(n)) > band;
}

/**
 * Whether a loop, as drawn, lies in one plane (the scale-relative planarity band).
 * @internal
 */
export function outlineIsFlat(mesh: HalfEdgeMesh, loop: readonly HalfEdge[]): boolean {
    const pts = densifiedLoop(mesh, loop);
    if (pts.length < 3) return true;
    const n = vectorArea2(pts);
    if (!(n.lengthSq() > 0)) return true;
    n.normalize();
    const o = pts[0];
    const band = planarityBand(scaleFor(pts), getPlanarityRel());
    for (const p of pts) if (Math.abs(p.clone().sub(o).dot(n)) > band) return false;
    return true;
}
