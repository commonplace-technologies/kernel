/**
 * A cut vertex on the seam between two patches of
 * one smooth wall.
 *
 * A revolved sphere or torus, a bicubic quilt, a NURBS face cut at its
 * knots: neighboring patches share a side curve and meet TANGENTLY along
 * it (they are one smooth wall). A cut vertex on that seam is on both
 * surfaces, but the two surfaces do not cross there, so solving it as
 * `S_A ∩ S_B ∩ P` (the shared-curve solve of two walls that cut each
 * other) has no isolated root: it reads as near-tangent or as no solution.
 * The curve the two share is known exactly, though: it is a side of the
 * patch's domain. So the vertex is solved ON that side curve, in the planes
 * of the flat faces at it — one equation in one parameter.
 * @internal
 */
import { Vector3 } from '../math/linear';
import { type GridSurfaceValue, gridDomain, gridPoint } from '../math/GridSurface';

/** A side of a grid surface's domain.
 * @internal */
export type PatchSide = 'u0' | 'u1' | 'v0' | 'v1';
const SIDES: readonly PatchSide[] = ['u0', 'u1', 'v0', 'v1'];

/** Samples along a side: for the "does it lie on the other surface" test and the root brackets. */
const SIDE_SAMPLES = 48;
/** Bisection / golden-section steps (each halves the bracket or better: far below rounding). */
const REFINE_STEPS = 90;

/** The point of the side curve at `t ∈ [0, 1]`.
 * @internal */
export function sidePoint(g: GridSurfaceValue, side: PatchSide, t: number): Vector3 {
    const d = gridDomain(g);
    const u = side === 'u0' ? d.u0 : side === 'u1' ? d.u1 : d.u0 + t * (d.u1 - d.u0);
    const v = side === 'v0' ? d.v0 : side === 'v1' ? d.v1 : d.v0 + t * (d.v1 - d.v0);
    return gridPoint(g, u, v);
}

/**
 * The sides of `g` whose whole curve lies on another surface (`onOther`):
 * the seams `g` shares with a neighboring patch of the same wall.
 * @internal
 */
export function sidesOn(g: GridSurfaceValue, onOther: (p: Vector3) => boolean): PatchSide[] {
    return SIDES.filter((side) => {
        for (let i = 0; i <= 8; i++) if (!onOther(sidePoint(g, side, i / 8))) return false;
        return true;
    });
}

/**
 * The point of `side` nearest `p` that lies in every plane (within
 * `planeTol`), no farther than `reach` from `p`; `null` when there is none.
 * With no plane it is the foot of `p` on the side curve.
 * @internal
 */
export function solveOnSide(
    g: GridSurfaceValue,
    side: PatchSide,
    p: Vector3,
    planes: ReadonlyArray<{ normal: Vector3; point: Vector3 }>,
    reach: number,
    planeTol: number,
): Vector3 | null {
    const ts = Array.from({ length: SIDE_SAMPLES + 1 }, (_, i) => i / SIDE_SAMPLES);
    const pts = ts.map((t) => sidePoint(g, side, t));
    let best: Vector3 | null = null;
    let bestD = Infinity;
    const consider = (q: Vector3) => {
        const d = q.distanceTo(p);
        if (d < bestD) { best = q; bestD = d; }
    };
    if (planes.length === 0) {
        let k = 0;
        for (let i = 1; i < pts.length; i++) if (pts[i].distanceTo(p) < pts[k].distanceTo(p)) k = i;
        let a = ts[Math.max(0, k - 1)], b = ts[Math.min(ts.length - 1, k + 1)];
        const phi = (Math.sqrt(5) - 1) / 2;
        for (let s = 0; s < REFINE_STEPS; s++) {
            const c = b - phi * (b - a), d = a + phi * (b - a);
            if (sidePoint(g, side, c).distanceTo(p) < sidePoint(g, side, d).distanceTo(p)) b = d; else a = c;
        }
        consider(sidePoint(g, side, (a + b) / 2));
    } else {
        const pl = planes[0];
        const f = (q: Vector3) => pl.normal.dot(new Vector3().subVectors(q, pl.point));
        const fs = pts.map(f);
        for (let i = 0; i < pts.length - 1; i++) {
            let a = ts[i], b = ts[i + 1], fa = fs[i];
            const fb = fs[i + 1];
            if (fa === 0) { consider(pts[i]); continue; }
            if (fa * fb > 0) continue;
            for (let s = 0; s < REFINE_STEPS; s++) {
                const m = (a + b) / 2;
                const fm = f(sidePoint(g, side, m));
                if (fm === 0) { a = b = m; break; }
                if (fa * fm < 0) b = m; else { a = m; fa = fm; }
            }
            consider(sidePoint(g, side, (a + b) / 2));
        }
        if (fs[fs.length - 1] === 0) consider(pts[pts.length - 1]);
    }
    if (!best || bestD > reach) return null;
    const q: Vector3 = best;
    for (const pl of planes) {
        if (Math.abs(pl.normal.dot(new Vector3().subVectors(q, pl.point))) > planeTol) return null;
    }
    return q;
}
