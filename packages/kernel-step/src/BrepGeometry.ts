/**
 * ADR-114 D3–D4, ADR-116 D2 — the geometry of one half-edge mesh's faces
 * and edges as exchange files carry it, format-neutral: each face's
 * surface a plane frame or a tensor-product NURBS (exact where the
 * kernel's is, fitted within the export tolerance where it has no NURBS
 * form), each edge's curve a NURBS in its own parameter. The STEP writer
 * (`StepBrepWriter`) and the IGES writer (IGES exporter) both write
 * entities from it.
 *
 * Read through a placement matrix: plane frames and orientation (`sense`)
 * are in world space; points and controls stay local, for the writer to
 * take through the matrix (exact: NURBS are affine-invariant). A mirror
 * turns `S_u × S_v` against the outside, which `sense` includes.
 *
 * @module
 */
import { chainPoint, ruledChainRails } from '@commonplace-technologies/kernel/step-support';
import { Matrix3, Matrix4, Vector3 } from '@commonplace-technologies/kernel/step-support';
import { matrix4Determinant } from '@commonplace-technologies/kernel/step-support';
import type { Face, HalfEdge, HalfEdgeMesh } from '@commonplace-technologies/kernel/step-support';
import type { ArcCurve, SurfaceTrim } from '@commonplace-technologies/kernel/step-support';
import { arcHalfEdgeWalksForward } from '@commonplace-technologies/kernel/step-support';
// The writer reads the developed-arc chunk directly (it is not lazy here),
// as the polyhedral composer does.
import { DEVELOPED_ARC_IMPL } from '@commonplace-technologies/kernel/step-support';
import { selfLoopArcForward, tessellateFaceBoundaryAllLoops, tessellateHalfEdge } from '@commonplace-technologies/kernel/step-support';
import { normalAt, resolveRailBFlip, isEffectivelyPlanar } from '@commonplace-technologies/kernel/step-support';
import { parametricCurveOf } from '@commonplace-technologies/kernel/step-support';
import { sampleHalfEdgeAtParameters } from '@commonplace-technologies/kernel/step-support';
import { gridPoint, projectToGrid, tangentDevelopableRails, toUnit, type GridSurfaceValue } from '@commonplace-technologies/kernel/step-support';
import { railPairNormal, railPairPoint, railPoint, type RailCurveValue, type RailPairValue } from '@commonplace-technologies/kernel/step-support';
import { circularRailPair } from '@commonplace-technologies/kernel/step-support';
import { recognizedAnalytic } from './RecognizedExport';
import { exactTrimCurve } from './StepTrimExact';
import { fitRailToSamples, offsetRailPair } from '@commonplace-technologies/kernel/step-support';
import { TOLERANCES } from '@commonplace-technologies/kernel/step-support';
import {
    compatibleRails, curveNurbs, evalNurbs, fitCurve, fitCurves, fitPolyline, fitSurface, reverseNurbs,
    tangentDevelopableRailNurbs, type Nurbs,
} from './StepNurbs';
import { RESOLUTION_REL, UNIT_ZERO } from '@commonplace-technologies/kernel/step-support';
import { IO_LENGTH_FLOOR, NURBS_DIFFERENCE_STEP } from '@commonplace-technologies/kernel/step-support';
import { hypot3 } from '@commonplace-technologies/kernel/step-support';
import { libm } from '@commonplace-technologies/kernel/step-support';

/**
 * A tensor-product NURBS surface: `rows[i][j]`, `i` along u, `j` along v,
 * local; `weights` alike, `null` when every weight is 1; full clamped knots.
 * @internal
 */
export interface NurbsSurfaceData {
    rows: Vector3[][];
    weights: number[][] | null;
    du: number;
    dv: number;
    ku: number[];
    kv: number[];
}

/**
 * ADR-134 D3 — a rail-pair face that is exactly a right circular cylinder
 * or cone, as STEP writes it analytically. Local: `origin` is on the axis
 * where the radius is `radius`; `axis` (unit) runs the way the radius
 * grows (a cone; either way for a cylinder); `x` is a unit direction
 * across the axis; `semiAngle` is 0 for a cylinder. `sense`: does the
 * face's outward normal point away from the axis (the analytic
 * surface's normal)? A writer that has no analytic form (IGES) writes
 * the NURBS beside it.
 * @internal
 */
export interface AnalyticSurface {
    type: 'cylinder' | 'cone';
    origin: Vector3;
    axis: Vector3;
    x: Vector3;
    radius: number;
    semiAngle: number;
    sense: boolean;
}

/**
 * A face's surface. `sense`: is the face's outward normal along the
 * surface's normal (`z` for a plane, world `S_u × S_v` for a NURBS)?
 * `fitted`: within the tolerance rather than exact (ADR-114 D4).
 * `analytic`: the same surface as a cylinder or cone (ADR-134 D3).
 * @internal
 */
export type SurfaceGeom =
    | {
        kind: 'plane';
        /** A point on the plane, local. */
        origin: Vector3;
        /** The world normal and an x direction in the plane, unit. */
        z: Vector3;
        x: Vector3;
        sense: true;
        fitted: false;
    }
    | ({
        kind: 'nurbs';
        sense: boolean;
        fitted: boolean;
        /** A surface to write first: the host an offset patch is lifted from. */
        host?: SurfaceGeom;
        analytic?: AnalyticSurface;
        /**
         * The patch is `host` offset by `distance` (local) along its
         * `S_u × S_v`, and `host` is a C¹ B-spline: STEP writes it as an
         * `OFFSET_SURFACE`, exactly; the rows are the fit, for IGES.
         */
        offset?: { distance: number };
    } & NurbsSurfaceData);

/**
 * An edge's curve as NURBS (local, in the curve's own parameter), and
 * whether the half-edge asked about walks it from `t = 0` to `t = 1`.
 * `fitted`: an error-bounded fit; `sampled`: through samples only.
 * @internal
 */
