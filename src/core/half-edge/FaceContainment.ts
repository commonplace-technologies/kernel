/**
 * Where a point lies in a face, for the imprint: a flat or rail face read
 * through its trimmed outline (`PointLocation`), a grid-kind face in its
 * surface's `(u, v)`.
 *
 * @module
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { pointInFaceTrimmedTriState, prepareFaceTrimmedTriState } from './PointLocation';
import { isGridSurface } from '../math/GridSurface';
import { gridPatchImplOrNull } from './TrimmedPatchCore';
import { calculateNewellVector } from './MeshNormals';
import { degenerateLoopAreaFloorSq, PATH_NORMAL_AREA_CALIBRATION } from './DegenerateLoopFloor';

/**
 * Where `p` is in `f`: {@link pointInFaceTrimmedTriState}, but a grid-kind
 * face (whose loop is its domain's boundary, not a flat polygon) is read
 * in its surface's `(u, v)`, as a `trimmed-patch` face is.
 * @internal
 */
export function containment(mesh: HalfEdgeMesh, p: Vector3, f: Face): 'inside' | 'outside' | 'indeterminate' {
    if (isGridSurface(f.surface)) return gridPatchImplOrNull()?.contains(f, p) ?? 'indeterminate';
    return pointInFaceTrimmedTriState(mesh, p, f);
}

/**
 * {@link containment} for many points of an unchanging face.
 * @internal
 */
export function preparedContainment(mesh: HalfEdgeMesh, f: Face): (p: Vector3) => 'inside' | 'outside' | 'indeterminate' {
    if (isGridSurface(f.surface)) {
        const impl = gridPatchImplOrNull();
        return impl ? impl.prepareContains(f) : () => 'indeterminate';
    }
    return prepareFaceTrimmedTriState(mesh, f);
}

/**
 * `p` on the plane {@link containment} reads a flat face on: through its
 * outer loop's first corner, square to the loop's Newell normal. That test
 * refuses a point off that plane by more than its band, and an imported
 * face's corners can lie on a plane tilted off the face's own surface
 * (ABC 0007 00077510: a cut's middle on the surface read as outside 3.6e-7
 * off the corners' plane, and skipped). `p` itself where the loop's
 * corners span no plane.
 * @internal
 */
export function ontoLoopPlane(mesh: HalfEdgeMesh, face: Face, p: Vector3): Vector3 {
    return loopPlaneProjection(mesh, face)(p);
}

/** {@link ontoLoopPlane} for many points of an unchanging face: its loop's plane read once. */
function loopPlaneProjection(mesh: HalfEdgeMesh, face: Face): (p: Vector3) => Vector3 {
    const verts = mesh.getFaceVertices(face, 'outer');
    if (verts.length < 3) return (p) => p;
    // Corners spanning no area (all on one line: a half ring's flat cap,
    // its arcs ending on its cut line, DeepCAD 0047-00473397) have a Newell
    // vector of rounding noise pointing anywhere: the floor
    // `computePathNormal` gives up at.
    const n = new Vector3().copy(calculateNewellVector(mesh, verts));
    if (!(n.lengthSq() >= degenerateLoopAreaFloorSq(verts.map((v) => v.position), PATH_NORMAL_AREA_CALIBRATION))) return (p) => p;
    n.normalize();
    const o = verts[0].position.clone();
    return (p) => p.clone().addScaledVector(n, -p.clone().sub(o).dot(n));
}

/**
 * {@link preparedContainment} for points that lie on the face's own
 * surface (a curve solved on it): a `planar` face's read at the point's
 * foot on the plane its corners are read on ({@link ontoLoopPlane}), so a
 * face flat only to more than the containment band, whose corners stand
 * off its surface's plane (an imported facet of a bent sweep, IFC
 * bsplinepathextrusion-facet: 1e-7 off on a 3 cm face), does not read a
 * cut across it as leaving it and coming back, again and again.
 * @internal
 */
export function preparedContainmentOnSurface(mesh: HalfEdgeMesh, f: Face): (p: Vector3) => 'inside' | 'outside' | 'indeterminate' {
    const inFace = preparedContainment(mesh, f);
    if (f.surface.kind !== 'planar') return inFace;
    const onto = loopPlaneProjection(mesh, f);
    return (p) => inFace(onto(p));
}
