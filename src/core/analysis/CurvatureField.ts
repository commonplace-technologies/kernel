/**
 * Curvature at each drawn vertex of a face, read off the face's own
 * surface: the curvature map's samples.
 *
 * Each vertex is projected onto the face's surface (`FaceModel.surf`,
 * the evaluator every intersection reads) and the surface's first and
 * second fundamental forms are taken there: the first from its partials,
 * the second from central differences of them. That gives the Gaussian
 * curvature `K`, the mean curvature `H` and the larger principal
 * curvature's size, exact to the difference step, at any size of model:
 * a sphere of radius `R` reads `K = 1/R²` whatever `R` is. The angle
 * defect the old heatmap fell back to reads a mesh, not a surface, and
 * gave every doubly curved face the same score.
 *
 * `H` is signed against the drawn normal: positive where the face bulges
 * toward its outside (a dome seen from above), negative where it is
 * dished. A flat face reads zero everywhere. Lazy: loaded with the
 * curvature map, never at first paint.
 * @module
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { faceModel } from '../math/CurveSurfaceIntersection';
import { cachedFaceModel } from '../math/FaceModelCache';
import { projectToSurface, type SurfaceEval } from '../math/CurveSurfaceSolve';
import { ANGULAR_RESOLUTION, CENTRAL_DIFFERENCE_STEP } from '../math/tolerances/basis';

/**
 * Values per vertex in {@link faceCurvatureSamples}: `K`, `H`, and the
 * larger principal curvature's size `max(|k1|, |k2|)`.
 * @internal
 */
export const CURVATURE_STRIDE = 3;

/**
 * The curvature at each vertex of a drawn face: {@link CURVATURE_STRIDE}
 * values per vertex of `positions` (`x, y, z` each), `H` signed against
 * `normals`. Zeros for a flat face; `null` when the face's surface cannot
 * be read (the map leaves it its own color).
 * @internal
 */
export function faceCurvatureSamples(
    mesh: HalfEdgeMesh,
    face: Face,
    positions: Float32Array,
    normals: Float32Array,
): Float32Array | null {
    const n = positions.length / 3;
    const out = new Float32Array(n * CURVATURE_STRIDE);
    if (face.surface.kind === 'planar') return out;
    const model = cachedFaceModel(face, { faces: mesh.faces }, faceModel);
    if (typeof model === 'string') return null;
    if (model.plane || !model.surf) return out;
    const surf = model.surf;
    // A drawn vertex is repeated once per triangle it is a corner of: read
    // each position once, and seed each projection with the last.
    const seen = new Map<string, number>();
    const p = new Vector3();
    const nrm = new Vector3();
    let seed: { u: number; v: number } | undefined;
    for (let i = 0; i < n; i++) {
        const key = `${positions[3 * i]},${positions[3 * i + 1]},${positions[3 * i + 2]}`;
        const at = seen.get(key);
        if (at !== undefined) {
            // The same point: its K and size; H flips with the normal it is drawn with.
            const flip = normals[3 * i] * normals[3 * at] + normals[3 * i + 1] * normals[3 * at + 1]
                + normals[3 * i + 2] * normals[3 * at + 2] < 0 ? -1 : 1;
            out[CURVATURE_STRIDE * i] = out[CURVATURE_STRIDE * at];
            out[CURVATURE_STRIDE * i + 1] = flip * out[CURVATURE_STRIDE * at + 1];
            out[CURVATURE_STRIDE * i + 2] = out[CURVATURE_STRIDE * at + 2];
            continue;
        }
        seen.set(key, i);
        p.set(positions[3 * i], positions[3 * i + 1], positions[3 * i + 2]);
        nrm.set(normals[3 * i], normals[3 * i + 1], normals[3 * i + 2]);
        const uv = projectToSurface(surf, p, seed);
        seed = { u: uv.u, v: uv.v };
        const c = curvatureAt(surf, uv.u, uv.v, nrm) ?? nudgedCurvature(surf, uv.u, uv.v, nrm);
        out[CURVATURE_STRIDE * i] = c.K;
        out[CURVATURE_STRIDE * i + 1] = c.H;
        out[CURVATURE_STRIDE * i + 2] = c.kMax;
    }
    return out;
}

/**
 * `K`, `H` (signed against `toward`) and `max(|k1|, |k2|)` of `surf` at
 * `(u, v)`; `null` where the parametrization is singular there (`S_u ∥ S_v`
 * or a partial vanishes: a revolved dome's pole).
 * @internal
 */
export function curvatureAt(
    surf: SurfaceEval,
    u: number,
    v: number,
    toward: Vector3,
): { K: number; H: number; kMax: number } | null {
    const f = fundamentalForms(surf, u, v, toward);
    if (!f) return null;
    return { K: f.K, H: f.H, kMax: f.kMax };
}

/**
 * The bend of `surf` at `(u, v)`: the larger principal curvature's size
 * `kMax`, and the unit direction in which the surface curves least, which
 * on a developable surface is its ruling, the axis a sheet is bent about
 * (ADR-113 D3). `null` where the parametrization is singular there.
 * @internal
 */