export interface EdgeGeom {
    nurbs: Nurbs;
    forward: boolean;
    kind: 'exact' | 'fitted' | 'sampled';
    /** Plan 114 gap 4: an exact trim that is a straight line or a circle (local), written as `LINE` / `CIRCLE`. */
    analytic?: { kind: 'line' } | { kind: 'circle'; arc: ArcCurve };
}

/**
 * A rail-pair surface `(1 − v)·a(u) + v·b(u)` in the kernel's own pairing,
 * and the rails' exact NURBS (same direction in `u`) when they have one.
 */
interface RailPair {
    a: (u: number) => Vector3;
    b: (u: number) => Vector3;
    exact: [Nurbs, Nurbs] | null;
}

/**
 * The geometry of one mesh read through one placement. Surfaces are
 * computed once per face; `worstFit` is the largest error of anything
 * fitted so far, in world units.
 * @internal
 */
export class BrepGeometry {
    readonly m: Matrix4;
    readonly mirror: boolean;
    /** Uniform scale when the placement is a similarity, else `null`. */
    readonly scale: number | null;
    worstFit = 0;
    private readonly nm: Matrix3;
    private readonly surfaces = new Map<Face, SurfaceGeom | null>();
    private readonly mesh: HalfEdgeMesh;
    private readonly tolerance: number;

    /** `tolerance` in world units (ADR-114 D4). */
    constructor(mesh: HalfEdgeMesh, matrix: Matrix4, tolerance: number) {
        this.mesh = mesh;
        this.tolerance = tolerance;
        this.m = matrix;
        this.nm = new Matrix3().getNormalMatrix(this.m);
        this.mirror = matrix4Determinant(this.m) < 0;
        const e = this.m.elements;
        const cols = [new Vector3(e[0], e[1], e[2]), new Vector3(e[4], e[5], e[6]), new Vector3(e[8], e[9], e[10])];
        const s = cols[0].length();
        const similar = s > 0
            && cols.every((c) => Math.abs(c.length() - s) <= UNIT_ZERO * s)
            && Math.abs(cols[0].dot(cols[1])) <= UNIT_ZERO * s * s
            && Math.abs(cols[1].dot(cols[2])) <= UNIT_ZERO * s * s
            && Math.abs(cols[0].dot(cols[2])) <= UNIT_ZERO * s * s;
        this.scale = similar ? s : null;
    }

    /** The world tolerance taken local (bounded by the largest stretch). */
    get localTolerance(): number {
        return this.tolerance / (this.scale ?? maxScale(this.m));
    }

    worldDir(d: Vector3): Vector3 {
        return d.clone().transformDirection(this.m);
    }

    private worldNormal(n: Vector3): Vector3 {
        return n.clone().applyMatrix3(this.nm).normalize();
    }

    private noteFit(error: number): void {
        this.worstFit = Math.max(this.worstFit, error * (this.scale ?? maxScale(this.m)));
    }

    // ── Edges ───────────────────────────────────────────────────────────

    /** Does `he` walk its curve's own `t` from 0 to 1? */
    walksForward(he: HalfEdge, at: (t: number) => Vector3): boolean {
        const c = he.curve;
        if (c.type === 'arc' || c.type === 'ellipse') {
            if (he.twin!.vertex === he.vertex) return selfLoopArcForward(he);
            if (c.type === 'arc') return arcHalfEdgeWalksForward(he);
        }
        const p0 = at(0);
        return p0.distanceToSquared(he.twin!.vertex.position) <= p0.distanceToSquared(he.vertex.position);
    }

    /**
     * `he`'s curve as NURBS: exact where it has a closed form (a line from
     * the half-edge's origin), fitted within the tolerance with its ends
     * pinned to the vertices where it can be evaluated, otherwise a cubic
     * through its samples as `he` walks it.
     */
    edge(he: HalfEdge): EdgeGeom {
        const origin = he.twin!.vertex;
        const dest = he.vertex;
        const c = he.curve;
        if (c.type === 'line') {
            return { nurbs: curveNurbs(c, [origin.position.clone(), dest.position.clone()])!, forward: true, kind: 'exact' };
        }
        const exact = curveNurbs(c);
        if (exact) return { nurbs: exact, forward: this.walksForward(he, (t) => evalNurbs(exact, t)), kind: 'exact' };
        const trim = c.type === 'surface-trim' ? this.exactTrim(he, c) : null;
        if (trim) return trim;
        const tolLocal = this.localTolerance;
        let at = parametricCurveOf(c, this.mesh);
        let forward = true;
        if (at) {
            forward = this.walksForward(he, at);
        } else {
            // A full ring, or a rim lifted off its wall: the kernel's own
            // sampler, in the half-edge's walk, when it resolves the curve
            // (a trim with no host falls back to a chord).
            const walk = (t: number) => sampleHalfEdgeAtParameters(he, [t])[0];
            const mid = walk(0.5);
            const chord = origin.position.clone().lerp(dest.position, 0.5);
            if (mid.distanceTo(chord) > 10 * tolLocal) at = walk;
        }
        if (at) {
            const nodes = 'nodes' in c ? c.nodes.length : 0;
            const breaks = nodes > 2 ? Array.from({ length: nodes - 2 }, (_, k) => (k + 1) / (nodes - 1)) : [];
            const fit = fitCurve(at, tolLocal, breaks);
            const fitted = fit.nurbs;
            // Pin the ends to the vertices the edge joins.
            fitted.controls[0] = (forward ? origin : dest).position.clone();
            fitted.controls[fitted.controls.length - 1] = (forward ? dest : origin).position.clone();
            this.noteFit(fit.error);
            return { nurbs: fitted, forward, kind: 'fitted' };
        }
        // No evaluator for this curve (a full-ring trim): its samples, as
        // the half-edge walks it.
        const pts = tessellateHalfEdge(he, tolLocal, this.mesh);
        pts[0] = origin.position.clone();
        pts[pts.length - 1] = dest.position.clone();
        return { nurbs: fitPolyline(pts), forward: true, kind: 'sampled' };
    }

