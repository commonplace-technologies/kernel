/**
 * Hidden-line removal: which parts of a drawing's lines something in
 * front of them covers, exact at the breaks. {@link buildVisibilityTester}
 * builds one camera's tester; `ProjectedEntities.ts` asks it about every
 * `'solid'` run.
 *
 * ## Occluders
 *
 * Every face of the kept geometry, two-sided, from the same triangulation
 * the composer uses (`halfEdgeToMeshGL`, so holes stay open and curved
 * faces come densified), in float64 world space (the report's position
 * table — the soup's float32 copy tilts thin triangles at building
 * scale). Each triangle is clipped to the part the drawing
 * keeps behind its cut surface, per jog run: `u ∈ [from, to]`,
 * `s ≤ cutAt`, and `s ≥ cutAt − far` when the range has a far limit.
 * Items outside a component section's scope are uncut. A section view's
 * poché (its cut fills) occludes too, as flat caps at the cut depth.
 *
 * ## The test
 *
 * In the camera's `(u, v)`, a segment and a triangle's footprint are both
 * linear, and so are the segment's depth and the triangle's depth over
 * it: "inside the footprint" is three linear inequalities in the segment
 * parameter `t`, and "the triangle is in front" is one more. Their
 * intersection is the covered interval, exactly. The union over the
 * candidate triangles (a uniform `(u, v)` grid broad phase) is the
 * occluded set.
 *
 * - Deciding and measuring are separate. A triangle covers part of a
 *   segment only if it does so TOLERANTLY: in front by more than
 *   `ε = 1e-9 × extent`, with its footprint shrunk by `ε` along the face
 *   boundary (triangle edges no other triangle of the same face shares).
 *   So an edge lying in a face is never hidden by it, and an edge that
 *   coincides in projection with an occluder's outline stays visible —
 *   the drafting convention. Once it does, the covered interval is
 *   measured with every margin at 0, so the break is exact.
 * - Internal diagonals are never shrunk: the pieces two triangles of one
 *   face cover meet there, and the union closes the rounding gap.
 * - Covered and uncovered pieces shorter than `ε` merge into their
 *   neighbors.
 */
import { earcut } from '../../math/earcut';
import * as libm from '../../math/fdlibm';
import { invertMatrix4 } from '../../math/PinnedThreeMath';
import { hypot2 } from '../../math/hypot';
import { Matrix4, Vector3 } from '../../math/linear';

import type { ArcCurve, EllipseCurve } from '../../half-edge/EdgeCurve';
import { pointOnEllipseAtAngle, pointToEllipseAngle } from '../../math/EllipseMath';
import type { Face } from '../../half-edge/HalfEdgeMesh';

import { cutPlaneDepth, rangeRuns, type CutConvention } from './CutConventions';
import { type Silhouette, type VisibilityPiece, type VisibilityTester, type VisibilityUnchecked } from './HiddenLineTypes';
import { ParamFace, PlanarCurvedFace } from './HiddenLineCurved';
import { RailPairFace, type CurvedOccluder, type SilhouettePolyline } from './HiddenLineRailFace';
import { FootprintGrid, Occluders, faceLoops, keepConstraints, keptPieces, meshTriangles, type Keep, type FramePoint, type MeshTriangles, type PolyVertex } from './HiddenLineOccluders';
import type { ProjectableMeshItem, ProjectedEntity } from './ProjectedEntities';
import type { ProjectionPlaneFrame } from './ProjectionPlaneFrame';
import { RESOLUTION_REL, TINY } from '../../math/tolerances/basis';

/** Relative tolerance: depth margin and boundary shrink, × model extent. */
const REL_EPS = RESOLUTION_REL;

/** Occluder-triangle tests run — the work count the perf gate reads. */
let triangleTests = 0;

/**
 * The occluder-triangle tests run since the last call (and reset). A
 * clock-free work measure for the perf gate.
 * @internal
 */
export function takeHiddenLineWork(): number {
    const n = triangleTests;
    triangleTests = 0;
    return n;
}

/**
 * Build the occluders and the visibility tester for one camera.
 * @internal
 */
