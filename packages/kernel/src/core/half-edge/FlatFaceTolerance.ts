/**
 * Rule 35's flat-face check: every tolerant entity on a flat face lies
 * within its tolerance of the face's plane (`checkFlatFacesWithinTolerance`),
 * and whether a vertex could take a tolerance and still pass it
 * (`vertexTolerableOnFlatFaces`, which Freeform shift asks).
 *
 * Split out of `ToleranceRule.ts`, which registers itself with
 * `EntityTolerance` when it evaluates: a static importer of that module
 * that used none of its bindings left a bare import a consumer's bundler
 * drops under `"sideEffects": false`. This module has no effects.
 */

import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { collectVertexRing } from './VertexRing';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { newellNormal } from './ShortCurvedLoop';
import { FACE_PLANARITY_REL, scaleFor } from '../math/ScaleRelativeTolerance';
import { isEffectivelyPlanar } from './RuledSurface';
import { loopTolerance } from './TouchBand';
import { ANGULAR_RESOLUTION } from '../math/tolerances/basis';

/**
 * Rule 35, on-surface half, for flat faces (ADR-126 D8). A flat face's
 * plane is not stored: it is the plane of its outline (Newell's normal,
 * through the centroid), or, where a point stands off that, the least-squares
 * plane of its outline. A tolerant edge's curve, sampled, and a vertex
 * with a tolerance of its own lie within their tolerance of it, plus the
 * face's largest (the fitted plane leans toward a point off the true one
 * by at most that) and the face planarity band ({@link FACE_PLANARITY_REL},
 * `isLoopPlanar`'s; the 1% flatness band would hide every tolerance). A face with no tolerant entity
 * is rule 13's and the flatness rule's, and is skipped here.
 * @internal
 */
export function checkFlatFacesWithinTolerance(mesh: HalfEdgeMesh): string[] {
    const errors: string[] = [];
    for (const [fid, face] of mesh.faces) {
        const plane = tolerantFacePlane(mesh, face);
        if (!plane) continue;
        const off = (n: Vector3, c: Vector3) => plane.probes.find(([p, own]) => Math.abs(new Vector3().subVectors(p, c).dot(n)) > own + plane.slack);
        const first = off(plane.n, plane.c);
        if (!first) continue;
        const fitted = leastSquaresPlane(plane.outline, plane.n, plane.c);
        if (fitted && !off(fitted.n, fitted.c)) continue;
        const [p, own, what] = first;
        const d = Math.abs(new Vector3().subVectors(p, plane.c).dot(plane.n));
        errors.push(`Face ${fid}: [rule35] its ${what} is ${d.toExponential(2)} off the face's plane (tol ${(own + plane.slack).toExponential(2)})`);
    }
    return errors;
}

/**
 * The plane nearest `points` by linear least squares: their heights over the
 * plane through `c` square to `n` fitted by a tilt and a lift. Newell's
 * normal leans by the points at the ends of a short outline alone, and a
 * wall cut down to a strip, one side of it tolerant, reads there as leaning
 * by more than any of its points is off (NIST CTC 02: 1.0e-6 at its far side
 * for points at most 4e-7 off). `null` where the points do not span a plane.
 */
function leastSquaresPlane(points: readonly Vector3[], n: Vector3, c: Vector3): { n: Vector3; c: Vector3 } | null {
    const x = new Vector3(Math.abs(n.x) < 0.5 ? 1 : 0, Math.abs(n.x) < 0.5 ? 0 : 1, 0);
    x.addScaledVector(n, -x.dot(n)).normalize();
    const y = new Vector3().crossVectors(n, x);
    let xx = 0, xy = 0, yy = 0, xh = 0, yh = 0;
    const r = new Vector3();
    // `c` is the points' centroid, so the lift is zero and the tilt stands alone.
    for (const p of points) {
        r.subVectors(p, c);
        const a = r.dot(x), b = r.dot(y), h = r.dot(n);
        xx += a * a; xy += a * b; yy += b * b; xh += a * h; yh += b * h;
    }
    const det = xx * yy - xy * xy;
    if (!(det > ANGULAR_RESOLUTION * (xx + yy) * (xx + yy))) return null;
    const a = (xh * yy - yh * xy) / det, b = (yh * xx - xh * xy) / det;
    return { n: n.clone().addScaledVector(x, -a).addScaledVector(y, -b).normalize(), c };
}

/**
 * Whether `v`, given tolerance `tol` of its own, would still pass
 * {@link checkFlatFacesWithinTolerance} on each flat face at it.
 * @internal
 */
export function vertexTolerableOnFlatFaces(mesh: HalfEdgeMesh, v: Vertex, tol: number): boolean {
    const faces = new Set<Face>();
    for (const h of collectVertexRing(v, mesh.loopWalkBound(), 'ToleranceRule.vertexTolerableOnFlatFaces')) {
        if (h.face) faces.add(h.face);
        if (h.twin?.face) faces.add(h.twin.face);
    }
    for (const face of faces) {
        const plane = tolerantFacePlane(mesh, face, tol);
        if (plane && Math.abs(new Vector3().subVectors(v.position, plane.c).dot(plane.n)) > tol + plane.slack) return false;
    }
    return true;
}

/**
 * A flat face's plane as rule 35 reads it (the Newell normal and centroid
 * of its outline), what it allows every probe beyond the probe's own
 * tolerance (the face's widest tolerance and the planarity band), and its
 * probes: each tolerant edge's samples and each vertex with a tolerance of
 * its own. `null` for a face that is not flat or carries no tolerance.
 * `extra` counts as a tolerance on the face (a vertex about to take it).
 */
function tolerantFacePlane(mesh: HalfEdgeMesh, face: Face, extra = 0): { n: Vector3; c: Vector3; slack: number; probes: [Vector3, number, string][]; outline: Vector3[] } | null {
    if (!face.outerLoop) return null;
    if (face.surface.kind !== 'planar' && !isEffectivelyPlanar(mesh, face)) return null;
    const hes: HalfEdge[] = mesh.getFaceHalfEdges(face, 'all');
    let faceTol = extra;
    faceTol = Math.max(faceTol, loopTolerance(hes));
    if (faceTol === 0) return null;
    // [point, its own allowance, what it is]
    const probes: [Vector3, number, string][] = [];
    const outline: Vector3[] = [];
    const outer = new Set(mesh.getFaceHalfEdges(face, 'outer'));
    for (const h of hes) {
        const pts = h.curve.type === 'line' ? [h.vertex.position] : sampleHalfEdgeUniform(h, 8, mesh).slice(1);
        if (outer.has(h)) outline.push(...pts);
        if (h.tol !== undefined) for (const p of pts) probes.push([p, h.tol, `tolerant edge ${h.id}`]);
        if (h.vertex.tol !== undefined) probes.push([h.vertex.position, h.vertex.tol, `vertex ${h.vertex.id}`]);
    }
    if ((probes.length === 0 && extra === 0) || outline.length < 3) return null;
    const n = newellNormal(outline);
    const len = n.length();
    if (!(len > 0) || !Number.isFinite(len)) return null;
    n.divideScalar(len);
    const c = new Vector3();
    for (const p of outline) c.add(p);
    c.divideScalar(outline.length);
    return { n, c, slack: faceTol + FACE_PLANARITY_REL * scaleFor(outline), probes, outline };
}
