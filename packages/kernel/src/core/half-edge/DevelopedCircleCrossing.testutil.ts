/**
 * Fixtures and INDEPENDENT measures for the ADR-026 4c-X tests: circles on
 * curved walls that cross what is already drawn there.
 *
 * Walls: a right cylinder, a right frustum and an oblique cylinder (torsal:
 * its development is a quadrature table), each in three frames
 * (axis-aligned; rotated off-origin; building scale, tilted, off-origin).
 *
 * The measures never read the development under test:
 *
 * - **Unroll** (cylinder, frustum): a point's developed coordinates from
 *   its angle about the axis and its height (cylinder), or its distance
 *   from the apex and its angle scaled by the sector (frustum). The
 *   unroll is an isometry, so a circle of on-surface radius `r` is the
 *   circle `|P − C| = r` there, a ruling is a straight line (through the
 *   apex on a cone), a rim is a line (cylinder) or a circle about the
 *   apex (cone), and areas are the unrolled polygon's.
 * - **Oblique cylinder**: areas by {@link areaOnWall} (the surface's own
 *   `|S_u × S_v|` integrated over the region's `(u, v)` triangulation), distances by
 *   `GeodesicCircle.testutil.discreteGeodesicDistance` (a discrete
 *   energy-minimizing path).
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { buildMonogonSolid, perpendicular, shearTopRail } from './DevelopedArcTrim.testutil';
import { tessellateHalfEdge } from './EdgeTessellation';
import { tagWindowPanesAsHostPatch } from './WindowPaneHostPatch';
import { surfaceOf } from './TorsalDecal.testutil';
import { projectPointToRuledUV } from './PointLocation';
import { earcut } from '../math/earcut';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { retagEdgeAsSurfaceTrim } from './MeshSurfaceTrimEdges';

/** @internal */
export interface CrossFrame {
    name: string;
    center: Vector3;
    axis: Vector3;
    k: number;
}

/** @internal */
export const CROSS_FRAMES: CrossFrame[] = [
    { name: 'axis-aligned', center: new Vector3(), axis: new Vector3(0, 0, 1), k: 1 },
    { name: 'rotated, off-origin', center: new Vector3(13.7, -4.2, 6.9), axis: new Vector3(0.31, -0.52, 0.79).normalize(), k: 1 },
    { name: 'building scale, tilted, off-origin', center: new Vector3(250, -130, 12), axis: new Vector3(0.6, 0.2, 0.77).normalize(), k: 12 },
];

/** @internal */
export type CrossKind = 'cylinder' | 'frustum' | 'oblique cylinder';

/** @internal */
export const CROSS_KINDS: CrossKind[] = ['cylinder', 'frustum', 'oblique cylinder'];

/** @internal */
export interface CrossWall {
    name: string;
    kind: CrossKind;
    mesh: HalfEdgeMesh;
    wall: Face;
    /** A length on the model's scale. */
    scale: number;
    k: number;
    /** Developed coordinates of a wall point, read from its geometry alone; `null` on the oblique cylinder. */
    unroll: ((p: Vector3) => { x: number; y: number }) | null;
}

const R = 5;
const H = 8;
const TAPER = 0.6;

/**
 * A wall of the given kind in the given frame (radius 5, height 8, times
 * the frame's scale `k`).
 * @internal
 */
