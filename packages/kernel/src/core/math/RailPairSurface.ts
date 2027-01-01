/**
 * ADR-026 §G (general re-fit) — a rail-pair surface carried BY VALUE.
 *
 * `S(u, v) = (1 − v)·A(u) + v·B(u)` over `[0, 1]²`, where `A` and `B` are
 * two curves stored with their own parameterization: `u` IS each curve's
 * parameter, and `B(u)` is the point paired with `A(u)` (there is no
 * `1 − u` boundary-walk convention here, and no self-loop direction
 * heuristic — the pairing was resolved once, when the value was made).
 *
 * This is the surface a `trimmed-rail` face lies on (`FaceSurface.ts`).
 * A `ruled` / `developable-bezier` face reads its surface off two of its
 * own boundary half-edges; a face a Boolean trimmed no longer has those
 * edges, so it carries the pair itself.
 *
 * **Orientation convention.** The front normal is `S_u × S_v`, and a
 * face on the surface walks its outer loop counter-clockwise in `(u, v)`
 * (positive signed area). Swapping the two rails (`v → 1 − v`) flips it.
 *
 * Pure math: no mesh, no topology.
 * @internal
 */
import { Vector3 } from './linear';
import type {
    ArcCurve,
    BezierKindCurve,
    EdgeCurve,
    EllipseCurve,
    PatchIntersectionCurve,
} from '../half-edge/EdgeCurve';
import { bezierOfKind, bezierWeights, isBezierKind } from '../half-edge/EdgeCurve';
import { patchIntersectionImplOrNull } from '../half-edge/PatchIntersectionCore';
import { pointOnArc } from './ArcMath';
import { bezierKindPiece, type BezierKind } from './BezierKindSplit';
import { pointToEllipseAngle } from './EllipseMath';
import { TOLERANCES } from './KernelTolerances';
import {
    cloneEllipseRail,
    cloneRailPair,
    cloneRailValue,
    cloneTrimRimUV,
    projectToRailPair,
    railDerivative,
    railIsPoint,
    railPairNormal,
    railPairPartials,
    railPairPoint,
    railPairScale,
    railPoint,
    type RailCurveValue,
    type RailPairValue,
    type RailTrimRim,
} from './RailPairEval';
import { FLOAT64_EPSILON } from './tolerances/basis';
import { RESIDUAL_REL } from './ScaleRelativeTolerance';
import { developedArcImplOrNull } from '../half-edge/DevelopedArcCore';
import { sliceRowEdge } from '../half-edge/RowEdge';
import type { WritableRecord } from './Writable';
import * as libm from './fdlibm';

// Evaluation and projection live in `RailPairEval.ts` (eager, see its
// header); re-exported so this module's callers are unchanged.
export * from './RailPairEval';

/**
 * A string that is equal for two rail values exactly when every number
 * in them is: two faces carrying the same pair BY VALUE (the pieces of
 * one wall a cut left, each with its own copy) have one signature.
 * @internal
 */
export function railCurveSignature(c: RailCurveValue): string {
    if (c.type === 'arc') {
        return `a${c.center.x},${c.center.y},${c.center.z},${c.normal.x},${c.normal.y},${c.normal.z},`
            + `${c.refAxis.x},${c.refAxis.y},${c.refAxis.z},${c.radius},${c.startAngle},${c.sweepAngle}`;
    }
    if (c.type === 'ellipse') {
        return `e${c.center.x},${c.center.y},${c.center.z},${c.axisU.x},${c.axisU.y},${c.axisU.z},`
            + `${c.axisV.x},${c.axisV.y},${c.axisV.z},${c.startAngle},${c.sweepAngle}`;
    }
    if (c.type === 'trim-rim') {
        // ADR-108 K4 — no view is built on one (see `edgeCurveOf`); the
        // signature still tells two apart.
        return `t${railCurveSignature(c.host.railA)}|${railCurveSignature(c.host.railB)}|${JSON.stringify(c.uvCurve)}|${c.offset}`;
    }
    if (c.type === 'patch-intersection') {
        return `p${c.points.map((p) => `${p.x},${p.y},${p.z}`).join(',')}|${c.nodes.flat().join(',')}`;
    }
    const pts = c.type === 'segment' ? [c.a, c.b] : c.controls;
    const ws = c.type === 'segment' ? null : bezierWeights(c);
    const w = ws ? `w${ws.join(',')}` : '';
    return c.type + pts.map((p) => `${p.x},${p.y},${p.z}`).join(',') + w;
}

/** {@link railCurveSignature} of both rails.
 * @internal */
export function railPairSignature(rails: RailPairValue): string {
    return `${railCurveSignature(rails.railA)}|${railCurveSignature(rails.railB)}`;
}

/**
 * Solve `S(u, v)` onto one or two planes, starting from `(u0, v0)`.
 *
 * - Two planes: the point of the surface on both (2 equations, 2 unknowns).
 * - One plane: the surface meets it along a curve, so one more condition
 *   is needed. The point slides along its own ruling (`u` held) when the
 *   ruling crosses the plane well, and along its `v`-section (`v` held)
 *   when the ruling runs in the plane.
 *
 * Returns `null` when Newton does not converge to `tol` on every plane,
 * or leaves `[0, 1]²` by more than `reach` in the world (a point within
 * it is clamped onto the domain's edge).
 * @internal
 */
