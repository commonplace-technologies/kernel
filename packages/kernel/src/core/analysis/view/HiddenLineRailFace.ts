/**
 * Hidden-line removal on curved faces — rail-pair faces:
 * `ruled` and `developable-bezier`, the surface
 *
 *   S(u, v) = (1 − v)·A(u) + v·B(ũ),   ũ = 1 − u (or u for a matching
 *   monogon pairing, `resolveRailBFlip`), u, v ∈ [0, 1],
 *
 * which covers cylinders, cones, frustums, extruded curves, lofts and the
 * ADR-026 walls. Both questions the pass asks of such a face have exact
 * answers, evaluated on the rails themselves (never the tessellation):
 *
 * - **Silhouette**. With `D = B − A`, the normal is
 *   `N = S_u × S_v = (1 − v)·(A′ × D) + v·(B′ × D)`, so for the view
 *   direction `n`, `g(u, v) = N·n = (1 − v)·a(u) + v·b(u)` is LINEAR in v:
 *   at each u the silhouette point is `v* = a / (a − b)`. On a developable
 *   face `a` and `b` vanish together and the silhouette is the whole
 *   ruling at that u — an exact line. On a twisted face it is a curve
 *   whose every point is exact (only the fit into a contract curve is not).
 * - **Is a point behind the face?** A ray `q + τ·n` meets the surface
 *   where `q − A(u)` lies in the span of `D(u)` and `n`, i.e. at the roots
 *   of the scalar `f(u) = (D × n)·(q − A)`. Each root gives `v` and `τ`
 *   by a 2 × 2 solve; the point is covered when some root lies in the
 *   face (`v ∈ [0, 1]`, inside its trims, inside the drawing's kept band)
 *   in front of it (`τ > ε`).
 *
 * Rails are sampled with `sampleHalfEdgeAtParameters` (exact on lines,
 * arcs and Béziers) and mapped by the item's world matrix; derivatives
 * are central differences of those exact samples.
 */
import { invertMatrix4 } from '../../math/PinnedThreeMath';
import { Vector3 } from '../../math/linear';

import type { Face, HalfEdge } from '../../half-edge/HalfEdgeMesh';
import { sampleHalfEdgeAtParameters } from '../../half-edge/EdgeTessellation';
import {
    hasRails,
    } from '../../half-edge/FaceSurface';
import { isEffectivelyPlanar, resolveRailBFlip } from '../../half-edge/RuledSurface';
import { pointInFaceTrimmedTriState } from '../../half-edge/PointLocation';
import type { ProjectableMeshItem } from './ProjectedEntities';
import { SILHOUETTE_FACING_NOISE, SILHOUETTE_ROOT_MATCH, SILHOUETTE_TOUCH_COS, SILHOUETTE_TOUCH_REL } from '../../math/tolerances/scene';
import { CENTRAL_DIFF_STEP } from '../../math/tolerances/shared';
import { FLOAT64_EPSILON, PARAM_RESOLUTION, TINY, UNIT_ZERO_SQ } from '../../math/tolerances/basis';

/** Grid over u for root bracketing. */
const GRID = 128;
/** Bisection steps on a boolean state (2⁻⁵⁰ of the bracket). */
const BISECT = 50;
/** Central-difference step in u. */
const H = CENTRAL_DIFF_STEP;
/**
 * A facing value (`N̂ · n`, or `a`, `b`) below this at both ends of a step is difference noise.
 * @internal
 */
export const FACING_NOISE = SILHOUETTE_FACING_NOISE;
/**
 * A ray that meets a surface where it is tangent to it (`|N̂ · n|` under
 * TOUCH_COS) within TOUCH_REL of the model's extent of its start is
 * touching the surface at the start — a silhouette point on its own
 * face — not passing behind it. A solver converges on a tangency only
 * to about √tolerance, which is far above ε.
 * @internal
 */
export const TOUCH_COS = SILHOUETTE_TOUCH_COS;
/**
 * @internal
 */
export const TOUCH_REL = SILHOUETTE_TOUCH_REL;

/**
 * A traced silhouette: world points, and whether it is an exact line.
 * @internal
 */
