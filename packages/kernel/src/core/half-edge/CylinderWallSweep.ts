/**
 * The push of a curved wall that lies on a right circular cylinder
 * (`Face.recognized`, ADR-134 D5) but is held as a NURBS patch, along the
 * wall's own normals.
 *
 * A freeform face is pushed by a rigid shift, carved by the solid its
 * shift sweeps (`freeformSweep`) or moved with walls (`pushPatch`). A wall
 * that wraps past a half turn folds back over itself along any shift
 * square to its axis: some of it faces along the shift and some against,
 * so no sweep of it is a solid (ABC 00066670: a rod's wall of three
 * quarters of a turn, a rational NURBS patch whose top rim runs over the
 * patch beside it). A cylinder held as a `ruled` or `trimmed-rail` face is
 * carved there by its concentric offset (`concentricWallPrism`); a patch
 * on a cylinder is pushed here the same way, in (carved) and out (joined).
 *
 * The region is between the wall and its image under the scale across the
 * axis that takes the radius `r` to the pushed radius: the scale is
 * affine, so the image of every control point is the image's control
 * point and every curve and surface of the copy is exact
 * (`carryGeometryWithVertices`). Each side wall is the ruled face between
 * an edge and its image, whose rulings are the radial lines the scale
 * moves each point along.
 * @internal
 */