export function solveRailPairOnPlanes(
    s: RailPairValue,
    planes: ReadonlyArray<{ normal: Vector3; point: Vector3 }>,
    u0: number,
    v0: number,
    tol: number,
    reach = 0,
): { u: number; v: number } | null {
    if (planes.length === 0 || planes.length > 2) return null;
    let u = u0, v = v0;
    // One plane: which parameter is held?
    let holdU = false;
    if (planes.length === 1) {
        const { su, sv } = railPairPartials(s, u, v);
        const n = planes[0].normal;
        const alongV = Math.abs(n.dot(sv)) / (sv.length() || 1);
        const alongU = Math.abs(n.dot(su)) / (su.length() || 1);
        holdU = alongV >= alongU;
    }
    const residual = (uu: number, vv: number): number[] => {
        const q = railPairPoint(s, uu, vv);
        return planes.map((pl) => pl.normal.dot(new Vector3().subVectors(q, pl.point)));
    };
    for (let it = 0; it < 40; it++) {
        const f = residual(u, v);
        if (f.every((x) => Math.abs(x) <= tol)) {
            const slack = TOLERANCES.railSurfaceParam;
            const at = { u: Math.min(1, Math.max(0, u)), v: Math.min(1, Math.max(0, v)) };
            if (u >= -slack && u <= 1 + slack && v >= -slack && v <= 1 + slack) return at;
            return railPairPoint(s, at.u, at.v).distanceTo(railPairPoint(s, u, v)) <= reach ? at : null;
        }
        const { su, sv } = railPairPartials(s, u, v);
        let du = 0, dv = 0;
        if (planes.length === 2) {
            const j11 = planes[0].normal.dot(su), j12 = planes[0].normal.dot(sv);
            const j21 = planes[1].normal.dot(su), j22 = planes[1].normal.dot(sv);
            const det = j11 * j22 - j12 * j21;
            if (det === 0 || !Number.isFinite(det)) return null;
            du = (-f[0] * j22 + f[1] * j12) / det;
            dv = (-j11 * f[1] + j21 * f[0]) / det;
        } else if (holdU) {
            const j = planes[0].normal.dot(sv);
            if (j === 0) return null;
            dv = -f[0] / j;
        } else {
            const j = planes[0].normal.dot(su);
            if (j === 0) return null;
            du = -f[0] / j;
        }
        // Keep the iterate from running away across the domain.
        const step = Math.max(Math.abs(du), Math.abs(dv));
        const k = step > 0.25 ? 0.25 / step : 1;
        u += k * du;
        v += k * dv;
    }
    return null;
}

/**
 * The outcome of {@link solvePointOnSurfaces}.
 * @internal
 */
export type SurfacesPoint =
    | { kind: 'point'; point: Vector3 }
    /** Two of the curved surfaces meet nearly tangent at the solution. */
    | { kind: 'tangent'; point: Vector3 }
    | { kind: 'none' };

/** Solve `M·x = r` (small, dense); `null` when singular. */
function solveSmall(M: number[][], r: number[]): number[] | null {
    const n = r.length;
    const A = M.map((row, i) => [...row, r[i]]);
    for (let c = 0; c < n; c++) {
        let piv = c;
        for (let i = c + 1; i < n; i++) if (Math.abs(A[i][c]) > Math.abs(A[piv][c])) piv = i;
        if (!(Math.abs(A[piv][c]) > 0)) return null;
        [A[c], A[piv]] = [A[piv], A[c]];
        for (let i = c + 1; i < n; i++) {
            const k = A[i][c] / A[c][c];
            for (let j = c; j <= n; j++) A[i][j] -= k * A[c][j];
        }
    }
    const x = new Array<number>(n).fill(0);
    for (let i = n - 1; i >= 0; i--) {
        let acc = A[i][n];
        for (let j = i + 1; j < n; j++) acc -= A[i][j] * x[j];
        x[i] = acc / A[i][i];
    }
    return x.every(Number.isFinite) ? x : null;
}

/**
 * ADR-108 K4 — the point near `seed` that lies on every one of `rails`
 * (rail-pair surfaces) and `planes` at once, by Newton on their signed
 * distances. With at most three independent constraints each step is the
 * shortest that satisfies the linearized constraints, so a point with
 * freedom left (two surfaces: a curve) lands near where it started; with
 * more it is the least-squares step, and the point is accepted only when
 * every constraint is met (the constraints agree there).
 *
 * Constraints that say the same thing at the seed (two sources of one
 * surface, one plane twice) count once. `tol` is the residual every
 * constraint must reach; `reach` how far the point may move from `seed`;
 * `minSin` the sine below which two curved surfaces are reported
 * tangent there.
 * @internal
 */
export function solvePointOnSurfaces(
    seed: Vector3,
    rails: readonly RailPairValue[],
    planes: ReadonlyArray<{ normal: Vector3; point: Vector3 }>,
    tol: number,
    reach: number,
    minSin: number,
): SurfacesPoint {
    return solvePointOnProjectors(seed, rails.map(railPairProjector), planes, tol, reach, minSin);
}

/**
 * One curved surface as {@link solvePointOnProjectors} reads it: the foot
 * of a point on it (from `seed`, the last foot, when given), and the
 * surface's unit front normal there.
 * @internal
 */
export type SurfaceProjector = (
    p: Vector3,
    seed: { u: number; v: number } | undefined,
) => { u: number; v: number; point: Vector3; normal: Vector3 };

/** A rail pair as a {@link SurfaceProjector}.
 * @internal */
export function railPairProjector(rails: RailPairValue): SurfaceProjector {
    return (p, seed) => {
        const q = projectToRailPair(rails, p, seed);
        return { u: q.u, v: q.v, point: railPairPoint(rails, q.u, q.v), normal: railPairNormal(rails, q.u, q.v) };
    };
}

