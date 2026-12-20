/**
 * ADR-108 K4 — closed solids with a grid-kind face (a rational bicubic
 * patch, a NURBS surface, a tangent developable), for the Boolean and
 * compositor tests. Each comes with its ground truth computed here, never
 * by the code under test: the surface through an independent evaluator
 * (the math substrate's own point evaluators), and the volume in closed
 * form or by a quadrature written in this file.
 *
 * A "dome box" is a box `[0, L] × [0, W] × [0, ·]` whose top is a patch
 * `x = L·u`, `y = W·v`, `z = H + h(u, v)`: the x and y control
 * coordinates are spaced so the map is linear (Greville abscissae for a
 * B-spline), and each boundary row lies in the plane of the wall below
 * it, so the walls are flat faces with one curved edge each.
 * @internal
 */
import { newEntityId } from '../half-edge/EntityId';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from '../half-edge/HalfEdgeMesh';
import { LINE_CURVE, type BezierCurve } from '../half-edge/EdgeCurve';
import { writeRingAroundFaces } from '../half-edge/VertexRing';
import { pointOnRationalBezierBicubic } from '../math/RationalBezierSurfaceMath';
import { pointOnTangentDevelopable } from '../math/TangentDevelopableMath';
import { faceSurfaceToMathSurface } from '../half-edge/FaceSurface';
import type { NurbsSurfaceBicubic } from '../math/NurbsSurfaceMath';
import { nurbsPoint, type Frame } from '../math/CurveSurfaceIntersection.testutil';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
// Registers the face builders `HalfEdgeMesh`'s facade calls (`CurvedSurfaceBuildersCore.ts`).
import '../half-edge/CurvedSurfaceBuilders';

export { FRAMES, type Frame } from '../math/CurveSurfaceIntersection.testutil';

/** A grid solid, with its ground truth.
 * @internal */
export interface GridSolid {
    name: string;
    mesh: HalfEdgeMesh;
    /** The grid-kind face (or faces). */
    grid: Face[];
    /** The volume, independently. */
    volume: number;
    /** The grid surface at its own `(u, v)`, through the math substrate. */
    at: (u: number, v: number) => Vector3;
    /** A length on the model's scale. */
    scale: number;
    /** Local → model. */
    map: (p: Vector3) => Vector3;
    /**
     * The top surface as a graph over the local floor: its local `z` above
     * `(x, y)`, by an independent inverse of the math substrate's
     * evaluator (`null` off the top). Ground truth for "on the surface"
     * ({@link offTop}) and for cut volumes ({@link volumeUnderTop}).
     */
    topZ: (x: number, y: number, slack?: number) => number | null;
    /** The frame. */
    frame: Frame;
}

/** Local coordinates of a model point (the frame's inverse).
 * @internal */
export function toLocal(f: Frame, p: Vector3): Vector3 {
    const o = f.map(new Vector3());
    const d = p.clone().sub(o);
    const ex = f.dir(new Vector3(1, 0, 0)), ey = f.dir(new Vector3(0, 1, 0)), ez = f.dir(new Vector3(0, 0, 1));
    return new Vector3(d.dot(ex), d.dot(ey), d.dot(ez)).divideScalar(f.k);
}

/** How far (model units, along the local vertical) a model point is off the
 * solid's top surface; `Infinity` off the top's footprint (widened by
 * `slack`, local units, for a point rounded to float32).
 * @internal */
export function offTop(s: GridSolid, p: Vector3, slack = 1e-9): number {
    const l = toLocal(s.frame, p);
    const z = s.topZ(l.x, l.y, slack);
    return z === null ? Infinity : Math.abs(l.z - z) * s.frame.k;
}

/**
 * `∬ max(0, top(x, y) − z0)` over the local rectangle `[x0, x1] × [y0, y1]`
 * (inside the top's footprint), by composite Gauss–Legendre, in model
 * units (×k³): the part of the solid a box `[x0, x1] × [y0, y1] × [z0, ∞)`
 * cuts off.
 * @internal
 */