export interface SilhouettePolyline {
    points: Vector3[];
    /** A developable face's ruling: two exact points on a straight line. */
    exact: boolean;
    /** A traced curve's points between its points (`HiddenLineTypes.CurveBetween`). */
    between?: (a: Vector3, b: Vector3, t: number) => Vector3 | null;
}
/**
 * A point's exact coordinates, as a map key.
 * @internal
 */
export const keyOf = (p: Vector3): string => `${p.x},${p.y},${p.z}`;

/**
 * A root of `f` in `[x0, x1]` where `f0 = f(x0)` and `f1 = f(x1)` differ
 * in sign: regula falsi with the Illinois modification, to the last bit.
 */
function refineRoot(f: (x: number) => number, x0: number, x1: number, f0: number, f1: number): number {
    let side = 0;
    for (let k = 0; k < 100; k++) {
        const x = (x0 * f1 - x1 * f0) / (f1 - f0);
        if (!(x > Math.min(x0, x1) && x < Math.max(x0, x1))) return (x0 + x1) / 2;
        const fx = f(x);
        if (fx === 0) return x;
        if ((fx < 0) === (f1 < 0)) {
            x1 = x; f1 = fx;
            if (side === -1) f0 /= 2;
            side = -1;
        } else {
            x0 = x; f0 = fx;
            if (side === 1) f1 /= 2;
            side = 1;
        }
        if (Math.abs(x1 - x0) <= 4 * FLOAT64_EPSILON * Math.max(1, Math.abs(x0))) break;
    }
    return (x0 + x1) / 2;
}

/**
 * The occlusion questions the pass asks of one exactly-known face.
 * @internal
 */
export interface CurvedOccluder {
    /**
     * Whether the ray `q + τ·n` (τ > `margin`, toward the viewer) meets
     * the face more than `margin` inside its boundary, at a point `keep`
     * accepts. The pass decides with `margin = ε`, so a line on the face
     * or on its outline stays visible, and measures with 0.
     */
    covers(q: Vector3, n: Vector3, margin: number, keep: (p: Vector3) => boolean): boolean;
}

/**
 * One curved rail-pair face of a placed item, evaluated in world space.
 * @internal
 */
export class RailPairFace implements CurvedOccluder {
    readonly face: Face;
    private readonly item: ProjectableMeshItem;
    private readonly railAEdge: HalfEdge;
    private readonly railBEdge: HalfEdge;
    private readonly flipB: boolean;
    private readonly closed: boolean;
    private readonly holed: boolean;
    private readonly inverse;
    /** Rails at `u = i / GRID`, world. */
    private readonly gridA: Vector3[];
    private readonly gridB: Vector3[];

    constructor(item: ProjectableMeshItem, face: Face) {
        if (!hasRails(face.surface)) throw new Error('RailPairFace: face has no rails');
        this.item = item;
        this.face = face;
        this.railAEdge = face.surface.railA;
        this.railBEdge = face.surface.railB;
        this.flipB = resolveRailBFlip(this.railAEdge, this.railBEdge);
        this.closed = this.railAEdge.twin?.vertex === this.railAEdge.vertex
            && this.railBEdge.twin?.vertex === this.railBEdge.vertex;
        this.holed = face.innerLoops.length > 0;
        this.inverse = invertMatrix4(item.worldMatrix.clone());
        const us = Array.from({ length: GRID + 1 }, (_, i) => i / GRID);
        const m = item.worldMatrix;
        this.gridA = sampleHalfEdgeAtParameters(this.railAEdge, us).map((p) => p.applyMatrix4(m));
        this.gridB = sampleHalfEdgeAtParameters(this.railBEdge, us.map((x) => (this.flipB ? 1 - x : x)))
            .map((p) => p.applyMatrix4(m));
    }

    /** A curved rail-pair face of `item`, or null (planar, or no rails). */
    static of(item: ProjectableMeshItem, face: Face): RailPairFace | null {
        if (!hasRails(face.surface)) return null;
        if (isEffectivelyPlanar(item.mesh, face)) return null;
        return new RailPairFace(item, face);
    }

    private wrap(u: number): number {
        if (!this.closed) return Math.min(1, Math.max(0, u));
        return ((u % 1) + 1) % 1;
    }

    /** Rail A at u, world. */
    railA(u: number): Vector3 {
        return sampleHalfEdgeAtParameters(this.railAEdge, [this.wrap(u)])[0].applyMatrix4(this.item.worldMatrix);
    }

