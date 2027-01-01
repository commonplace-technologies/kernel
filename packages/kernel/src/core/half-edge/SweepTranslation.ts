/**
 * A translation sweep: the profile
 * keeps its orientation and every point of it follows a copy of the path.
 *
 * Moved by a translation along a path piece `C(t)`, a profile edge `A(s)`
 * sweeps the surface `A(s) + C(t) − C(0)`. Every piece is in the
 * vocabulary, whatever the path:
 *
 *  - a straight profile edge: rulings all parallel to the edge, so the
 *    wall is a general cylinder (paper) ruled between two copies of the
 *    path curve, the strip's long edges;
 *  - a curved profile edge along a straight path piece: ruled between
 *    the edge and its translate (as the exact sweep already makes it);
 *  - a curved profile edge along a curved path piece: a translational
 *    surface, doubly curved. Both are rational Béziers (a conic of degree
 *    2, a cubic of degree 3), and the sum of two rational Béziers is their
 *    tensor product with controls `p_l + q_k − C(0)` and weights
 *    `w_l · v_k` (the common denominator factors): degree-raised, a
 *    `rational-bezier-bicubic-patch`. It is exact but not paper; the verb
 *    says so (`sweep.not-developable`).
 *
 * The path is followed piece by piece (an arc or ellipse cut so no piece
 * turns more than a quarter, as the revolve cuts its profile); the profile
 * is placed with its centroid on the path's start. The plan is refused
 * (`null`) when the path does not cross the profile's plane one way all
 * along it — the walls would fold back through one another. The test is
 * exact and conservative: each piece's controls climb strictly along the
 * profile's normal (a rational Bézier with positive weights is monotone
 * where its control heights are), so a closed path is never planned.
 *
 * A rotating frame (fixed-up, parallel transport, rotation-minimizing)
 * along an ellipse or a Bézier is not a translation: its walls are not in
 * the vocabulary and stay faceted (plan §5).
 * @internal
 */
