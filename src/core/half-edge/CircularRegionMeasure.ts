/**
 * A trimmed region's measure on a right circular cylinder or cone
 * (`circularRailPair`), without tiling it: Green's theorem turns
 * `∬_D f du dv` into `−∮_∂D G du`, `G(u, v) = ∫₀^v f(u, s) ds`.
 *
 * On such a surface every moment's integrand is a polynomial in `v` of
 * degree four at most (`S − o` and `S_u × S_v` are linear in `v`, and so
 * is `|S_u × S_v|`, the radius being non-negative across the patch), so
 * three Gauss points on `[0, v]` give `G` exactly. Along the boundary
 * (the loops' `(u, v)` polygon, the same one the tiling triangulates) the
 * integrand is trigonometric in `u`; each edge is integrated on five
 * Gauss points, split so that no piece turns more than
 * {@link MAX_PIECE_TURN} round the axis. An edge along a ruling
 * (`du = 0`) contributes nothing.
 *
 * The result is the tiling's (`TrimmedRail.tiledMeasure`) to quadrature
 * rounding, with no triangulation and the surface in closed form.
 * @internal
 */
import { Vector3 } from '../math/linear';
import { circularRailPair, type CircularRailPair } from '../math/RailPairCircular';
import type { RailPairValue } from '../math/RailPairEval';
import type { RegionMeasure } from './TrimmedPatchCore';
import { addMomentVectors, type SurfaceMoments } from './SurfaceMoments';

type UV = readonly [number, number];

/** 3-point Gauss–Legendre on `[0, 1]`: exact to degree five, for `G` in `v`. */
const GV_X = [0.5 - Math.sqrt(0.15), 0.5, 0.5 + Math.sqrt(0.15)];
const GV_W = [5 / 18, 8 / 18, 5 / 18];
/** 5-point Gauss–Legendre on `[0, 1]`, along each boundary piece. */
const GT_A = Math.sqrt(5 - 2 * Math.sqrt(10 / 7)) / 3, GT_B = Math.sqrt(5 + 2 * Math.sqrt(10 / 7)) / 3;
const GT_X = [-GT_B, -GT_A, 0, GT_A, GT_B].map((x) => (1 + x) / 2);
const GT_W = [322 - 13 * Math.sqrt(70), 322 + 13 * Math.sqrt(70), 512, 322 + 13 * Math.sqrt(70), 322 - 13 * Math.sqrt(70)].map((w) => w / 1800);
/** Radians round the axis one boundary piece may turn (five Gauss points then hold `sin`, `cos` and their products to rounding). */
const MAX_PIECE_TURN = 0.25;

/**
 * `∬ |S_u × S_v|`, `∬ S_u × S_v` and `∬ (S − o)·(S_u × S_v)` over the
 * region bounded by `rings` (outer first, counter-clockwise in `(u, v)`;
 * holes either way), oriented by `S_u × S_v` as the tiling is; each sample
 * also added to `sink` when given.
 * @internal
 */
export function circularRegionMeasure(
    m: CircularRailPair, rings: readonly (readonly UV[])[], origin: Vector3 | null, sink?: SurfaceMoments,
): RegionMeasure {
    const o = origin ?? new Vector3();
    const vectorArea = new Vector3();
    const p = new Vector3(), n = new Vector3(), w = new Vector3();
    let area = 0, flux = 0;
    const dr = m.rB - m.rA, dz = m.zB - m.zA;
    const sample = (u: number, v: number, weight: number): void => {
        const phi = m.a0 + m.w * u;
        const c = Math.cos(phi), s = Math.sin(phi);
        // Radial `ρ̂ = cos φ e + sin φ f`; tangential `τ̂ = −sin φ e + cos φ f`.
        const rx = c * m.ex + s * m.fx, ry = c * m.ey + s * m.fy, rz = c * m.ez + s * m.fz;
        const R = m.rA + v * dr, Z = m.zA + v * dz;
        p.set(m.ox + R * rx + Z * m.nx - o.x, m.oy + R * ry + Z * m.ny - o.y, m.oz + R * rz + Z * m.nz - o.z);
        // S_u = R·w·τ̂, S_v = dr·ρ̂ + dz·n̂; τ̂ × ρ̂ = −n̂, τ̂ × n̂ = ρ̂.
        const k = R * m.w;
        n.set(k * (dz * rx - dr * m.nx), k * (dz * ry - dr * m.ny), k * (dz * rz - dr * m.nz));
        const len = n.length();
        area += weight * len;
        if (!origin && !sink) return;
        flux += weight * p.dot(n);
        vectorArea.addScaledVector(n, weight);
        if (sink) addMomentVectors(sink, p, w.copy(n).multiplyScalar(weight), weight * len);
    };
    // Each ring's `−∮ G du`, holes turned clockwise.
    rings.forEach((ring, r) => {
        if (ring.length < 3) return;
        const sign = r === 0 || signedArea(ring) < 0 ? 1 : -1;
        for (let i = 0; i < ring.length; i++) {
            const [u0, v0] = ring[i];
            const [u1, v1] = ring[(i + 1) % ring.length];
            const du = u1 - u0;
            if (du === 0) continue;
            const pieces = Math.max(1, Math.ceil(Math.abs(du * m.w) / MAX_PIECE_TURN));
            for (let q = 0; q < pieces; q++) {
                for (let a = 0; a < GT_X.length; a++) {
                    const t = (q + GT_X[a]) / pieces;
                    const u = u0 + t * du, v = v0 + t * (v1 - v0);
                    if (v === 0) continue;
                    const along = -sign * (du / pieces) * GT_W[a] * v;
                    for (let b = 0; b < GV_X.length; b++) sample(u, v * GV_X[b], along * GV_W[b]);
                }
            }
        }
    });
    return { area, flux, vectorArea };
}

/**
 * {@link circularRegionMeasure} on `rails` when they are a right circular
 * cylinder or cone, else `null`.
 * @internal
 */
export function circularRegion(
    rails: RailPairValue,
): ((rings: readonly (readonly UV[])[], origin: Vector3 | null, sink?: SurfaceMoments) => RegionMeasure) | null {
    const m = circularRailPair(rails);
    return m && ((rings, origin, sink) => circularRegionMeasure(m, rings, origin, sink));
}

function signedArea(ring: readonly UV[]): number {
    let a = 0;
    for (let i = 0; i < ring.length; i++) {
        const [u0, v0] = ring[i];
        const [u1, v1] = ring[(i + 1) % ring.length];
        a += u0 * v1 - u1 * v0;
    }
    return a / 2;
}