export function volumeUnderTop(s: GridSolid, x0: number, x1: number, y0: number, y1: number, z0: number): number {
    return gauss2(([a, b]) => {
        const x = x0 + a * (x1 - x0), y = y0 + b * (y1 - y0);
        const z = s.topZ(x, y);
        return z === null ? 0 : Math.max(0, z - z0) * (x1 - x0) * (y1 - y0);
    }) * s.frame.k ** 3;
}

/** 2D Newton for `(u, v)` with `xy(u, v) = (x, y)`, the Jacobian by central differences. */
function invertXY(xy: (u: number, v: number) => Vector3, x: number, y: number, u0: number, v0: number,
    lo: [number, number], hi: [number, number], tol = 1e-9): [number, number] | null {
    let u = u0, v = v0;
    for (let it = 0; it < 60; it++) {
        const p = xy(u, v);
        const fx = p.x - x, fy = p.y - y;
        if (Math.abs(fx) + Math.abs(fy) < 1e-14) break;
        const h = 1e-7;
        const pu = xy(u + h, v).sub(xy(u - h, v)).divideScalar(2 * h);
        const pv = xy(u, v + h).sub(xy(u, v - h)).divideScalar(2 * h);
        const det = pu.x * pv.y - pv.x * pu.y;
        if (!(Math.abs(det) > 0)) return null;
        u -= (fx * pv.y - fy * pv.x) / det;
        v -= (pu.x * fy - pu.y * fx) / det;
    }
    if (u < lo[0] - tol || u > hi[0] + tol || v < lo[1] - tol || v > hi[1] + tol) return null;
    return [u, v];
}

function twinPair(mesh: HalfEdgeMesh, from: Vertex, to: Vertex): HalfEdge {
    const he: HalfEdge = { id: newEntityId(), vertex: to, twin: null, next: null, prev: null, rotationNext: null, radialNext: null, face: null, curve: LINE_CURVE };
    const tw: HalfEdge = { id: newEntityId(), vertex: from, twin: he, next: null, prev: null, rotationNext: null, radialNext: null, face: null, curve: LINE_CURVE };
    he.twin = tw;
    mesh.halfEdges.set(he.id, he);
    mesh.halfEdges.set(tw.id, tw);
    if (!from.halfEdge) from.halfEdge = he;
    if (!to.halfEdge) to.halfEdge = tw;
    return he;
}

function closeLoop(face: Face, loop: HalfEdge[]): void {
    for (let i = 0; i < loop.length; i++) {
        loop[i].next = loop[(i + 1) % loop.length];
        loop[(i + 1) % loop.length].prev = loop[i];
        loop[i].face = face;
    }
}

/**
 * Close an open patch face whose outer loop runs counter-clockwise about
 * `up` into a solid: one wall under each side (between consecutive
 * `corners`) down to the plane `p·up = floor`, and a flat bottom. A side
 * in a plane containing `up` gets a flat wall; a side that is one cubic
 * Bézier edge out of such a plane gets a `ruled` wall whose rails are that
 * edge and its foot on the floor (its controls dropped).
 */
