/**
 * ADR-106 / ADR-107 — a run of chords the BSP re-fit reads as one ellipse
 * edge: a plane section of a cylinder or a cone over a conic.
 *
 * Two readings use it (`TrimmedRailRefit.restoreCurves`):
 *
 * - **A plane cut** (ADR-106 Q4): the run between a re-fitted wall and a
 *   flat face is the wall's section by that face's plane.
 * - **A planar shared run**: the run between two re-fitted walls is the
 *   curve the two surfaces share. Where that curve is a plane conic (two
 *   cylinders of one radius whose axes cross meet in two ellipses), it is
 *   one ellipse edge on both walls. The `surface-intersection` reading
 *   cannot follow such a run to its ends: the two ellipses cross where the
 *   walls are tangent, and the surface-surface march has no direction
 *   there, so without this reading the run stayed a chain of chords and
 *   the faces' area and volume were the chords', not the walls'
 *   (OCCT `bop*_simple ZE2`).
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { ArcCurve, EllipseCurve } from '../half-edge/EdgeCurve';
import { normalizeConic, pointOnEllipseAtAngle, pointToEllipseAngle } from '../math/EllipseMath';
import { planeSectionEllipse } from '../math/PlaneRailSection';
import { type RailPairValue, projectToRailPair, railPairScale } from '../math/RailPairSurface';
import { TOLERANCES } from '../math/KernelTolerances';
import { activeWeldTolerance } from '../half-edge/Cutter';

/** `u` / `v` agreement for "the same ruling" / "the same section". */
const PARAM_EPS = TOLERANCES.railSurfaceParam;

/** Points read along each span of a shared run, checking it stays on the other wall. */
const SPAN_CHECKS = 8;

/**
 * How far a corner of a flat face beside a re-fitted wall may stand off
 * the face's plane (`newellPlane`) and the face still be read as flat: the
 * re-fit's own band on a wall of size `scale`, or the Boolean's weld where
 * that is more, as the weld may have moved the corner (fuzz hunt
 * fb9ff3ce53: 3e-7 against 2.1e-7, in one frame and not another).
 * @internal
 */
export function neighborPlaneTolerance(scale: number): number {
    return Math.max(TOLERANCES.refitNeighborPlaneRel * scale, activeWeldTolerance());
}

/**
 * The plane of a closed or open polyline by Newell's method, through the
 * points' mean; `null` when the points span no area.
 * @internal
 */
export function newellPlane(pts: readonly Vector3[]): { normal: Vector3; point: Vector3 } | null {
    const n = new Vector3();
    const c = new Vector3();
    for (let i = 0; i < pts.length; i++) {
        const a = pts[i], b = pts[(i + 1) % pts.length];
        n.x += (a.y - b.y) * (a.z + b.z);
        n.y += (a.z - b.z) * (a.x + b.x);
        n.z += (a.x - b.x) * (a.y + b.y);
        c.add(a);
    }
    const len = n.length();
    if (!(len > 0) || pts.length === 0) return null;
    return { normal: n.divideScalar(len), point: c.divideScalar(pts.length) };
}

/**
 * The ellipse arc through the run `pts` that is the section of the wall
 * `rails` by the plane `(point, normal)`, when there is one: each point
 * on it at its own angle (within `10·tol`), each span's middle on the
 * wall and, when given, on `onOther` too. A run that `returns` to its
 * start is the whole ellipse; a round one comes back an arc.
 * `notEllipse` says why not when the section is not an ellipse,
 * `undefined` when it is but the run is not on it.
 * @internal
 */
export function sectionEllipseRun(
    rails: RailPairValue,
    point: Vector3,
    normal: Vector3,
    pts: readonly Vector3[],
    returns: boolean,
    tol: number,
    onOther?: (p: Vector3) => boolean,
): { curve: ArcCurve | EllipseCurve } | { notEllipse: string } | undefined {
    const section = planeSectionEllipse(rails, point, normal);
    if (section.kind !== 'ellipse') return { notEllipse: section.reason };
    const full: EllipseCurve = {
        type: 'ellipse',
        center: section.ellipse.center, axisU: section.ellipse.axisU, axisV: section.ellipse.axisV,
        startAngle: 0, sweepAngle: 2 * Math.PI,
    };
    // Each point's angle, continued along the run.
    const th = [pointToEllipseAngle(full, pts[0])];
    for (let k = 1; k < pts.length; k++) {
        let step = pointToEllipseAngle(full, pts[k]) - th[k - 1];
        step -= 2 * Math.PI * Math.round(step / (2 * Math.PI));
        th.push(th[k - 1] + step);
    }
    let sweep = th[th.length - 1] - th[0];
    if (!(Math.abs(sweep) > PARAM_EPS)) return undefined;
    if (returns) {
        const turn = Math.sign(sweep) * 2 * Math.PI;
        if (!(Math.abs(sweep - turn) <= PARAM_EPS * 2 * Math.PI)) return undefined;
        sweep = turn;
    } else if (!(Math.abs(sweep) < 2 * Math.PI)) {
        return undefined;
    }
    const checks = onOther ? SPAN_CHECKS : 2;
    for (let k = 0; k < pts.length; k++) {
        if (pointOnEllipseAtAngle(full, th[k]).distanceTo(pts[k]) > 10 * tol) return undefined;
        if (k === 0) continue;
        for (let i = 1; i < checks; i++) {
            const at = pointOnEllipseAtAngle(full, th[k - 1] + (i / checks) * (th[k] - th[k - 1]));
            if (projectToRailPair(rails, at).dist > tol) return undefined;
            if (onOther && !onOther(at)) return undefined;
        }
    }
    return { curve: normalizeConic({ ...full, startAngle: th[0], sweepAngle: sweep }) };
}

/**
 * A run of chords between two re-fitted walls that is one plane conic on
 * both: its points in one plane (within the re-fit's neighbor-plane
 * band), the wall `mine`'s section by that plane an ellipse through them,
 * and the ellipse on `theirs` all along (an arc when it is round).
 * `undefined` otherwise.
 * @internal
 */
export function sharedSectionEllipse(
    mine: RailPairValue,
    theirs: RailPairValue,
    pts: readonly Vector3[],
    tol: number,
): ArcCurve | EllipseCurve | undefined {
    // Three points always span a plane; the run must have more to say
    // that it is planar.
    if (pts.length < 4) return undefined;
    const plane = newellPlane(pts);
    if (!plane) return undefined;
    const planeTol = TOLERANCES.refitNeighborPlaneRel * Math.max(railPairScale(mine), railPairScale(theirs));
    const off = (p: Vector3): number => Math.abs(plane.normal.dot(new Vector3().subVectors(p, plane.point)));
    if (!pts.every((p) => off(p) <= planeTol)) return undefined;
    const fit = sectionEllipseRun(
        mine, plane.point, plane.normal, pts, false, tol,
        (p) => projectToRailPair(theirs, p).dist <= tol,
    );
    return fit && 'curve' in fit ? fit.curve : undefined;
}
