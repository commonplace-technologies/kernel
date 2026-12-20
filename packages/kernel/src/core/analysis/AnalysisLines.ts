/**
 * The curvature line overlays: a curved face's isocurves and a curved
 * edge's curvature comb.
 * Both read the exact geometry, never the drawn chords: the face's own
 * surface (`FaceModel.surf`) and the edge's own curve. Lazy, with the
 * rest of the geometry-class module: off first paint.
 *
 * Isocurves are the surface's parameter lines, `u` and `v` constant at
 * evenly spaced values across the domain, cut to the face's trim. Where
 * the lines bunch or fan the parametrization is uneven; where they kink
 * the surface is. A face's lines are drawn twice, a hair to either side
 * of the surface, by the chord sag: the face is drawn as chords, which
 * sit inside the bend, so a line on the surface itself would be hidden
 * from the concave side. From either side one copy clears the chords and
 * the other is behind the face.
 *
 * A comb hangs a hair off each sample of an edge, along its curvature
 * vector reversed (away from the center of the bend), as long as the
 * curvature, and joins the hair tips. A hair's length shows where the
 * curve tightens; a jump in it where two edges meet is a join that is
 * tangent but not curvature continuous (G1, not G2), and a hair that
 * changes side is an inflection.
 * @module
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { EdgeCurve } from '../half-edge/EdgeCurve';
import { faceModel } from '../math/CurveSurfaceIntersection';
import { cachedFaceModel } from '../math/FaceModelCache';
import { arcCurve, bernsteinCurve, ellipseCurve, type CurveEval } from '../math/CurveSurfaceSolve';
import { regionContains } from '../math/FaceTrimRegion';
import { sizeDeviation, type ChordDeviation } from '../half-edge/RenderDeviation';
import { ANGULAR_RESOLUTION, CENTRAL_DIFFERENCE_STEP } from '../math/tolerances/basis';

/**
 * Samples along each isocurve, end to end: enough that a line across a
 * half turn of a cylinder reads as a curve, few enough for a dense grid.
 * @internal
 */
export const ISOCURVE_SAMPLES = 48;

/** The most isocurves drawn each way on one face. */
const MAX_ISOCURVES = 256;

/**
 * Hairs along each combed edge, end to end.
 * @internal
 */
export const COMB_SAMPLES = 40;

/**
 * A curved face's isocurves as line segments (`x, y, z` per end, two
 * ends each): `count − 1` lines across the domain in each of `u` and `v`
 * (the domain's own edges are the face's), cut to its trim, each drawn to
 * either side of the surface by twice the chord sag `deviation` gives it.
 * Empty for a flat face; `null` when the face's surface cannot be read.
 * @internal
 */
export function faceIsocurves(mesh: HalfEdgeMesh, face: Face, count: number, deviation: ChordDeviation): Float32Array | null {
    if (face.surface.kind === 'planar') return new Float32Array(0);
    const model = cachedFaceModel(face, { faces: mesh.faces }, faceModel);
    if (typeof model === 'string') return null;
    if (model.plane || !model.surf) return new Float32Array(0);
    const surf = model.surf;
    // The fill's sag is of the face's own size (half its box diagonal).
    const lift = 2 * sizeDeviation(deviation, surf.scale / 2);
    const trimmed = model.space === 'uv' && (model.region.outer !== null || model.region.holes.length > 0);
    const out: number[] = [];
    // `count` is a caller's: bounded (Infinity looped forever).
    const n = Number.isFinite(count) ? Math.min(MAX_ISOCURVES, Math.max(2, Math.round(count))) : 2;
    const p = new Vector3();
    const q = new Vector3();
    const np = new Vector3();
    const nq = new Vector3();
    const normalAt = (u: number, v: number, into: Vector3): Vector3 => {
        const { su, sv } = surf.partials(u, v);
        into.crossVectors(su, sv);
        const l = into.length();
        return l > ANGULAR_RESOLUTION * su.length() * sv.length() ? into.divideScalar(l) : into.set(0, 0, 0);
    };
    const line = (at: (s: number) => [number, number]) => {
        let [u, v] = at(0);
        let inside = !trimmed || regionContains(model.region, u, v);
        p.copy(surf.point(u, v));
        normalAt(u, v, np);
        for (let k = 1; k <= ISOCURVE_SAMPLES; k++) {
            const [u1, v1] = at(k / ISOCURVE_SAMPLES);
            const [um, vm] = at((k - 0.5) / ISOCURVE_SAMPLES);
            const inside1 = !trimmed || regionContains(model.region, u1, v1);
            q.copy(surf.point(u1, v1));
            normalAt(u1, v1, nq);
            // A step is kept when its middle is in the face: a line runs to
            // within half a step of the trim.
            if (inside && inside1 || (inside || inside1) && (!trimmed || regionContains(model.region, um, vm))) {
                for (const side of [lift, -lift]) {
                    out.push(
                        p.x + side * np.x, p.y + side * np.y, p.z + side * np.z,
                        q.x + side * nq.x, q.y + side * nq.y, q.z + side * nq.z,
                    );
                }
            }
            p.copy(q);
            np.copy(nq);
            u = u1; v = v1; inside = inside1;
        }
    };
    const du = surf.u1 - surf.u0, dv = surf.v1 - surf.v0;
    for (let i = 1; i < n; i++) {
        const u = surf.u0 + (du * i) / n;
        line((s) => [u, surf.v0 + dv * s]);
        const v = surf.v0 + (dv * i) / n;
        line((s) => [surf.u0 + du * s, v]);
    }
    return Float32Array.from(out);
}