/**
 * ADR-108 K4 — {@link solvePointOnSurfaces} for any surfaces with a
 * foot-point projection (rail pairs, the grid kinds), and planes.
 * @internal
 */
export function solvePointOnProjectors(
    seed: Vector3,
    surfaces: readonly SurfaceProjector[],
    planes: ReadonlyArray<{ normal: Vector3; point: Vector3 }>,
    tol: number,
    reach: number,
    minSin: number,
): SurfacesPoint {
    const p = seed.clone();
    const feet: Array<{ u: number; v: number } | undefined> = surfaces.map(() => undefined);
    type Row = { n: Vector3; f: number; curved: boolean };
    const read = (): Row[] | null => {
        const rows: Row[] = [];
        for (let i = 0; i < surfaces.length; i++) {
            const q = surfaces[i](p, feet[i]);
            feet[i] = { u: q.u, v: q.v };
            const n = q.normal;
            if (n.lengthSq() === 0) return null;
            rows.push({ n, f: n.dot(new Vector3().subVectors(p, q.point)), curved: true });
        }
        for (const pl of planes) {
            const len = pl.normal.length();
            if (!(len > 0)) return null;
            const n = pl.normal.clone().divideScalar(len);
            rows.push({ n, f: n.dot(new Vector3().subVectors(p, pl.point)), curved: false });
        }
        return rows;
    };
    let rows = read();
    if (!rows) return { kind: 'none' };
    // Drop a constraint that repeats one already kept, at the seed.
    const keep: number[] = [];
    for (let i = 0; i < rows.length; i++) {
        const dup = keep.some((j) => 1 - Math.abs(rows![i].n.dot(rows![j].n)) <= TOLERANCES.normalParallelism
            && Math.abs(Math.abs(rows![i].f) - Math.abs(rows![j].f)) <= Math.max(tol, TOLERANCES.railSurfaceIncidenceRel * reach));
        if (!dup) keep.push(i);
    }
    const pick = (all: Row[]): Row[] => keep.map((i) => all[i]);
    rows = pick(rows);
    for (let it = 0; it < 40; it++) {
        if (rows.every((r) => Math.abs(r.f) <= tol)) {
            // Every constraint, the ones counted once included.
            const all = read();
            if (!all || all.some((r) => Math.abs(r.f) > tol)) return { kind: 'none' };
            // Tangent where two curved surfaces meet at too small an angle.
            const curved = rows.filter((r) => r.curved);
            for (let i = 0; i < curved.length; i++) {
                for (let j = i + 1; j < curved.length; j++) {
                    if (new Vector3().crossVectors(curved[i].n, curved[j].n).length() < minSin) {
                        return { kind: 'tangent', point: p };
                    }
                }
            }
            return { kind: 'point', point: p };
        }
        const k = rows.length;
        let step: Vector3;
        if (k <= 3) {
            const G = rows.map((a) => rows!.map((b) => a.n.dot(b.n)));
            const lambda = solveSmall(G, rows.map((r) => -r.f));
            if (!lambda) return { kind: 'none' };
            step = new Vector3();
            rows.forEach((r, i) => step.addScaledVector(r.n, lambda[i]));
        } else {
            const M = [0, 1, 2].map((a) => [0, 1, 2].map((b) =>
                rows!.reduce((acc, r) => acc + r.n.getComponent(a) * r.n.getComponent(b), 0)));
            const rhs = [0, 1, 2].map((a) => -rows!.reduce((acc, r) => acc + r.n.getComponent(a) * r.f, 0));
            const x = solveSmall(M, rhs);
            if (!x) return { kind: 'none' };
            step = new Vector3(x[0], x[1], x[2]);
        }
        p.add(step);
        if (!(p.distanceTo(seed) <= reach)) return { kind: 'none' };
        const next = read();
        if (!next) return { kind: 'none' };
        const kept = pick(next);
        // A least-squares iterate that has stopped improving: the
        // constraints do not meet here.
        if (k > 3 && step.length() <= tol && kept.some((r) => Math.abs(r.f) > tol)) return { kind: 'none' };
        rows = kept;
    }
    return { kind: 'none' };
}

/**
 * Fit a by-value rail to `samples`, the points a consumer already read
 * off `curve` at uniform parameters `k / (N − 1)` in ITS chosen walking
 * direction. The fit only decides direction and start (an arc's
 * `startAngle` and sweep sign; a Bezier's control order); it never moves
 * the curve. Every sample must then lie on the result to `tol`, or the
 * fit is refused (`null`) — an unsupported curve kind is refused too.
 * The first and last samples (the rail edge's vertices) may miss it by
 * `endTol` instead, the band the validator lets a curve's ends stand off
 * its vertices (rule 18; ADR-126 D4 at a tolerant end): an imported arc
 * whose vertices sit 1e-11 off it (ABC 00060088, 00061323, 00065346,
 * 00068452) is the rail it bounds, and an arc whose first vertex is off
 * starts at its own start, not at that vertex's angle.
 * @internal
 */
