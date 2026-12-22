/**
 * A face profile whose outline its axis crosses more than twice
 * (`RevolveAcrossAxis.ts`): how its pieces combine into the solid of
 * revolution.
 *
 * The outline is cut at every place it meets the axis into runs, each
 * from the axis back to it on one side. A run and the stretch of axis
 * between its ends bound a region of the half-plane on its side; the run
 * revolved with its ends as poles is a closed shell holding that region's
 * solid of revolution. A point of a half-plane is inside the face when a
 * ray from it straight away from the axis crosses the outline an odd
 * number of times, and that ray crosses only runs on its side, each as
 * often as it enters or leaves that run's region. The face's part on one
 * side is therefore the symmetric difference of its runs' regions; as the
 * runs do not cross, the regions nest, and the symmetric difference is
 * built outermost first: a region at an even depth (inside an even number
 * of the others on its side) is added, one at an odd depth is taken away.
 * The two sides' solids are then united.
 * @internal
 */
import { Vector3 } from '../math/linear';
import { pointOnProfileCurve, type ProfileCurve } from './RevolvePatch';

/**
 * Where a run of a profile across its axis stands: its side of the axis
 * (`1` or `-1`, along the reference direction) and how many of the other
 * runs' regions on that side hold it.
 * @internal
 */
export interface RevolveRunNesting {
    readonly side: number;
    readonly depth: number;
}

/** Samples on each curved segment of a run, for the region it bounds. */
const CURVE_SAMPLES = 16;

/**
 * The nesting of `runs` (each its points and the curve of each segment,
 * `null` straight) about the axis through `origin` along unit `d`; `u` is
 * the reference radial direction (the profile lies in the plane `d`, `u`
 * span).
 * @internal
 */
export function revolveRunNesting(
    runs: readonly { p: readonly Vector3[]; c: readonly (ProfileCurve | null)[] }[],
    origin: Vector3, d: Vector3, u: Vector3,
): RevolveRunNesting[] {
    const plane = (q: Vector3): [number, number] => {
        const w = q.clone().sub(origin);
        return [w.dot(d), w.dot(u)];
    };
    const outlines = runs.map(({ p, c }) => {
        const out: [number, number][] = [];
        for (let k = 0; k < p.length; k++) {
            out.push(plane(p[k]));
            const curve = c[k];
            if (!curve || k + 1 >= p.length) continue;
            const forward = pointOnProfileCurve(curve, 0).distanceToSquared(p[k]) <= pointOnProfileCurve(curve, 1).distanceToSquared(p[k]);
            for (let s = 1; s < CURVE_SAMPLES; s++) out.push(plane(pointOnProfileCurve(curve, forward ? s / CURVE_SAMPLES : 1 - s / CURVE_SAMPLES)));
        }
        return out;
    });
    // Each run's point farthest from the axis: strictly off it, so strictly inside or outside every other run's region.
    const far = outlines.map((o) => o.reduce((a, b) => (Math.abs(b[1]) > Math.abs(a[1]) ? b : a)));
    const sides = far.map((q) => (q[1] >= 0 ? 1 : -1));
    return runs.map((_, i) => ({
        side: sides[i],
        depth: outlines.filter((o, j) => j !== i && sides[j] === sides[i] && holds(o, far[i])).length,
    }));
}

/** Whether the closed polygon `poly` (its last point joined back to its first) holds `q`, by the even–odd rule. */
function holds(poly: readonly [number, number][], q: [number, number]): boolean {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const [xi, yi] = poly[i], [xj, yj] = poly[j];
        if ((yi > q[1]) !== (yj > q[1]) && q[0] < ((xj - xi) * (q[1] - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
}