    /**
     * Whether `base`'s offset by `d` along its unit `S_u × S_v` is the
     * kernel's offset chart over the patch's domain: `base` an exact
     * B-spline in the chart's own `(u, v)` (a rail pair in the kernel's
     * pairing), C¹ (no interior knot of multiplicity `degree` or more, so
     * a reader takes its `OFFSET_SURFACE`), and the two within the local
     * tolerance on a grid over the domain.
     */
    private offsetOfHost(
        base: SurfaceGeom, d: number, chart: (u: number, v: number) => Vector3,
        dom: { u0: number; u1: number; v0: number; v1: number },
    ): boolean {
        if (base.kind !== 'nurbs' || base.fitted || base.analytic || base.offset) return false;
        const smooth = (k: number[], p: number) => {
            for (let i = p + 1; i < k.length - p - 1; ) {
                let j = i;
                while (j < k.length - p - 1 && k[j] === k[i]) j++;
                if (j - i >= p) return false;
                i = j;
            }
            return true;
        };
        if (!smooth(base.ku, base.du) || !smooth(base.kv, base.dv)) return false;
        const at = (u: number, v: number) => evalSurface(base, u, v);
        const e = NURBS_DIFFERENCE_STEP;
        for (let i = 0; i <= 8; i++) for (let j = 0; j <= 8; j++) {
            const u = dom.u0 + ((dom.u1 - dom.u0) * i) / 8, v = dom.v0 + ((dom.v1 - dom.v0) * j) / 8;
            const uc = Math.min(1 - e, Math.max(e, u)), vc = Math.min(1 - e, Math.max(e, v));
            const su = at(uc + e, vc).sub(at(uc - e, vc)), sv = at(uc, vc + e).sub(at(uc, vc - e));
            const n = su.cross(sv);
            if (!(n.lengthSq() > 0)) return false;
            // Both at the point the normal is read at: at a clamped edge
            // the normal one step in is not the edge's.
            const p = at(uc, vc).addScaledVector(n.normalize(), d);
            if (p.distanceTo(chart(uc, vc)) > this.localTolerance) return false;
        }
        return true;
    }

    /**
     * Plan 114 gap 4 — a `surface-trim` on a `uv-line` or `uv-arc` as the
     * exact curve it is on its host (`exactTrimCurve`), or `null` (the
     * caller fits). The curve must also pass through the kernel's own
     * samples of the edge, so a chart read in another pairing is refused.
     */
    private exactTrim(he: HalfEdge, c: SurfaceTrim): EdgeGeom | null {
        const host = this.mesh.faces.get(c.hostFaceId);
        const pair = host ? this.hostRails(host) : null;
        if (!pair) return null;
        const ex = exactTrimCurve(c, pair, this.circular(pair));
        if (!ex) return null;
        const nurbs = ex.kind === 'nurbs' ? ex.nurbs
            : ex.kind === 'line' ? curveNurbs({ type: 'line' }, [ex.a, ex.b])!
            : curveNurbs(ex.arc)!;
        if (!nurbs) return null;
        const forward = this.walksForward(he, (t) => evalNurbs(nurbs, t));
        const tol = RESOLUTION_REL * this.extent(host!);
        const kernel = sampleHalfEdgeAtParameters(he, [0.25, 0.5, 0.75]);
        const ends = [he.twin!.vertex.position, he.vertex.position];
        const a = evalNurbs(nurbs, forward ? 0 : 1), b = evalNurbs(nurbs, forward ? 1 : 0);
        if (a.distanceTo(ends[0]) > this.localTolerance || b.distanceTo(ends[1]) > this.localTolerance) return null;
        for (const p of kernel) if (this.distanceToCurve(nurbs, p) > Math.max(tol, this.localTolerance / 1000)) return null;
        const analytic = ex.kind === 'line' ? { kind: 'line' as const } : ex.kind === 'circle' ? { kind: 'circle' as const, arc: ex.arc } : undefined;
        return { nurbs, forward, kind: 'exact', analytic };
    }

    /** The distance from `p` to a curve, by sampling and refining its parameter. */
    private distanceToCurve(n: Nurbs, p: Vector3): number {
        let best = 0, bd = Infinity;
        for (let i = 0; i <= 64; i++) { const d = evalNurbs(n, i / 64).distanceTo(p); if (d < bd) { bd = d; best = i / 64; } }
        let h = 1 / 64;
        for (let k = 0; k < 40; k++) {
            h /= 2;
            for (const t of [best - h, best + h]) {
                if (t < 0 || t > 1) continue;
                const d = evalNurbs(n, t).distanceTo(p);
                if (d < bd) { bd = d; best = t; }
            }
        }
        return bd;
    }

    // ── Surfaces ────────────────────────────────────────────────────────

    /**
     * The face's surface, computed once; `null` (with `why` told the
     * reason) when it cannot be written.
     */
    surface(face: Face, why: (reason: string) => void): SurfaceGeom | null {
        if (this.surfaces.has(face)) {
            const hit = this.surfaces.get(face)!;
            if (!hit) why(/* internal */ 'its surface was not written');
            return hit;
        }
        let out = this.computeSurface(face, why);
        // ADR-134 D5: the cylinder or cone the face came in on, when the surface written lies on it.
        const cached = out?.kind === 'nurbs' && !out.analytic && !out.offset ? recognizedAnalytic(face, out, this.mirror, this.tolerance) : null;
        if (cached && out?.kind === 'nurbs') out = { ...out, analytic: cached };
        this.surfaces.set(face, out);
        return out;
    }

