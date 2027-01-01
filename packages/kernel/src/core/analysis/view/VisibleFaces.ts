/**
 * The visible part of each face seen along a view: which region of the
 * view each face is in front in, kept behind a cut and within a strip.
 *
 * The method is `ViewDrawing.ts`'s, in model units: the faces are
 * tessellated at their own render deviation and projected along the view;
 * every triangle is clipped (Sutherland–Hodgman polygon clipping) to the
 * part the view keeps, depth between the cut and the far limit, `u` and
 * `v` within the strip; the lines across which the front face can change
 * (face outlines, the contours where a curved face turns away, the clip
 * lines) go into one `Arrangement2D`; each cell's front face is found at
 * an interior point (`FrontGrid`), and cells of one face are dissolved
 * into regions. Each region's label point is its pole of inaccessibility.
 *
 * Reads the meshes; changes nothing.
 * @internal
 */
import { earcut } from '../../math/earcut';
import type { HalfEdgeMesh } from '../../half-edge/HalfEdgeMesh';
import { kernelTessellation } from '../../half-edge/KernelTessellation';
import { Arrangement2D } from '../../arrangement/Arrangement2D';
import type { Point3 } from '../../half-edge/KernelQuery';
import type { Point2 } from '../Unfolding';
import { FrontGrid, Placement, dissolve, poleOfInaccessibility, viewDot } from '../ViewGeometry';
import { hypot3 } from '../../math/hypot';
import { ANGULAR_RESOLUTION, RESOLUTION_REL } from '../../math/tolerances/basis';

/**
 * One body seen: its mesh and where it stands.
 * @internal
 */
export interface VisibleFacesBody {
    readonly mesh: HalfEdgeMesh;
    /** Column-major 4 × 4 affine matrix; the identity when left out. */
    readonly matrix?: ArrayLike<number>;
}

/**
 * What the view keeps: depths along `forward` (larger is farther) and the
 * strip of `(u, v)`. A bound left out is not limited.
 * @internal
 */
export interface VisibleFacesKeep {
    readonly from?: number;
    readonly to?: number;
    readonly u?: readonly [number, number];
    readonly v?: readonly [number, number];
}

/**
 * One visible region of one face, in the view's `(u, v)`.
 * @internal
 */
export interface VisibleFaceRegion {
    readonly body: number;
    readonly faceId: string;
    /** The outer ring, counter-clockwise. */
    readonly outline: Point2[];
    /** The holes, clockwise. */
    readonly holes: Point2[][];
    readonly area: number;
    /** The point farthest from the region's edge. */
    readonly at: Point2;
    /** That distance. */
    readonly clearance: number;
}

/** The region finding runs in this box, whatever the model's units: the arrangement's tolerances are set for it. */
const WORK_SPAN = 1000;

/**
 * The visible regions of the bodies' faces along `basis.forward`, sorted
 * by body, then face id, then area (largest first). `caps` (each an
 * outline and its holes in `(u, v)`) lie at depth `keep.from` and hide
 * what is behind them: a section's poché.
 * @internal
 */
