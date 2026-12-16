/**
 * ADR-126: how far an imported flat face stands off flat. A face read from
 * a STEP file is flat only to its edges' and vertices' tolerance (ABC 0007
 * 00070288: a floor with a corner 1e-7 off its plane, a chamfer with one
 * 2e-8 off, beside edges of tolerance 3e-8..1.7e-6). Point containment
 * reads such a face with a band that wide, and a cut whose end is solved
 * on its plane meets its edges that far off.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { newellNormal } from './ShortCurvedLoop';
import { loopTolerance, vertexTolerance } from './TouchBand';

/**
 * The most, in welds, a flat face's corners may stand off its plane and
 * still be read as flat to that much.
 * @internal
 */
export const FLATNESS_CAP_WELDS = 64;

/**
 * How many planarity bands an imported flat face with no tolerance on
 * record may stand off flat and still be read as flat to that much.
 * @internal
 */
export const UNFLAT_CAP_BANDS = 16;

/**
 * The containment band of a flat face with a tolerant edge or vertex: the
 * loop's largest entity tolerance, and, since the plane is read through
 * one corner, each corner's distance off it plus its own tolerance. A face
 * whose loop holds no tolerance is widened only when its corners stand off
 * its plane past `band` (an imported face flat only to 4e-8 with none on
 * record, ABC 00064735), by at most {@link UNFLAT_CAP_BANDS} bands; a face
 * the host made lies within `band` and stays exact. 0 when not widened.
 * @internal
 */
export function looseFaceBand(halfEdges: readonly HalfEdge[], verts: readonly Vertex[], planePoint: Vector3, normal: Vector3, band: number): number {
    let loose = loopTolerance(halfEdges);
    for (const v of verts) loose = Math.max(loose, vertexTolerance(v));
    let off = 0;
    for (const v of verts) off = Math.max(off, vertexTolerance(v) + Math.abs(v.position.clone().sub(planePoint).dot(normal)));
    if (loose > 0) return Math.max(loose, off);
    return off > band && off <= UNFLAT_CAP_BANDS * band ? off : 0;
}

/**
 * How far a flat face's outer corners stand off the plane `pl` a cut on it
 * was solved on, capped at {@link FLATNESS_CAP_WELDS} welds so a face that
 * is not flat is not read as one.
 * @internal
 */
export function cornersOffPlane(mesh: HalfEdgeMesh, face: Face, pl: { n: Vector3; d: number }, tol: number): number {
    let off = 0;
    for (const v of mesh.getFaceVertices(face, 'outer')) off = Math.max(off, Math.abs(pl.n.dot(v.position) - pl.d));
    return Math.min(FLATNESS_CAP_WELDS * tol, off);
}

/**
 * How far a planar face's outline stands off its own (Newell) plane; 0 for
 * a face that is not planar, or that stands off by more than
 * {@link FLATNESS_CAP_WELDS} welds.
 * @internal
 */
export function outlineFlatness(mesh: HalfEdgeMesh, face: Face | null, tol: number): number {
    if (!face || face.surface.kind !== 'planar') return 0;
    // The plane rule 35 reads (`ToleranceTighten.flatFacePlane`, not
    // imported: it would close an import cycle through Imprint).
    const outline: Vector3[] = [];
    for (const h of mesh.getFaceHalfEdges(face, 'outer')) {
        outline.push(...(h.curve.type === 'line' ? [h.vertex.position] : sampleHalfEdgeUniform(h, 8, mesh).slice(1)));
    }
    if (outline.length < 3) return 0;
    const n = newellNormal(outline);
    const len = n.length();
    if (!(len > 0) || !Number.isFinite(len)) return 0;
    n.divideScalar(len);
    const c = new Vector3();
    for (const q of outline) c.add(q);
    c.divideScalar(outline.length);
    let w = 0;
    for (const q of outline) w = Math.max(w, Math.abs(q.clone().sub(c).dot(n)));
    return w <= FLATNESS_CAP_WELDS * tol ? w : 0;
}