export function crossWall(kind: CrossKind, f: CrossFrame): CrossWall {
    const radius = R * f.k;
    const height = H * f.k;
    const e1 = perpendicular(f.axis);
    const e2 = f.axis.clone().cross(e1);
    const { mesh, wall } = buildMonogonSolid({
        center: f.center, axis: f.axis, radius, height, scale: kind === 'frustum' ? TAPER : 1,
    });
    let unroll: CrossWall['unroll'] = null;
    // The angle about the axis, measured from the middle of the window
    // every fixture draws (`u = 0.25`): no branch cut near the drawings.
    const ref = surfaceOf(wall)(0.25, 0.5).sub(f.center);
    const t0 = Math.atan2(ref.dot(e2), ref.dot(e1));
    const theta = (p: Vector3): number => {
        const d = p.clone().sub(f.center);
        let t = Math.atan2(d.dot(e2), d.dot(e1)) - t0;
        while (t > Math.PI) t -= 2 * Math.PI;
        while (t <= -Math.PI) t += 2 * Math.PI;
        return t;
    };
    if (kind === 'cylinder') {
        unroll = (p) => ({ x: radius * theta(p), y: p.clone().sub(f.center).dot(f.axis) });
    } else if (kind === 'frustum') {
        const apexH = height / (1 - TAPER);
        const apex = f.center.clone().addScaledVector(f.axis, apexH);
        const sector = radius / Math.hypot(apexH, radius);
        unroll = (p) => {
            const rho = p.distanceTo(apex);
            const a = theta(p) * sector;
            return { x: rho * Math.cos(a), y: rho * Math.sin(a) };
        };
    } else {
        shearTopRail(wall, f.center, e1.clone().multiplyScalar(2 * f.k).addScaledVector(e2, 0.7 * f.k));
    }
    return { name: `${kind}, ${f.name}`, kind, mesh, wall, scale: Math.max(radius, height), k: f.k, unroll };
}

/**
 * The window every fixture draws: `u ∈ [0.125, 0.375]`, `v ∈ [0.2, 0.55]`.
 * @internal
 */
export const WINDOW = { u0: 0.125, u1: 0.375, v0: 0.2, v1: 0.55 } as const;

/**
 * Draw a window on the wall as the Line tool does: four chords between
 * `(u, v)` corners, each re-tagged a `uv-line` trim, and the pane tagged
 * `host-patch`. Returns the pane.
 * @internal
 */
export function addWindow(w: CrossWall): Face {
    const S = surfaceOf(w.wall);
    const { u0, u1, v0, v1 } = WINDOW;
    const corners = [S(u0, v0), S(u1, v0), S(u1, v1), S(u0, v1)].map((p) => w.mesh.addVertex(p));
    const before = new Set(w.mesh.faces.keys());
    for (let i = 0; i < 4; i++) {
        for (const seg of sketchDrawSegment(w.mesh, corners[i], corners[(i + 1) % 4])) {
            retagEdgeAsSurfaceTrim(w.mesh, seg, w.mesh.faces.get(w.wall.id)!);
        }
    }
    const pane = [...w.mesh.faces.values()].find((f) => !before.has(f.id));
    if (!pane) throw new Error('addWindow: no pane');
    if (tagWindowPanesAsHostPatch(w.mesh, w.wall, [pane]).get(pane.id) !== 'host-patch') throw new Error('addWindow: pane not a patch');
    return pane;
}

/**
 * A fine chord budget for measuring, about 8e-6 (the area deficit is ~(4/3)·dev/r).
 * @internal
 */
const MEASURE_DEV = 2 ** -17;

/**
 * A face's outer loop as points, each edge tessellated finely, the ring
 * not closed (its first point is not repeated).
 * @internal
 */
export function loopPoints(mesh: HalfEdgeMesh, face: Face, dev = MEASURE_DEV): Vector3[] {
    const out: Vector3[] = [];
    for (const h of mesh.getFaceHalfEdges(face, 'outer')) {
        const pts = tessellateHalfEdge(h, dev * Math.max(1, faceScale(mesh, face)), mesh);
        for (let i = 0; i + 1 < pts.length; i++) out.push(pts[i]);
    }
    return out;
}

function faceScale(mesh: HalfEdgeMesh, face: Face): number {
    let s = 0;
    const loop = mesh.getFaceHalfEdges(face, 'outer');
    const p0 = loop[0].vertex.position;
    for (const h of loop) s = Math.max(s, h.vertex.position.distanceTo(p0));
    return s > 0 ? s / 10 : 1;
}

/**
 * The area of a polygon in the plane (shoelace, unsigned).
 * @internal
 */
export function polygonArea(pts: ReadonlyArray<{ x: number; y: number }>): number {
    let a = 0;
    for (let i = 0; i < pts.length; i++) {
        const p = pts[i], q = pts[(i + 1) % pts.length];
        a += p.x * q.y - q.x * p.y;
    }
    return Math.abs(a) / 2;
}

/**
 * The area of the part of a disc of radius `r` beyond a chord `d` from its center.
 * @internal
 */