export function fitRailToSamples(
    curve: { type: string },
    samples: readonly Vector3[],
    tol: number,
    endTol = tol,
): RailCurveValue | null {
    const n = samples.length;
    if (n < 2) return null;
    let out: RailCurveValue | null = null;
    if (curve.type === 'line') {
        out = { type: 'segment', a: samples[0].clone(), b: samples[n - 1].clone() };
    } else if (curve.type === 'arc') {
        const arc = curve as ArcCurve;
        const binormal = new Vector3().crossVectors(arc.normal, arc.refAxis);
        const angleOf = (p: Vector3): number => {
            const d = new Vector3().subVectors(p, arc.center);
            return libm.atan2(d.dot(binormal), d.dot(arc.refAxis));
        };
        const start = angleOf(samples[0]);
        const mag = Math.abs(arc.sweepAngle);
        for (const sign of [1, -1]) {
            const cand: ArcCurve = {
                type: 'arc',
                center: arc.center.clone(),
                normal: arc.normal.clone(),
                refAxis: arc.refAxis.clone(),
                radius: arc.radius,
                startAngle: start,
                sweepAngle: sign * mag,
            };
            if (pointOnArc(cand, 1 / (n - 1)).distanceTo(samples[1]) <= tol) { out = cand; break; }
        }
        // Its own start and sweep, either way along it, when a vertex off it would turn its start.
        if ((!out || !onRail(out, samples, tol, endTol)) && endTol > tol) {
            const own: ArcCurve = { ...arc, center: arc.center.clone(), normal: arc.normal.clone(), refAxis: arc.refAxis.clone() };
            const back: ArcCurve = { ...own, startAngle: arc.startAngle + arc.sweepAngle, sweepAngle: -arc.sweepAngle };
            out = [own, back].find((c) => onRail(c, samples, tol, endTol)) ?? out;
        }
    } else if (curve.type === 'ellipse') {
        // ADR-107 — as the arc: the start is the first sample's angle (read
        // through the affine pull-back, exact on the curve), the sweep the
        // curve's own magnitude, its sign whichever reaches the second
        // sample. `C`, `U`, `V` are kept as they are.
        const e = curve as EllipseCurve;
        const start = pointToEllipseAngle(e, samples[0]);
        const mag = Math.abs(e.sweepAngle);
        for (const sign of [1, -1]) {
            const cand: EllipseCurve = { ...cloneEllipseRail(e), startAngle: start, sweepAngle: sign * mag };
            if (railPoint(cand, 1 / (n - 1)).distanceTo(samples[1]) <= tol) { out = cand; break; }
        }
    } else if (isBezierKind(curve as EdgeCurve)) {
        // The control order (and the weights with it) is the walking
        // direction; the curve is never moved (ADR-108 K4).
        const bz = curve as BezierKindCurve;
        if (!Array.isArray(bz.controls) || bz.controls.length < 2) return null;
        const n = bz.controls.length - 1;
        const fwd = bz.controls[0].distanceToSquared(samples[0]) <= bz.controls[n].distanceToSquared(samples[0]);
        const order = <T,>(xs: readonly T[]) => (fwd ? [...xs] : [...xs].reverse());
        const ws = bezierWeights(bz);
        out = bezierOfKind(bz.type, order(bz.controls).map((p) => p.clone()), ws ? order(ws) : null);
    } else if (curve.type === 'patch-intersection') {
        return patchIntersectionRailFit(curve as PatchIntersectionCurve, samples, tol);
    }
    return out && onRail(out, samples, tol, endTol) ? out : null;
}

/** Every sample on `rail` at its parameter: the ends within `endTol`, the rest within `tol`. */
function onRail(rail: RailCurveValue, samples: readonly Vector3[], tol: number, endTol: number): boolean {
    const n = samples.length;
    for (let k = 0; k < n; k++) {
        if (railPoint(rail, k / (n - 1)).distanceTo(samples[k]) > (k === 0 || k === n - 1 ? Math.max(tol, endTol) : tol)) return false;
    }
    return true;
}

/**
 * {@link fitRailToSamples} for a `patch-intersection` chart (a freeform
 * shift's wall swept from such an edge): the chart by value, walked from
 * the end nearer the first sample, matching the samples between its ends
 * within `tol`. Its ends go on the first and last samples (the rail edge's
 * vertices), which may stand off the chart's ends within its own band
 * (validator rule 28, as `slice` puts a split's ends on its vertex).
 */
function patchIntersectionRailFit(c: PatchIntersectionCurve, samples: readonly Vector3[], tol: number): PatchIntersectionCurve | null {
    const impl = patchIntersectionImplOrNull();
    const n = samples.length;
    if (!impl || c.points.length < 2) return null;
    const fwd = c.points[0].distanceToSquared(samples[0]) <= c.points[c.points.length - 1].distanceToSquared(samples[0]);
    const whole = patchIntersectionPiece(c, fwd ? 0 : 1, fwd ? 1 : 0);
    if (!whole) return null;
    for (let k = 1; k < n - 1; k++) {
        if (railPoint(whole, k / (n - 1)).distanceTo(samples[k]) > tol) return null;
    }
    const first = samples[0], last = samples[n - 1];
    const placed = impl.slice(c, 0, 1, fwd ? [first, last] : [last, first]);
    if (!placed) return null;
    const out = fwd ? placed : { ...placed, nodes: [...placed.nodes].reverse(), points: [...placed.points].reverse() };
    const ends = out.points;
    return ends[0].equals(first) && ends[ends.length - 1].equals(last) ? out : null;
}

/**
 * The stretch `[u0, u1]` of a `patch-intersection` rail as a curve walking
 * `u0 → u1`: the chart's parameter is uniform per span, so the stretch run
 * backward is its spans in reverse. `null` when it will not slice.
 * @internal
 */
