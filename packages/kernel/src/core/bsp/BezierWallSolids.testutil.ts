/**
 * ADR-108 K4 — closed prisms one of whose walls is a `ruled` face between
 * two rational or general-degree Bézier rails, for the Boolean, Solidify
 * and compositor tests. Each comes with its ground truth computed HERE,
 * never by the code under test: the rails through a homogeneous de
 * Casteljau written in this file, the volume by Gauss–Legendre on the
 * profile's boundary (Green's theorem).
 *
 * The prism stands on the local floor `z = 0`, height `H`. Its profile is
 * `A(0, 0) → B(L, 0) → C(L, W)`, then the Bézier from `C` to `D(0, W)`
 * bulging out past `y = W`, then `D → A`. The curved wall is the ruled
 * surface between that curve on the floor and its copy at `z = H`.
 * @internal
 */
import { newEntityId } from '../half-edge/EntityId';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from '../half-edge/HalfEdgeMesh';
import { LINE_CURVE, type EdgeCurve } from '../half-edge/EdgeCurve';
import { makeQuadRuledSurface } from '../half-edge/FaceSurface';
import { writeRingAroundFaces } from '../half-edge/VertexRing';
import type { Frame } from '../math/CurveSurfaceIntersection.testutil';

export { FRAMES, type Frame } from '../math/CurveSurfaceIntersection.testutil';

/** The Bézier kinds a rail can be, other than the plain cubic.
 * @internal */
export type BezierWallKind = 'rational-bezier-cubic' | 'bezier-general' | 'rational-bezier-general';

/** A prism with a Bézier wall, and its ground truth.
 * @internal */
export interface BezierWallSolid {
    kind: BezierWallKind;
    mesh: HalfEdgeMesh;
    /** The curved wall. */
    wall: Face;
    /** Local → model. */
    map: (p: Vector3) => Vector3;
    frame: Frame;
    /** The profile curve in LOCAL coordinates, at its own parameter, independently. */
    curve: (t: number) => Vector3;
    /** The volume, independently. */
    volume: number;
    /** A length on the model's scale. */
    scale: number;
    L: number;
    W: number;
    H: number;
}

/** Homogeneous de Casteljau, written here (the ground truth).
 * @internal */
export function deCasteljau(controls: readonly Vector3[], weights: readonly number[] | null, t: number): Vector3 {
    let pts = controls.map((p, i) => {
        const w = weights ? weights[i] : 1;
        return [p.x * w, p.y * w, p.z * w, w];
    });
    while (pts.length > 1) {
        const next: number[][] = [];
        for (let i = 0; i + 1 < pts.length; i++) {
            next.push(pts[i].map((x, k) => (1 - t) * x + t * pts[i + 1][k]));
        }
        pts = next;
    }
    const h = pts[0];
    return new Vector3(h[0] / h[3], h[1] / h[3], h[2] / h[3]);
}

/** 1D composite Gauss–Legendre (16 panels × 12 points) on `[0, 1]`.
 * @internal */
export function gauss1(g: (t: number) => number): number {
    const x = [-0.9815606342467192, -0.9041172563704749, -0.7699026741943047, -0.5873179542866175, -0.3678314989981802, -0.1252334085114689,
        0.1252334085114689, 0.3678314989981802, 0.5873179542866175, 0.7699026741943047, 0.9041172563704749, 0.9815606342467192];
    const w = [0.0471753363865118, 0.1069393259953184, 0.1600783285433462, 0.2031674267230659, 0.2334925365383548, 0.2491470458134028,
        0.2491470458134028, 0.2334925365383548, 0.2031674267230659, 0.1600783285433462, 0.1069393259953184, 0.0471753363865118];
    const n = 16;
    let sum = 0;
    for (let a = 0; a < n; a++) {
        for (let i = 0; i < 12; i++) sum += (w[i] / 2) * g((a + (x[i] + 1) / 2) / n) / n;
    }
    return sum;
}

/** The local controls (and weights) of each kind's profile curve, `C → D`. */
function profileCurve(kind: BezierWallKind, L: number, W: number): { controls: Vector3[]; weights: number[] | null } {
    if (kind === 'rational-bezier-cubic') {
        return {
            controls: [new Vector3(L, W, 0), new Vector3(0.78 * L, W + 1.9, 0), new Vector3(0.2 * L, W + 2.3, 0), new Vector3(0, W, 0)],
            weights: [1, 0.55, 1.6, 1],
        };
    }
    if (kind === 'bezier-general') {
        return {
            controls: [
                new Vector3(L, W, 0), new Vector3(0.9 * L, W + 1.1, 0), new Vector3(0.65 * L, W + 2.2, 0),
                new Vector3(0.4 * L, W + 1.4, 0), new Vector3(0.15 * L, W + 2.0, 0), new Vector3(0, W, 0),
            ],
            weights: null,
        };
    }
    return {
        controls: [
            new Vector3(L, W, 0), new Vector3(0.85 * L, W + 1.6, 0), new Vector3(0.5 * L, W + 2.6, 0),
            new Vector3(0.15 * L, W + 1.5, 0), new Vector3(0, W, 0),
        ],
        weights: [1, 0.7, 1.8, 0.9, 1],
    };
}

function edgeCurveOf(kind: BezierWallKind, controls: Vector3[], weights: number[] | null): EdgeCurve {
    if (kind === 'rational-bezier-cubic') {
        return {
            type: 'rational-bezier-cubic',
            controls: controls as [Vector3, Vector3, Vector3, Vector3],
            weights: weights as [number, number, number, number],
        };
    }
    if (kind === 'bezier-general') return { type: 'bezier-general', controls };
    return { type: 'rational-bezier-general', controls, weights: weights! };
}