export function segmentArea(r: number, d: number): number {
    return r * r * Math.acos(d / r) - d * Math.sqrt(r * r - d * d);
}

/**
 * The area two discs of radii `a`, `b` with centers `D` apart share.
 * @internal
 */
export function lensArea(a: number, b: number, D: number): number {
    if (D >= a + b) return 0;
    if (D <= Math.abs(a - b)) return Math.PI * Math.min(a, b) ** 2;
    const x = (D * D + a * a - b * b) / (2 * D);
    return a * a * Math.acos(x / a) + b * b * Math.acos((D - x) / b) - D * Math.sqrt(a * a - x * x);
}

/**
 * Distance from `c` to the line through `p` and `q` in the plane.
 * @internal
 */
export function distanceToLine(c: { x: number; y: number }, p: { x: number; y: number }, q: { x: number; y: number }): number {
    const dx = q.x - p.x, dy = q.y - p.y;
    return Math.abs((c.x - p.x) * dy - (c.y - p.y) * dx) / Math.hypot(dx, dy);
}

/**
 * Every vertex the mesh has now that it did not have before.
 * @internal
 */
export function newVertices(mesh: HalfEdgeMesh, before: ReadonlySet<string>): Vector3[] {
    return [...mesh.vertices.values()].filter((v) => !before.has(v.id)).map((v) => v.position.clone());
}

/**
 * One half-edge per edge carrying a developed arc.
 * @internal
 */
export function developedEdges(mesh: HalfEdgeMesh): HalfEdge[] {
    const seen = new Set<HalfEdge>();
    const out: HalfEdge[] = [];
    for (const h of mesh.halfEdges.values()) {
        if (seen.has(h) || h.curve.type !== 'surface-trim' || h.curve.uvCurve.type !== 'developed-arc') continue;
        seen.add(h);
        if (h.twin) seen.add(h.twin);
        out.push(h);
    }
    return out;
}

/** Dunavant degree-5 rule on a triangle (barycentrics, weights sum to 1). */
const TRI_RULE: Array<[number, number, number, number]> = (() => {
    const a1 = 0.059715871789770, b1 = 0.470142064105115, w1 = 0.132394152788506;
    const a2 = 0.797426985353087, b2 = 0.101286507323456, w2 = 0.125939180544827;
    return [
        [1 / 3, 1 / 3, 1 / 3, 0.225],
        [a1, b1, b1, w1], [b1, a1, b1, w1], [b1, b1, a1, w1],
        [a2, b2, b2, w2], [b2, a2, b2, w2], [b2, b2, a2, w2],
    ];
})();

/**
 * The surface area of a region of a rail face bounded by a closed ring of
 * 3D points on it (any simple ring, convex or not): the ring's `(u, v)`
 * by projection (unwrapped on a closed band), triangulated (earcut), and
 * `|S_u × S_v|` integrated over each triangle with a degree-5 rule.
 * Independent of any development.
 * @internal
 */
export function areaOnWall(face: Face, ring: readonly Vector3[]): number {
    const S = surfaceOf(face);
    const uv: Array<[number, number]> = [];
    for (const p of ring) {
        const q = projectPointToRuledUV(p, face);
        if (!q) throw new Error('a ring point does not invert');
        let u = q.u;
        if (uv.length > 0) u += Math.round(uv[uv.length - 1][0] - u);
        uv.push([u, q.v]);
    }
    const tris = earcut(uv.flat());
    const h = 2 ** -20;
    const jac = (u: number, v: number) => {
        const su = S(u + h, v).sub(S(u - h, v)).divideScalar(2 * h);
        const sv = S(u, 1).sub(S(u, 0));
        return su.cross(sv).length();
    };
    let area = 0;
    for (let t = 0; t < tris.length; t += 3) {
        const [a, b, c] = [uv[tris[t]], uv[tris[t + 1]], uv[tris[t + 2]]];
        const tri = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2;
        let sum = 0;
        for (const [l0, l1, l2, w] of TRI_RULE) {
            sum += w * jac(l0 * a[0] + l1 * b[0] + l2 * c[0], l0 * a[1] + l1 * b[1] + l2 * c[1]);
        }
        area += tri * sum;
    }
    return area;
}
