/**
 * Fixtures and independent measures for ADR-026 4c-X on walls that do not
 * unroll (geodesic circles that cross what is drawn there,
 * `GeodesicCircleCrossing.test.ts`).
 *
 * The measures never read the geodesic evaluator's crossing or split
 * code: distances by `GeodesicCircle.testutil.discreteGeodesicDistance`
 * (a discrete energy-minimizing path), areas by the surface's own
 * `|S_u × S_v|` integrated over a `(u, v)` region read from the chart.
 * @internal
 */
import { Vector3 } from '../math/linear';
import { earcut } from '../math/earcut';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { tagWindowPanesAsHostPatch } from './WindowPaneHostPatch';
import { tessellateHalfEdge } from './EdgeTessellation';
import { projectPointToRuledUV } from './PointLocation';
import { chartPartials, chartPoint } from './GeodesicCircle.testutil';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { retagEdgeAsSurfaceTrim } from './MeshSurfaceTrimEdges';

/**
 * Draw a window on the wall as the Line tool does: four chords between
 * `(u, v)` corners, each re-tagged a trim on the wall (a chord along a
 * straight parameter line of a twisted quad stays a line), and the pane
 * tagged `host-patch`. Returns the pane.
 * @internal
 */
export function addWindowOnWall(
    w: { mesh: HalfEdgeMesh; host: Face }, win: { u0: number; u1: number; v0: number; v1: number },
): Face {
    const { u0, u1, v0, v1 } = win;
    const corners = [[u0, v0], [u1, v0], [u1, v1], [u0, v1]].map(([u, v]) => w.mesh.addVertex(chartPoint(w.host, u, v)));
    const before = new Set(w.mesh.faces.keys());
    for (let i = 0; i < 4; i++) {
        for (const seg of sketchDrawSegment(w.mesh, corners[i], corners[(i + 1) % 4])) {
            retagEdgeAsSurfaceTrim(w.mesh, seg, w.mesh.faces.get(w.host.id)!);
        }
    }
    const pane = [...w.mesh.faces.values()].find((f) => !before.has(f.id));
    if (!pane) throw new Error('addWindowOnWall: no pane');
    if (tagWindowPanesAsHostPatch(w.mesh, w.host, [pane]).get(pane.id) !== 'host-patch') throw new Error('addWindowOnWall: pane not a patch');
    return pane;
}

/**
 * A face's outer loop in the wall's `(u, v)`, each edge tessellated to
 * `dev`, `u` unwrapped along the loop (a closed band).
 * @internal
 */
export function loopUVOnWall(mesh: HalfEdgeMesh, host: Face, face: Face, dev: number): Array<[number, number]> {
    const out: Array<[number, number]> = [];
    for (const h of mesh.getFaceHalfEdges(face, 'outer')) {
        const pts = tessellateHalfEdge(h, dev, mesh);
        for (let i = 0; i + 1 < pts.length; i++) {
            const q = projectPointToRuledUV(pts[i], host);
            if (!q) throw new Error('a loop point does not invert');
            let u = q.u;
            if (out.length > 0) u += Math.round(out[out.length - 1][0] - u);
            out.push([u, q.v]);
        }
    }
    return out;
}

/** Degree-5 triangle rule: barycentrics and weights. */
const TRI_RULE: ReadonlyArray<readonly [number, number, number, number]> = (() => {
    const a1 = 0.059715871789770, b1 = 0.470142064105115, w1 = 0.132394152788506;
    const a2 = 0.797426985353087, b2 = 0.101286507323456, w2 = 0.125939180544827;
    return [
        [1 / 3, 1 / 3, 1 / 3, 0.225],
        [a1, b1, b1, w1], [b1, a1, b1, w1], [b1, b1, a1, w1],
        [a2, b2, b2, w2], [b2, a2, b2, w2], [b2, b2, a2, w2],
    ];
})();

/**
 * The surface area of a region of the wall given by its `(u, v)` outline
 * (simple polygon): earcut, then `|S_u × S_v|` (central differences of the
 * chart) integrated over each triangle.
 * @internal
 */
export function uvRegionArea(host: Face, uv: ReadonlyArray<readonly [number, number]>): number {
    const tris = earcut(uv.flatMap(([u, v]) => [u, v]));
    let area = 0;
    for (let t = 0; t < tris.length; t += 3) {
        const [a, b, c] = [uv[tris[t]], uv[tris[t + 1]], uv[tris[t + 2]]];
        const tri = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2;
        let sum = 0;
        for (const [l0, l1, l2, wt] of TRI_RULE) {
            const { su, sv } = chartPartials(host, l0 * a[0] + l1 * b[0] + l2 * c[0], l0 * a[1] + l1 * b[1] + l2 * c[1]);
            sum += wt * su.cross(sv).length();
        }
        area += tri * sum;
    }
    return area;
}

/**
 * A closed `(u, v)` polygon clipped to the half-plane `sign·(u − u0) ≥ 0`
 * (or `v` when `axis` is 1): Sutherland–Hodgman (the cut runs along a
 * parameter line, straight in `(u, v)`).
 * @internal
 */
export function clipUV(
    poly: ReadonlyArray<readonly [number, number]>, axis: 0 | 1, at: number, sign: 1 | -1,
): Array<[number, number]> {
    const inside = (p: readonly [number, number]) => sign * (p[axis] - at) >= 0;
    const out: Array<[number, number]> = [];
    for (let i = 0; i < poly.length; i++) {
        const a = poly[i], b = poly[(i + 1) % poly.length];
        const ia = inside(a), ib = inside(b);
        if (ia) out.push([a[0], a[1]]);
        if (ia !== ib) {
            const t = (at - a[axis]) / (b[axis] - a[axis]);
            out.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
        }
    }
    return out;
}

/**
 * World distance from `p` to the wall (the kernel's inverse, then the chart).
 * @internal
 */
export function offWall(host: Face, p: Vector3): number {
    const q = projectPointToRuledUV(p, host);
    if (!q) return Infinity;
    return chartPoint(host, q.u, q.v).distanceTo(p);
}