function closeUnder(mesh: HalfEdgeMesh, patch: Face, corners: Vertex[], up: Vector3, floor: number): void {
    const loop = mesh.getFaceHalfEdges(patch, 'outer');
    const dropPoint = (p: Vector3) => p.clone().addScaledVector(up, floor - p.dot(up));
    const bottoms = corners.map((v) => mesh.addVertex(dropPoint(v.position)));
    const faces: Face[] = [patch];
    const rise = corners.map((c, k) => twinPair(mesh, bottoms[k], c)); // bottom → top
    const startOf = (v: Vertex) => loop.findIndex((h) => h.twin!.vertex === v);
    const along: HalfEdge[] = [];
    const walls: Array<{ run: HalfEdge[]; curved: boolean }> = [];
    for (let k = 0; k < 4; k++) {
        const a = corners[k], b = corners[(k + 1) % 4];
        const run: HalfEdge[] = [];
        let i = startOf(a);
        for (let n = 0; n < loop.length; n++) {
            run.push(loop[i]);
            if (loop[i].vertex === b) break;
            i = (i + 1) % loop.length;
        }
        const e = twinPair(mesh, bottoms[k], bottoms[(k + 1) % 4]);
        // Is the side in a vertical plane? (Its points and the corners' feet.)
        const pts = run.flatMap((h) => {
            const c = h.curve;
            return c.type === 'bezier-cubic' || c.type === 'rational-bezier-cubic' ? c.controls.map((q) => q) : [h.vertex.position];
        });
        pts.push(a.position, b.position);
        const across = b.position.clone().sub(a.position);
        const n = across.clone().cross(up);
        const vertical = n.lengthSq() > 0 && pts.every((q) => Math.abs(q.clone().sub(a.position).dot(n.clone().normalize())) < 1e-9 * (1 + a.position.length()));
        let curved = false;
        if (!vertical && run.length === 1 && run[0].curve.type === 'bezier-cubic') {
            const c = run[0].curve;
            const forward = c.controls[0].distanceTo(a.position) <= c.controls[3].distanceTo(a.position);
            const [c0, c1, c2, c3] = forward ? c.controls : [c.controls[3], c.controls[2], c.controls[1], c.controls[0]];
            e.curve = { type: 'bezier-cubic', controls: [dropPoint(c0), dropPoint(c1), dropPoint(c2), dropPoint(c3)] };
            e.twin!.curve = e.curve;
            curved = true;
        } else if (!vertical) {
            throw new Error('closeUnder: a side is neither vertical nor one cubic Bézier edge');
        }
        along.push(e);
        walls.push({ run, curved });
    }
    for (let k = 0; k < 4; k++) {
        const back = walls[k].run.slice().reverse().map((h) => h.twin!);
        const wall: Face = { id: newEntityId(), outerLoop: null, innerLoops: [], surface: { kind: 'planar' } };
        const wl = [along[k], rise[(k + 1) % 4], ...back, rise[k].twin!];
        closeLoop(wall, wl);
        wall.outerLoop = wl[0];
        if (walls[k].curved) wall.surface = { kind: 'ruled', railA: along[k], railB: back[0] };
        mesh.faces.set(wall.id, wall);
        faces.push(wall);
    }
    const bottom: Face = { id: newEntityId(), outerLoop: null, innerLoops: [], surface: { kind: 'planar' } };
    const bl = [3, 2, 1, 0].map((k) => along[k].twin!);
    closeLoop(bottom, bl);
    bottom.outerLoop = bl[0];
    mesh.faces.set(bottom.id, bottom);
    faces.push(bottom);
    writeRingAroundFaces(faces, mesh.loopWalkBound());
}

function cornerVertices(mesh: HalfEdgeMesh, face: Face, pts: Vector3[]): Vertex[] {
    const verts = mesh.getFaceVertices(face, 'outer');
    return pts.map((p) => {
        let best = verts[0];
        for (const v of verts) if (v.position.distanceTo(p) < best.position.distanceTo(p)) best = v;
        return best;
    });
}

/**
 * A box `[0, 4] × [0, 3] × [0, 2 + h]` whose top is a (non-rational, or
 * with `rational` a rational) bicubic Bézier patch. Non-rational: the
 * volume is `L·W·(H + Σ h_ij / 16)` (each cubic Bernstein integrates to
 * 1/4). Rational: by a 2D Gauss–Legendre quadrature of the divergence
 * flux, here.
 * @internal
 */