/**
 * The curve of an edge as an evaluator on `[0, 1]`, for the kinds that
 * curve with a closed form (arc, ellipse, Bézier, rational Bézier);
 * `null` for a straight edge and for a trim or intersection curve.
 * @internal
 */
export function combCurve(curve: EdgeCurve): CurveEval | null {
    switch (curve.type) {
        case 'arc': return arcCurve(curve);
        case 'ellipse': return ellipseCurve(curve);
        case 'bezier-cubic':
        case 'bezier-general':
            return bernsteinCurve(curve.controls);
        case 'rational-bezier-cubic':
        case 'rational-bezier-general':
            return bernsteinCurve(curve.controls, curve.weights);
        default:
            return null;
    }
}

/**
 * The curvature vector of `c` at `t`: toward the center of the bend, of
 * length the curvature `κ = 1 / radius`. Zero where the curve is straight
 * or its derivative vanishes.
 * @internal
 */
export function curvatureVector(c: CurveEval, t: number, out: Vector3 = new Vector3()): Vector3 {
    const d1 = c.deriv(t);
    const l2 = d1.lengthSq();
    if (!(l2 > 0)) return out.set(0, 0, 0);
    // The second derivative from the first, one sided at the ends.
    const h = CENTRAL_DIFFERENCE_STEP;
    const a = Math.max(0, t - h), b = Math.min(1, t + h);
    const d2 = c.deriv(b).sub(c.deriv(a)).divideScalar(b - a);
    // κ = (r' × r'') × r' / |r'|⁴: r'' less its part along r', over |r'|².
    return out.copy(d2).addScaledVector(d1, -d2.dot(d1) / l2).divideScalar(l2);
}

/**
 * The longest hair of a comb at gain 1, as a fraction of the longest
 * combed curve.
 * @internal
 */
export const COMB_FRACTION = 0.1;

/**
 * The combs of `curves`, at one scale so their hairs compare: the longest
 * hair is {@link COMB_FRACTION} of the longest curve, times `gain`, and
 * each hair points away from the center of its bend. The hairs and the
 * envelope through their tips as line segments (`x, y, z` per end).
 * @internal
 */
export function curvatureCombs(curves: readonly CurveEval[], gain = 1): Float32Array {
    const samples: Array<{ p: Vector3[]; k: Vector3[] }> = [];
    let kMax = 0;
    let longest = 0;
    for (const c of curves) {
        const p: Vector3[] = [];
        const k: Vector3[] = [];
        let length = 0;
        for (let i = 0; i <= COMB_SAMPLES; i++) {
            const t = i / COMB_SAMPLES;
            p.push(c.point(t));
            k.push(curvatureVector(c, t));
            kMax = Math.max(kMax, k[i].length());
            if (i > 0) length += p[i].distanceTo(p[i - 1]);
        }
        longest = Math.max(longest, length);
        samples.push({ p, k });
    }
    const scale = kMax > 0 ? (gain * COMB_FRACTION * longest) / kMax : 0;
    const out: number[] = [];
    for (const { p, k } of samples) {
        for (let i = 0; i <= COMB_SAMPLES; i++) {
            const tip = p[i].clone().addScaledVector(k[i], -scale);
            out.push(p[i].x, p[i].y, p[i].z, tip.x, tip.y, tip.z);
            if (i > 0) {
                const prev = p[i - 1].clone().addScaledVector(k[i - 1], -scale);
                out.push(prev.x, prev.y, prev.z, tip.x, tip.y, tip.z);
            }
        }
    }
    return Float32Array.from(out);
}