    isFlat(face: Face): boolean {
        const s = face.surface.kind;
        if (s === 'planar') return true;
        if (face.surface.kind === 'host-patch') {
            // On a flat host, offset or not, the patch is flat itself.
            const host = this.mesh.faces.get(face.surface.hostFaceId);
            return !!host && host !== face && this.isFlat(host);
        }
        if (s === 'ruled-chain') return isEffectivelyPlanar(this.mesh, face);
        // A trimmed rail pair that lies in a plane: an Offset wall's side on
        // a cylinder sheet, from a rail to its offset curve.
        if (face.surface.kind === 'trimmed-rail') return railPairFlat(face.surface.rails);
        if (s !== 'ruled' && s !== 'developable-bezier') return false;
        if (isEffectivelyPlanar(this.mesh, face)) return true;
        // A four-sided cap whose rails are curves (an arc against a Bézier)
        // is tagged ruled but lies in a plane.
        const all = tessellateFaceBoundaryAllLoops(this.mesh, face, this.tolerance);
        const pts = [all.outer.points, ...all.innerLoops.map((l) => l.points)].flat();
        const n = newell(all.outer.points);
        if (pts.length < 3 || !(n.lengthSq() > 0.5)) return false;
        const size = pts.reduce((m, p) => Math.max(m, p.distanceTo(pts[0])), 0);
        return pts.every((p) => Math.abs(p.clone().sub(pts[0]).dot(n)) <= RESOLUTION_REL * Math.max(size, IO_LENGTH_FLOOR));
    }

    private plane(face: Face): SurfaceGeom | null {
        const all = tessellateFaceBoundaryAllLoops(this.mesh, face, this.tolerance);
        const n = newell(all.outer.points);
        if (!(n.lengthSq() > 0.5)) return null;
        const z = this.worldNormal(n);
        const x = Math.abs(z.z) < 0.9 ? new Vector3(0, 0, 1).cross(z).normalize() : new Vector3(1, 0, 0).cross(z).normalize();
        return { kind: 'plane', origin: face.outerLoop!.vertex.position, z, x, sense: true, fitted: false };
    }

    /**
     * The degree-(p, 1) surface of a rail pair: exact through the rails'
     * NURBS when they share a parameterization, otherwise both rails fitted
     * on one knot vector (D4), which keeps every ruling a straight line
     * from `a(u)` to `b(u)` and the surface within the tolerance.
     */
    private railSurface(pair: RailPair): { surface: NurbsSurfaceData; a: Nurbs; b: Nurbs; fitted: boolean } {
        const exact = pair.exact ? compatibleRails(...pair.exact) : null;
        let ra: Nurbs, rb: Nurbs;
        let fitted = false;
        if (exact) {
            [ra, rb] = exact;
        } else {
            const fit = fitCurves([pair.a, pair.b], this.localTolerance);
            [ra, rb] = fit.nurbs;
            fitted = true;
            this.noteFit(fit.error);
        }
        const rows = ra.controls.map((p, i) => [p, rb.controls[i]]);
        const weights = ra.weights ? ra.weights.map((w) => [w, w]) : null;
        return { surface: { rows, weights, du: ra.degree, dv: 1, ku: ra.knots, kv: [0, 0, 1, 1] }, a: ra, b: rb, fitted };
    }

    /** A rail half-edge's curve as NURBS in the half-edge's own walk. */
    private railNurbs(he: HalfEdge): Nurbs | null {
        const n = curveNurbs(he.curve, [he.twin!.vertex.position, he.vertex.position]);
        if (!n) return null;
        return this.walksForward(he, (t) => evalNurbs(n, t)) || he.curve.type === 'line' ? n : reverseNurbs(n);
    }

    /**
     * A `ruled` / `developable-bezier` face's rail pair as the kernel pairs
     * it (`normalAt`): rail A along its walk, rail B at `1 − u` when the
     * pairing flips it.
     */
    private faceRails(railA: HalfEdge, railB: HalfEdge): RailPair {
        const flip = resolveRailBFlip(railA, railB);
        const ea = this.railNurbs(railA);
        const eb = this.railNurbs(railB);
        return {
            a: (u) => sampleHalfEdgeAtParameters(railA, [u])[0],
            b: (u) => sampleHalfEdgeAtParameters(railB, [flip ? 1 - u : u])[0],
            exact: ea && eb ? [ea, flip ? reverseNurbs(eb) : eb] : null,
        };
    }

    /**
     * `circularRailPair`, or, when it refuses only by float noise, the same
     * answer for rail B rebuilt in rail A's frame (its center on A's axis,
     * A's normal, reference, start and sweep; a cone's tip on the axis).
     * The rebuilt rail must lie within `RESOLUTION_REL` of the stored one
     * at every sampled parameter, so the written surface is the kernel's to
     * the resolution: an imported cylinder's rails disagree in their sweep
     * by ~1e-10 rad, past the recognizer's `1024 ε`.
     */
    private circular(pair: RailPairValue): ReturnType<typeof circularRailPair> {
        const strict = circularRailPair(pair);
        if (strict) return strict;
        const [a, b, swap] = pair.railA.type === 'arc' ? [pair.railA, pair.railB, false] : [pair.railB, pair.railA, true];
        if (a.type !== 'arc' || (b.type !== 'arc' && b.type !== 'segment')) return null;
        const n = a.normal;
        const at = b.type === 'arc' ? b.center : b.a.clone().add(b.b).multiplyScalar(0.5);
        const z = at.clone().sub(a.center).dot(n);
        const center = a.center.clone().addScaledVector(n, z);
        const rebuilt: RailCurveValue = b.type === 'arc'
            ? { ...a, center, radius: b.radius }
            : { type: 'segment', a: center, b: center.clone() };
        const size = a.radius + (b.type === 'arc' ? b.radius : 0) + Math.abs(z);
        const tol = RESOLUTION_REL * size;
        for (let i = 0; i <= 16; i++) {
            if (railPoint(b, i / 16).distanceTo(railPoint(rebuilt, i / 16)) > tol) return null;
        }
        return circularRailPair(swap ? { railA: rebuilt, railB: a } : { railA: a, railB: rebuilt });
    }

