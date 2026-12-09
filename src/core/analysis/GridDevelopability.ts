/**
 * Gaussian curvature of the grid surfaces a face can carry by value — a
 * rational bicubic Bézier patch, a bicubic NURBS surface, a NURBS surface
 * of any degree (ADR-127) — read exactly off the surface, so the analysis
 * can tell an imported cylinder or cone (a NURBS surface with `K ≡ 0`)
 * from a dome or a saddle.
 *
 * A STEP cylinder or cone that does not come in as the kernel's own ruled
 * face (a fillet whose circles a toroidal corner shares, a wall with holes
 * in it) lands as a `trimmed-patch` on its NURBS form. Every such face
 * was reported doubly curved by kind alone: the developable surfaces the
 * paper paradigm is built on read as needing gores.
 *
 * The surface is cut into its rational Bézier pieces (exact knot
 * insertion) and each piece is sampled on a grid of interior points. At
 * each, the first and second partials come from the Bernstein basis and
 * its derivatives by the quotient rule, with no differencing; `K` is
 * `(LN − M²)/(EG − F²)`. A point where the parametrization is singular
 * (a cone's apex row, a sphere's pole) is skipped: its neighbors carry
 * the surface's curvature there. The verdict is the same scale-free
 * `|K|·L²` band the rail-pair test uses.
 * @module
 */
import { Vector3 } from '../math/linear';
import type { FaceSurface } from '../half-edge/FaceSurface';
import { decomposeNurbsSurfaceToBezierPatches, type NurbsSurface, type RationalBezierPatchGeneral } from '../math/NurbsSurfaceMath';
import { scaleFor } from '../math/ScaleRelativeTolerance';
import { ANGULAR_RESOLUTION } from '../math/tolerances/basis';

/** Sample points per piece in each direction (interior: none on a piece's edge, where a pole or apex row sits). */
const PIECE_SAMPLES = 5;

/**
 * What {@link gridSurfaceCurvature} measured: the largest `|K|`, the
 * surface's extent `L` (its control net's box diagonal; `|K|·L²` is
 * scale-free), and the sampled `|K|` values. `null` when the surface is
 * not a grid kind or no point could be read.
 * @internal
 */
export interface GridCurvature {
    maxK: number;
    scale: number;
    samples: number[];
}

/**
 * The surface a face carries by value, as rational Bézier pieces, or
 * `null` for a kind this module does not read (a tangent developable is
 * developable by construction; a rail pair is read off its rails).
 */
function piecesOf(surface: FaceSurface): RationalBezierPatchGeneral[] | null {
    const s = surface.kind === 'trimmed-patch' ? surface.patch : surface;
    switch (s.kind) {
        case 'rational-bezier-bicubic-patch':
            return [{ degreeU: 3, degreeV: 3, controls: [...s.controls], weights: [...s.weights] }];
        case 'nurbs-surface-bicubic':
        case 'nurbs-surface':
            try {
                return decomposeNurbsSurfaceToBezierPatches(s.surface as NurbsSurface).flat();
            } catch {
                return null;
            }
        default:
            return null;
    }
}

/** Bernstein basis of degree `n` at `t` and its first two derivatives. */
function bernstein(n: number, t: number): { b: number[]; d1: number[]; d2: number[] } {
    const basis = (deg: number): number[] => {
        const out = new Array<number>(deg + 1).fill(0);
        if (deg < 0) return out;
        out[0] = 1;
        for (let k = 1; k <= deg; k++) {
            for (let i = k; i >= 0; i--) out[i] = (i > 0 ? out[i - 1] * t : 0) + (i < k ? out[i] * (1 - t) : 0);
        }
        return out;
    };
    const b = basis(n);
    const lower = basis(n - 1), lower2 = basis(n - 2);
    const d1 = b.map((_, i) => n * ((i > 0 ? lower[i - 1] : 0) - (i < n ? lower[i] : 0)));
    const d2 = n < 2 ? b.map(() => 0) : b.map((_, i) => n * (n - 1) * ((i > 1 ? lower2[i - 2] : 0) - 2 * (i > 0 && i - 1 <= n - 2 ? lower2[i - 1] : 0) + (i <= n - 2 ? lower2[i] : 0)));
    return { b, d1, d2 };
}