import { Matrix4, Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { isConicCurve, isProfileCurve, pointOnProfileCurve, profileCurvePieces, profileNetOf, subCurve, type ProfileCurve } from './RevolvePatch';
import type { RationalBezierBicubicPatchFaceSurface } from './FaceSurface';
import { patchMidNormal, reversePatchU } from './PatchNetOps';
import { TOLERANCES } from '../math/KernelTolerances';
import { toleranceContext } from '../ToleranceContext';
import type { ExactSweepPlan, Run } from './SweepExact';
import type { ProfileBasis } from './SweepFrame';
import { coordinateFloor, magnitudeFor, scaleFor } from '../math/ScaleRelativeTolerance';

/** Most a conic piece of the path turns (a rational quadratic needs less than a half-turn). */
const MAX_TRACK_TURN = Math.PI / 2;

/** One piece of the path: where it starts and ends, and its curve (`null` straight). */
interface TrackPiece {
    from: Vector3;
    to: Vector3;
    curve: ProfileCurve | null;
}

/**
 * The plan of a translation sweep of `profileFace` along `path`, or `null`
 * when the path is not one it follows (a curve kind other than a line, an
 * arc, an ellipse or a cubic Bézier; a path that does not cross the
 * profile's plane one way all along). `basis` is the profile's
 * (`SweepExact.profileBasisOf`). Reads the mesh only.
 * @internal
 */
export function planTranslationSweep(
    mesh: HalfEdgeMesh,
    profileFace: Face,
    path: readonly HalfEdge[],
    basis: ProfileBasis | null,
): ExactSweepPlan | null {
    if (path.length === 0 || profileFace.innerLoops.length > 0 || !basis) return null;
    const profileEdges = mesh.getFaceHalfEdges(profileFace, 'outer');
    if (profileEdges.some((h) => h.curve.type !== 'line' && !isProfileCurve(h.curve))) return null;
    const pieces = trackPieces(path);
    if (!pieces) return null;
    const normal = basis.u.clone().cross(basis.v).normalize();
    if (!crossesOneWay(pieces, normal)) return null;

    const start = pieces[0].from;
    const placements: Matrix4[] = [];
    const runs: Run[] = [];
    const at = (p: Vector3) => new Matrix4().makeTranslation(p.x - basis.centroid.x, p.y - basis.centroid.y, p.z - basis.centroid.z);
    placements.push(at(start));
    for (const piece of pieces) {
        placements.push(at(piece.to));
        runs.push({ kind: 'track', curve: piece.curve, from: piece.from.clone() });
    }
    return { placements, runs, closed: false, basis };
}

/** The path as pieces from its start, each conic cut to at most a quarter-turn. */
function trackPieces(path: readonly HalfEdge[]): TrackPiece[] | null {
    const out: TrackPiece[] = [];
    for (const h of path) {
        const from = h.twin?.vertex.position;
        if (!from) return null;
        const to = h.vertex.position;
        if (h.curve.type === 'line') {
            out.push({ from: from.clone(), to: to.clone(), curve: null });
            continue;
        }
        const c = h.curve;
        if (!isProfileCurve(c)) return null;
        const forward = pointOnProfileCurve(c, 0).distanceToSquared(from) <= pointOnProfileCurve(c, 1).distanceToSquared(from);
        const n = isConicCurve(c) ? profileCurvePieces(c, MAX_TRACK_TURN) : 1;
        for (let i = 0; i < n; i++) {
            const k = forward ? i : n - 1 - i;
            const piece = subCurve(c, k / n, (k + 1) / n);
            const a = i === 0 ? from.clone() : out[out.length - 1].to.clone();
            const b = i === n - 1 ? to.clone() : pointOnProfileCurve(piece, forward ? 1 : 0);
            out.push({ from: a, to: b, curve: piece });
        }
    }
    return out;
}

/**
 * Does the path climb strictly along `normal` (or strictly fall) over every
 * piece? Read off each piece's control heights: a line's two ends, a
 * curve's net walked from its start.
 */
function crossesOneWay(pieces: readonly TrackPiece[], normal: Vector3): boolean {
    const ends = pieces.flatMap((p) => [p.from, p.to]); // the path's size, not its distance from the origin
    const tol = Math.max(toleranceContext.linear, TOLERANCES.derivedFollowRel * scaleFor(ends), coordinateFloor(magnitudeFor(ends)));
    let sign = 0;
    for (const p of pieces) {
        const pts = p.curve ? profileNetOf(p.curve, p.from)?.p : [p.from, p.to];
        if (!pts) return false;
        for (let k = 0; k + 1 < pts.length; k++) {
            const rise = pts[k + 1].clone().sub(pts[k]).dot(normal);
            if (Math.abs(rise) <= tol) return false;
            const s = Math.sign(rise);
            if (sign !== 0 && s !== sign) return false;
            sign = s;
        }
    }
    return sign !== 0;
}

/**
 * The curve of the strip edge that profile corner `corner` (as placed at
 * the run's first station) traces along `run`: the run's path piece
 * moved so it starts there.
 * @internal
 */
export function trackImage(run: Extract<Run, { kind: 'track' }>, corner: Vector3): ProfileCurve | null {
    if (!run.curve) return null;
    const d = corner.clone().sub(run.from);
    const m = new Matrix4().makeTranslation(d.x, d.y, d.z);
    if (isConicCurve(run.curve)) {
        return { ...run.curve, center: run.curve.center.clone().add(d) } as ProfileCurve;
    }
    const controls = run.curve.controls.map((q) => q.clone().applyMatrix4(m)) as [Vector3, Vector3, Vector3, Vector3];
    return { ...run.curve, controls } as ProfileCurve;
}

/**
 * The wall a curved profile piece `profile` (placed at the run's first
 * station, walked from `from`) sweeps along the curved `run`: the
 * translational surface as a rational bicubic patch, facing the way the
 * wall's loop (`corners`, in loop order) runs. `null` when a net cannot be
 * read (a conic of a half-turn or more).
 * @internal
 */
export function translationPatch(
    profile: ProfileCurve,
    from: Vector3,
    run: Extract<Run, { kind: 'track' }>,
    corners: readonly Vector3[],
): RationalBezierBicubicPatchFaceSurface | null {
    if (!run.curve) return null;
    const a = profileNetOf(profile, from);
    const c = profileNetOf(run.curve, run.from);
    if (!a || !c) return null;
    // Homogeneous controls of the sum, `m × n`, then each direction raised to a cubic.
    const H: number[][][] = a.p.map((p, l) => c.p.map((q, k) => {
        const w = a.w[l] * c.w[k];
        const x = p.clone().add(q).sub(run.from);
        return [x.x * w, x.y * w, x.z * w, w];
    }));
    const raised = raiseRows(H.map((row) => raiseToCubic(row)));
    const controls: Vector3[] = [];
    const weights: number[] = [];
    for (let i = 0; i < 4; i++) {
        for (let j = 0; j < 4; j++) {
            const [x, y, z, w] = raised[i][j];
            controls.push(new Vector3(x / w, y / w, z / w));
            weights.push(w);
        }
    }
    const surface: RationalBezierBicubicPatchFaceSurface = { kind: 'rational-bezier-bicubic-patch', controls, weights };
    const n = new Vector3();
    for (let i = 0; i < corners.length; i++) {
        const p = corners[i], q = corners[(i + 1) % corners.length];
        n.x += (p.y - q.y) * (p.z + q.z);
        n.y += (p.z - q.z) * (p.x + q.x);
        n.z += (p.x - q.x) * (p.y + q.y);
    }
    return patchMidNormal(surface).dot(n) < 0 ? reversePatchU(surface) : surface;
}

/** A homogeneous Bézier of degree 2 or 3 as a cubic (degree elevation). */
function raiseToCubic(row: readonly number[][]): number[][] {
    if (row.length === 4) return row.map((x) => [...x]);
    const [a, b, c] = row;
    return [
        [...a],
        a.map((x, n) => (x + 2 * b[n]) / 3),
        b.map((x, n) => (2 * x + c[n]) / 3),
        [...c],
    ];
}

/** Raise the first index of an `m × 4` homogeneous net to 4 (`m` = 3 or 4). */
function raiseRows(net: readonly number[][][]): number[][][] {
    const out: number[][][] = [[], [], [], []];
    for (let j = 0; j < 4; j++) {
        const col = raiseToCubic(net.map((row) => row[j]));
        for (let i = 0; i < 4; i++) out[i][j] = col[i];
    }
    return out;
}