    /** Rail B at the point paired with u, world. */
    railB(u: number): Vector3 {
        const w = this.wrap(u);
        return sampleHalfEdgeAtParameters(this.railBEdge, [this.flipB ? 1 - w : w])[0].applyMatrix4(this.item.worldMatrix);
    }

    point(u: number, v: number): Vector3 {
        return this.railA(u).multiplyScalar(1 - v).addScaledVector(this.railB(u), v);
    }

    /** Derivative of a rail in u by a central (or one-sided) difference. */
    private tangent(rail: (u: number) => Vector3, u: number): Vector3 {
        const lo = this.closed ? u - H : Math.max(0, u - H);
        const hi = this.closed ? u + H : Math.min(1, u + H);
        return rail(hi).sub(rail(lo)).divideScalar(hi - lo);
    }

    /** `a(u), b(u)`: the normal's view component on each rail, dimensionless. */
    private ab(u: number, n: Vector3): [number, number] {
        const A = this.railA(u);
        const D = this.railB(u).sub(A);
        const dA = this.tangent((x) => this.railA(x), u);
        const dB = this.tangent((x) => this.railB(x), u);
        const scale = D.length() * Math.max(dA.length(), dB.length(), TINY);
        const a = new Vector3().crossVectors(dA, D).dot(n) / scale;
        const b = new Vector3().crossVectors(dB, D).dot(n) / scale;
        return [a, b];
    }

    /** Whether a world point on the surface is strictly inside the face's trims. */
    insideTrims(world: Vector3): boolean {
        if (!this.holed) return true;
        const local = world.clone().applyMatrix4(this.inverse);
        return pointInFaceTrimmedTriState(this.item.mesh, local, this.face) === 'inside';
    }

    /**
     * Roots of `f` over the face's u domain, bracketed on the grid
     * (`vals[i] = f(i / GRID)`) and refined on the exact rails.
     */
    private roots(f: (u: number) => number, vals: readonly number[], noise = 0): number[] {
        const out: number[] = [];
        for (let i = 0; i < GRID; i++) {
            const f0 = vals[i];
            const f1 = vals[i + 1];
            if (Math.max(Math.abs(f0), Math.abs(f1)) < noise) continue;
            if (f0 === 0) { out.push(i / GRID); continue; }
            if (f0 * f1 > 0 || f1 === 0) continue;
            out.push(refineRoot(f, i / GRID, (i + 1) / GRID, f0, f1));
        }
        if (vals[GRID] === 0 && !this.closed) out.push(1);
        // A pair of roots closer than one cell leaves no sign change on the
        // grid (a ray grazing past a silhouette): where |f| has a discrete
        // minimum, minimize across the neighboring cells, and a minimum
        // past zero splits the bracket in two.
        for (let i = 0; i <= GRID; i++) {
            const lo = i > 0 ? i - 1 : this.closed ? GRID - 1 : -1;
            const hi = i < GRID ? i + 1 : this.closed ? 1 : -1;
            if (lo < 0 || hi < 0) continue;
            const fi = vals[i];
            if (fi === 0 || vals[lo] * fi <= 0 || vals[hi] * fi <= 0) continue;
            if (!(Math.abs(fi) < Math.abs(vals[lo]) && Math.abs(fi) <= Math.abs(vals[hi]))) continue;
            const a = (i - 1) / GRID, b = (i + 1) / GRID;
            const sgn = Math.sign(fi);
            const g = (u: number) => sgn * f(u);
            // Golden-section minimum of g on [a, b].
            const r = (Math.sqrt(5) - 1) / 2;
            let x0 = a, x3 = b, x1 = x3 - r * (x3 - x0), x2 = x0 + r * (x3 - x0);
            let g1 = g(x1), g2 = g(x2);
            for (let k = 0; k < 80 && g1 > 0 && g2 > 0; k++) {
                if (g1 < g2) { x3 = x2; x2 = x1; g2 = g1; x1 = x3 - r * (x3 - x0); g1 = g(x1); }
                else { x0 = x1; x1 = x2; g1 = g2; x2 = x0 + r * (x3 - x0); g2 = g(x2); }
            }
            const [xm, gm] = g1 <= g2 ? [x1, g1] : [x2, g2];
            if (!(gm < 0)) continue;
            const ga = g(a), gb = g(b);
            if (ga > 0) out.push(refineRoot(g, a, xm, ga, gm));
            if (gb > 0) out.push(refineRoot(g, xm, b, gm, gb));
        }
        return out;
    }