/**
 * `K` of one rational Bézier piece at `(u, v)` in `[0, 1]²`, or `null`
 * where its parametrization is singular.
 */
function curvatureOfPiece(p: RationalBezierPatchGeneral, u: number, v: number): number | null {
    const bu = bernstein(p.degreeU, u), bv = bernstein(p.degreeV, v);
    // Homogeneous sums: A = Σ w·P·B, W = Σ w·B, and their partials.
    const A = [0, 0, 0, 0, 0, 0].map(() => new Vector3());
    const W = [0, 0, 0, 0, 0, 0];
    // Index: 0 value, 1 ∂u, 2 ∂v, 3 ∂uu, 4 ∂uv, 5 ∂vv.
    for (let i = 0; i <= p.degreeU; i++) {
        for (let j = 0; j <= p.degreeV; j++) {
            const k = i * (p.degreeV + 1) + j;
            const w = p.weights[k], P = p.controls[k];
            const f = [
                bu.b[i] * bv.b[j], bu.d1[i] * bv.b[j], bu.b[i] * bv.d1[j],
                bu.d2[i] * bv.b[j], bu.d1[i] * bv.d1[j], bu.b[i] * bv.d2[j],
            ];
            for (let q = 0; q < 6; q++) {
                A[q].addScaledVector(P, w * f[q]);
                W[q] += w * f[q];
            }
        }
    }
    const w0 = W[0];
    if (!(w0 > 0)) return null;
    // The quotient rule, S = A / W.
    const S = A[0].clone().divideScalar(w0);
    const Su = A[1].clone().addScaledVector(S, -W[1]).divideScalar(w0);
    const Sv = A[2].clone().addScaledVector(S, -W[2]).divideScalar(w0);
    const Suu = A[3].clone().addScaledVector(Su, -2 * W[1]).addScaledVector(S, -W[3]).divideScalar(w0);
    const Suv = A[4].clone().addScaledVector(Su, -W[2]).addScaledVector(Sv, -W[1]).addScaledVector(S, -W[4]).divideScalar(w0);
    const Svv = A[5].clone().addScaledVector(Sv, -2 * W[2]).addScaledVector(S, -W[5]).divideScalar(w0);
    const lu = Su.length(), lv = Sv.length();
    const normal = new Vector3().crossVectors(Su, Sv);
    const area = normal.length();
    // A vanishing partial, or partials (nearly) parallel: singular here.
    if (!(Math.min(lu, lv) > ANGULAR_RESOLUTION * Math.max(lu, lv)) || !(area > ANGULAR_RESOLUTION * lu * lv)) return null;
    normal.divideScalar(area);
    const E = Su.dot(Su), F = Su.dot(Sv), G = Sv.dot(Sv);
    const L = Suu.dot(normal), M = Suv.dot(normal), N = Svv.dot(normal);
    return (L * N - M * M) / (E * G - F * F);
}

/**
 * The Gaussian curvature sampled over a face's grid surface (a
 * `trimmed-patch`'s, read the same way). `null` for any other kind, or
 * when no sample could be read.
 * @internal
 */
export function gridSurfaceCurvature(surface: FaceSurface): GridCurvature | null {
    const pieces = piecesOf(surface);
    if (!pieces || pieces.length === 0) return null;
    const scale = scaleFor(pieces.flatMap((p) => p.controls));
    const samples: number[] = [];
    let maxK = 0;
    for (const p of pieces) {
        for (let a = 0; a < PIECE_SAMPLES; a++) {
            for (let b = 0; b < PIECE_SAMPLES; b++) {
                const K = curvatureOfPiece(p, (a + 0.5) / PIECE_SAMPLES, (b + 0.5) / PIECE_SAMPLES);
                if (K === null || !Number.isFinite(K)) continue;
                samples.push(Math.abs(K));
                maxK = Math.max(maxK, Math.abs(K));
            }
        }
    }
    return samples.length ? { maxK, scale, samples } : null;
}