export function buildVisibilityTester(
    items: readonly ProjectableMeshItem[],
    frame: ProjectionPlaneFrame,
    cut: CutConvention,
    scope: readonly string[],
    caps: readonly ProjectedEntity[],
): VisibilityTester {
    const [ox, oy, oz] = frame.O;
    const [ux, uy, uz] = frame.u;
    const [vx, vy, vz] = frame.v;
    const [nx, ny, nz] = frame.n;
    const toFrame = (x: number, y: number, z: number): FramePoint => {
        const dx = x - ox, dy = y - oy, dz = z - oz;
        return { u: dx * ux + dy * uy + dz * uz, v: dx * vx + dy * vy + dz * vz, s: dx * nx + dy * ny + dz * nz };
    };

    // Model extent in the frame, for the tolerances.
    let lo = Infinity;
    let hi = -Infinity;
    const worldTris: { pts: FramePoint[]; flags: boolean[]; keep: readonly Keep[]; owner: number; grow: number }[] = [];
    // The exactly-known faces behind nominating triangles.
    const owners: { occ: CurvedOccluder; keep: readonly Keep[]; item: number; faceId: string }[] = [];
    /** The curved faces that trace silhouettes, per item (built once). */
    type Tracer = { silhouettes(n: Vector3): SilhouettePolyline[] };
    const tracers = new Map<ProjectableMeshItem, Map<Face, Tracer>>();
    const uncut: CutConvention = { kind: 'range', cutAt: Infinity, near: null, far: null };
    const scoped = scope.length > 0 && cut.kind === 'range';
    const triangulated = new Map<ProjectableMeshItem['mesh'], MeshTriangles | null>();
    const keepCut = keepConstraints(cut);
    const keepUncut = keepConstraints({ kind: 'range', cutAt: Infinity, near: null, far: null });

    const unchecked: VisibilityUnchecked = { items: [], faces: [] };
    const reported = new Set<string>();
    /** Report a face once, whenever its evaluator first fails. */
    const uncheckedFace = (item: number, faceId: string): void => {
        const key = `${item}#${faceId}`;
        if (reported.has(key)) return;
        reported.add(key);
        unchecked.faces.push({ item, faceId });
    };
    items.forEach((item, index) => {
        const inScope = !scoped || (item.path ?? []).length >= scope.length
            && scope.every((id, i) => (item.path ?? [])[i] === id);
        const itemCut = inScope ? cut : uncut;

        let tri = triangulated.get(item.mesh);
        if (tri === undefined) {
            tri = meshTriangles(item.mesh);
            triangulated.set(item.mesh, tri);
        }
        if (!tri) {
            unchecked.items.push(index); // it occludes nothing
            return;
        }
        const local = tri.positions;
        const e = item.worldMatrix.elements;
        const framePts: FramePoint[] = [];
        const worldPts: Vector3[] = [];
        for (let i = 0; i < local.length; i += 3) {
            const x = local[i], y = local[i + 1], z = local[i + 2];
            const wx = e[0] * x + e[4] * y + e[8] * z + e[12];
            const wy = e[1] * x + e[5] * y + e[9] * z + e[13];
            const wz = e[2] * x + e[6] * y + e[10] * z + e[14];
            const p = toFrame(wx, wy, wz);
            framePts.push(p);
            worldPts.push(new Vector3(wx, wy, wz));
            lo = Math.min(lo, p.u, p.v, p.s);
            hi = Math.max(hi, p.u, p.v, p.s);
        }
        const keep = itemCut === cut ? keepCut : keepUncut;
        const ownerOf = new Map<number, number>();
        const rails = new Map<Face, Tracer>();
        tracers.set(item, rails);
        for (let t = 0; t < tri.tris.length / 3; t++) {
            const f = tri.triFace[t];
            const kind = f >= 0 ? tri.kinds[f] : 'exact';
            let owner = -1;
            let grow = 0;
            if (kind !== 'exact') {
                let o = ownerOf.get(f);
                if (o === undefined) {
                    const face = tri.faces[f];
                    let occ: CurvedOccluder | null = null;
                    try {
                        if (kind === 'rail') {
                            const rp = new RailPairFace(item, face);
                            rails.set(face, rp);
                            occ = rp;
                        } else if (kind === 'param') {
                            const pf = ParamFace.of(item, face);
                            if (pf) rails.set(face, pf);
                            occ = pf;
                        } else {
                            occ = new PlanarCurvedFace(item, face, faceLoops(item.mesh, face));
                        }
                    } catch {
                        occ = null; // not evaluable: its triangles decide
                    }
                    if (!occ) uncheckedFace(index, face.id);
                    o = occ ? owners.push({ occ, keep, item: index, faceId: face.id }) - 1 : -1;
                    ownerOf.set(f, o);
                    if (o >= 0 && occ instanceof ParamFace) {
                        for (const [a, b, c] of occ.gridTriangles()) {
                            worldTris.push({
                                pts: [a, b, c].map((p) => toFrame(p.x, p.y, p.z)),
                                flags: [true, true, true],
                                keep,
                                owner: o,
                                grow: 0.5 * Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a)),
                            });
                        }
                    }
                }
                owner = o;
                if (owner >= 0) {
                    // A chord's sagitta is at most half the chord: grow by
                    // half the longest edge (world).
                    const [i0, i1, i2] = [0, 1, 2].map((k) => tri.tris[3 * t + k]);
                    grow = 0.5 * Math.max(
                        worldPts[i0].distanceTo(worldPts[i1]),
                        worldPts[i1].distanceTo(worldPts[i2]),
                        worldPts[i2].distanceTo(worldPts[i0]),
                    );
                }
            }
            // A grid kind nominates with its own seed grid (below).
            if (owner >= 0 && kind === 'param') continue;
            worldTris.push({
                pts: [0, 1, 2].map((k) => framePts[tri.tris[3 * t + k]]),
                // A curved surface's sag is everywhere, not just on its boundary.
                flags: [0, 1, 2].map((k) => (owner >= 0 && (kind === 'rail' || kind === 'param')) || tri.flags[3 * t + k]),
                keep,
                owner,
                grow,
            });
        }
    });

    const extent = Number.isFinite(hi - lo) ? Math.max(hi - lo, 1) : 1;
    const eps = REL_EPS * extent;
    const areaEps = eps * eps;

    const occ = new Occluders();
    for (const tri of worldTris) {
        const poly: PolyVertex[] = tri.pts.map((p, k) => ({ ...p, boundary: tri.flags[k] }));
        // A nominating triangle stands for its whole face: it is not
        // clipped (the true face's hit is tested against the kept band).
        if (tri.owner >= 0) occ.addPolygon(poly, areaEps, tri.owner, tri.grow);
        else for (const piece of keptPieces(poly, tri.keep)) occ.addPolygon(piece, areaEps);
    }

    // The section's poché: flat caps at the depth of the run they lie in.
    const runs = rangeRuns(cut);
    for (const cap of caps) {
        if (cap.kind !== 'cut-fill' || cap.points.length < 3) continue;
        const cu = cap.points.reduce((sum, p) => sum + p.x, 0) / cap.points.length;
        let run = runs[0];
        for (const r of runs) if (cu >= r.from) run = r;
        const depth = cutPlaneDepth(run.cut);
        const rings = [cap.points, ...(cap.holes ?? [])];
        const flat: number[] = [];
        const holeStarts: number[] = [];
        const ringOf: number[] = [];
        rings.forEach((ring, r) => {
            if (r > 0) holeStarts.push(flat.length / 2);
            for (const p of ring) { flat.push(p.x, p.y); ringOf.push(r); }
        });
        const tris = earcut(flat, holeStarts.length > 0 ? holeStarts : undefined, 2);
        const ringStart = (r: number) => (r === 0 ? 0 : holeStarts[r - 1]);
        const ringLen = (r: number) => rings[r].length;
        // Consecutive vertices of one ring (cyclically) make a ring edge.
        const isRingEdge = (a: number, b: number) => {
            if (ringOf[a] !== ringOf[b]) return false;
            const r = ringOf[a];
            const la = a - ringStart(r);
            const lb = b - ringStart(r);
            const n = ringLen(r);
            return (la + 1) % n === lb || (lb + 1) % n === la;
        };
        const pt = (i: number): FramePoint => ({ u: flat[2 * i], v: flat[2 * i + 1], s: depth });
        for (let t = 0; t < tris.length; t += 3) {
            const [a, b, c] = [tris[t], tris[t + 1], tris[t + 2]];
            occ.addTriangle(pt(a), pt(b), pt(c), isRingEdge(a, b), isRingEdge(b, c), isRingEdge(c, a), areaEps);
        }
    }

    const n = new Vector3(...frame.n);
    const ownerCovers = (o: number, p: Vector3, tolerant: boolean): boolean => {
        const { occ: face, keep, item, faceId } = owners[o];
        try {
            return face.covers(p, n, tolerant ? eps : 0, (hit) => {
                const fp = toFrame(hit.x, hit.y, hit.z);
                return keep.some((run) => run.every((f) => f(fp) >= 0));
            });
        } catch {
            uncheckedFace(item, faceId);
            return false; // an evaluator that refuses the point covers nothing
        }
    };
    const silhouettes = (item: ProjectableMeshItem): Silhouette[] => {
        const rails = tracers.get(item) ?? new Map<Face, Tracer>();
        const tri = triangulated.get(item.mesh);
        const out: Silhouette[] = [];
        if (!tri) return out;
        tri.faces.forEach((face, f) => {
            const kind = tri.kinds[f];
            if (kind !== 'rail' && kind !== 'param') return;
            let rp: Tracer | null | undefined = rails.get(face);
            if (!rp) {
                try {
                    rp = kind === 'rail' ? new RailPairFace(item, face) : ParamFace.of(item, face);
                } catch {
                    uncheckedFace(items.indexOf(item), face.id);
                    return;
                }
            }
            if (!rp) return;
            let traced: SilhouettePolyline[];
            try {
                traced = rp.silhouettes(n);
            } catch {
                uncheckedFace(items.indexOf(item), face.id);
                return; // a surface the evaluator refuses traces nothing
            }
            for (const sil of traced) out.push({ faceId: face.id, points: sil.points, exact: sil.exact, between: sil.between });
        });
        return out;
    };

    return Object.assign(makeTester(occ, frame, eps, ownerCovers, silhouettes), { unchecked });
}