    /**
     * ADR-134 D3 — the rail pair as a right circular cylinder or cone
     * (`circularRailPair`, the kernel's one recognizer), or `null`. `at`
     * is a point of the face and `outward` its outward normal there,
     * local; the face's sense is whether that normal points away from the
     * axis.
     */
    private analytic(pair: RailPairValue | null, at: Vector3, outward: Vector3): AnalyticSurface | null {
        const c = pair ? this.circular(pair) : null;
        if (!c) return null;
        const n = new Vector3(c.nx, c.ny, c.nz);
        const o = new Vector3(c.ox, c.oy, c.oz);
        const x = new Vector3(c.ex, c.ey, c.ez);
        const size = Math.max(c.rA, c.rB, Math.abs(c.zB - c.zA));
        const rel = at.clone().sub(o);
        const radial = rel.addScaledVector(n, -rel.dot(n));
        const along = outward.dot(radial);
        if (!(Math.abs(along) > 0)) return null;
        const sense = along > 0;
        const dz = c.zB - c.zA, dr = c.rB - c.rA;
        if (!(Math.abs(dz) > RESOLUTION_REL * size)) return null; // a flat ring, not a wall
        if (Math.abs(dr) <= RESOLUTION_REL * size) {
            return { type: 'cylinder', origin: o.clone().addScaledVector(n, c.zA), axis: n, x, radius: c.rA, semiAngle: 0, sense };
        }
        // Along the axis the way the radius grows, from rail A's ring.
        const axis = Math.sign(dr / dz) > 0 ? n : n.clone().negate();
        return {
            type: 'cone', origin: o.clone().addScaledVector(n, c.zA), axis, x, radius: c.rA,
            semiAngle: libm.atan(Math.abs(dr / dz)), sense,
        };
    }

    /**
     * A rail-pair face's rails by value, in the pairing the kernel lifts a
     * patch on it by (`CurveSurfaceIntersection.railsOfFace`).
     */
    private hostRails(host: Face): RailPairValue | null {
        const s = host.surface;
        if (s.kind === 'trimmed-rail') return s.rails;
        if (s.kind !== 'ruled' && s.kind !== 'developable-bezier') return null;
        const flip = resolveRailBFlip(s.railA, s.railB);
        const us = Array.from({ length: 33 }, (_, i) => i / 32);
        const a = sampleHalfEdgeAtParameters(s.railA, us);
        const b = sampleHalfEdgeAtParameters(s.railB, us.map((u) => (flip ? 1 - u : u)));
        const tol = 16 * TOLERANCES.railSurfaceIncidenceRel * this.extent(host);
        const railA = fitRailToSamples(s.railA.curve, a, tol);
        const railB = fitRailToSamples(s.railB.curve, b, tol);
        return railA && railB ? { railA, railB } : null;
    }

    /**
     * `S + d·N` of a rail-pair host in its own chart (rail A along its
     * walk, rail B paired as `normalAt` pairs it), lifted as the kernel
     * lifts an Offset cap (`FaceArea.railHost`): along the outward normal
     * of each ruling on a wall that unrolls, along the front normal
     * `S_u × S_v` on one that does not, which the kernel measures only in
     * the chart that reads rail B reversed. `null` where it lifts none.
     */
    private offsetChart(host: Face, d: number): { at: (u: number, v: number) => Vector3; closed: boolean } | null {
        const s = host.surface;
        if (s.kind !== 'ruled' && s.kind !== 'developable-bezier') return null;
        const { a, b } = this.faceRails(s.railA, s.railB);
        // A closed band's u wraps; an open wall's is clamped to it.
        const closed = s.railA.twin?.vertex === s.railA.vertex && s.railB.twin?.vertex === s.railB.vertex;
        const wrap = (u: number) => (closed ? u - Math.floor(u) : Math.min(1, Math.max(0, u)));
        const clamp = (t: number) => Math.min(1, Math.max(0, t));
        const S = (u: number, v: number) => a(wrap(u)).multiplyScalar(1 - v).addScaledVector(b(wrap(u)), v);
        const view = DEVELOPED_ARC_IMPL.hostSurface(host);
        if (view && !view.developable) {
            if (!resolveRailBFlip(s.railA, s.railB)) return null;
            return { closed, at: (u, v) => S(u, v).addScaledVector(view.frontNormal(wrap(u), clamp(v)), d) };
        }
        return { closed, at: (u, v) => S(u, v).addScaledVector(normalAt(this.mesh, host, wrap(u), 0), d) };
    }

    /**
     * The `(u, v)` box of `at` that a patch's boundary lies in, two grid
     * cells wider, unwrapped across a closed band's seam.
     */
    private patchDomain(face: Face, at: (u: number, v: number) => Vector3, closed: boolean): { u0: number; u1: number; v0: number; v1: number } {
        const N = 64;
        const grid: { u: number; v: number; p: Vector3 }[] = [];
        for (let i = 0; i <= N; i++) for (let j = 0; j <= N; j++) grid.push({ u: i / N, v: j / N, p: at(i / N, j / N) });
        const all = tessellateFaceBoundaryAllLoops(this.mesh, face, this.tolerance);
        const pts = [all.outer.points, ...all.innerLoops.map((l) => l.points)].flat();
        const hits = pts.map((p) => grid.reduce((best, g) => (g.p.distanceToSquared(p) < best.p.distanceToSquared(p) ? g : best)));
        let us = hits.map((h) => h.u);
        if (closed && Math.max(...us) - Math.min(...us) > 0.5) us = us.map((u) => (u < 0.5 ? u + 1 : u));
        const vs = hits.map((h) => h.v);
        const m = 2 / N;
        const lo = (xs: number[], open: boolean) => (open ? Math.max(0, Math.min(...xs) - m) : Math.min(...xs) - m);
        const hi = (xs: number[], open: boolean) => (open ? Math.min(1, Math.max(...xs) + m) : Math.max(...xs) + m);
        if (pts.length === 0) return { u0: 0, u1: 1, v0: 0, v1: 1 };
        const u0 = lo(us, !closed), u1 = hi(us, !closed);
        // A band the patch goes all the way round is fitted whole.
        return u1 - u0 >= 1 ? { u0: 0, u1: 1, v0: lo(vs, true), v1: hi(vs, true) } : { u0, u1, v0: lo(vs, true), v1: hi(vs, true) };
    }

