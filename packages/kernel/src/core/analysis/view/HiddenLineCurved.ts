/**
 * Hidden-line removal on curved faces that are not rail pairs: a planar
 * face bounded by curves ({@link PlanarCurvedFace}) and a face known only
 * as a parametric surface over a rectangle ({@link ParamFace}). Both
 * answer the pass's occlusion question on the true surface, never its
 * tessellation; `HiddenLineRailFace.ts` holds the rail-pair faces and the
 * shared shapes.
 */
import * as libm from '../../math/fdlibm';
import { invertMatrix4 } from '../../math/PinnedThreeMath';
import { hypot2 } from '../../math/hypot';
import { Vector3 } from '../../math/linear';

import type { Face, HalfEdge } from '../../half-edge/HalfEdgeMesh';
import { sampleHalfEdgeAtParameters } from '../../half-edge/EdgeTessellation';
import {
    faceSurfaceToMathSurface,
    isNurbsSurfaceBicubicFace,
    isRationalBezierBicubicPatchFace,
    isTangentDevelopable,
    rationalBezierBicubicPatchFaceToMathPatch,
} from '../../half-edge/FaceSurface';
import type { RationalBezierBicubicPatch } from '../../math/RationalBezierSurfaceMath';
import { decomposeNurbsSurfaceToRationalBezierPatches } from '../../math/NurbsSurfaceMath';
import { pointOnTangentDevelopable } from '../../math/TangentDevelopableMath';
import type { ProjectableMeshItem } from './ProjectedEntities';
import { COINCIDENT_ROUNDING_REL, CONTOUR_MIN_REACH_REL, DOMAIN_EDGE_REL, HIDDEN_DEPTH_ROUNDING_REL, POLE_NUDGE_FRACTION } from '../../math/tolerances/scene';
import { CENTRAL_DIFF_STEP } from '../../math/tolerances/shared';
import { PARAM_RESOLUTION, RESOLUTION_REL, TINY, UNIT_ZERO } from '../../math/tolerances/basis';
import { FACING_NOISE, TOUCH_COS, TOUCH_REL, keyOf, type CurvedOccluder, type SilhouettePolyline } from './HiddenLineRailFace';

/** Samples per edge when a non-arc curve is densified for containment. */
const CURVE_SAMPLES = 256;

/**
 * A rational bicubic Bézier patch's evaluator, `Σ BᵢBⱼ wᵢⱼ Pᵢⱼ / Σ BᵢBⱼ wᵢⱼ`
 * with the homogeneous net lifted once — the same surface as
 * `pointOnRationalBezierBicubic`, without its per-call validation and
 * allocation (the pass evaluates it millions of times).
 */
function rationalPatchEvaluator(patch: RationalBezierBicubicPatch): (u: number, v: number) => Vector3 {
    const hx = new Float64Array(16), hy = new Float64Array(16), hz = new Float64Array(16), hw = new Float64Array(16);
    for (let k = 0; k < 16; k++) {
        const w = patch.weights[k];
        const P = patch.controls[k];
        hx[k] = P.x * w; hy[k] = P.y * w; hz[k] = P.z * w; hw[k] = w;
    }
    const bu = new Float64Array(4), bv = new Float64Array(4);
    const basis = (t: number, out: Float64Array) => {
        const s = 1 - t;
        out[0] = s * s * s; out[1] = 3 * t * s * s; out[2] = 3 * t * t * s; out[3] = t * t * t;
    };
    return (u, v) => {
        basis(u, bu);
        basis(v, bv);
        let x = 0, y = 0, z = 0, w = 0;
        for (let i = 0; i < 4; i++) {
            for (let j = 0; j < 4; j++) {
                const b = bu[i] * bv[j];
                const k = i * 4 + j;
                x += b * hx[k]; y += b * hy[k]; z += b * hz[k]; w += b * hw[k];
            }
        }
        return new Vector3(x / w, y / w, z / w);
    };
}
/**
 * A planar face bounded by curves (a disc cap, a pac-man, an arched
 * window's pane): the plane is exact, and so is containment — the
 * even-odd count against every loop meets arcs as true circles, and
 * ellipses (ADR-107) as true ellipses. Other
 * curve kinds are densified to 256 samples an edge.
 * @internal
 */
