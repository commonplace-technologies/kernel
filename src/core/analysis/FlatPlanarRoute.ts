/**
 * Which faces the flat pattern may lay on the page as one exact flat
 * sheet, and within what band (a review follow-up).
 *
 * Laying a face's boundary on a plane is exact only if the face is flat.
 * A face DECLARED planar keeps the kernel's tolerant 1% band (an imported
 * plane's drift); any other kind (a ruled quad, a flat patch) must be
 * flat within the face-planarity tolerance, or a quad with one corner
 * lifted (a hypar, no flat development) comes back as an exact flat sheet.
 *
 * A rail-pair face also asks the developability verdict Buildability
 * reads (follow-up 2), so a face within the band but twisted past that
 * verdict is strips in both, never an exact sheet here and "twisted" there.
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { sampleHalfEdgeUniform, tessellateHalfEdge } from '../half-edge/EdgeTessellation';
import { MAX_BOUNDARY_WALK_STEPS } from '../half-edge/FaceBounds';
import { getPlanarityRel } from '../half-edge/useExactTopology';
import { hasRails } from '../half-edge/FaceSurface';
import { contextLinearTolerance, FACE_PLANARITY_REL, LINEAR_REL } from '../math/ScaleRelativeTolerance';
import { isDevelopable } from './Developability';

/** Is `face` (or, for a patch on a host, its host) of the `planar` kind? */
function declaredPlanar(mesh: HalfEdgeMesh, face: Face): boolean {
    const s = face.surface;
    if (s.kind === 'host-patch') return mesh.faces.get(s.hostFaceId)?.surface.kind === 'planar';
    return s.kind === 'planar';
}

/**
 * The relative planarity band `flattenPlanarFace` reads for `face`.
 * @internal
 */
export function planarRouteRel(mesh: HalfEdgeMesh, face: Face): number {
    return declaredPlanar(mesh, face) ? getPlanarityRel() : FACE_PLANARITY_REL;
}

/**
 * May `face` (not a patch) take the planar route at all? A rail-pair face
 * only when it is developable by the verdict Buildability reads.
 * @internal
 */
export function mayLieFlat(face: Face): boolean {
    return !hasRails(face.surface) || isDevelopable(face);
}

/** Samples along each curved edge when a face not declared planar is tested flat. */
const CURVED_EDGE_SAMPLES = 33;
/** A curved edge drawn with fewer chord points than this hides its bow from `flattenPlanarFace`. */
const FEW_CHORD_POINTS = 4;

/**
 * Is every boundary loop of `face` within the model's linear tolerance
 * (`LINEAR_REL` of its box's diagonal) of one plane, read along its
 * curved edges at {@link CURVED_EDGE_SAMPLES} points each?
 * `flattenPlanarFace` tests the loops it lays out, sampled to the pattern's
 * chord budget (`deviation`); a nearly straight rim is then one chord, and
 * a curved face (a Developable Brush chain's thin cone tip, its rim 3 mm
 * off the plane of its corners) passes as a flat sheet whose page area is
 * not the face's. So the dense read is taken only when some curved edge
 * is drawn with fewer than {@link FEW_CHORD_POINTS} points: otherwise the
 * chord-budget test has already seen the bow. A face declared planar is
 * not asked (it keeps its own band).
 * @internal
 */
export function curvedBoundaryLiesFlat(mesh: HalfEdgeMesh, face: Face, deviation: number): boolean {
    if (declaredPlanar(mesh, face)) return true;
    const coarse = [face.outerLoop, ...(face.innerLoops ?? [])].some((start) => {
        if (!start) return false;
        let h = start, steps = 0;
        do {
            if (h.curve.type !== 'line' && tessellateHalfEdge(h, deviation, mesh).length < FEW_CHORD_POINTS) return true;
            if (!h.next || ++steps > MAX_BOUNDARY_WALK_STEPS) return false;
            h = h.next;
        } while (h !== start);
        return false;
    });
    if (!coarse) return true;
    const pts: Vector3[] = [];
    for (const start of [face.outerLoop, ...(face.innerLoops ?? [])]) {
        if (!start) continue;
        let h = start, steps = 0;
        do {
            if (h.curve.type === 'line') pts.push(h.vertex.position.clone());
            else pts.push(...sampleHalfEdgeUniform(h, CURVED_EDGE_SAMPLES, mesh).slice(1));
            if (!h.next || ++steps > MAX_BOUNDARY_WALK_STEPS) return false;
            h = h.next;
        } while (h !== start);
    }
    if (pts.length < 3) return false;
    const normal = new Vector3(), centroid = new Vector3();
    for (let i = 0; i < pts.length; i++) {
        const a = pts[i], b = pts[(i + 1) % pts.length];
        normal.x += (a.y - b.y) * (a.z + b.z);
        normal.y += (a.z - b.z) * (a.x + b.x);
        normal.z += (a.x - b.x) * (a.y + b.y);
        centroid.add(a);
    }
    centroid.divideScalar(pts.length);
    if (!(normal.length() > 0)) return false;
    normal.normalize();
    // Within the model's linear tolerance of one plane, the face is flat
    // at the kernel's own resolution: laid flat, no length on it moves
    // by more than that.
    const { min, max } = mesh.vertexBounds();
    const band = contextLinearTolerance(min.x <= max.x ? min.distanceTo(max) : 0, LINEAR_REL);
    const d0 = normal.dot(centroid);
    return pts.every((p) => Math.abs(normal.dot(p) - d0) <= band);
}