import { Matrix4, Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { edgeCurveFromJSON, edgeCurveToJSON } from './EdgeCurve';
import { faceSurfaceFromJSON, faceSurfaceToJSON, makeQuadRuledSurface } from './FaceSurface';
import { setEdgeCurve } from './RadialRingCore';
import { faceFillTriangles } from './FaceFillTriangles';
import { closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { reverseParamTrim } from './ParametricTrim';
import { computeSignedVolume } from './MeshValidator';
import { carryGeometryWithVertices } from './CarryTransform';
import { recognizedDistance, recognizedFits, type RecognizedSurface } from './RecognizedSurface';
import { gridSurfaceEval, projectToGrid } from '../math/GridSurface';
import { carriedWall, copyLoopUp, flippedSurface, loneFace } from './FreeformShift';
import { newellNormal } from './ShortCurvedLoop';
import { APPROXIMATION_REL } from '../math/tolerances/basis';
import { SHIFT_FOLD_AREA_REL } from '../math/tolerances/halfEdge';
import { toleranceContext } from '../ToleranceContext';

/** The edge kinds whose image under an affine map is the map of their control points, or of their two surfaces'. */
const MAPPED = new Set(['line', 'arc', 'ellipse', 'bezier-cubic', 'rational-bezier-cubic', 'bezier-general', 'rational-bezier-general', 'patch-intersection']);

/**
 * The cylinder a NURBS-held wall lies on, and whether its outward normals
 * point away from the axis (a rod's wall) or toward it (a bore's); `null`
 * when the face is no such wall: no recognized cylinder, a surface of
 * another kind (a `ruled` or `trimmed-rail` wall has its own offset), an
 * inner loop, a fill that leaves the cylinder, or normals that point both
 * ways.
 * @internal
 */
export function patchOnCylinder(host: HalfEdgeMesh, face: Face): { cylinder: RecognizedSurface; outward: boolean } | null {
    const r = face.recognized;
    const kind = face.surface.kind;
    if (!r || r.type !== 'cylinder' || !(r.radius > 0) || face.innerLoops.length > 0) return null;
    if (kind !== 'trimmed-patch' && kind !== 'nurbs-surface-bicubic') return null;
    const fill = faceFillTriangles(host, face);
    if (!fill || fill.length < 9) return null;
    const points: Vector3[] = [];
    for (let i = 0; i + 2 < fill.length; i += 3) points.push(new Vector3(fill[i], fill[i + 1], fill[i + 2]));
    let extent = 0;
    for (const p of points) extent = Math.max(extent, p.distanceTo(points[0]));
    // An imported wall's edges may stand off its surface by their own tolerance (ABC 00066670: 1.3e-6 on a
    // surface that is the cylinder to the last bit), and the fill's rim with them: a point off the cylinder is
    // read where it lies on the surface.
    const tol = APPROXIMATION_REL * Math.max(extent, r.radius);
    const patch = face.surface.kind === 'trimmed-patch' ? face.surface.patch : face.surface;
    const stray = points.filter((p) => recognizedDistance(r, p) > tol);
    if (stray.length > 0 && !recognizedFits(r, stray.map((p) => { const { u, v } = projectToGrid(patch, p); return gridSurfaceEval(patch).point(u, v); }), tol)) return null;
    // The area facing away from the axis and toward it (each triangle's outward normal against its radial direction).
    let away = 0, toward = 0;
    const b = new Vector3(), c = new Vector3(), radial = new Vector3();
    for (let i = 0; i + 2 < points.length; i += 3) {
        const [p0, p1, p2] = [points[i], points[i + 1], points[i + 2]];
        b.copy(p1).sub(p0);
        c.copy(p2).sub(p0);
        radial.copy(p0).add(p1).add(p2).divideScalar(3).sub(r.origin);
        radial.addScaledVector(r.axis, -radial.dot(r.axis));
        const t = b.cross(c).dot(radial) / Math.max(radial.length(), Number.MIN_VALUE);
        if (t > 0) away += t; else toward -= t;
    }
    if (Math.min(away, toward) > SHIFT_FOLD_AREA_REL * (away + toward) || away === toward) return null;
    return { cylinder: r, outward: away > toward };
}

/** The scale by `s` across the unit `axis` through `origin` (points on the axis stay). */
function scaleAcross(origin: Vector3, axis: Vector3, s: number): Matrix4 {
    const k = 1 - s;
    const [x, y, z] = [axis.x, axis.y, axis.z];
    const m = new Matrix4().set(
        s + k * x * x, k * x * y, k * x * z, 0,
        k * y * x, s + k * y * y, k * y * z, 0,
        k * z * x, k * z * y, s + k * z * z, 0,
        0, 0, 0, 1,
    );
    const moved = origin.clone().applyMatrix4(m);
    m.elements[12] = origin.x - moved.x;
    m.elements[13] = origin.y - moved.y;
    m.elements[14] = origin.z - moved.z;
    return m;
}

/**
 * The region a NURBS-held cylinder wall `face` sweeps when pushed `push`
 * along its normals (negative: into its solid, the region the push
 * leaves; positive: out of it, the region the push takes): between the
 * wall and its image at the pushed radius, with a ruled wall between each
 * edge and its image, as a closed shell of its own, faces outward. `null`
 * when the face is no such wall ({@link patchOnCylinder}), the pushed
 * radius would not stay above zero, or an edge is of a kind the scale does
 * not carry.
 * @internal
 */
export function cylinderWallSweep(host: HalfEdgeMesh, face: Face, push: number): HalfEdgeMesh | null {
    if (!(push !== 0) || !Number.isFinite(push)) return null;
    const on = patchOnCylinder(host, face);
    if (!on) return null;
    const r = on.cylinder.radius;
    // Pushed out along the outward normals: away from the axis on a rod, toward it in a bore.
    const radius = on.outward ? r + push : r - push;
    if (!(radius > APPROXIMATION_REL * r)) return null;
    const sheet = loneFace(host, face);
    const copy = sheet?.faces.get(face.id);
    if (!sheet || !copy) return null;
    if (sheet.getFaceHalfEdges(copy, 'outer').some((h) => !MAPPED.has(h.curve.type))) return null;
    const { origin, axis } = on.cylinder;
    // The face of the region that faces as the wall does (the wall pushed in; its image pushed
    // out) is built from the sheet where it lies, the far cap from the sheet where the other is.
    const [nearRadius, farRadius] = push < 0 ? [r, radius] : [radius, r];
    if (push > 0 && !carried(sheet, scaleAcross(origin, axis, nearRadius / r))) return null;
    const loop = sheet.getFaceHalfEdges(copy, 'outer');
    const near = {
        corners: loop.map((h) => h.vertex.position.clone()),
        curves: loop.map((h) => edgeCurveToJSON(h.curve)),
        surface: faceSurfaceFromJSON(faceSurfaceToJSON(copy.surface), new Map()),
    };
    if (!carried(sheet, scaleAcross(origin, axis, farRadius / nearRadius))) return null;
    const far = copy.surface;
    // The far cap runs the face's loop backward on the same vertices: each edge's trim, reversed.
    const capTrims = new Map<string, ReturnType<typeof reverseParamTrim>>();
    for (const h of loop) if (h.paramTrim && h.twin) capTrims.set(`${h.vertex.id}>${h.twin.vertex.id}`, reverseParamTrim(h.paramTrim));
    try {
        const up = copyLoopUp(sheet, copy, Math.abs(push));
        up.tops.forEach((v, i) => v.position.copy(near.corners[i]));
        up.edges.forEach((e, i) => setEdgeCurve(e, edgeCurveFromJSON(near.curves[i])));
        up.top.surface = near.surface;
        for (const wall of up.walls) {
            const hes = sheet.getFaceHalfEdges(wall, 'outer');
            for (const h of hes) h.paramTrim = undefined;
            wall.surface = hes.every((x) => x.curve.type === 'line') && isFlat(hes.map((x) => x.vertex.position)) ? { kind: 'planar' } : carriedWall(hes) ?? makeQuadRuledSurface(hes);
        }
        const open = [...sheet.halfEdges.values()].find((h) => !h.face);
        if (!open) return null;
        closeBottomFromNullFaceLoop(sheet, open);
        const cap = open.face;
        if (!cap) return null;
        cap.surface = flippedSurface(far);
        for (const h of sheet.getFaceHalfEdges(cap, 'outer')) h.paramTrim = h.twin ? capTrims.get(`${h.twin.vertex.id}>${h.vertex.id}`) : undefined;
    } catch {
        return null;
    }
    for (const f of sheet.faces.values()) f.recognized = undefined;
    return computeSignedVolume(sheet) > 0 ? sheet : null;
}

/** Every curve and surface of `sheet` and its vertices taken through `map`; `false` when a curve would not carry. */
function carried(sheet: HalfEdgeMesh, map: Matrix4): boolean {
    if (carryGeometryWithVertices(sheet, new Set(sheet.vertices.keys()), map).stretched > 0) return false;
    for (const v of sheet.vertices.values()) v.position.applyMatrix4(map);
    return true;
}

/** Whether the corners `pts` lie within the linear tolerance of their (Newell) plane. */
function isFlat(pts: readonly Vector3[]): boolean {
    const n = newellNormal(pts);
    const len = n.length();
    if (!(len > 0)) return false;
    n.divideScalar(len);
    return pts.every((p) => Math.abs(n.dot(p.clone().sub(pts[0]))) <= toleranceContext.linear);
}