export function bicubicDomeBox(f: Frame, rational = false): GridSolid {
    const L = 4, W = 3, H = 2;
    const h = (i: number, j: number) => 0.35 * Math.sin(1.1 * i + 0.4) * Math.cos(0.8 * j - 0.3) + 0.25 * (i === 1 || i === 2 ? 1 : 0) * (j === 1 || j === 2 ? 1 : 0);
    const local: Vector3[] = [], weights: number[] = [];
    for (let i = 0; i < 4; i++) {
        for (let j = 0; j < 4; j++) {
            local.push(new Vector3((L * i) / 3, (W * j) / 3, H + h(i, j)));
            weights.push(rational ? 1 + 0.35 * Math.sin(1.3 * i + 0.7 * j) : 1);
        }
    }
    // A rational weight on a boundary row keeps that row in its wall's
    // plane (all its controls are); x and y are then not linear in u, v.
    const controls = local.map((p) => f.map(p));
    const mesh = new HalfEdgeMesh();
    const top = mesh.makeRationalBezierBicubicPatchFace(controls, weights);
    if (!top) throw new Error('bicubicDomeBox: no patch');
    const corners = cornerVertices(mesh, top, [controls[0], controls[12], controls[15], controls[3]]);
    const up = f.dir(new Vector3(0, 0, 1));
    closeUnder(mesh, top, corners, up, f.map(new Vector3()).dot(up));
    const patch = { type: 'rational-bezier-bicubic' as const, controls, weights };
    const localPatch = { type: 'rational-bezier-bicubic' as const, controls: local, weights };
    const at = (u: number, v: number) => pointOnRationalBezierBicubic(patch, Math.min(1, Math.max(0, u)), Math.min(1, Math.max(0, v)));
    let volume: number;
    if (!rational) {
        let sum = 0;
        for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) sum += h(i, j);
        volume = L * W * (H + sum / 16);
    } else {
        // V = ∬ z · (x_u y_v − x_v y_u) du dv over the patch (the floor is
        // z = 0 and the walls stand on it), the partials by central
        // differences of the local patch evaluator.
        const Pq = (u: number, v: number) => pointOnRationalBezierBicubic(localPatch, u, v);
        const P = Pq;
        volume = gauss2(([u, v]) => {
            const e = 1e-6;
            const pu = P(Math.min(1, u + e), v).sub(P(Math.max(0, u - e), v)).divideScalar(Math.min(1, u + e) - Math.max(0, u - e));
            const pv = P(u, Math.min(1, v + e)).sub(P(u, Math.max(0, v - e))).divideScalar(Math.min(1, v + e) - Math.max(0, v - e));
            return P(u, v).z * (pu.x * pv.y - pv.x * pu.y);
        });
    }
    const P = (u: number, v: number) => pointOnRationalBezierBicubic(localPatch, u, v);
    const topZ = (x: number, y: number, slack = 1e-9): number | null => {
        if (x < -slack || x > L + slack || y < -slack || y > W + slack) return null;
        const uv = invertXY(P, x, y, x / L, y / W, [0, 0], [1, 1], slack);
        return uv ? P(Math.min(1, Math.max(0, uv[0])), Math.min(1, Math.max(0, uv[1]))).z : null;
    };
    return {
        name: rational ? 'rational bicubic dome box' : 'bicubic dome box',
        mesh, grid: [top], volume: volume * f.k ** 3, at, scale: 6 * f.k, map: f.map, topZ, frame: f,
    };
}

/**
 * A box `[0, 4] × [0, 3] × [0, 2 + h]` whose top is a NURBS surface with
 * one interior `u` knot (two Bézier pieces). Non-rational, controls at the
 * Greville abscissae, so the volume is `L·W·(H + Σ h_ij·∫N_i·∫M_j)`,
 * `∫N_i = (k_{i+4} − k_i)/4`.
 * @internal
 */