export function patchIntersectionPiece(c: PatchIntersectionCurve, u0: number, u1: number): PatchIntersectionCurve | null {
    const lo = Math.min(u0, u1), hi = Math.max(u0, u1);
    const eps = TOLERANCES.railSurfaceParam;
    const piece = lo <= eps && hi >= 1 - eps ? cloneRailValue(c) : patchIntersectionImplOrNull()?.slice(c, lo, hi) ?? null;
    if (!piece || u0 <= u1) return piece;
    return { ...piece, nodes: [...piece.nodes].reverse(), points: [...piece.points].reverse() };
}

/**
 * The curve of the surface along `v = const` between `u0` and `u1`, as an
 * edge curve walking `u0 → u1`, when it has one:
 *
 * - on a rail (`v` = 0 or 1): that piece of the rail — an arc, a Bezier
 *   piece, or `'line'` for a straight rail;
 * - between the rails: a circular arc, when both rails are arcs about one
 *   axis direction and the blend of their circles reproduces the surface
 *   along it (checked against the surface to `tol`, not assumed).
 *
 * `undefined` when the section is not one of these.
 * @internal
 */
export function railSectionCurve(
    rails: RailPairValue,
    u0: number,
    u1: number,
    v: number,
    tol: number,
): ArcCurve | EllipseCurve | BezierKind | RailTrimRim | PatchIntersectionCurve | 'line' | undefined {
    const eps = TOLERANCES.railSurfaceParam;
    const onRail = Math.abs(v) <= eps ? rails.railA : Math.abs(v - 1) <= eps ? rails.railB : null;
    if (onRail) {
        if (onRail.type === 'segment') return 'line';
        // A piece of a trim rim is that piece of the row, by
        // value (a row edge).
        if (onRail.type === 'trim-rim') return sliceRowEdge(onRail, u0, u1) ?? undefined;
        // A shift's wall swept from a `patch-intersection` edge: that piece of it.
        if (onRail.type === 'patch-intersection') return patchIntersectionPiece(onRail, u0, u1) ?? undefined;
        if (onRail.type === 'ellipse') {
            // ADR-107 — that piece of the ellipse: the same `C`, `U`, `V`.
            return {
                ...cloneEllipseRail(onRail),
                startAngle: onRail.startAngle + u0 * onRail.sweepAngle,
                sweepAngle: (u1 - u0) * onRail.sweepAngle,
            };
        }
        if (onRail.type === 'arc') {
            return {
                type: 'arc',
                center: onRail.center.clone(),
                normal: onRail.normal.clone(),
                refAxis: onRail.refAxis.clone(),
                radius: onRail.radius,
                startAngle: onRail.startAngle + u0 * onRail.sweepAngle,
                sweepAngle: (u1 - u0) * onRail.sweepAngle,
            };
        }
        // Bezier (any of the four kinds): cut [lo, hi] out by two de
        // Casteljau splits, homogeneous for the rational kinds, so the
        // piece is the same curve; an edge finds its own walking direction
        // from its endpoints.
        const lo = Math.min(u0, u1), hi = Math.max(u0, u1);
        return bezierKindPiece(onRail, lo, hi, eps);
    }
    const a = rails.railA, b = rails.railB;
    if (a.type !== 'arc' || b.type !== 'arc') return undefined;
    if (Math.abs(a.normal.dot(b.normal)) < 1 - TOLERANCES.normalParallelism) return undefined;
    const center = new Vector3().lerpVectors(a.center, b.center, v);
    const p0 = railPairPoint(rails, u0, v);
    const r = p0.distanceTo(center);
    if (!(r > tol)) return undefined;
    const arc: ArcCurve = {
        type: 'arc',
        center,
        normal: a.normal.clone(),
        refAxis: new Vector3().subVectors(p0, center).divideScalar(r),
        radius: r,
        startAngle: 0,
        sweepAngle: (u1 - u0) * a.sweepAngle,
    };
    for (const t of [0.25, 0.5, 0.75, 1]) {
        if (pointOnArc(arc, t).distanceTo(railPairPoint(rails, u0 + (u1 - u0) * t, v)) > tol) return undefined;
    }
    return arc;
}

/**
 * Why a rail pair has no normal offset at a distance.
 *
 * - `past-focal`: the offset folds back on itself somewhere on the pair
 *   (`1 − d·κ ≤ 0` across a ruling: a rail collapses onto its axis, or
 *   past it);
 * - `not-developable`: the normal turns along a ruling (a twisted quad, a
 *   hypar), so the offset is not ruled at all;
 * - `edge-of-regression`: the pair has no tangent plane somewhere (a
 *   cone's apex, a tangent developable's edge of regression);
 * - `unavailable`: the general route needs the by-value trim evaluator,
 *   which has not loaded.
 * @internal
 */
export type RailPairOffsetRefusal = 'past-focal' | 'not-developable' | 'edge-of-regression' | 'unavailable';

/**
 * The surface a normal offset `d` of `rails` is, as a rail pair:
 * `S'(u, v) = S(u, v) + d·N(u, v)`, with `N = S_u × S_v` the front normal.
 * {@link offsetRailPairOrRefusal}, `null` for every refusal.
 * @internal
 */
export function offsetRailPair(rails: RailPairValue, d: number, tol: number): RailPairValue | null {
    const r = offsetRailPairOrRefusal(rails, d, tol);
    return typeof r === 'string' ? null : r;
}