/**
 * An arc edge in world space: points by angle, and the angle of a point
 * (through the mesh's inverse matrix — exact for any affine instance,
 * since only points on the curve are ever asked about). An ellipse edge
 * (ADR-107) is read the same way, by its own angle `θ` through the
 * affine pull-back.
 */
function arcEvaluator(curve: ArcCurve | EllipseCurve, matrix: Matrix4, frame: ProjectionPlaneFrame) {
    const inverse = invertMatrix4(matrix.clone());
    const O = new Vector3(...frame.O);
    const n = new Vector3(...frame.n);
    const d = new Vector3();
    let pointAt: (theta: number) => Vector3;
    let angleOf: (world: Vector3) => number;
    if (curve.type === 'ellipse') {
        pointAt = (theta) => pointOnEllipseAtAngle(curve, theta).applyMatrix4(matrix);
        angleOf = (world) => pointToEllipseAngle(curve, d.copy(world).applyMatrix4(inverse));
    } else {
        const e1 = curve.refAxis.clone().normalize();
        const e2 = new Vector3().crossVectors(curve.normal, curve.refAxis).normalize();
        pointAt = (theta) => curve.center.clone()
            .addScaledVector(e1, curve.radius * libm.cos(theta))
            .addScaledVector(e2, curve.radius * libm.sin(theta))
            .applyMatrix4(matrix);
        angleOf = (world) => {
            d.copy(world).applyMatrix4(inverse).sub(curve.center);
            return libm.atan2(d.dot(e2), d.dot(e1));
        };
    }
    const depthOf = (p: Vector3): number => d.copy(p).sub(O).dot(n);
    return {
        /**
         * The break between chord parameters `lo` and `hi` of chord `a–b`,
         * found on the arc by bisection on the occlusion state (`after`:
         * the state past the break), or null when the arc does not change
         * state there (the chord point stands).
         */
        refine(
            a: Vector3, b: Vector3, lo: number, hi: number, after: boolean,
            occluded: (p: Vector3, s: number) => boolean,
            coveringExactly: (p: Vector3, s: number) => ((q: Vector3, t: number) => boolean) | null,
        ): [Vector3, number] | null {
            const ta = angleOf(a);
            let tb = angleOf(b);
            // Chords are short: take the short way round.
            if (tb - ta > Math.PI) tb -= 2 * Math.PI;
            else if (ta - tb > Math.PI) tb += 2 * Math.PI;
            let x0 = ta + (tb - ta) * lo;
            let x1 = ta + (tb - ta) * hi;
            const state = (x: number) => { const p = pointAt(x); return occluded(p, depthOf(p)); };
            if (state(x0) === after || state(x1) !== after) return null;
            // Bisect against the triangles that cover the hidden end, with
            // every margin at 0: the break is where the arc leaves them.
            const hiddenEnd = pointAt(after ? x1 : x0);
            const exact = coveringExactly(hiddenEnd, depthOf(hiddenEnd));
            if (!exact) return null;
            const covered = (x: number) => { const p = pointAt(x); return exact(p, depthOf(p)); };
            for (let k = 0; k < 60; k++) {
                const mid = (x0 + x1) / 2;
                if (covered(mid) === after) x1 = mid;
                else x0 = mid;
            }
            const p = pointAt((x0 + x1) / 2);
            return [p, depthOf(p)];
        },
    };
}