    /** The diagonal of a face's boundary box, local. */
    private extent(face: Face): number {
        const pts = tessellateFaceBoundaryAllLoops(this.mesh, face, this.tolerance).outer.points;
        const lo = new Vector3(Infinity, Infinity, Infinity);
        const hi = new Vector3(-Infinity, -Infinity, -Infinity);
        for (const p of pts) { lo.min(p); hi.max(p); }
        return pts.length > 0 ? hi.distanceTo(lo) : 1;
    }

    /** The parametric surface a grid kind carries, in its own `(u, v)`. */
    private gridSurface(g: GridSurfaceValue): { surface: NurbsSurfaceData; fitted: boolean } {
        if (g.kind === 'rational-bezier-bicubic-patch') {
            const rows: Vector3[][] = [];
            const w: number[][] = [];
            for (let i = 0; i < 4; i++) {
                rows.push(g.controls.slice(i * 4, i * 4 + 4) as Vector3[]);
                w.push(g.weights.slice(i * 4, i * 4 + 4) as number[]);
            }
            const k = [0, 0, 0, 0, 1, 1, 1, 1];
            return { surface: { rows, weights: w, du: 3, dv: 3, ku: k, kv: k }, fitted: false };
        }
        if (g.kind === 'nurbs-surface-bicubic' || g.kind === 'nurbs-surface') {
            const sf = g.surface;
            const rows: Vector3[][] = [];
            const w: number[][] = [];
            for (let i = 0; i < sf.uCount; i++) {
                rows.push(sf.controls.slice(i * sf.vCount, (i + 1) * sf.vCount) as Vector3[]);
                w.push(sf.weights.slice(i * sf.vCount, (i + 1) * sf.vCount) as number[]);
            }
            return { surface: { rows, weights: w, du: sf.degreeU, dv: sf.degreeV, ku: [...sf.knotsU], kv: [...sf.knotsV] }, fitted: false };
        }
        // A tangent developable c(t) + s·c′(t) is linear in s: the rail pair
        // of its s-curves at the ends of its range. Exact for every admitted
        // directrix (ADR-031 §8): cubic Béziers over a Bézier one, degree-6
        // rationals over w² for a rational or NURBS one. The written v runs
        // with s, so S_u × S_v keeps its direction.
        const [s0, s1] = g.rulingRange;
        const rails = tangentDevelopableRails(g);
        const ea = rails ? curveNurbs(rails.railA) : null;
        const eb = rails ? curveNurbs(rails.railB) : null;
        const out = this.railSurface({
            a: (u) => gridPoint(g, u, s0),
            b: (u) => gridPoint(g, u, s1),
            exact: ea && eb ? [ea, eb] : tangentDevelopableRailNurbs(g.directrix, s0, s1),
        });
        return { surface: out.surface, fitted: out.fitted };
    }

    /**
     * Is an untrimmed grid face's front its surface's `S_u × S_v`? Its
     * outer loop runs counter-clockwise in `(u, v)` when it is.
     */
    private gridFront(face: Face, g: GridSurfaceValue): boolean {
        const pts = tessellateFaceBoundaryAllLoops(this.mesh, face, this.tolerance).outer.points;
        let seed: { u: number; v: number } | undefined;
        const uv = pts.map((p) => {
            const hit = projectToGrid(g, p, seed);
            seed = { u: hit.u, v: hit.v };
            return toUnit(g, hit.u, hit.v);
        });
        let area = 0;
        for (let i = 0; i < uv.length; i++) {
            const [x0, y0] = uv[i];
            const [x1, y1] = uv[(i + 1) % uv.length];
            area += x0 * y1 - x1 * y0;
        }
        return area >= 0;
    }