/**
 * The normal offset `d` of `rails` as a rail pair, or why there is none.
 *
 * It is a rail pair exactly when the normal is constant along every
 * ruling (the pair is developable): then `S + d·N(u)` is the pair of
 * rails `A + d·N` and `B + d·N`. Two forms answer, in order:
 *
 * 1. **Closed form**: each offset rail a circle about the same axis
 *    (right cylinders and cones) or a straight rail, CHECKED against the
 *    offset surface to `tol`. A lifted cap (two rows of one host)
 *    offsets by adding to its offset.
 * 2. **Rows** (any other developable pair: oblique and elliptic walls,
 *    Bézier rails, a Brush chain's pieces): the rows `v = 0` and `v = 1`
 *    of `rails` itself lifted by `d` (ADR-108 K4 `trim-rim` rails, by
 *    value). Exact by construction, they compose (a second offset adds
 *    to `d`, through the cap route) and stay developable. The pair must
 *    be developable (`not-developable`), have a tangent plane everywhere
 *    (`edge-of-regression`), and stay regular at `d` (`past-focal`).
 * @internal
 */
export function offsetRailPairOrRefusal(
    rails: RailPairValue, d: number, tol: number, opts: { throughApex?: boolean } = {},
): RailPairValue | RailPairOffsetRefusal {
    // A cone piece reaching its apex (a Brush chain's fan): its rows only,
    // the apex row lifted along each ruling's normal.
    if (opts.throughApex && (railIsPoint(rails.railA) || railIsPoint(rails.railB))) return offsetRows(rails, d, true);
    // ADR-108 K4 — a lifted cap (two rows of one developable host at one
    // offset) is the host's offset surface: offsetting it again is another
    // offset of the same host, the sign by which way the cap faces it.
    const cap = capRows(rails);
    if (cap) {
        const nh = railPairNormal(cap.ra.host, 0.5, 0.5 * (cap.a + cap.b));
        const nc = railPairNormal(rails, 0.5, 0.5);
        if (nh.lengthSq() === 0 || nc.lengthSq() === 0) return 'edge-of-regression';
        const offset = cap.ra.offset + Math.sign(nh.dot(nc)) * d;
        const out: RailPairValue = {
            railA: { ...cap.ra, uvCurve: cloneTrimRimUV(cap.ra.uvCurve), offset },
            railB: { ...cap.rb, uvCurve: cloneTrimRimUV(cap.rb.uvCurve), offset },
        };
        return offsetChecked(rails, out, d, tol) ?? 'past-focal';
    }
    const offsetRail = (c: RailCurveValue, v: number): RailCurveValue | null => {
        const n0 = railPairNormal(rails, 0, v);
        if (n0.lengthSq() === 0) return null;
        if (c.type === 'segment') {
            const n1 = railPairNormal(rails, 1, v);
            return { type: 'segment', a: c.a.clone().addScaledVector(n0, d), b: c.b.clone().addScaledVector(n1, d) };
        }
        if (c.type !== 'arc') return null;
        const radial = railPoint(c, 0).sub(c.center).divideScalar(c.radius);
        const along = n0.dot(radial), up = n0.dot(c.normal);
        const radius = c.radius + d * along;
        // Collapsed onto its axis, or through it: at or past the focal distance.
        if (!(radius > tol)) return null;
        return {
            type: 'arc',
            center: c.center.clone().addScaledVector(c.normal, d * up),
            normal: c.normal.clone(),
            refAxis: c.refAxis.clone(),
            radius,
            startAngle: c.startAngle,
            sweepAngle: c.sweepAngle,
        };
    };
    const a = offsetRail(rails.railA, 0), b = offsetRail(rails.railB, 1);
    const closed = a && b ? offsetChecked(rails, { railA: a, railB: b }, d, tol) : null;
    return closed ?? offsetRows(rails, d);
}

/** Points along `u` the rows route checks the pair at. */
const ROW_CHECK_STEPS = 32;

/**
 * The rows route of {@link offsetRailPairOrRefusal}: `rails` lifted by
 * `d` as its own rows `v = 0` and `v = 1`, once the pair is checked
 * developable, with a tangent plane everywhere, and regular at `d`.
 *
 * Regularity: across the rulings the offset's tangent is
 * `S_u + d·N_u = (1 − d·κ)·S_u` along the normal section, so the offset's
 * `S_u × S_v` is `(1 − d·κ)` times the pair's. Along a ruling `κ` is
 * monotone (constant on a cylinder, `∝ 1/distance` from a cone's apex),
 * so the rows `v = 0` and `v = 1` bound it; they are checked at a spread
 * of `u`.
 */