export function visibleFaces(
    bodies: readonly VisibleFacesBody[],
    basis: { readonly right: Point3; readonly up: Point3; readonly forward: Point3 },
    keep: VisibleFacesKeep = {},
    caps: readonly (readonly (readonly Point2[])[])[] = [],
): VisibleFaceRegion[] {
    const { right, up, forward } = basis;
    const placements = bodies.map((b) => new Placement(b.matrix));
    const frames = bodies.map((b) => kernelTessellation(b.mesh).frame({ curvature: false, faceDebug: false }));

    // ── Vertices in the view: u, v, depth, welded by their float32 position, as the tessellation shares them.
    const vu: number[] = [], vv: number[] = [], vd: number[] = [], p3: number[] = [];
    const vidOf = new Map<string, number>();
    const vertex = (body: number, x: number, y: number, z: number): number => {
        const key = `${body}:${Math.fround(x)},${Math.fround(y)},${Math.fround(z)}`;
        let id = vidOf.get(key);
        if (id === undefined) {
            id = vd.length;
            vidOf.set(key, id);
            const p = placements[body].point(x, y, z);
            vu.push(viewDot(p, right)); vv.push(viewDot(p, up)); vd.push(viewDot(p, forward));
            p3.push(p[0], p[1], p[2]);
        }
        return id;
    };

    // ── The clip: each bound a linear function of (u, v, depth) kept where it is ≥ 0.
    const bounds: ((i: number) => number)[] = [];
    if (keep.from !== undefined) { const a = keep.from; bounds.push((i) => vd[i] - a); }
    if (keep.to !== undefined) { const a = keep.to; bounds.push((i) => a - vd[i]); }
    if (keep.u) { const [a, b] = keep.u; bounds.push((i) => vu[i] - a, (i) => b - vu[i]); }
    if (keep.v) { const [a, b] = keep.v; bounds.push((i) => vv[i] - a, (i) => b - vv[i]); }
    // A side cut by a bound: one new vertex, shared by the two triangles on the side.
    const cutOf = new Map<string, number>();
    const cutPoint = (a: number, b: number, k: number): number => {
        const [i, j] = a < b ? [a, b] : [b, a];
        const key = `${i}|${j}|${k}`;
        let id = cutOf.get(key);
        if (id === undefined) {
            const fi = bounds[k](i), fj = bounds[k](j);
            const t = fi / (fi - fj);
            id = vd.length;
            cutOf.set(key, id);
            vu.push(vu[i] + t * (vu[j] - vu[i])); vv.push(vv[i] + t * (vv[j] - vv[i])); vd.push(vd[i] + t * (vd[j] - vd[i]));
            p3.push(0, 0, 0);
        }
        return id;
    };
    const clip = (poly: number[]): number[] => {
        let out = poly;
        for (let k = 0; k < bounds.length && out.length >= 3; k++) {
            const next: number[] = [];
            for (let s = 0; s < out.length; s++) {
                const a = out[s], b = out[(s + 1) % out.length];
                const fa = bounds[k](a), fb = bounds[k](b);
                if (fa >= 0) next.push(a);
                if ((fa >= 0) !== (fb >= 0) && fa !== 0 && fb !== 0) next.push(cutPoint(a, b, k));
            }
            out = next;
        }
        return out;
    };

    // An edge's float64 points first, so the faces' float32 corners weld onto them.
    frames.forEach((frame, body) => {
        for (const e of frame.edges) for (let k = 0; k + 2 < e.points.length; k += 3) vertex(body, e.points[k], e.points[k + 1], e.points[k + 2]);
    });

    // ── Triangles, clipped, with their face and which way they face.
    const faceOf: { body: number; faceId: string }[] = [];
    const triV: number[] = [], triFace: number[] = [], triFacing: number[] = [];
    frames.forEach((frame, body) => {
        for (const f of frame.faces) {
            const fi = faceOf.length;
            faceOf.push({ body, faceId: f.face.id });
            const p = f.positions, nrm = f.normals;
            for (let t = 0; t + 2 < f.triangleVertexCount; t += 3) {
                const ids = [0, 1, 2].map((k) => vertex(body, p[3 * (t + k)], p[3 * (t + k) + 1], p[3 * (t + k) + 2]));
                if (ids[0] === ids[1] || ids[1] === ids[2] || ids[0] === ids[2]) continue;
                // Facing from the flat triangle, turned to the side its vertex normals give.
                const g = flatNormal(p3, ids);
                let avg: Point3 = [0, 0, 0];
                if (nrm && nrm.length >= 3 * (t + 3)) {
                    for (let k = 0; k < 3; k++) {
                        const c = placements[body].normal([nrm[3 * (t + k)], nrm[3 * (t + k) + 1], nrm[3 * (t + k) + 2]]);
                        avg = [avg[0] + c[0], avg[1] + c[1], avg[2] + c[2]];
                    }
                }
                const flip = viewDot(g, avg) < 0 ? -1 : 1;
                const gl = hypot3(g[0], g[1], g[2]) || 1;
                const gz = (flip * viewDot(g, forward)) / gl;
                const facing = Math.abs(gz) <= ANGULAR_RESOLUTION ? 0 : gz < 0 ? 1 : -1;
                const poly = clip(ids);
                for (let k = 1; k + 1 < poly.length; k++) {
                    triV.push(poly[0], poly[k], poly[k + 1]);
                    triFace.push(fi);
                    triFacing.push(facing);
                }
            }
        }
    });
    // ── The caps: flat at the cut, no face of their own.
    const CAP = -1;
    const capDepth = keep.from ?? 0;
    for (const rings of caps) {
        const flat: number[] = [], holeStarts: number[] = [], ids: number[] = [];
        rings.forEach((ring, r) => {
            if (r > 0) holeStarts.push(ids.length);
            for (const [x, y] of ring) {
                flat.push(x, y);
                ids.push(vd.length);
                vu.push(x); vv.push(y); vd.push(capDepth); p3.push(0, 0, 0);
            }
        });
        const tris = earcut(flat, holeStarts.length ? holeStarts : undefined, 2);
        for (let k = 0; k + 2 < tris.length; k += 3) {
            triV.push(ids[tris[k]], ids[tris[k + 1]], ids[tris[k + 2]]);
            triFace.push(CAP);
            triFacing.push(0);
        }
    }
    const triCount = triFace.length;
    if (triCount === 0) return [];

    // ── Into the working box: the arrangement's tolerances are set for a span of about a thousand.
    let minU = Infinity, minV = Infinity, maxU = -Infinity, maxV = -Infinity;
    for (let t = 0; t < 3 * triCount; t++) {
        const i = triV[t];
        minU = Math.min(minU, vu[i]); maxU = Math.max(maxU, vu[i]);
        minV = Math.min(minV, vv[i]); maxV = Math.max(maxV, vv[i]);
    }
    const span = Math.max(maxU - minU, maxV - minV);
    if (!(span > 0)) return [];
    const s = WORK_SPAN / span;
    const wx = (i: number) => (vu[i] - minU) * s;
    const wy = (i: number) => (vv[i] - minV) * s;
    const back = (p: readonly [number, number]): Point2 => [p[0] / s + minU + 0, p[1] / s + minV + 0];

    // ── The lines across which the front face can change: a side not shared by two triangles of one face facing one way.
    const sideKey = (a: number, b: number) => (a < b ? `${a}|${b}` : `${b}|${a}`);
    const sideTris = new Map<string, number[]>();
    for (let t = 0; t < triCount; t++) {
        for (let k = 0; k < 3; k++) {
            const key = sideKey(triV[3 * t + k], triV[3 * t + (k + 1) % 3]);
            const list = sideTris.get(key);
            if (list) list.push(t); else sideTris.set(key, [t]);
        }
    }
    const arr = new Arrangement2D();
    const tiny = RESOLUTION_REL * WORK_SPAN;
    for (const [key, ts] of sideTris) {
        if (ts.length === 2 && triFace[ts[0]] === triFace[ts[1]] && triFacing[ts[0]] === triFacing[ts[1]]) continue;
        const [a, b] = key.split('|').map(Number);
        if (Math.abs(wx(b) - wx(a)) + Math.abs(wy(b) - wy(a)) <= tiny) continue;
        arr.insertSegment({ x: wx(a), y: wy(a) }, { x: wx(b), y: wy(b) });
    }

    // ── Which face is in front at a point, and the regions of each.
    const xy = new Float64Array(6 * triCount), depth = new Float64Array(3 * triCount);
    for (let t = 0; t < triCount; t++) {
        for (let k = 0; k < 3; k++) {
            const i = triV[3 * t + k];
            xy[6 * t + 2 * k] = wx(i); xy[6 * t + 2 * k + 1] = wy(i); depth[3 * t + k] = vd[i];
        }
    }
    const grid = new FrontGrid(xy, depth, triCount);
    const regions = dissolve(arr, arr.allFragments(), arr.structure(), (x, y) => {
        const hit = grid.front(x, y);
        return hit && triFace[hit.tri] !== CAP ? { key: `${triFace[hit.tri]}`, tri: hit.tri, step: 0 } : null;
    });

    const out: VisibleFaceRegion[] = [];
    for (const r of regions) {
        const [outer, ...holes] = r.rings;
        if (!outer || !(r.area > 0)) continue;
        const pole = poleOfInaccessibility(r.rings, Math.max(tiny, Math.sqrt(r.area) / 100));
        const { body, faceId } = faceOf[triFace[r.tri]];
        out.push({
            body, faceId,
            outline: outer.map(back), holes: holes.map((h) => h.map(back)),
            area: r.area / (s * s), at: back(pole.at), clearance: pole.clearance / s,
        });
    }
    out.sort((a, b) => a.body - b.body || (a.faceId < b.faceId ? -1 : a.faceId > b.faceId ? 1 : b.area - a.area));
    return out;
}

function flatNormal(p3: readonly number[], ids: readonly number[]): Point3 {
    const [a, b, c] = ids.map((i) => [p3[3 * i], p3[3 * i + 1], p3[3 * i + 2]]);
    const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    return [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
}