export function bendAt(surf: SurfaceEval, u: number, v: number): { kMax: number; axis: Vector3; normal: Vector3 } | null {
    const f = fundamentalForms(surf, u, v, null);
    if (!f) return null;
    const { E, F, G, L, M, N, H, K, su, sv } = f;
    // The principal curvature of smaller size, then its direction: the null
    // vector of II − k·I, from whichever row of it is the better conditioned.
    const root = Math.sqrt(Math.max(H * H - K, 0));
    // H here is against the unoriented normal: `kMin` is the root nearer 0.
    const kMin = Math.abs(H - root) < Math.abs(H + root) ? -(H - root) : -(H + root);
    const a0 = M - kMin * F, b0 = -(L - kMin * E);
    const a1 = N - kMin * G, b1 = -(M - kMin * F);
    const useFirst = a0 * a0 + b0 * b0 >= a1 * a1 + b1 * b1;
    let w0 = useFirst ? a0 : a1, w1 = useFirst ? b0 : b1;
    if (!(w0 * w0 + w1 * w1 > 0)) {
        // An umbilic (a flat point): every direction bends alike.
        w0 = 1; w1 = 0;
    }
    const axis = su.clone().multiplyScalar(w0).addScaledVector(sv, w1);
    const len = axis.length();
    if (!(len > 0)) return null;
    return { kMax: f.kMax, axis: axis.divideScalar(len), normal: f.normal };
}

/**
 * The first and second fundamental forms of `surf` at `(u, v)`, the second
 * taken against the unit normal turned toward `toward` (as drawn when
 * `null`), with `K`, `H` and the larger principal curvature's size.
 */
function fundamentalForms(surf: SurfaceEval, u: number, v: number, toward: Vector3 | null) {
    const { su, sv } = surf.partials(u, v);
    // A vanishing partial (next to the other) is a singular point, however
    // its rounding noise happens to point.
    const lu = su.length(), lv = sv.length();
    if (!(Math.min(lu, lv) > ANGULAR_RESOLUTION * Math.max(lu, lv))) return null;
    const normal = su.clone().cross(sv);
    const area = normal.length();
    if (!(area > ANGULAR_RESOLUTION * lu * lv)) return null;
    normal.divideScalar(area);
    // H > 0 where the surface bends away from `toward` (a convex bulge).
    if (toward && normal.dot(toward) < 0) normal.negate();
    const hu = CENTRAL_DIFFERENCE_STEP * (surf.u1 - surf.u0);
    const hv = CENTRAL_DIFFERENCE_STEP * (surf.v1 - surf.v0);
    const du = differenceBounds(u, hu, surf.u0, surf.u1);
    const dv = differenceBounds(v, hv, surf.v0, surf.v1);
    const pu0 = surf.partials(du.a, v), pu1 = surf.partials(du.b, v);
    const pv0 = surf.partials(u, dv.a), pv1 = surf.partials(u, dv.b);
    const suu = pu1.su.clone().sub(pu0.su).divideScalar(du.b - du.a);
    const suv = pu1.sv.clone().sub(pu0.sv).divideScalar(du.b - du.a);
    const svv = pv1.sv.clone().sub(pv0.sv).divideScalar(dv.b - dv.a);
    const E = su.dot(su), F = su.dot(sv), G = sv.dot(sv);
    const L = suu.dot(normal), M = suv.dot(normal), N = svv.dot(normal);
    const det = E * G - F * F;
    if (!(det > 0)) return null;
    const K = (L * N - M * M) / det;
    // The second form is taken against the outward normal, which a convex
    // surface curves away from: its L, N are negative there, so H is negated.
    const H = -(E * N - 2 * F * M + G * L) / (2 * det);
    const kMax = Math.abs(H) + Math.sqrt(Math.max(H * H - K, 0));
    return { E, F, G, L, M, N, K, H, kMax, su, sv, normal };
}

/** How far toward the domain's middle a singular point is read, as a fraction of the domain. */
const SINGULAR_NUDGE = Math.sqrt(CENTRAL_DIFFERENCE_STEP);

/**
 * The curvature next to a singular point of the parametrization, read a
 * little toward the domain's middle: the surface there is smooth (a
 * dome's pole is a point of the sphere like any other), only its
 * parameters are not, so its curvature is the limit of its neighbors'.
 */
function nudgedCurvature(surf: SurfaceEval, u: number, v: number, toward: Vector3): { K: number; H: number; kMax: number } {
    const um = (surf.u0 + surf.u1) / 2, vm = (surf.v0 + surf.v1) / 2;
    for (let f = SINGULAR_NUDGE; f < 1; f *= 4) {
        const c = curvatureAt(surf, u + (um - u) * f, v + (vm - v) * f, toward);
        if (c) return c;
    }
    return { K: 0, H: 0, kMax: 0 };
}

/**
 * The two parameters a difference at `t` reads, kept in the domain (one
 * sided at its edge, a closed band's seam included).
 */
function differenceBounds(t: number, h: number, t0: number, t1: number): { a: number; b: number } {
    const a = Math.max(t0, t - h);
    const b = Math.min(t1, t + h);
    return b > a ? { a, b } : { a: t - h, b: t + h };
}