/** Bisection steps on the true predicate along a segment (2⁻⁵⁰). */
const TRUE_BISECT = 50;
/** Uniform samples of the true predicate across a nominated interval. */
const TRUE_SAMPLES = 8;

/** Union of intervals in `[0, 1]`, dropping slivers and filling gaps under `tEps`. */
function mergeIntervals(list: [number, number][], tEps: number): [number, number][] {
    list.sort((x, y) => x[0] - y[0]);
    const merged: [number, number][] = [];
    for (const iv of list) {
        const last = merged[merged.length - 1];
        if (last && iv[0] <= last[1] + tEps) last[1] = Math.max(last[1], iv[1]);
        else merged.push([iv[0], iv[1]]);
    }
    const kept = merged.filter(([x, y]) => y - x > tEps);
    if (kept.length > 0) {
        if (kept[0][0] <= tEps) kept[0][0] = 0;
        if (kept[kept.length - 1][1] >= 1 - tEps) kept[kept.length - 1][1] = 1;
    }
    return kept;
}

/** The tester over a built occluder set. */
function makeTester(
    occ: Occluders,
    frame: ProjectionPlaneFrame,
    eps: number,
    ownerCovers: (owner: number, p: Vector3, tolerant: boolean) => boolean,
    silhouettes: (item: ProjectableMeshItem) => Silhouette[],
): Omit<VisibilityTester, 'unchecked'> {
    const grid = new FootprintGrid(occ);
    const c = occ.coords;
    const cand: number[] = [];
    const O = new Vector3(...frame.O);
    const U = new Vector3(...frame.u);
    const V = new Vector3(...frame.v);
    const d = new Vector3();
    const uvOf = (p: Vector3): [number, number] => {
        d.copy(p).sub(O);
        return [d.dot(U), d.dot(V)];
    };

    // Per occluder, precomputed once: each edge's inward unit normal and
    // offset (signed distance = nx·u + ny·v + d, inside positive for a
    // counter-clockwise triangle), the depth plane s = A·u + B·v + C, and
    // the tolerant margins — each edge's, and the depth's. A deciding
    // triangle shrinks its face-boundary edges by ε and wants to be ε in
    // front; a nominating one (a curved owner's) grows by its sagitta
    // bound on every flagged edge and in depth, so it nominates a
    // superset of what the true face covers.
    const STRIDE = 16;
    const geom = new Float64Array(occ.count * STRIDE);
    for (let k = 0; k < occ.count; k++) {
        const o = k * 9;
        const g = k * STRIDE;
        const nominating = occ.owners[k] >= 0;
        const grow = occ.grows[k];
        for (let e = 0; e < 3; e++) {
            const ax = c[o + 3 * e], ay = c[o + 3 * e + 1];
            const bx = c[o + 3 * ((e + 1) % 3)], by = c[o + 3 * ((e + 1) % 3) + 1];
            const len = hypot2(bx - ax, by - ay);
            const nx = -(by - ay) / len;
            const ny = (bx - ax) / len;
            geom[g + 3 * e] = nx;
            geom[g + 3 * e + 1] = ny;
            geom[g + 3 * e + 2] = -(nx * ax + ny * ay);
            const flagged = (occ.masks[k] >> e) & 1;
            geom[g + 12 + e] = flagged ? (nominating ? -grow : eps) : 0;
        }
        geom[g + 15] = nominating ? -grow : eps;
        const u1 = c[o], v1 = c[o + 1], s1 = c[o + 2];
        const u2 = c[o + 3], v2 = c[o + 4], s2 = c[o + 5];
        const u3 = c[o + 6], v3 = c[o + 7], s3 = c[o + 8];
        const det = (u2 - u1) * (v3 - v1) - (u3 - u1) * (v2 - v1);
        const A = ((s2 - s1) * (v3 - v1) - (s3 - s1) * (v2 - v1)) / det;
        const B = ((u2 - u1) * (s3 - s1) - (u3 - u1) * (s2 - s1)) / det;
        geom[g + 9] = A;
        geom[g + 10] = B;
        geom[g + 11] = s1 - A * u1 - B * v1;
    }

    /**
     * Whether occluder `k` covers any of the segment
     * `(u0, v0, s0) + t·(du, dv, ds)`, `t ∈ [0, 1]`, deciding with its
     * tolerant margins; when it does, `hit` holds the EXACT covered
     * interval (every margin 0) and `span` the tolerant one. One pass,
     * no allocation.
     */
    const hit: [number, number] = [0, 1];
    const span: [number, number] = [0, 1];
    const covers = (
        k: number,
        u0: number, v0: number, s0: number,
        du: number, dv: number, ds: number,
    ): boolean => {
        triangleTests++;
        const g = k * STRIDE;
        let tl = 0, th = 1; // tolerant
        let el = 0, eh = 1; // exact
        // alpha + beta·t ≥ margin, for margin = m (tolerant) and 0 (exact).
        for (let i = 0; i < 4; i++) {
            let alpha: number;
            let beta: number;
            if (i < 3) {
                const nx = geom[g + 3 * i], ny = geom[g + 3 * i + 1];
                alpha = nx * u0 + ny * v0 + geom[g + 3 * i + 2];
                beta = nx * du + ny * dv;
            } else {
                // In front: triangle depth − segment depth.
                const A = geom[g + 9], B = geom[g + 10];
                alpha = A * u0 + B * v0 + geom[g + 11] - s0;
                beta = A * du + B * dv - ds;
            }
            const m = geom[g + 12 + i];
            if (Math.abs(beta) < TINY) {
                if (alpha - m < 0) return false;
                if (alpha < 0) { el = 1; eh = 0; }
                continue;
            }
            const tt = (m - alpha) / beta;
            const te = -alpha / beta;
            if (beta > 0) {
                if (tt > tl) tl = tt;
                if (te > el) el = te;
            } else {
                if (tt < th) th = tt;
                if (te < eh) eh = te;
            }
            if (tl >= th) return false;
        }
        hit[0] = el;
        hit[1] = eh;
        span[0] = tl;
        span[1] = th;
        return true;
    };

    /** A point test against occluder `k`: tolerant, or exact. */
    const containsPoint = (k: number, u: number, v: number, s: number, tolerant: boolean): boolean => {
        const g = k * STRIDE;
        for (let i = 0; i < 3; i++) {
            const dist = geom[g + 3 * i] * u + geom[g + 3 * i + 1] * v + geom[g + 3 * i + 2];
            if (dist < (tolerant ? geom[g + 12 + i] : 0)) return false;
        }
        const front = geom[g + 9] * u + geom[g + 10] * v + geom[g + 11] - s;
        return tolerant ? front > geom[g + 15] : front > 0;
    };

    /** The curved owners whose true faces cover a point. */
    const ownersCovering = (p: Vector3, depth: number): number[] => {
        const [u0, v0] = uvOf(p);
        grid.candidates(u0, v0, u0, v0, cand);
        const tried = new Set<number>();
        const out: number[] = [];
        for (const k of cand) {
            const o = occ.owners[k];
            if (o < 0 || tried.has(o) || !containsPoint(k, u0, v0, depth, true)) continue;
            tried.add(o);
            if (ownerCovers(o, p, true)) out.push(o);
        }
        return out;
    };

    /**
     * The covered intervals of segment `a–b`: deciding triangles measure
     * theirs directly; curved owners' triangles nominate intervals,
     * inside which the true faces are sampled and every change of state
     * is bisected to the last bit.
     */
    const coveredIntervals = (a: Vector3, b: Vector3, sa: number, sb: number): [number, number][] => {
        const [u0, v0] = uvOf(a);
        const [u1, v1] = uvOf(b);
        const du = u1 - u0, dv = v1 - v0, ds = sb - sa;
        grid.candidates(Math.min(u0, u1), Math.min(v0, v1), Math.max(u0, u1), Math.max(v0, v1), cand);
        const out: [number, number][] = [];
        const nominated: { span: [number, number]; hint: [number, number]; owner: number }[] = [];
        for (const k of cand) {
            if (!covers(k, u0, v0, sa, du, dv, ds)) continue;
            const o = occ.owners[k];
            if (o < 0) {
                if (hit[0] < hit[1]) out.push([hit[0], hit[1]]);
            } else {
                nominated.push({ span: [Math.max(0, span[0]), Math.min(1, span[1])], hint: [hit[0], hit[1]], owner: o });
            }
        }
        const len2d = hypot2(du, dv);
        const tEps = len2d > 0 ? eps / len2d : 1;
        if (nominated.length > 0) {
            nominated.sort((x, y) => x.span[0] - y.span[0]);
            // Group overlapping nominations; sample each group's owners.
            const groups: { lo: number; hi: number; owners: Set<number>; ts: number[] }[] = [];
            for (const nm of nominated) {
                let grp = groups[groups.length - 1];
                if (!grp || nm.span[0] > grp.hi) {
                    grp = { lo: nm.span[0], hi: nm.span[1], owners: new Set(), ts: [] };
                    groups.push(grp);
                }
                grp.hi = Math.max(grp.hi, nm.span[1]);
                grp.owners.add(nm.owner);
                // The tessellated interval: where the true one most likely is.
                if (nm.hint[0] < nm.hint[1]) grp.ts.push(nm.hint[0], nm.hint[1], (nm.hint[0] + nm.hint[1]) / 2);
            }
            const P = new Vector3();
            const state = (owners: Set<number>, t: number, tolerant = true): boolean => {
                P.copy(a).lerp(b, t);
                for (const o of owners) if (ownerCovers(o, P.clone(), tolerant)) return true;
                return false;
            };
            for (const grp of groups) {
                const ts = [grp.lo, grp.hi, ...grp.ts.filter((t) => t > grp.lo && t < grp.hi)];
                for (let i = 1; i < TRUE_SAMPLES; i++) ts.push(grp.lo + (grp.hi - grp.lo) * i / TRUE_SAMPLES);
                ts.sort((x, y) => x - y);
                const st = ts.map((t) => state(grp.owners, t));
                let start = st[0] ? ts[0] : -1;
                for (let i = 1; i < ts.length; i++) {
                    if (st[i] === st[i - 1]) continue;
                    // Decided tolerantly; measured exactly, unless the
                    // uncovered side is within the margin (a graze), where
                    // the tolerant edge is the answer.
                    const [inT, outT0] = st[i] ? [ts[i], ts[i - 1]] : [ts[i - 1], ts[i]];
                    // A sample within ε of the outline (a tessellation
                    // vertex on a rim) is uncovered only tolerantly: walk
                    // outward to one that is uncovered exactly.
                    let outT = outT0;
                    let exact = !state(grp.owners, outT, false);
                    const outward = st[i] ? -1 : 1;
                    for (let j = (st[i] ? i - 1 : i) + outward; !exact && j >= 0 && j < ts.length; j += outward) {
                        if (st[j]) break;
                        if (!state(grp.owners, ts[j], false)) { outT = ts[j]; exact = true; }
                    }
                    let x0 = inT, x1 = outT;
                    for (let k = 0; k < TRUE_BISECT; k++) {
                        const m = (x0 + x1) / 2;
                        if (state(grp.owners, m, !exact)) x0 = m; else x1 = m;
                    }
                    const at = (x0 + x1) / 2;
                    if (st[i]) start = at;
                    else { out.push([start, at]); start = -1; }
                }
                if (start >= 0) out.push([start, ts[ts.length - 1]]);
            }
        }
        return mergeIntervals(out, tEps);
    };

    /**
     * What covers a point (deciding triangles tolerantly, curved owners
     * truly), as an exact test for other points against just those — or
     * null when nothing covers it.
     */
    const coveringExactly = (p: Vector3, depth: number): ((q: Vector3, t: number) => boolean) | null => {
        const [u0, v0] = uvOf(p);
        grid.candidates(u0, v0, u0, v0, cand);
        const ks = cand.filter((k) => occ.owners[k] < 0 && containsPoint(k, u0, v0, depth, true));
        const os = ownersCovering(p, depth);
        if (ks.length === 0 && os.length === 0) return null;
        return (q, t) => {
            const [uq, vq] = uvOf(q);
            return ks.some((k) => containsPoint(k, uq, vq, t, false)) || os.some((o) => ownerCovers(o, q, false));
        };
    };

    const Nf = new Vector3(...frame.n);
    const depthOf = (p: Vector3) => d.copy(p).sub(O).dot(Nf);
    const pointOccludedAt = (p: Vector3) => {
        const s = depthOf(p);
        const [u0, v0] = uvOf(p);
        grid.candidates(u0, v0, u0, v0, cand);
        for (const k of cand) if (occ.owners[k] < 0 && containsPoint(k, u0, v0, s, true)) return true;
        return ownersCovering(p, s).length > 0;
    };
    /**
     * One segment of a traced curve: its state sampled ON the curve (at
     * its ends, at the chord's breaks and between them), and every change
     * bisected on the curve against what covers the hidden side, exactly.
     */
    const curveSegment = (
        a: Vector3, b: Vector3, sa: number, sb: number,
        between: (p: Vector3, q: Vector3, t: number) => Vector3 | null,
        push: (occluded: boolean, p: Vector3, sp: number, q: Vector3, sq: number) => void,
    ) => {
        const ts = new Set<number>([0, 1, 0.5]);
        for (const [c0, c1] of coveredIntervals(a, b, sa, sb)) { ts.add(c0); ts.add(c1); }
        const sorted = [...ts].sort((x, y) => x - y);
        for (let k = 0; k + 1 < sorted.length; k++) ts.add((sorted[k] + sorted[k + 1]) / 2);
        // Samples the curve cannot place are skipped: the segment then
        // takes its placed samples' states (at least its two ends).
        const samples = [...ts].sort((x, y) => x - y).flatMap((t) => {
            const p = t <= 0 ? a : t >= 1 ? b : between(a, b, t);
            return p ? [{ t, p, occluded: pointOccludedAt(p) }] : [];
        });
        let [p0, d0] = [a, sa];
        for (let k = 0; k + 1 < samples.length; k++) {
            const x = samples[k], y = samples[k + 1];
            if (x.occluded === y.occluded) continue;
            const hidden = x.occluded ? x : y;
            const exact = coveringExactly(hidden.p, depthOf(hidden.p));
            // Bisect on the curve; a point it cannot place keeps the bracket.
            const covered = (t: number): boolean | null => {
                const p = between(a, b, t);
                if (!p) return null;
                return exact ? exact(p, depthOf(p)) : pointOccludedAt(p);
            };
            let lo = x.t, hi = y.t;
            let brk: Vector3 = hidden.p;
            for (let it = 0; it < 60; it++) {
                const m = (lo + hi) / 2;
                const c = covered(m);
                if (c === null) break;
                if (c === x.occluded) lo = m; else hi = m;
            }
            brk = between(a, b, (lo + hi) / 2) ?? (x.occluded ? x.p : y.p);
            const db = depthOf(brk);
            push(x.occluded, p0, d0, brk, db);
            [p0, d0] = [brk, db];
        }
        push(samples[samples.length - 1].occluded, p0, d0, b, sb);
    };

    return {
        split(points, depths, arc, between) {
            // Seen end-on, a run projects to a point: it shows where its
            // nearest point (the largest depth) does.
            const [u0, v0] = uvOf(points[0]);
            let flat = true;
            for (const p of points) {
                const [u, v] = uvOf(p);
                if (hypot2(u - u0, v - v0) > eps) { flat = false; break; }
            }
            if (flat) {
                let near = 0;
                for (let i = 1; i < depths.length; i++) if (depths[i] > depths[near]) near = i;
                return [{ occluded: this.pointOccluded(points[near], depths[near]), points: [...points], depths: [...depths] }];
            }
            const onArc = arc ? arcEvaluator(arc.curve, arc.matrix, frame) : null;
            const pieces: VisibilityPiece[] = [];
            const push = (occluded: boolean, a: Vector3, sa: number, b: Vector3, sb: number) => {
                const last = pieces[pieces.length - 1];
                if (last && last.occluded === occluded) {
                    last.points.push(b);
                    last.depths.push(sb);
                } else {
                    pieces.push({ occluded, points: [a, b], depths: [sa, sb] });
                }
            };
            for (let i = 0; i + 1 < points.length; i++) {
                const a = points[i];
                const b = points[i + 1];
                const sa = depths[i];
                const sb = depths[i + 1];
                if (between) {
                    // A traced curve: decide on the curve, never the chord
                    // (which a convex surface covers by its sagitta).
                    curveSegment(a, b, sa, sb, between, push);
                    continue;
                }
                const chord = (t: number): [Vector3, number] => (t <= 0 ? [a, sa] : t >= 1 ? [b, sb] : [a.clone().lerp(b, t), sa + (sb - sa) * t]);
                // Occlusion state changes at each interval end.
                const cov = coveredIntervals(a, b, sa, sb);
                const marks: { t: number; after: boolean }[] = [];
                for (const [c0, c1] of cov) {
                    if (c0 > 0) marks.push({ t: c0, after: true });
                    if (c1 < 1) marks.push({ t: c1, after: false });
                }
                // Break points, moved onto the true arc when there is one.
                const at = marks.map((m, k) => {
                    const chordPt = chord(m.t);
                    if (!onArc) return chordPt;
                    const lo = k === 0 ? 0 : (marks[k - 1].t + m.t) / 2;
                    const hi = k + 1 === marks.length ? 1 : (m.t + marks[k + 1].t) / 2;
                    return onArc.refine(a, b, lo, hi, m.after, (p, s) => this.pointOccluded(p, s), coveringExactly) ?? chordPt;
                });
                let state = cov.length > 0 && cov[0][0] <= 0;
                let [p0, d0] = chord(0);
                marks.forEach((m, k) => {
                    const [p1, d1] = at[k];
                    push(state, p0, d0, p1, d1);
                    state = m.after;
                    [p0, d0] = [p1, d1];
                });
                push(state, p0, d0, b, sb);
            }
            return pieces;
        },
        pointOccluded(point, depth) {
            const [u0, v0] = uvOf(point);
            grid.candidates(u0, v0, u0, v0, cand);
            for (const k of cand) if (occ.owners[k] < 0 && containsPoint(k, u0, v0, depth, true)) return true;
            return ownersCovering(point, depth).length > 0;
        },
        silhouettes,
    };
}