function offsetRows(rails: RailPairValue, d: number, throughApex = false): RailPairValue | RailPairOffsetRefusal {
    const apexAt = (v: number): boolean => throughApex && railIsPoint(v === 0 ? rails.railA : rails.railB);
    if (!developedArcImplOrNull()?.trimRim) return 'unavailable';
    const scale = railPairScale(rails);
    for (let i = 0; i <= ROW_CHECK_STEPS; i++) {
        const u = i / ROW_CHECK_STEPS;
        // Developable: `det[A′, B′, B − A] = 0`, as a volume sine.
        const a1 = railDerivative(rails.railA, u), b1 = railDerivative(rails.railB, u);
        const w = railPoint(rails.railB, u).sub(railPoint(rails.railA, u));
        if (!(w.length() > scale * RESIDUAL_REL)) return 'edge-of-regression';
        const norm = a1.length() * b1.length() * w.length();
        if (norm > 0 && Math.abs(a1.dot(new Vector3().crossVectors(b1, w))) / norm > RESIDUAL_REL) return 'not-developable';
        for (const v of [0, 1]) {
            // At an apex the tangent plane is the ruling's, read off its middle.
            const { su, sv } = railPairPartials(rails, u, apexAt(v) ? 0.5 : v);
            if (!(su.length() * sv.length() > 0)) return 'edge-of-regression';
            const n = su.clone().cross(sv);
            if (!(n.length() > su.length() * sv.length() * RESIDUAL_REL)) return 'edge-of-regression';
        }
    }
    const row = (v: number): RailTrimRim => ({
        type: 'trim-rim',
        host: cloneRailPair(rails),
        uvCurve: { type: 'uv-line', start: [0, v], end: [1, v] },
        offset: d,
    });
    const out: RailPairValue = { railA: row(0), railB: row(1) };
    for (let i = 0; i <= ROW_CHECK_STEPS; i++) {
        const u = i / ROW_CHECK_STEPS;
        for (const v of [0, 1]) {
            const base = railPairPartials(rails, u, apexAt(v) ? 0.5 : v);
            const off = railPairPartials(out, u, v);
            const n = base.su.clone().cross(base.sv);
            const lifted = off.su.clone().cross(off.sv).dot(n);
            if (apexAt(v)) {
                // The apex lifted: on the cone's outer side a curve turning
                // with the rulings (`d·N_u` along `S_u`); on its inner side
                // the offset folds over itself next to the apex at any `d`.
                // A flat fan's apex lifts to one point (no turn).
                if (lifted < 0 || (lifted === 0 && off.su.lengthSq() > 0)) return 'past-focal';
                continue;
            }
            // `1 − d·κ`, signed: the offset's normal over the pair's.
            const ratio = lifted / n.lengthSq();
            if (!(ratio > RESIDUAL_REL)) return 'past-focal';
        }
    }
    return out;
}

/** `out` when it is the normal offset `d` of `rails` at a spread of
 * points (to `tol`), else `null`. */
function offsetChecked(rails: RailPairValue, out: RailPairValue, d: number, tol: number): RailPairValue | null {
    for (const u of [0, 0.17, 0.5, 0.83, 1]) {
        for (const v of [0, 0.5, 1]) {
            const n = railPairNormal(rails, u, v);
            if (n.lengthSq() === 0) return null;
            const want = railPairPoint(rails, u, v).addScaledVector(n, d);
            if (railPairPoint(out, u, v).distanceTo(want) > tol) return null;
        }
    }
    return out;
}


/**
 * The same surface over a different `v` range: rails at `S(u, v0)` and
 * `S(u, v1)`, so `S'(u, w) = S(u, v0 + w·(v1 − v0))`. The range may reach
 * past `[0, 1]` (the surface is linear in `v`, so it extends along its
 * rulings). Two arcs must share their frame and sweep, so that every
 * section is a circle about the same axis; two Bézier curves must be of
 * one kind, degree and weights, two ellipses parallel
 * ({@link railAlongRulings}); `null` otherwise, or when a new rail would
 * collapse or lie past where the surface turns over.
 * @internal
 */
export function restrictRailPairV(rails: RailPairValue, v0: number, v1: number): RailPairValue | null {
    const a = rails.railA, b = rails.railB;
    // ADR-108 K4 — a lifted cap's rows: the rows of the same host between.
    const cap = capRows(rails);
    if (cap && v1 > v0) {
        const row = (r: RailTrimRim, w: number): RailTrimRim => {
            const line = r.uvCurve as Extract<RailTrimRim['uvCurve'], { type: 'uv-line' }>;
            const v = cap.a + w * (cap.b - cap.a);
            return { ...r, uvCurve: { type: 'uv-line', start: [line.start[0], v], end: [line.end[0], v] } };
        };
        // Past an edge of regression (a tangent developable's directrix, a
        // cone's apex) the host's normal turns over, and its rows there lift
        // the other way: the lifted surface does not extend through it.
        const ends = [cap.a + v0 * (cap.b - cap.a), cap.a + v1 * (cap.b - cap.a)];
        for (const u of [0, 0.5, 1]) {
            const n = railPairNormal(cap.ra.host, u, cap.a);
            if (ends.some((v) => !(railPairNormal(cap.ra.host, u, v).dot(n) > 0))) return null;
        }
        return { railA: row(cap.ra, v0), railB: row(cap.rb, v1) };
    }
    const at = (v: number): RailCurveValue | null => {
        const spanned = railAlongRulings(a, b, v);
        if (spanned) return spanned;
        if (a.type === 'segment' && b.type === 'segment') {
            return {
                type: 'segment',
                a: new Vector3().lerpVectors(a.a, b.a, v),
                b: new Vector3().lerpVectors(a.b, b.b, v),
            };
        }
        if (a.type !== 'arc' || b.type !== 'arc') return null;
        // One frame for both: the radial direction at each `u` must agree
        // (whatever each arc's own `refAxis` / `startAngle` happens to be).
        if (a.normal.dot(b.normal) < 1 - TOLERANCES.normalParallelism) return null;
        for (const u of [0, 0.37, 1]) {
            const da = railPoint(a, u).sub(a.center).divideScalar(a.radius);
            const db = railPoint(b, u).sub(b.center).divideScalar(b.radius);
            if (da.distanceTo(db) > TOLERANCES.railSurfaceParam) return null;
        }
        const radius = a.radius + (b.radius - a.radius) * v;
        if (!(radius > 0)) return null;
        return {
            type: 'arc',
            center: new Vector3().lerpVectors(a.center, b.center, v),
            normal: a.normal.clone(),
            refAxis: a.refAxis.clone(),
            radius,
            startAngle: a.startAngle,
            sweepAngle: a.sweepAngle,
        };
    };
    if (!(v1 > v0)) return null;
    const ra = at(v0), rb = at(v1);
    if (!ra || !rb) return null;
    // Past where its rulings meet, a wall between two Bézier curves or two ellipses turns over, as a cone does past its apex.
    if (isBezierKind(a) || a.type === 'ellipse') {
        for (const u of [0, 0.25, 0.5, 0.75, 1]) {
            const n = railPairNormal(rails, u, 0);
            if ([v0, v1].some((v) => !(railPairNormal(rails, u, v).dot(n) > 0))) return null;
        }
    }
    return { railA: ra, railB: rb };
}

