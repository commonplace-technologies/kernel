/**
 * Fixtures and INDEPENDENT measures for the ADR-026 4c-8 through-cut tests
 * (`DevelopedDiscThroughCut.test.ts`). Callers must
 * `await loadHostPatchImpl()` first (and `loadRailSweep()`, as the test does).
 * @internal
 */
import { Vector3 } from '../math/linear';
import { addCuboidShell, reverseFaceWindingByComponent } from './CuboidBuilder';
import { buildMonogonSolid, perpendicular } from './DevelopedArcTrim.testutil';
import type { Host } from './DevelopedDiscBump.testutil';
// Registers the face builders `HalfEdgeMesh`'s facade calls (`CurvedSurfaceBuildersCore.ts`).
import './CurvedSurfaceBuilders';

/**
 * A thick wall whose far face is a SEPARATE planar face: a solid monogon
 * cylinder (`R`, `H`, about +Z) carrying a cuboid CAVITY (a second,
 * inward-wound shell) between `min` and `max`. A drill through the wall
 * leaves through the cavity's near face and must stop before its far
 * face; it opens the cavity to the outside, so the two shells become one
 * (`C − 1`, `G` unchanged) instead of adding a tunnel.
 * @internal
 */
export function cylinderWithCavity(R: number, H: number, min: Vector3, max: Vector3): Host {
    const { mesh, wall } = buildMonogonSolid({ radius: R, height: H });
    const box = addCuboidShell(mesh, { min, max });
    reverseFaceWindingByComponent(box);
    return {
        name: `cylinder with a cuboid cavity (wall ${(R - max.y).toFixed(2)} thick)`,
        mesh,
        host: wall,
        offSurface: (q) => Math.abs(Math.hypot(q.x, q.y) - R),
        scale: Math.max(R, H),
        center: new Vector3(),
        axis: new Vector3(0, 0, 1),
        rAt: () => R,
        slope: 0,
        outward: true,
    };
}

/**
 * Distance from `p` to the line through `o` along unit `a`.
 * @internal
 */
export function distanceToLine(p: Vector3, o: Vector3, a: Vector3): number {
    const d = p.clone().sub(o);
    return d.addScaledVector(a, -d.dot(a)).length();
}

/**
 * Is `p` strictly inside the prism swept from the convex-or-not polygon
 * `corners` (on a plane ⟂ `a`) along `a` to `depth`, by more than `tol`?
 * Even-odd test in the corner plane's 2D frame, plus the depth slab.
 * @internal
 */
export function strictlyInsidePrism(p: Vector3, corners: readonly Vector3[], a: Vector3, depth: number, tol: number): boolean {
    const o = corners[0];
    const t = p.clone().sub(o).dot(a);
    if (t <= tol || t >= depth - tol) return false;
    const e1 = perpendicular(a);
    const e2 = a.clone().cross(e1);
    const P = [p.clone().sub(o).dot(e1), p.clone().sub(o).dot(e2)];
    const poly = corners.map((c) => [c.clone().sub(o).dot(e1), c.clone().sub(o).dot(e2)]);
    let inside = false;
    let minEdge = Infinity;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const [xi, yi] = poly[i];
        const [xj, yj] = poly[j];
        if ((yi > P[1]) !== (yj > P[1]) && P[0] < ((xj - xi) * (P[1] - yi)) / (yj - yi) + xi) inside = !inside;
        const ex = xi - xj, ey = yi - yj;
        const len2 = ex * ex + ey * ey;
        const s = len2 > 0 ? Math.max(0, Math.min(1, ((P[0] - xj) * ex + (P[1] - yj) * ey) / len2)) : 0;
        minEdge = Math.min(minEdge, Math.hypot(P[0] - (xj + s * ex), P[1] - (yj + s * ey)));
    }
    return inside && minEdge > tol;
}

/**
 * `pts` moved along unit `a` onto the plane through `o` square to `a`.
 * @internal
 */
export function projectAlong(pts: readonly Vector3[], o: Vector3, a: Vector3): Vector3[] {
    return pts.map((p) => p.clone().addScaledVector(a, o.clone().sub(p).dot(a)));
}

/**
 * Distance from `p` to the closed polyline `poly`.
 * @internal
 */
export function distanceToClosedPolyline(p: Vector3, poly: readonly Vector3[]): number {
    let best = Infinity;
    for (let i = 0; i < poly.length; i++) {
        const a = poly[i], b = poly[(i + 1) % poly.length];
        const d = b.clone().sub(a);
        const t = Math.min(1, Math.max(0, p.clone().sub(a).dot(d) / Math.max(d.lengthSq(), Number.MIN_VALUE)));
        best = Math.min(best, a.clone().addScaledVector(d, t).distanceTo(p));
    }
    return best;
}

/** Samples of the fine ring {@link drillTunnel} measures against. */
const TUNNEL_SAMPLES = 4096;

/**
 * The straight tunnel a disc drill cuts: the disc's ring (sampled finely
 * by the kernel's own ring evaluator, `points`) swept along unit `a`.
 * Returns the distance of a point from it, and the slack a 4096-gon of a
 * ring of radius `r` needs (it sits inside the ring by `r·(π/4096)²/2`).
 * @internal
 */
export function drillTunnel(
    points: (ts: readonly number[]) => Vector3[],
    origin: Vector3,
    a: Vector3,
    r: number,
): { distance: (q: Vector3) => number; sag: number } {
    const fine = projectAlong(points(Array.from({ length: TUNNEL_SAMPLES }, (_, k) => k / TUNNEL_SAMPLES)), origin, a);
    return {
        distance: (q) => distanceToClosedPolyline(projectAlong([q], origin, a)[0], fine),
        sag: r * (Math.PI / TUNNEL_SAMPLES) ** 2,
    };
}