    private computeSurface(face: Face, why: (reason: string) => void): SurfaceGeom | null {
        const s = face.surface;
        if (this.isFlat(face)) {
            const p = this.plane(face);
            if (!p) why(/* internal */ 'degenerate flat face');
            return p;
        }
        // The parametric kinds: a mirror turns S_u × S_v against the outside.
        const param = (surface: NurbsSurfaceData, sense: boolean, fitted: boolean): SurfaceGeom =>
            ({ kind: 'nurbs', ...surface, sense: sense !== this.mirror, fitted });
        switch (s.kind) {
            case 'ruled':
            case 'developable-bezier': {
                const out = this.railSurface(this.faceRails(s.railA, s.railB));
                const e = NURBS_DIFFERENCE_STEP;
                const S = (u: number, v: number) => evalNurbs(out.a, u).multiplyScalar(1 - v).addScaledVector(evalNurbs(out.b, u), v);
                const su = S(0.5 + e, 0.5).sub(S(0.5 - e, 0.5));
                const sv = S(0.5, 0.5 + e).sub(S(0.5, 0.5 - e));
                const outward = normalAt(this.mesh, face, 0.5, 0.5);
                const surf = param(out.surface, su.cross(sv).dot(outward) >= 0, out.fitted);
                // Fitted or not: a pair the recognizer takes is on its cylinder or cone to the resolution.
                const analytic = this.analytic(this.hostRails(face), S(0.5, 0.5), outward);
                return analytic && surf.kind === 'nurbs' ? { ...surf, analytic } : surf;
            }
            case 'ruled-chain': {
                // ADR-100 amendment — two polyline rails, written exactly as
                // degree-1 curves on the union of their breakpoints, so the
                // surface is degree (1, 1): its bilinear strips.
                const rails = ruledChainRails(this.mesh, face, s);
                if (!rails) { why(/* internal */ 'ruled-chain whose rulings no longer fit its loop'); return null; }
                const knots = [...new Set([...rails.ta, ...rails.tb])].sort((x, y) => x - y);
                const line = (pts: Vector3[], t: number[]): Nurbs => ({
                    degree: 1,
                    knots: [0, ...knots, 1],
                    controls: knots.map((u) => chainPoint(pts, t, u)),
                    weights: null,
                });
                const ra = line(rails.a, rails.ta);
                const rb = line(rails.b, rails.tb);
                const surface: NurbsSurfaceData = {
                    rows: ra.controls.map((p, i) => [p, rb.controls[i]]), weights: null, du: 1, dv: 1, ku: ra.knots, kv: [0, 0, 1, 1],
                };
                const S = (u: number, v: number) => chainPoint(rails.a, rails.ta, u).multiplyScalar(1 - v)
                    .addScaledVector(chainPoint(rails.b, rails.tb, u), v);
                const e = NURBS_DIFFERENCE_STEP;
                const su = S(0.5 + e, 0.5).sub(S(0.5 - e, 0.5));
                const sv = S(0.5, 0.5 + e).sub(S(0.5, 0.5 - e));
                const loop = this.mesh.getFaceVertices(face, 'outer').map((v) => v.position);
                return param(surface, su.cross(sv).dot(newell(loop)) >= 0, false);
            }
            case 'trimmed-rail': {
                const { railA, railB } = s.rails;
                const ea = curveNurbs(railA);
                const eb = curveNurbs(railB);
                const out = this.railSurface({
                    a: (u) => railPoint(railA, u),
                    b: (u) => railPoint(railB, u),
                    exact: ea && eb ? [ea, eb] : null,
                });
                // Front is S_u × S_v (ADR-026 §G), and the written surface keeps u.
                const surf = param(out.surface, true, out.fitted);
                const analytic = this.analytic(s.rails, railPairPoint(s.rails, 0.5, 0.5), railPairNormal(s.rails, 0.5, 0.5));
                if (analytic && surf.kind === 'nurbs') return { ...surf, analytic };
                // An Offset wall's cap on a developable sheet: two
                // rows of the sheet's rail pair lifted by one distance. On a
                // C¹ host written exactly, STEP carries it by reference.
                const cap = liftedCap(s.rails);
                if (cap && surf.kind === 'nurbs') {
                    const { railA: ha, railB: hb } = cap.host;
                    const ha1 = curveNurbs(ha), hb1 = curveNurbs(hb);
                    const hostOut = this.railSurface({ a: (u) => railPoint(ha, u), b: (u) => railPoint(hb, u), exact: ha1 && hb1 ? [ha1, hb1] : null });
                    const base = param(hostOut.surface, true, hostOut.fitted);
                    const chart = (u: number, v: number) => railPairPoint(s.rails, u, (v - cap.a) / (cap.b - cap.a));
                    if (this.offsetOfHost(base, cap.offset, chart, { u0: 0, u1: 1, v0: cap.a, v1: cap.b })) {
                        return { ...surf, host: base, offset: { distance: cap.offset } };
                    }
                }
                return surf;
            }
            case 'tangent-developable':
            case 'rational-bezier-bicubic-patch':
            case 'nurbs-surface-bicubic': {
                const out = this.gridSurface(s);
                return param(out.surface, this.gridFront(face, s), out.fitted);
            }
            case 'trimmed-patch': {
                const out = this.gridSurface(s.patch);
                return param(out.surface, !s.reversed, out.fitted);
            }
            case 'host-patch': {
                const host = this.mesh.faces.get(s.hostFaceId);
                if (!host || host === face) { why(/* internal */ 'host-patch whose host is missing'); return null; }
                const base = this.surface(host, why);
                if (!base || s.offset === 0) return base;
                // S + offset·N, N the unit S_u × S_v of the host's rail pair
                // in the kernel's pairing. On a right cylinder or cone that
                // is a rail pair again (the kernel lifts it the same way),
                // written like the host, in the same u and v, so it faces
                // as the host does. An offset of any other wall is fitted
                // in the same u and v (D4): STEP readers take an
                // OFFSET_SURFACE only of a C¹ basis, which ours (conic and
                // fitted spans) is not.
                const pair = this.hostRails(host);
                const lifted = pair ? offsetRailPair(pair, s.offset, TOLERANCES.railSurfaceIncidenceRel * this.extent(host)) : null;
                if (!lifted) {
                    const chart = this.offsetChart(host, s.offset);
                    if (!chart) { why(/* internal */ 'offset patch on a wall the kernel lifts no surface off'); return null; }
                    // Only the part of the chart the patch covers.
                    const { u0, u1, v0, v1 } = this.patchDomain(face, chart.at, chart.closed);
                    const fit = fitSurface((x, y) => chart.at(u0 + x * (u1 - u0), v0 + y * (v1 - v0)), this.localTolerance);
                    // On a C¹ host written exactly, STEP carries it by reference.
                    const exact = this.offsetOfHost(base, s.offset, chart.at, { u0, u1, v0, v1 });
                    this.noteFit(fit.error); // IGES writes the fit
                    return {
                        kind: 'nurbs', rows: fit.rows, weights: null, du: 3, dv: 3, ku: fit.knotsU, kv: fit.knotsV,
                        sense: base.sense, fitted: true, host: base, ...(exact ? { offset: { distance: s.offset } } : {}),
                    };
                }
                const ea = curveNurbs(lifted.railA);
                const eb = curveNurbs(lifted.railB);
                const out = this.railSurface({
                    a: (u) => railPoint(lifted.railA, u),
                    b: (u) => railPoint(lifted.railB, u),
                    exact: ea && eb ? [ea, eb] : null,
                });
                return { kind: 'nurbs', ...out.surface, sense: base.sense, fitted: out.fitted || base.fitted, host: base };
            }
            default:
                why(`${(s as { kind: string }).kind}`);
                return null;
        }
    }
}