export function nurbsDomeBox(f: Frame): GridSolid {
    const L = 4, W = 3, H = 2;
    const knotsU = [0, 0, 0, 0, 0.5, 1, 1, 1, 1], knotsV = [0, 0, 0, 0, 1, 1, 1, 1];
    const greville = (k: number[], i: number) => (k[i + 1] + k[i + 2] + k[i + 3]) / 3;
    const h = (i: number, j: number) => 0.3 * Math.cos(0.9 * i - 0.2) * Math.sin(0.7 * j + 0.5) + (i > 0 && i < 4 && j > 0 && j < 3 ? 0.2 : 0);
    const local: Vector3[] = [], weights: number[] = [];
    for (let i = 0; i < 5; i++) {
        for (let j = 0; j < 4; j++) {
            local.push(new Vector3(L * greville(knotsU, i), W * greville(knotsV, j), H + h(i, j)));
            weights.push(1);
        }
    }
    const controls = local.map((p) => f.map(p));
    const surface: NurbsSurfaceBicubic = { degreeU: 3, degreeV: 3, controls, weights, uCount: 5, vCount: 4, knotsU, knotsV };
    const mesh = new HalfEdgeMesh();
    const top = mesh.makeNurbsSurfaceBicubicFace(surface);
    if (!top) throw new Error('nurbsDomeBox: no face');
    const corners = cornerVertices(mesh, top, [controls[0], controls[16], controls[19], controls[3]]);
    const up = f.dir(new Vector3(0, 0, 1));
    closeUnder(mesh, top, corners, up, f.map(new Vector3()).dot(up));
    let sum = 0;
    for (let i = 0; i < 5; i++) {
        for (let j = 0; j < 4; j++) sum += h(i, j) * ((knotsU[i + 4] - knotsU[i]) / 4) * ((knotsV[j + 4] - knotsV[j]) / 4);
    }
    const localSurface: NurbsSurfaceBicubic = { ...surface, controls: local };
    const topZ = (x: number, y: number, slack = 1e-9): number | null => {
        if (x < -slack || x > L + slack || y < -slack || y > W + slack) return null;
        // Greville controls, non-rational: x = L·u, y = W·v exactly.
        return nurbsPoint(localSurface, Math.min(1, Math.max(0, x / L)), Math.min(1, Math.max(0, y / W))).z;
    };
    return {
        name: 'NURBS dome box', mesh, grid: [top], volume: L * W * (H + sum) * f.k ** 3,
        at: (u, v) => nurbsPoint(surface, u, v), scale: 6 * f.k, map: f.map, topZ, frame: f,
    };
}

/**
 * A solid whose top is a tangent-developable sheet over a cubic Bézier
 * directrix turning left in the floor plane, `s` in `[0.35, 1.1]` (the
 * rulings run on from the directrix, so the sheet's loop runs
 * counter-clockwise seen from above and it does not fold over the floor). Its two `s`-boundaries are cubic Béziers, so the
 * walls under them are `ruled` (each Bézier and its foot on the floor);
 * the walls under the two end rulings are flat. The volume is
 * `∬ z (x_t y_s − x_s y_t) dt ds` over the sheet, the directrix and its
 * derivatives by de Casteljau here.
 * @internal
 */