/**
 * The prism, in frame `f`. `kind` picks the wall's rails.
 * @internal
 */
export function bezierWallPrism(f: Frame, kind: BezierWallKind): BezierWallSolid {
    const L = 4, W = 3, H = 3;
    const local = profileCurve(kind, L, W);
    const mesh = new HalfEdgeMesh();
    const corners = [new Vector3(0, 0, 0), new Vector3(L, 0, 0), new Vector3(L, W, 0), new Vector3(0, W, 0)];
    const bottom = corners.map((p) => mesh.addVertex(f.map(p)));
    const top = corners.map((p) => mesh.addVertex(f.map(p.clone().setZ(H))));
    const lift = (z: number) => local.controls.map((p) => f.map(p.clone().setZ(z)));
    const curveBottom = edgeCurveOf(kind, lift(0), local.weights ? [...local.weights] : null);
    const curveTop = edgeCurveOf(kind, lift(H), local.weights ? [...local.weights] : null);

    // Half-edges by (from, to), twins paired as they are made.
    const byKey = new Map<string, HalfEdge>();
    const he = (from: Vertex, to: Vertex, curve: EdgeCurve = LINE_CURVE): HalfEdge => {
        const key = `${from.id}>${to.id}`;
        const have = byKey.get(key);
        if (have) return have;
        const h: HalfEdge = { id: newEntityId(), vertex: to, twin: null, next: null, prev: null, rotationNext: null, radialNext: null, face: null, curve };
        const twin = byKey.get(`${to.id}>${from.id}`);
        if (twin) { h.twin = twin; twin.twin = h; h.curve = twin.curve; }
        byKey.set(key, h);
        mesh.halfEdges.set(h.id, h);
        if (!from.halfEdge) from.halfEdge = h;
        return h;
    };
    const faces: Face[] = [];
    const face = (loop: HalfEdge[]): Face => {
        const fc: Face = { id: newEntityId(), outerLoop: loop[0], innerLoops: [], surface: { kind: 'planar' } };
        for (let i = 0; i < loop.length; i++) {
            loop[i].next = loop[(i + 1) % loop.length];
            loop[(i + 1) % loop.length].prev = loop[i];
            loop[i].face = fc;
        }
        mesh.faces.set(fc.id, fc);
        faces.push(fc);
        return fc;
    };
    const [A, B, C, D] = bottom;
    const [A2, B2, C2, D2] = top;
    // Walls first, so the curved edges are made with their curves.
    const wallLoop = [he(C, D, curveBottom), he(D, D2), he(D2, C2, curveTop), he(C2, C)];
    const wall = face(wallLoop);
    wall.surface = { kind: 'ruled', railA: wallLoop[0], railB: wallLoop[2] };
    for (const [p, q, p2, q2] of [[A, B, A2, B2], [B, C, B2, C2], [D, A, D2, A2]] as const) {
        const loop = [he(p, q), he(q, q2), he(q2, p2), he(p2, p)];
        face(loop).surface = makeQuadRuledSurface(loop);
    }
    face([he(A, D), he(D, C), he(C, B), he(B, A)]);
    face([he(A2, B2), he(B2, C2), he(C2, D2), he(D2, A2)]);
    writeRingAroundFaces(faces, mesh.loopWalkBound());

    const curve = (t: number) => deCasteljau(local.controls, local.weights, t);
    // Area by Green's theorem, ½∮ (x dy − y dx): the rectangle's, with the
    // straight top side C → D (whose term is ½·W·L) replaced by the curve's.
    const e = 1e-6;
    const curveTerm = gauss1((t) => {
        const p = curve(t);
        const d = curve(Math.min(1, t + e)).sub(curve(Math.max(0, t - e))).divideScalar(Math.min(1, t + e) - Math.max(0, t - e));
        return 0.5 * (p.x * d.y - p.y * d.x);
    });
    const lobe = curveTerm - 0.5 * W * L;
    const volume = (L * W + lobe) * H * f.k ** 3;
    return { kind, mesh, wall, map: f.map, frame: f, curve, volume, scale: f.k * Math.hypot(L, W + 2.5, H), L, W, H };
}

/** The curved wall's surface at its own `(u, v)` (`u` along the curve
 * from `C` to `D`, `v` up), in model coordinates, independently.
 * @internal */
export function bezierWallPoint(s: BezierWallSolid, u: number, v: number): Vector3 {
    return s.map(s.curve(u).setZ(v * s.H));
}

/**
 * How far a model point is from the curved wall, along the local
 * horizontal: the nearest point of the profile curve at its height
 * (golden-section refinement of a sampled minimum, independently).
 * @internal
 */
export function offBezierWall(s: BezierWallSolid, p: Vector3): number {
    const f = s.frame;
    const o = f.map(new Vector3());
    const d = p.clone().sub(o);
    const ex = f.dir(new Vector3(1, 0, 0)), ey = f.dir(new Vector3(0, 1, 0)), ez = f.dir(new Vector3(0, 0, 1));
    const l = new Vector3(d.dot(ex), d.dot(ey), d.dot(ez)).divideScalar(f.k);
    const dist = (t: number) => { const c = s.curve(t); return Math.hypot(c.x - l.x, c.y - l.y); };
    const N = 256;
    let best = 0;
    for (let i = 1; i <= N; i++) if (dist(i / N) < dist(best / N)) best = i;
    let lo = Math.max(0, (best - 1) / N), hi = Math.min(1, (best + 1) / N);
    const phi = (Math.sqrt(5) - 1) / 2;
    for (let k = 0; k < 100; k++) {
        const a = hi - phi * (hi - lo), b = lo + phi * (hi - lo);
        if (dist(a) <= dist(b)) hi = b; else lo = a;
    }
    return dist(0.5 * (lo + hi)) * f.k;
}