    /**
     * The face's silhouette seen along `n`, inside its trims: exact
     * rulings on a developable face, exact-point curves on a twisted one.
     * A silhouette on the face's own boundary (`u = 0` or `1`) is that
     * boundary edge, drawn already, and is not repeated; a face seen
     * edge-on everywhere (a cylinder along its axis) has none.
     */
    silhouettes(n: Vector3): SilhouettePolyline[] {
        const us = Array.from({ length: GRID + 1 }, (_, i) => i / GRID);
        const abs = us.map((x) => this.ab(x, n));
        if (abs.every(([a, b]) => Math.abs(a) <= PARAM_RESOLUTION && Math.abs(b) <= PARAM_RESOLUTION)) return [];
        const out: SilhouettePolyline[] = [];
        const onBoundary = (u: number) => u <= PARAM_RESOLUTION || u >= 1 - PARAM_RESOLUTION;
        const rootsA = this.roots((x) => this.ab(x, n)[0], abs.map(([a]) => a), FACING_NOISE);
        const rootsB = this.roots((x) => this.ab(x, n)[1], abs.map(([, b]) => b), FACING_NOISE);
        const used = new Set<number>();
        // Developable: a and b vanish together — the whole ruling.
        const developable: number[] = [];
        for (const ua of rootsA) {
            const j = rootsB.findIndex((ub, k) => !used.has(k) && Math.abs(ub - ua) <= SILHOUETTE_ROOT_MATCH);
            if (j < 0) continue;
            used.add(j);
            const u = (ua + rootsB[j]) / 2;
            developable.push(u);
            if (onBoundary(u)) continue;
            out.push(...this.trimmed([this.point(u, 0), this.point(u, 1)], true));
        }
        // Twisted: v* = a / (a − b) wherever a and b differ in sign. The
        // curve between two of its points is v*(u) at the u between theirs.
        // Keyed by exact coordinates: the projection copies points.
        const uOf = new Map<string, number>();
        const onCurve = (u: number): Vector3 | null => {
            const [a, b] = this.ab(u, n);
            if (!(a * b < 0)) return null;
            const p = this.point(u, a / (a - b));
            uOf.set(keyOf(p), u);
            return p;
        };
        const between = (p: Vector3, q: Vector3, t: number): Vector3 | null => {
            if (t <= 0) return p.clone();
            if (t >= 1) return q.clone();
            const up = uOf.get(keyOf(p)), uq = uOf.get(keyOf(q));
            if (up === undefined || uq === undefined) return null;
            return onCurve(up + (uq - up) * t);
        };
        const curve: Vector3[] = [];
        const flush = () => {
            if (curve.length >= 2) out.push(...this.trimmed([...curve], false, between));
            curve.length = 0;
        };
        const steps = GRID * 4;
        for (let i = 0; i <= steps; i++) {
            const u = i / steps;
            if (developable.some((d) => Math.abs(d - u) <= 2 / steps)) { flush(); continue; }
            const [a, b] = this.ab(u, n);
            const p = a * b < 0 && Math.max(Math.abs(a), Math.abs(b)) >= FACING_NOISE ? onCurve(u) : null;
            if (p) curve.push(p);
            else flush();
        }
        flush();
        return out;
    }