/**
 * The curve at `v` along the rulings from `a` to `b`, in their own kind: two
 * Bézier curves of one kind, degree and weights (a control point moves as
 * its curve does), or two ellipses read over the same angles with their
 * axes parallel. `null` for any other two.
 */
function railAlongRulings(a: RailCurveValue, b: RailCurveValue, v: number): RailCurveValue | null {
    const between = (p: Vector3, q: Vector3): Vector3 => new Vector3().lerpVectors(p, q, v);
    if (isBezierKind(a) && isBezierKind(b)) {
        const wa = bezierWeights(a), wb = bezierWeights(b);
        if (a.type !== b.type || a.controls.length !== b.controls.length || !!wa !== !!wb) return null;
        if (wa && wa.some((w, i) => w !== wb![i])) return null;
        return bezierOfKind(a.type, a.controls.map((p, i) => between(p, b.controls[i])), wa);
    }
    if (a.type !== 'ellipse' || b.type !== 'ellipse') return null;
    if (a.startAngle !== b.startAngle || a.sweepAngle !== b.sweepAngle) return null;
    const along = (p: Vector3, q: Vector3): boolean => p.dot(q) > (1 - TOLERANCES.normalParallelism) * p.length() * q.length();
    if (!along(a.axisU, b.axisU) || !along(a.axisV, b.axisV)) return null;
    const axisU = between(a.axisU, b.axisU), axisV = between(a.axisV, b.axisV);
    if (!(axisU.dot(a.axisU) > 0) || !(axisV.dot(a.axisV) > 0)) return null;
    return { type: 'ellipse', center: between(a.center, b.center), axisU, axisV, startAngle: a.startAngle, sweepAngle: a.sweepAngle };
}

/**
 * ADR-108 K4 — a trim rim that runs all the way round, re-origined so its
 * `t = 0` is where `t = shift` was: a whole developed (or `(u, v)`)
 * circle turns its start angle; a whole row of a closed host (a `uv-line`
 * one period long at constant `v`) moves its start along `u`. `null` for
 * anything else (a piece of a curve has no other origin).
 * @internal
 */
export function shiftTrimRim(c: RailTrimRim, shift: number): RailTrimRim | null {
    const uv = c.uvCurve;
    const eps = TOLERANCES.railSurfaceParam;
    if (uv.type === 'uv-line') {
        const du = uv.end[0] - uv.start[0];
        if (Math.abs(Math.abs(du) - 1) > eps || Math.abs(uv.end[1] - uv.start[1]) > eps) return null;
        const d = shift * du;
        return {
            type: 'trim-rim', host: cloneRailPair(c.host), offset: c.offset,
            uvCurve: { type: 'uv-line', start: [uv.start[0] + d, uv.start[1]], end: [uv.end[0] + d, uv.end[1]] },
        };
    }
    if (!(Math.abs(Math.abs(uv.sweepAngle) - 2 * Math.PI) < TOLERANCES.retagFullCircleSweep)) return null;
    const turned = cloneTrimRimUV(uv) as WritableRecord<typeof uv>;
    turned.startAngle = uv.startAngle + shift * uv.sweepAngle;
    return { type: 'trim-rim', host: cloneRailPair(c.host), uvCurve: turned, offset: c.offset };
}

/**
 * ADR-108 K4 — two trim rims that are the rows `v = a` and `v = b` of ONE
 * host (`uv-line`s at constant `v` over the same `u` span) at one offset:
 * the rail pair of a lifted cap. Their `v` levels, or `null`.
 */
function capRows(rails: RailPairValue): { a: number; b: number; ra: RailTrimRim; rb: RailTrimRim } | null {
    const ra = rails.railA, rb = rails.railB;
    if (ra.type !== 'trim-rim' || rb.type !== 'trim-rim') return null;
    if (ra.offset !== rb.offset || !sameRailPair(ra.host, rb.host)) return null;
    const la = ra.uvCurve, lb = rb.uvCurve;
    if (la.type !== 'uv-line' || lb.type !== 'uv-line') return null;
    const eps = TOLERANCES.railSurfaceParam;
    if (Math.abs(la.start[1] - la.end[1]) > eps || Math.abs(lb.start[1] - lb.end[1]) > eps) return null;
    if (Math.abs(la.start[0] - lb.start[0]) > eps || Math.abs(la.end[0] - lb.end[0]) > eps) return null;
    return { a: la.start[1], b: lb.start[1], ra, rb };
}

/** One surface, by value: the same object, or the same points at a spread
 * of `(u, v)` to rounding. */
function sameRailPair(a: RailPairValue, b: RailPairValue): boolean {
    if (a === b) return true;
    const tol = 64 * FLOAT64_EPSILON * railPairScale(a);
    for (const [u, v] of [[0, 0], [0.31, 0.7], [0.5, 0.5], [0.83, 0.2], [1, 1]] as const) {
        if (railPairPoint(a, u, v).distanceTo(railPairPoint(b, u, v)) > tol + 64 * FLOAT64_EPSILON * railPairPoint(a, u, v).length()) return false;
    }
    return true;
}