export class PlanarCurvedFace implements CurvedOccluder {
    private readonly item: ProjectableMeshItem;
    private readonly inverse;
    private readonly origin: Vector3;
    private readonly normal: Vector3;
    private readonly e1: Vector3;
    private readonly e2: Vector3;
    private readonly loops: HalfEdge[][];
    private readonly scale: number;

    constructor(item: ProjectableMeshItem, face: Face, loops: HalfEdge[][]) {
        this.item = item;
        this.inverse = invertMatrix4(item.worldMatrix.clone());
        this.loops = loops;
        // Newell normal of the densified outer boundary (exists with fewer
        // than three corners: a disc, a digon).
        const ring = loops[0].flatMap((he) => edgeSamples(he, 16).slice(0, -1));
        const nrm = new Vector3();
        for (let i = 0; i < ring.length; i++) {
            const a = ring[i];
            const b = ring[(i + 1) % ring.length];
            nrm.x += (a.y - b.y) * (a.z + b.z);
            nrm.y += (a.z - b.z) * (a.x + b.x);
            nrm.z += (a.x - b.x) * (a.y + b.y);
        }
        this.normal = nrm.normalize();
        this.origin = ring[0].clone();
        const ref = Math.abs(this.normal.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
        this.e1 = ref.sub(this.normal.clone().multiplyScalar(ref.dot(this.normal))).normalize();
        this.e2 = new Vector3().crossVectors(this.normal, this.e1);
        // World length of a unit in-plane step (the instance's scale).
        const m = item.worldMatrix;
        this.scale = Math.max(TINY, this.e1.clone().applyMatrix4(m).sub(new Vector3().applyMatrix4(m)).length());
        void face;
    }

    /** Whether a point of the face's plane (local) is inside it. */
    contains(p: Vector3): boolean {
        const px = p.clone().sub(this.origin).dot(this.e1);
        const py = p.clone().sub(this.origin).dot(this.e2);
        const to2 = (q: Vector3): [number, number] => {
            const d = q.clone().sub(this.origin);
            return [d.dot(this.e1), d.dot(this.e2)];
        };
        let inside = false;
        const segment = (a: [number, number], b: [number, number]) => {
            if ((a[1] > py) !== (b[1] > py)) {
                const x = a[0] + (py - a[1]) * (b[0] - a[0]) / (b[1] - a[1]);
                if (x > px) inside = !inside;
            }
        };
        for (const loop of this.loops) {
            for (const he of loop) {
                const curve = he.curve;
                if (curve.type === 'arc' && Math.abs(Math.abs(curve.normal.dot(this.normal)) - 1) <= PARAM_RESOLUTION) {
                    const [cx, cy] = to2(curve.center);
                    const dy = py - cy;
                    const disc = curve.radius * curve.radius - dy * dy;
                    if (disc <= 0) continue;
                    const binormal = new Vector3().crossVectors(curve.normal, curve.refAxis);
                    const sweep = Math.abs(curve.sweepAngle);
                    const sign = Math.sign(curve.sweepAngle) || 1;
                    for (const x of [cx - Math.sqrt(disc), cx + Math.sqrt(disc)]) {
                        if (x <= px) continue;
                        const q = this.origin.clone().addScaledVector(this.e1, x).addScaledVector(this.e2, py).sub(curve.center);
                        const theta = libm.atan2(q.dot(binormal), q.dot(curve.refAxis));
                        let rel = sign * (theta - curve.startAngle);
                        rel = ((rel % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
                        // A full circle covers every angle; otherwise half-open.
                        if (sweep >= 2 * Math.PI - UNIT_ZERO || rel < sweep) inside = !inside;
                    }
                    continue;
                }
                if (curve.type === 'ellipse') {
                    // ADR-107 — an ellipse in the face's plane, crossed
                    // exactly: the plane's line at height py meets
                    // C + cos θ·U + sin θ·V where a·cos θ + b·sin θ = py − Cy.
                    const U = curve.axisU, V = curve.axisV;
                    const nE = new Vector3().crossVectors(U, V);
                    const nLen = nE.length();
                    if (nLen > 0 && Math.abs(Math.abs(nE.dot(this.normal)) / nLen - 1) <= PARAM_RESOLUTION) {
                        const [cx, cy] = to2(curve.center);
                        const ax = U.dot(this.e1), ay = U.dot(this.e2);
                        const bx = V.dot(this.e1), by = V.dot(this.e2);
                        const R = hypot2(ay, by);
                        const rhs = py - cy;
                        if (!(R > 0) || Math.abs(rhs) >= R) continue;
                        const phi = libm.atan2(by, ay);
                        const delta = libm.acos(rhs / R);
                        const sweep = Math.abs(curve.sweepAngle);
                        const sign = Math.sign(curve.sweepAngle) || 1;
                        for (const theta of [phi - delta, phi + delta]) {
                            const x = cx + ax * libm.cos(theta) + bx * libm.sin(theta);
                            if (x <= px) continue;
                            let rel = sign * (theta - curve.startAngle);
                            rel = ((rel % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
                            if (sweep >= 2 * Math.PI - UNIT_ZERO || rel < sweep) inside = !inside;
                        }
                        continue;
                    }
                }
                const pts = edgeSamples(he, curve.type === 'line' ? 1 : CURVE_SAMPLES).map(to2);
                for (let i = 0; i + 1 < pts.length; i++) segment(pts[i], pts[i + 1]);
            }
        }
        return inside;
    }

    covers(q: Vector3, n: Vector3, margin: number, keep: (p: Vector3) => boolean): boolean {
        const ql = q.clone().applyMatrix4(this.inverse);
        const dl = q.clone().add(n).applyMatrix4(this.inverse).sub(ql);
        const den = dl.dot(this.normal);
        if (Math.abs(den) < TINY) return false;
        const t = this.origin.clone().sub(ql).dot(this.normal) / den;
        const hitLocal = ql.clone().addScaledVector(dl, t);
        const hit = hitLocal.clone().applyMatrix4(this.item.worldMatrix);
        if (hit.clone().sub(q).dot(n) <= margin) return false;
        if (!keep(hit)) return false;
        // More than the margin inside: the hit and its four neighbors the
        // margin away in the plane (mesh-local, through the matrix's scale).
        if (!this.contains(hitLocal)) return false;
        if (margin <= 0) return true;
        const el = margin / this.scale;
        return [this.e1, this.e2].every((e) => this.contains(hitLocal.clone().addScaledVector(e, el))
                && this.contains(hitLocal.clone().addScaledVector(e, -el)));
    }
}

/** Points along a half-edge from its origin to its vertex, mesh-local. */
function edgeSamples(he: HalfEdge, count: number): Vector3[] {
    return sampleHalfEdgeAtParameters(he, Array.from({ length: count + 1 }, (_, i) => i / count));
}

/** Coarse grid (cells a side) seeding the ray–surface Newton solve. */
const SEED_GRID = 32;
/** Marching-squares grid (cells a side) for a parametric silhouette. */
const CONTOUR_GRID = 64;
/** Buckets a side of a parametric face's projected seed-cell index. */
const BUCKETS = 16;
/** Offset of the interior contour grid lines, in cells (irrational-ish). */
const GRID_SHIFT = 0.1372;
/** Relative step for a parametric surface's central differences. */
const PARAM_H = CENTRAL_DIFF_STEP;

/**
 * A curved face known only as a parametric surface over a rectangle —
 * the grid kinds: a rational bicubic Bézier patch, a
 * bicubic NURBS surface (its Bézier pieces side by side), a
 * tangent-developable. None carries a `(u, v)` trim contract, so a face
 * with holes is not admitted here (its triangles keep deciding).
 * @internal
 */
export class ParamFace implements CurvedOccluder {
    private readonly matrix;
    private readonly local: (u: number, v: number) => Vector3;
    readonly u0: number;
    readonly u1: number;
    readonly v0: number;
    readonly v1: number;
    /** World points on a (SEED_GRID + 1)² grid, row-major in u. */
    private readonly seeds: Vector3[];
    private readonly extent: number;
    /** The seed cells projected along the view: boxes, bucketed on a 2D grid. */
    private projected: {
        n: Vector3; e1: Vector3; e2: Vector3;
        boxes: Float64Array; depth: Float64Array; x0: number; y0: number; cw: number; ch: number; buckets: number[][];
    } | null = null;

    constructor(
        item: ProjectableMeshItem,
        local: (u: number, v: number) => Vector3,
        [u0, u1]: readonly [number, number],
        [v0, v1]: readonly [number, number],
    ) {
        this.matrix = item.worldMatrix;
        this.local = local;
        this.u0 = u0; this.u1 = u1; this.v0 = v0; this.v1 = v1;
        this.seeds = [];
        for (let i = 0; i <= SEED_GRID; i++) {
            for (let j = 0; j <= SEED_GRID; j++) this.seeds.push(this.point(this.uAt(i / SEED_GRID), this.vAt(j / SEED_GRID)));
        }
        let lo = Infinity, hi = -Infinity;
        for (const p of this.seeds) { lo = Math.min(lo, p.x, p.y, p.z); hi = Math.max(hi, p.x, p.y, p.z); }
        this.extent = Math.max(hi - lo, TINY);
    }

    /** The parametric face of a grid kind, or null (another kind, or holed). */
    static of(item: ProjectableMeshItem, face: Face): ParamFace | null {
        if (face.innerLoops.length > 0) return null;
        const s = face.surface;
        if (isRationalBezierBicubicPatchFace(s)) {
            const evaluate = rationalPatchEvaluator(rationalBezierBicubicPatchFaceToMathPatch(s));
            return new ParamFace(item, evaluate, [0, 1], [0, 1]);
        }
        if (isNurbsSurfaceBicubicFace(s)) {
            const pieces: readonly (readonly RationalBezierBicubicPatch[])[] = s.cachedPatches
                ?? decomposeNurbsSurfaceToRationalBezierPatches(s.surface);
            const nu = pieces.length;
            const nv = pieces[0]?.length ?? 0;
            if (nu === 0 || nv === 0) return null;
            const evaluators = pieces.map((row) => row.map(rationalPatchEvaluator));
            // Piece (i, j) spans [i, i + 1] × [j, j + 1]; neighbors share their seam.
            return new ParamFace(item, (u, v) => {
                const i = Math.min(nu - 1, Math.max(0, Math.floor(u)));
                const j = Math.min(nv - 1, Math.max(0, Math.floor(v)));
                return evaluators[i][j](u - i, v - j);
            }, [0, nu], [0, nv]);
        }
        if (isTangentDevelopable(s)) {
            const surface = faceSurfaceToMathSurface(s);
            return new ParamFace(item, (t, sv) => pointOnTangentDevelopable(surface, t, sv), [0, 1], s.rulingRange);
        }
        return null;
    }

    /**
     * The seed cells' boxes seen along `n` — each the box of its four
     * corners, grown by a tenth of its size for the surface's bulge
     * between them — bucketed on a 2D grid. Once per view direction.
     */
    private project(n: Vector3) {
        if (this.projected && this.projected.n.equals(n)) return this.projected;
        const e1 = Math.abs(n.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
        e1.addScaledVector(n, -e1.dot(n)).normalize();
        const e2 = new Vector3().crossVectors(n, e1);
        const G = SEED_GRID + 1;
        const px = this.seeds.map((p) => p.dot(e1));
        const py = this.seeds.map((p) => p.dot(e2));
        const boxes = new Float64Array(SEED_GRID * SEED_GRID * 4);
        // Each cell's nearest depth toward the viewer, grown like its box.
        const depth = new Float64Array(SEED_GRID * SEED_GRID);
        const pd = this.seeds.map((p) => p.dot(n));
        let X0 = Infinity, X1 = -Infinity, Y0 = Infinity, Y1 = -Infinity;
        for (let i = 0; i < SEED_GRID; i++) {
            for (let j = 0; j < SEED_GRID; j++) {
                const ks = [i * G + j, (i + 1) * G + j, (i + 1) * G + j + 1, i * G + j + 1];
                let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
                for (const k of ks) {
                    x0 = Math.min(x0, px[k]); x1 = Math.max(x1, px[k]);
                    y0 = Math.min(y0, py[k]); y1 = Math.max(y1, py[k]);
                }
                // The size in 3D, not in projection: a cell seen edge-on
                // still bulges by its own curvature.
                const size = Math.max(this.seeds[ks[0]].distanceTo(this.seeds[ks[2]]), this.seeds[ks[1]].distanceTo(this.seeds[ks[3]]));
                const g = 0.1 * size;
                const o = 4 * (i * SEED_GRID + j);
                boxes[o] = x0 - g; boxes[o + 1] = x1 + g; boxes[o + 2] = y0 - g; boxes[o + 3] = y1 + g;
                depth[i * SEED_GRID + j] = Math.max(...ks.map((k) => pd[k])) + g;
                X0 = Math.min(X0, boxes[o]); X1 = Math.max(X1, boxes[o + 1]);
                Y0 = Math.min(Y0, boxes[o + 2]); Y1 = Math.max(Y1, boxes[o + 3]);
            }
        }
        const cw = Math.max((X1 - X0) / BUCKETS, TINY), ch = Math.max((Y1 - Y0) / BUCKETS, TINY);
        const buckets: number[][] = Array.from({ length: BUCKETS * BUCKETS }, () => []);
        for (let c = 0; c < SEED_GRID * SEED_GRID; c++) {
            const o = 4 * c;
            const i0 = Math.max(0, Math.floor((boxes[o] - X0) / cw)), i1 = Math.min(BUCKETS - 1, Math.floor((boxes[o + 1] - X0) / cw));
            const j0 = Math.max(0, Math.floor((boxes[o + 2] - Y0) / ch)), j1 = Math.min(BUCKETS - 1, Math.floor((boxes[o + 3] - Y0) / ch));
            for (let bj = j0; bj <= j1; bj++) for (let bi = i0; bi <= i1; bi++) buckets[bj * BUCKETS + bi].push(c);
        }
        this.projected = { n: n.clone(), e1, e2, boxes, depth, x0: X0, y0: Y0, cw, ch, buckets };
        return this.projected;
    }

    /**
     * The seed grid as world triangles — this face's nominating
     * triangles (the converter's own triangulation of a grid kind can
     * be as coarse as its corner quad).
     */
    gridTriangles(): [Vector3, Vector3, Vector3][] {
        const G = SEED_GRID + 1;
        const out: [Vector3, Vector3, Vector3][] = [];
        for (let i = 0; i < SEED_GRID; i++) {
            for (let j = 0; j < SEED_GRID; j++) {
                const a = this.seeds[i * G + j], b = this.seeds[(i + 1) * G + j];
                const c = this.seeds[(i + 1) * G + j + 1], d = this.seeds[i * G + j + 1];
                out.push([a, b, c], [a, c, d]);
            }
        }
        return out;
    }

    private uAt(f: number): number { return this.u0 + (this.u1 - this.u0) * f; }
    private vAt(f: number): number { return this.v0 + (this.v1 - this.v0) * f; }

    /** The surface at (u, v), world (clamped to the domain). */
    point(u: number, v: number): Vector3 {
        const uc = Math.min(this.u1, Math.max(this.u0, u));
        const vc = Math.min(this.v1, Math.max(this.v0, v));
        return this.local(uc, vc).applyMatrix4(this.matrix);
    }

    /** ∂S/∂u and ∂S/∂v by central (one-sided at the domain's edge) differences. */
    private partials(u: number, v: number): [Vector3, Vector3] {
        const d = (x: number, lo: number, hi: number, at: (x: number) => Vector3): Vector3 => {
            const h = PARAM_H * (hi - lo);
            // Second order everywhere: central inside, one-sided at an edge.
            if (x - h >= lo && x + h <= hi) return at(x + h).sub(at(x - h)).divideScalar(2 * h);
            const s = x - h < lo ? 1 : -1;
            return at(x).multiplyScalar(-3).add(at(x + s * h).multiplyScalar(4)).sub(at(x + 2 * s * h))
                .divideScalar(2 * s * h);
        };
        const Su = d(u, this.u0, this.u1, (x) => this.point(x, v));
        const Sv = d(v, this.v0, this.v1, (y) => this.point(u, y));
        return [Su, Sv];
    }

    /**
     * `N̂ · n`. Where the normal vanishes (a pole, a collapsed edge, an
     * edge of regression) it is the limit from just inside the domain;
     * NaN if that vanishes too.
     */
    private facing(u: number, v: number, n: Vector3): number {
        const at = (x: number, y: number): number => {
            const [Su, Sv] = this.partials(x, y);
            const N = new Vector3().crossVectors(Su, Sv);
            const len = N.length();
            return len > UNIT_ZERO * Su.length() * Sv.length() ? N.dot(n) / len : NaN;
        };
        const g = at(u, v);
        if (!Number.isNaN(g)) return g;
        const k = POLE_NUDGE_FRACTION;
        const cu = (this.u0 + this.u1) / 2, cv = (this.v0 + this.v1) / 2;
        return at(u + (cu - u) * k, v + (cv - v) * k);
    }

    covers(q: Vector3, n: Vector3, margin: number, keep: (p: Vector3) => boolean): boolean {
        const proj = this.project(n);
        const { e1, e2, boxes, depth, buckets } = proj;
        const qd = q.dot(n);
        const qx = q.dot(e1), qy = q.dot(e2);
        const bi = Math.floor((qx - proj.x0) / proj.cw), bj = Math.floor((qy - proj.y0) / proj.ch);
        if (bi < 0 || bj < 0 || bi >= BUCKETS || bj >= BUCKETS) return false;
        const tol = HIDDEN_DEPTH_ROUNDING_REL * this.extent;
        // Solutions already found for this ray (rejected ones): a cell
        // one of them lies in would converge to it again.
        const found: [number, number][] = [];
        const cu = (this.u1 - this.u0) / SEED_GRID, cv = (this.v1 - this.v0) / SEED_GRID;
        for (const cell of buckets[bj * BUCKETS + bi]) {
            const o = 4 * cell;
            if (qx < boxes[o] || qx > boxes[o + 1] || qy < boxes[o + 2] || qy > boxes[o + 3]) continue;
            // Nothing of this cell is in front of q.
            if (depth[cell] <= qd + margin) continue;
            const i = Math.floor(cell / SEED_GRID), j = cell % SEED_GRID;
            const ca = this.u0 + i * cu, cb = this.v0 + j * cv;
            if (found.some(([fu, fv]) => fu >= ca && fu <= ca + cu && fv >= cb && fv <= cb + cv)) continue;
            // Newton on the two in-plane components of S(u, v) − q.
            let u = this.uAt((i + 0.5) / SEED_GRID);
            let v = this.vAt((j + 0.5) / SEED_GRID);
            let ok = false;
            for (let it = 0; it < 40; it++) {
                const d = this.point(u, v).sub(q);
                const fx = d.dot(e1), fy = d.dot(e2);
                if (hypot2(fx, fy) <= tol) { ok = true; break; }
                const [Su, Sv] = this.partials(u, v);
                const a = Su.dot(e1), b = Sv.dot(e1), c = Su.dot(e2), dd = Sv.dot(e2);
                const det = a * dd - b * c;
                if (Math.abs(det) < TINY) break;
                u -= (dd * fx - b * fy) / det;
                v -= (a * fy - c * fx) / det;
                if (!Number.isFinite(u) || !Number.isFinite(v)) break;
                // Wander at most one cell outside the domain.
                const du = (this.u1 - this.u0) / SEED_GRID, dv = (this.v1 - this.v0) / SEED_GRID;
                if (u < this.u0 - du || u > this.u1 + du || v < this.v0 - dv || v > this.v1 + dv) break;
            }
            if (!ok) continue;
            found.push([u, v]);
            // More than the margin inside the domain (world, through the partials).
            const [Su, Sv] = this.partials(u, v);
            const mu = margin / Math.max(Su.length(), TINY);
            const mv = margin / Math.max(Sv.length(), TINY);
            if (u <= this.u0 + mu || u >= this.u1 - mu || v <= this.v0 + mv || v >= this.v1 - mv) continue;
            const hit = this.local(u, v).applyMatrix4(this.matrix);
            const tau = hit.clone().sub(q).dot(n);
            if (tau <= margin) continue;
            if (tau < TOUCH_REL * this.extent) {
                const N = new Vector3().crossVectors(Su, Sv);
                if (Math.abs(N.dot(n)) < TOUCH_COS * N.length()) continue;
            }
            if (!keep(hit)) continue;
            return true;
        }
        return false;
    }

    /**
     * The silhouette seen along `n`: the zero set of `N̂ · n`, contoured
     * by marching squares on the parameter grid, every point placed ON
     * the zero set by bisection along its grid line (so each is exact to
     * the last bit of the parameter, not to a chord). A contour that is
     * straight to 1e-9 of the face's extent (a tangent-developable's
     * ruling) is emitted as an exact line.
     */
    silhouettes(n: Vector3): SilhouettePolyline[] {
        const M = CONTOUR_GRID;
        // Interior grid lines sit off the symmetric parameters (½, ¼, …),
        // where a symmetric surface's contour would run ALONG a line.
        const line = (i: number) => (i === 0 || i === M ? i / M : (i + GRID_SHIFT) / M);
        const us = Array.from({ length: M + 1 }, (_, i) => this.uAt(line(i)));
        const vs = Array.from({ length: M + 1 }, (_, j) => this.vAt(line(j)));
        const g: number[] = [];
        for (let i = 0; i <= M; i++) for (let j = 0; j <= M; j++) g.push(this.facing(us[i], vs[j], n));
        const at = (i: number, j: number) => g[i * (M + 1) + j];
        const crossing = new Map<string, Vector3>();
        // Keyed by exact coordinates: the projection copies points.
        const uvOf = new Map<string, [number, number]>();
        const cellU = (this.u1 - this.u0) / M, cellV = (this.v1 - this.v0) / M;
        /**
         * The contour between two of its points: their (u, v) midway,
         * moved across the chord (in cell units) onto `N̂ · n = 0`.
         */
        const between = (p: Vector3, q: Vector3, t: number): Vector3 | null => {
            if (t <= 0) return p.clone();
            if (t >= 1) return q.clone();
            const a = uvOf.get(keyOf(p)), b = uvOf.get(keyOf(q));
            if (!a || !b) return null;
            const u = a[0] + (b[0] - a[0]) * t, v = a[1] + (b[1] - a[1]) * t;
            // Across the chord, in (u, v) scaled to cells, as far as the
            // chord is long: the contour's sag is a fraction of that.
            const du = (b[0] - a[0]) / cellU, dv = (b[1] - a[1]) / cellV;
            const len = hypot2(du, dv);
            if (!(len > 0)) return null;
            const pu = (-dv / len) * cellU * len, pv = (du / len) * cellV * len;
            const g0 = this.facing(u, v, n);
            if (Number.isNaN(g0)) return null;
            if (g0 === 0) return this.point(u, v);
            const chordPt = p.clone().lerp(q, t);
            const span = p.distanceTo(q);
            for (let reach = 1 / 256; reach <= 1; reach *= 2) {
                for (const sgn of [1, -1]) {
                    const g1 = this.facing(u + sgn * reach * pu, v + sgn * reach * pv, n);
                    if (!(g0 * g1 < 0)) continue;
                    let x0 = 0, x1 = sgn * reach;
                    for (let k = 0; k < 60; k++) {
                        const m = (x0 + x1) / 2;
                        if ((this.facing(u + m * pu, v + m * pv, n) < 0) === (g0 < 0)) x0 = m; else x1 = m;
                    }
                    const m = (x0 + x1) / 2;
                    const on = this.point(u + m * pu, v + m * pv);
                    // A zero far off the chord is another contour (or noise at a pole).
                    return on.distanceTo(chordPt) <= 0.5 * span ? on : null;
                }
            }
            return null;
        };
        /** The exact zero on a grid edge, or null when the ends do not straddle it. */
        const zero = (key: string, ua: number, va: number, ub: number, vb: number, ga: number, gb: number): string | null => {
            if (!(ga * gb < 0)) return null;
            // A sign change at the differences' noise level is no contour:
            // a face seen edge-on everywhere has none.
            if (Math.max(Math.abs(ga), Math.abs(gb)) < FACING_NOISE) return null;
            if (!crossing.has(key)) {
                let x0 = 0, x1 = 1;
                const f = (t: number) => this.facing(ua + (ub - ua) * t, va + (vb - va) * t, n);
                const sa = ga < 0;
                for (let k = 0; k < 60; k++) {
                    const m = (x0 + x1) / 2;
                    const fm = f(m);
                    if (Number.isNaN(fm)) break;
                    if ((fm < 0) === sa) x0 = m; else x1 = m;
                }
                const t = (x0 + x1) / 2;
                const uu = ua + (ub - ua) * t, vv = va + (vb - va) * t;
                const p = this.point(uu, vv);
                uvOf.set(keyOf(p), [uu, vv]);
                crossing.set(key, p);
            }
            return key;
        };
        const links = new Map<string, string[]>();
        const link = (a: string, b: string) => {
            (links.get(a) ?? links.set(a, []).get(a)!).push(b);
            (links.get(b) ?? links.set(b, []).get(b)!).push(a);
        };
        for (let i = 0; i < M; i++) {
            for (let j = 0; j < M; j++) {
                const c = [at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)];
                if (c.some(Number.isNaN)) continue;
                // Edges: bottom (i,j)-(i+1,j), right (i+1,j)-(i+1,j+1), top (i,j+1)-(i+1,j+1), left (i,j)-(i,j+1).
                const e = [
                    zero(`u${i}:${j}`, us[i], vs[j], us[i + 1], vs[j], c[0], c[1]),
                    zero(`v${i + 1}:${j}`, us[i + 1], vs[j], us[i + 1], vs[j + 1], c[1], c[2]),
                    zero(`u${i}:${j + 1}`, us[i], vs[j + 1], us[i + 1], vs[j + 1], c[3], c[2]),
                    zero(`v${i}:${j}`, us[i], vs[j], us[i], vs[j + 1], c[0], c[3]),
                ].filter((k): k is string => k !== null);
                if (e.length === 2) link(e[0], e[1]);
                else if (e.length === 4) {
                    // Saddle: pair by the center's sign.
                    const center = this.facing((us[i] + us[i + 1]) / 2, (vs[j] + vs[j + 1]) / 2, n);
                    if ((center < 0) === (c[0] < 0)) { link(e[0], e[1]); link(e[2], e[3]); }
                    else { link(e[0], e[3]); link(e[1], e[2]); }
                }
            }
        }
        // Walk the chains (open ones from an end first, then closed loops).
        const seen = new Set<string>();
        const chains: string[][] = [];
        const walk = (start: string) => {
            const chain = [start];
            seen.add(start);
            let cur = start;
            for (;;) {
                const next = (links.get(cur) ?? []).find((k) => !seen.has(k));
                if (!next) break;
                seen.add(next);
                chain.push(next);
                cur = next;
            }
            // A closed loop returns to its start.
            if (chain.length > 2 && (links.get(cur) ?? []).includes(start)) chain.push(start);
            chains.push(chain);
        };
        for (const [k, ns] of links) if (ns.length === 1 && !seen.has(k)) walk(k);
        for (const k of links.keys()) if (!seen.has(k)) walk(k);
        const tolLine = RESOLUTION_REL * this.extent;
        const out: SilhouettePolyline[] = [];
        const same = COINCIDENT_ROUNDING_REL * this.extent;
        for (const chain of chains) {
            // Coincident crossings (a collapsed edge: a pole) are one point.
            const pts: Vector3[] = [];
            for (const k of chain) {
                const p = crossing.get(k)!;
                if (pts.length === 0 || pts[pts.length - 1].distanceTo(p) > same) pts.push(p);
            }
            if (pts.length < 2) continue;
            // A contour under 1e-4 of the face in size is difference noise
            // about a degenerate point (a pole's limiting normal), not a
            // drawable outline.
            let reach = 0;
            for (const p of pts) reach = Math.max(reach, p.distanceTo(pts[0]));
            if (reach < CONTOUR_MIN_REACH_REL * this.extent) continue;
            // A contour ON a domain edge is that boundary edge, drawn
            // already (a sphere octant seen square-on): not repeated.
            const uvs = chain.map((k) => uvOf.get(keyOf(crossing.get(k)!))!);
            const du = DOMAIN_EDGE_REL * (this.u1 - this.u0), dv = DOMAIN_EDGE_REL * (this.v1 - this.v0);
            if ([[0, this.u0, du], [0, this.u1, du], [1, this.v0, dv], [1, this.v1, dv]]
                .some(([axis, edge, tol]) => uvs.every((uv) => Math.abs(uv[axis] - edge) <= tol))) continue;
            const a = pts[0], b = pts[pts.length - 1];
            const dir = b.clone().sub(a);
            const len = dir.length();
            const straight = len > tolLine
                && pts.every((p) => p.clone().sub(a).cross(dir).length() / len <= tolLine);
            out.push(straight ? { points: [a, b], exact: true } : { points: pts, exact: false, between });
        }
        return out;
    }
}