    /** Split a polyline on the surface where it leaves the face's trims. */
    private trimmed(
        points: Vector3[],
        exact: boolean,
        between: (a: Vector3, b: Vector3, t: number) => Vector3 | null = (a, b, t) => a.clone().lerp(b, t),
    ): SilhouettePolyline[] {
        const on = (a: Vector3, b: Vector3, t: number) => between(a, b, t) ?? a.clone().lerp(b, t);
        if (!this.holed) return [exact ? { points, exact } : { points, exact, between }];
        // Densify (on the curve) so a hole between two samples is not skipped.
        const dense: Vector3[] = [];
        const steps = exact ? GRID : 4;
        for (let i = 0; i + 1 < points.length; i++) {
            for (let k = 0; k < steps; k++) dense.push(k === 0 ? points[i] : on(points[i], points[i + 1], k / steps));
        }
        dense.push(points[points.length - 1]);
        const out: SilhouettePolyline[] = [];
        // The ends lie on the face's rails, where containment reads
        // "boundary" or worse: they take their inner neighbor's state.
        const last = dense.length - 1;
        const stateAt = (i: number) => this.insideTrims(dense[i === 0 ? 1 : i === last ? last - 1 : i]);
        let run: Vector3[] = [];
        let prevIn = stateAt(0);
        if (prevIn) run.push(dense[0]);
        for (let i = 1; i < dense.length; i++) {
            const inside = stateAt(i);
            if (inside !== prevIn) {
                let x0 = 0, x1 = 1;
                for (let k = 0; k < BISECT; k++) {
                    const m = (x0 + x1) / 2;
                    if (this.insideTrims(on(dense[i - 1], dense[i], m)) === prevIn) x0 = m; else x1 = m;
                }
                const cross = on(dense[i - 1], dense[i], (x0 + x1) / 2);
                run.push(cross);
                if (prevIn) {
                    if (run.length >= 2) out.push({ points: run, exact });
                    run = [];
                } else {
                    run = [cross];
                }
                prevIn = inside;
            }
            if (inside) run.push(dense[i]);
        }
        if (run.length >= 2) out.push({ points: run, exact });
        // A ruling's pieces are straight: two points each.
        return exact
            ? out.map((p) => ({ points: [p.points[0], p.points[p.points.length - 1]], exact }))
            : out.map((p) => ({ ...p, between }));
    }

    covers(q: Vector3, n: Vector3, margin: number, keep: (p: Vector3) => boolean): boolean {
        const Dn = new Vector3();
        const w = new Vector3();
        const fAt = (A: Vector3, B: Vector3) => {
            Dn.subVectors(B, A).cross(n);
            return Dn.dot(w.subVectors(q, A));
        };
        const f = (u: number) => fAt(this.railA(u), this.railB(u));
        const vals = this.gridA.map((A, i) => fAt(A, this.gridB[i]));
        for (const u of this.roots(f, vals)) {
            const A = this.railA(u);
            const D = this.railB(u).sub(A);
            Dn.crossVectors(D, n);
            const den = Dn.lengthSq();
            if (den < UNIT_ZERO_SQ * D.lengthSq()) continue; // a ruling along the view axis
            w.subVectors(q, A);
            // q − A = v·D − τ·n  ⇒  (q − A) × n = v·(D × n).
            const v = new Vector3().crossVectors(w, n).dot(Dn) / den;
            // More than the margin from either rail, and from an open face's end rulings.
            const dv = margin / Math.sqrt(D.lengthSq());
            if (v <= dv || v >= 1 - dv) continue;
            if (!this.closed && this.nearEndRuling(u, margin)) continue;
            const hit = A.addScaledVector(D, v);
            const tau = w.subVectors(hit, q).dot(n);
            if (tau <= margin) continue;
            if (tau < TOUCH_REL * this.extent() && this.touches(u, v, n)) continue;
            if (!keep(hit)) continue;
            if (!this.insideTrims(hit)) continue;
            return true;
        }
        return false;
    }

    /** The face's size (its rails' sample box), for relative tolerances. */
    private extent(): number {
        let lo = Infinity, hi = -Infinity;
        for (const p of [...this.gridA, ...this.gridB]) { lo = Math.min(lo, p.x, p.y, p.z); hi = Math.max(hi, p.x, p.y, p.z); }
        return Math.max(hi - lo, TINY);
    }

    /** Whether the view direction is tangent to the surface at (u, v). */
    private touches(u: number, v: number, n: Vector3): boolean {
        const [a, b] = this.ab(u, n);
        return Math.abs((1 - v) * a + v * b) < TOUCH_COS;
    }

    /** Whether u is within `eps` (along rail A) of the face's end rulings. */
    private nearEndRuling(u: number, eps: number): boolean {
        const i = Math.min(GRID - 1, Math.floor(u * GRID));
        const speed = Math.max(this.gridA[i + 1].distanceTo(this.gridA[i]), this.gridB[i + 1].distanceTo(this.gridB[i])) * GRID;
        const du = speed > 0 ? eps / speed : 0;
        return u <= du || u >= 1 - du;
    }
}