export function tangentDevelopableBox(f: Frame): GridSolid {
    const lc = [new Vector3(0, 0, 1.5), new Vector3(1.1, 0, 1.75), new Vector3(2.1, 0.9, 1.95), new Vector3(2.6, 2.1, 2.2)] as const;
    const directrix: BezierCurve = { type: 'bezier-cubic', controls: [f.map(lc[0]), f.map(lc[1]), f.map(lc[2]), f.map(lc[3])] };
    const sRange: [number, number] = [0.35, 1.1];
    const mesh = new HalfEdgeMesh();
    const top = mesh.makeTangentDevelopableFace(directrix, sRange);
    if (!top) throw new Error('tangentDevelopableBox: no face');
    const m = faceSurfaceToMathSurface(top.surface as Extract<Face['surface'], { kind: 'tangent-developable' }>);
    const at = (t: number, s: number) => pointOnTangentDevelopable(m, Math.min(1, Math.max(0, t)), s);
    const up = f.dir(new Vector3(0, 0, 1));
    const corners = cornerVertices(mesh, top, [at(0, sRange[0]), at(1, sRange[0]), at(1, sRange[1]), at(0, sRange[1])]);
    // In the loop's own order.
    const vs = mesh.getFaceVertices(top, 'outer');
    const i0 = vs.indexOf(corners[0]);
    corners.sort((a, b) => ((vs.indexOf(a) - i0 + vs.length) % vs.length) - ((vs.indexOf(b) - i0 + vs.length) % vs.length));
    closeUnder(mesh, top, corners, up, f.map(new Vector3()).dot(up));
    // Volume (local frame), independent of the substrate.
    const c = (t: number, d: number): Vector3 => {
        // d-th derivative of the local directrix.
        let pts = lc.map((p) => p.clone());
        let deg = 3;
        for (let r = 0; r < d; r++) {
            pts = pts.slice(0, -1).map((p, i) => pts[i + 1].clone().sub(p).multiplyScalar(deg));
            deg--;
        }
        const a = pts.map((p) => p.clone());
        for (let r = 1; r < a.length; r++) for (let i = 0; i < a.length - r; i++) a[i].lerp(a[i + 1], t);
        return a[0];
    };
    const [s0, s1] = sRange;
    const volume = gauss2(([t, u]) => {
        const s = s0 + u * (s1 - s0);
        const P = c(t, 0).addScaledVector(c(t, 1), s);
        const St = c(t, 1).addScaledVector(c(t, 2), s);
        const Ss = c(t, 1);
        return P.z * (St.x * Ss.y - Ss.x * St.y) * (s1 - s0);
    });
    const S = (t: number, u: number) => c(t, 0).addScaledVector(c(t, 1), s0 + u * (s1 - s0));
    const topZ = (x: number, y: number, slack = 1e-9): number | null => {
        // A coarse start, then Newton.
        let best: [number, number] = [0.5, 0.5], bd = Infinity;
        for (let i = 0; i <= 16; i++) for (let j = 0; j <= 16; j++) {
            const q = S(i / 16, j / 16);
            const d = Math.hypot(q.x - x, q.y - y);
            if (d < bd) { bd = d; best = [i / 16, j / 16]; }
        }
        const uv = invertXY(S, x, y, best[0], best[1], [0, 0], [1, 1], slack);
        return uv ? S(uv[0], uv[1]).z : null;
    };
    return { name: 'tangent-developable box', mesh, grid: [top], volume: Math.abs(volume) * f.k ** 3, at, scale: 6 * f.k, map: f.map, topZ, frame: f };
}

/** 12-point Gauss–Legendre over `[0, 1]²`.
 * @internal */
export function gauss2(g: (uv: [number, number]) => number): number {
    const x = [-0.9815606342467192, -0.9041172563704749, -0.7699026741943047, -0.5873179542866175, -0.3678314989981802, -0.1252334085114689,
        0.1252334085114689, 0.3678314989981802, 0.5873179542866175, 0.7699026741943047, 0.9041172563704749, 0.9815606342467192];
    const w = [0.0471753363865118, 0.1069393259953184, 0.1600783285433462, 0.2031674267230659, 0.2334925365383548, 0.2491470458134028,
        0.2491470458134028, 0.2334925365383548, 0.2031674267230659, 0.1600783285433462, 0.1069393259953184, 0.0471753363865118];
    // Composite: 4 × 4 sub-squares.
    let sum = 0;
    const n = 4;
    for (let a = 0; a < n; a++) {
        for (let b = 0; b < n; b++) {
            for (let i = 0; i < 12; i++) {
                for (let j = 0; j < 12; j++) {
                    const u = (a + (x[i] + 1) / 2) / n, v = (b + (x[j] + 1) / 2) / n;
                    sum += (w[i] / 2) * (w[j] / 2) * g([u, v]) / (n * n);
                }
            }
        }
    }
    return sum;
}

/**
 * An axis-aligned box `[min, max]` in a frame's local coordinates, placed
 * by the frame.
 * @internal
 */
export function frameBox(f: Frame, min: Vector3, max: Vector3): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min, max });
    for (const v of mesh.vertices.values()) v.position.copy(f.map(v.position));
    return mesh;
}