/**
 * The Newell normal of a closed polygon, unit.
 * @internal
 */
export function newell(pts: readonly Vector3[]): Vector3 {
    const n = new Vector3();
    for (let i = 0; i < pts.length; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        n.x += (a.y - b.y) * (a.z + b.z);
        n.y += (a.z - b.z) * (a.x + b.x);
        n.z += (a.x - b.x) * (a.y + b.y);
    }
    return n.normalize();
}

/**
 * How many points along each rail {@link railPairFlat} reads: more than
 * the degree of any rail the kernel holds, so a polynomial rail whose
 * samples lie in a plane lies in it whole.
 */
const FLAT_RAIL_SAMPLES = 32;

/**
 * Whether a rail pair lies in one plane, to the resolution: both rails
 * (and so every ruling between them) on the plane of their chart's
 * boundary. Read from the rails, not the face's corners, which can lie in
 * a plane the curves leave (a symmetric strip).
 */
function railPairFlat(rails: RailPairValue): boolean {
    const n = FLAT_RAIL_SAMPLES;
    const a = Array.from({ length: n + 1 }, (_, i) => railPairPoint(rails, i / n, 0));
    const b = Array.from({ length: n + 1 }, (_, i) => railPairPoint(rails, i / n, 1));
    const pts = [...a, ...b.reverse()];
    const normal = newell(pts);
    if (!(normal.lengthSq() > 0.5)) return false;
    const size = pts.reduce((m, p) => Math.max(m, p.distanceTo(pts[0])), 0);
    return pts.every((p) => Math.abs(p.clone().sub(pts[0]).dot(normal)) <= RESOLUTION_REL * Math.max(size, IO_LENGTH_FLOOR));
}

/** The largest stretch of `m` (a bound for turning a world tolerance local). */
function maxScale(m: Matrix4): number {
    const e = m.elements;
    return Math.max(
        hypot3(e[0], e[1], e[2]),
        hypot3(e[4], e[5], e[6]),
        hypot3(e[8], e[9], e[10]),
    ) || 1;
}

/** A B-spline surface's point at `(u, v)`, its knots' own parameters (Cox–de Boor). */
function evalSurface(s: NurbsSurfaceData, u: number, v: number): Vector3 {
    const basis = (k: number[], p: number, t: number): number[] => {
        const n = k.length - p - 1;
        const lo = k[p], hi = k[n];
        const x = Math.min(hi, Math.max(lo, t));
        let span = p;
        while (span < n - 1 && x >= k[span + 1]) span++;
        const N = new Array<number>(n).fill(0);
        N[span] = 1;
        for (let d = 1; d <= p; d++) {
            for (let i = Math.max(0, span - d); i <= span; i++) {
                const a = k[i + d] - k[i], b = k[i + d + 1] - k[i + 1];
                N[i] = (a > 0 ? ((x - k[i]) / a) * N[i] : 0) + (b > 0 && i + 1 < n ? ((k[i + d + 1] - x) / b) * N[i + 1] : 0);
            }
        }
        return N;
    };
    const bu = basis(s.ku, s.du, u), bv = basis(s.kv, s.dv, v);
    const out = new Vector3();
    let w = 0;
    for (let i = 0; i < s.rows.length; i++) {
        if (bu[i] === 0) continue;
        for (let j = 0; j < s.rows[i].length; j++) {
            const c = bu[i] * bv[j] * (s.weights ? s.weights[i][j] : 1);
            if (c === 0) continue;
            out.addScaledVector(s.rows[i][j], c);
            w += c;
        }
    }
    return out.multiplyScalar(1 / w);
}

/**
 * A `trimmed-rail` pair that is two rows `v = a` and `v = b` (`a < b`,
 * both in `[0, 1]`, each walked forward in `u`) of one host rail pair,
 * lifted by one offset: the host's offset surface over that band.
 * `null` for any other pair.
 */
function liftedCap(rails: RailPairValue): { host: RailPairValue; a: number; b: number; offset: number } | null {
    const { railA: ra, railB: rb } = rails;
    if (ra.type !== 'trim-rim' || rb.type !== 'trim-rim' || ra.offset !== rb.offset) return null;
    const row = (c: typeof ra.uvCurve): number | null =>
        c.type === 'uv-line' && c.start[1] === c.end[1] && c.start[0] === 0 && c.end[0] === 1 ? c.start[1] : null;
    const a = row(ra.uvCurve), b = row(rb.uvCurve);
    if (a === null || b === null || !(0 <= a && a < b && b <= 1)) return null;
    // One host: the two rows' copies of it agree.
    const size = railPairPoint(ra.host, 0, 0).distanceTo(railPairPoint(ra.host, 1, 1)) + railPairPoint(ra.host, 1, 0).distanceTo(railPairPoint(ra.host, 0, 1));
    for (const [u, v] of [[0, 0], [1, 0], [0, 1], [1, 1], [0.5, 0.5]]) {
        if (railPairPoint(ra.host, u, v).distanceTo(railPairPoint(rb.host, u, v)) > RESOLUTION_REL * size) return null;
    }
    return { host: ra.host, a, b, offset: ra.offset };
}

