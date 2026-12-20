/**
 * Fixtures for the ADR-108 K2 curve × face tests: three frames, one face
 * of every surface kind built by the kernel's own operations (or by hand
 * where no operation makes it), and the ground truth each is checked
 * against — the surface's implicit equation (plane, cylinder, cone) or an
 * independent production evaluator (rail samplers, the tangent-developable
 * and rational-patch evaluators, the NURBS decomposition), never the
 * solver under test.
 * @internal
 */
import { newEntityId } from '../half-edge/EntityId';
import { Matrix4, Quaternion, Vector3 } from './linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from '../half-edge/HalfEdgeMesh';
import type { ArcCurve, BezierCurve, EdgeCurve } from '../half-edge/EdgeCurve';
import { LINE_CURVE } from '../half-edge/EdgeCurve';
import { writeRingFromThreading } from '../half-edge/VertexRing';
import type { FaceSurface } from '../half-edge/FaceSurface';
import { faceSurfaceToMathSurface } from '../half-edge/FaceSurface';
import { buildMonogonSolid } from '../half-edge/DevelopedArcTrim.testutil';
import { surfaceAt } from '../bsp/TessellationGateway.hostPatch.testutil';
import { imprintDevelopedCircle } from '../half-edge/DevelopedCircleImprint';
import { developedArcImplOrNull } from '../half-edge/DevelopedArcCore';
import { pointOnTangentDevelopable } from './TangentDevelopableMath';
import { pointOnRationalBezierBicubic } from './RationalBezierSurfaceMath';
import { decomposeNurbsSurfaceToRationalBezierPatches, type NurbsSurfaceBicubic } from './NurbsSurfaceMath';
import { railPairPoint, type RailPairValue } from './RailPairSurface';
// Registers the face builders `HalfEdgeMesh`'s facade calls (`CurvedSurfaceBuildersCore.ts`).
import '../half-edge/CurvedSurfaceBuilders';

// ─── Frames ──────────────────────────────────────────────────────────

/**
 * A similarity frame: `x ↦ R·(k·x) + T`.
 * @internal
 */
export interface Frame {
    name: string;
    k: number;
    map(p: Vector3): Vector3;
    dir(d: Vector3): Vector3;
}

function makeFrame(name: string, k: number, axis: Vector3, angle: number, T: Vector3): Frame {
    const q = new Quaternion().setFromAxisAngle(axis.clone().normalize(), angle);
    const m = new Matrix4().compose(new Vector3(), q, new Vector3(1, 1, 1));
    return {
        name, k,
        map: (p) => p.clone().multiplyScalar(k).applyMatrix4(m).add(T),
        dir: (d) => d.clone().applyQuaternion(q),
    };
}

/**
 * Axis-aligned at the origin; rotated about a skew axis and well off the origin; building scale.
 * @internal
 */
export const FRAMES: Frame[] = [
    makeFrame('axis-aligned', 1, new Vector3(0, 0, 1), 0, new Vector3()),
    makeFrame('skew, off-origin', 1, new Vector3(1, 2, 3), 0.9, new Vector3(37, -52, 81)),
    makeFrame('building scale', 25, new Vector3(-2, 1, 0.5), 0.6, new Vector3(310, -145, 62)),
];

// ─── Hand-built faces ────────────────────────────────────────────────

/**
 * A closed half-edge ring through `pts` (edge `i` runs `pts[i] → pts[i+1]`,
 * carrying `curves[i]`), with its twin ring. Returns the ring's half-edges.
 * @internal
 */
export function handRing(mesh: HalfEdgeMesh, pts: readonly Vector3[], curves?: readonly EdgeCurve[]): HalfEdge[] {
    const verts = pts.map((p) => mesh.addVertex(p.clone()));
    const n = verts.length;
    const ring: HalfEdge[] = [];
    const twins: HalfEdge[] = [];
    for (let i = 0; i < n; i++) {
        const curve = curves?.[i] ?? LINE_CURVE;
        const he: HalfEdge = { id: newEntityId(), vertex: verts[(i + 1) % n], twin: null, next: null, prev: null, rotationNext: null, radialNext: null, face: null, curve };
        const tw: HalfEdge = { id: newEntityId(), vertex: verts[i], twin: he, next: null, prev: null, rotationNext: null, radialNext: null, face: null, curve };
        he.twin = tw;
        ring.push(he);
        twins.push(tw);
        mesh.halfEdges.set(he.id, he);
        mesh.halfEdges.set(tw.id, tw);
        verts[i].halfEdge = he;
    }
    for (let i = 0; i < n; i++) {
        ring[i].next = ring[(i + 1) % n];
        ring[(i + 1) % n].prev = ring[i];
        twins[i].next = twins[(i - 1 + n) % n];
        twins[(i - 1 + n) % n].prev = twins[i];
    }
    writeRingFromThreading(ring); // ADR-109 phase 1: the stored ring, as the kernel writes it.
    return ring;
}

/**
 * A face on a hand ring, with `holes` (rings wound the other way) punched in.
 * @internal
 */
export function handFace(
    mesh: HalfEdgeMesh,
    outer: readonly Vector3[],
    surface: (ring: HalfEdge[]) => FaceSurface,
    opts: { curves?: readonly EdgeCurve[]; holes?: ReadonlyArray<readonly Vector3[]> } = {},
): Face {
    const ring = handRing(mesh, outer, opts.curves);
    const face: Face = { id: newEntityId(), outerLoop: ring[0], innerLoops: [], surface: surface(ring) };
    for (const he of ring) he.face = face;
    mesh.faces.set(face.id, face);
    for (const h of opts.holes ?? []) {
        const hr = handRing(mesh, h.slice().reverse());
        mesh.punchHole(face, hr[0]);
    }
    return face;
}

// ─── Fixtures ────────────────────────────────────────────────────────

/**
 * A face to intersect, with ground truth.
 * @internal
 */
export interface Fixture {
    name: string;
    mesh: HalfEdgeMesh;
    face: Face;
    /** A length on the model's scale. */
    scale: number;
    /** A point in the face's material, and the unit surface normal there. */
    target: { p: Vector3; n: Vector3 };
    /** Distance of `p` from the surface, by its implicit equation (when it has one). */
    implicit?: (p: Vector3) => number;
    /** The surface at a reported `(u, v)`, by an independent production evaluator. */
    at?: (u: number, v: number) => Vector3;
}

/** Unit normal of `at` by central differences (only used to aim curves). */
function fdNormal(at: (u: number, v: number) => Vector3, u: number, v: number): Vector3 {
    const h = Math.cbrt(Number.EPSILON);
    const su = at(u + h, v).sub(at(u - h, v));
    const sv = at(u, v + h).sub(at(u, v - h));
    return su.cross(sv).normalize();
}

function cylinderImplicit(center: Vector3, axis: Vector3, rAt: (h: number) => number, slope: number) {
    return (p: Vector3) => {
        const q = p.clone().sub(center);
        const h = q.dot(axis);
        const rho = q.addScaledVector(axis, -h).length();
        return Math.abs(rho - rAt(h)) / Math.hypot(1, slope);
    };
}

/**
 * A square with a square hole, `planar`. Hole: `[−0.5, 1.5]²` (local), outer `[−3, 3]²`.
 * @internal
 */
export function planarSquare(f: Frame): Fixture {
    const mesh = new HalfEdgeMesh();
    const P = (x: number, y: number) => f.map(new Vector3(x, y, 0));
    const face = handFace(mesh, [P(-3, -3), P(3, -3), P(3, 3), P(-3, 3)], () => ({ kind: 'planar' }), {
        holes: [[P(-0.5, -0.5), P(1.5, -0.5), P(1.5, 1.5), P(-0.5, 1.5)]],
    });
    const n = f.dir(new Vector3(0, 0, 1));
    const o = f.map(new Vector3());
    return {
        name: 'planar (square with hole)', mesh, face, scale: 6 * f.k,
        target: { p: P(-1.8, -1.2), n },
        implicit: (p) => Math.abs(p.clone().sub(o).dot(n)),
    };
}

/**
 * A disc (one arc self-loop), `planar`.
 * @internal
 */
export function planarDisc(f: Frame): Fixture {
    const mesh = new HalfEdgeMesh();
    const n = f.dir(new Vector3(0, 0, 1));
    const o = f.map(new Vector3());
    const { face } = mesh.makeCircleEdge(o, 2.5 * f.k, n);
    return {
        name: 'planar (disc)', mesh, face, scale: 5 * f.k,
        target: { p: f.map(new Vector3(0.7, -1.1, 0)), n },
        implicit: (p) => Math.abs(p.clone().sub(o).dot(n)),
    };
}

function monogon(f: Frame, scaleTop: number): { mesh: HalfEdgeMesh; wall: Face; implicit: (p: Vector3) => number } {
    const R = 2 * f.k, H = 4 * f.k;
    const center = f.map(new Vector3());
    const axis = f.dir(new Vector3(0, 0, 1));
    const { mesh, wall } = buildMonogonSolid({ center, axis, radius: R, height: H, scale: scaleTop });
    const implicit = cylinderImplicit(center, axis, (h) => R + (R * scaleTop - R) * (h / H), (R * scaleTop - R) / H);
    return { mesh, wall, implicit };
}

/**
 * A monogon cylinder wall (R = 2, H = 4).
 * @internal
 */
export function cylinder(f: Frame): Fixture {
    const { mesh, wall, implicit } = monogon(f, 1);
    const at = (u: number, v: number) => surfaceAt(wall, u, v);
    return {
        name: 'cylinder', mesh, face: wall, scale: 4 * f.k,
        target: { p: at(0.3, 0.45), n: fdNormal(at, 0.3, 0.45) }, implicit, at,
    };
}

/**
 * A monogon frustum wall (R = 2 → 1, H = 4).
 * @internal
 */
export function cone(f: Frame): Fixture {
    const { mesh, wall, implicit } = monogon(f, 0.5);
    const at = (u: number, v: number) => surfaceAt(wall, u, v);
    return {
        name: 'cone (frustum)', mesh, face: wall, scale: 4 * f.k,
        target: { p: at(0.62, 0.4), n: fdNormal(at, 0.62, 0.4) }, implicit, at,
    };
}

/**
 * A twisted (non-planar) straight-edged quad, `ruled`.
 * @internal
 */
export function twistedQuad(f: Frame): Fixture {
    const mesh = new HalfEdgeMesh();
    const P = (x: number, y: number, z: number) => f.map(new Vector3(x, y, z));
    const face = handFace(mesh, [P(-2, -2, 0), P(2, -2, 0.9), P(2, 2, -0.7), P(-2, 2, 0.5)],
        (ring) => ({ kind: 'ruled', railA: ring[0], railB: ring[2] }));
    const at = (u: number, v: number) => surfaceAt(face, u, v);
    return {
        name: 'twisted quad', mesh, face, scale: 4 * f.k,
        target: { p: at(0.35, 0.6), n: fdNormal(at, 0.35, 0.6) }, at,
    };
}

/**
 * A developable (1, 3) Bézier patch (a cylinder over a Bézier), by hand.
 * @internal
 */
export function developableBezier(f: Frame): Fixture {
    const mesh = new HalfEdgeMesh();
    const P = (x: number, y: number, z: number) => f.map(new Vector3(x, y, z));
    const alpha: BezierCurve = { type: 'bezier-cubic', controls: [P(-3, 0, 0), P(-1, 1.5, 0), P(1, -1, 0.5), P(3, 0.5, 0)] };
    const off = f.dir(new Vector3(0.3, 0.2, 3)).multiplyScalar(f.k);
    const [a0, a1, a2, a3] = alpha.controls;
    const beta: BezierCurve = { type: 'bezier-cubic', controls: [a0.clone().add(off), a1.clone().add(off), a2.clone().add(off), a3.clone().add(off)] };
    const face = handFace(
        mesh,
        [alpha.controls[0], alpha.controls[3], beta.controls[3], beta.controls[0]],
        (ring) => ({ kind: 'developable-bezier', railA: ring[0], railB: ring[2] }),
        { curves: [alpha, LINE_CURVE, beta, LINE_CURVE] },
    );
    const at = (u: number, v: number) => surfaceAt(face, u, v);
    return {
        name: 'developable bezier', mesh, face, scale: 6 * f.k,
        target: { p: at(0.45, 0.5), n: fdNormal(at, 0.45, 0.5) }, at,
    };
}

/**
 * A tangent-developable face over a cubic Bézier directrix.
 * @internal
 */
export function tangentDevelopable(f: Frame): Fixture {
    const mesh = new HalfEdgeMesh();
    const P = (x: number, y: number, z: number) => f.map(new Vector3(x, y, z));
    const directrix: BezierCurve = { type: 'bezier-cubic', controls: [P(0, 0, 0), P(1, 0.8, 0.2), P(2, 0.3, 1.1), P(3, 1.2, 1.5)] };
    const face = mesh.makeTangentDevelopableFace(directrix, [0.3, 1.2]);
    if (!face) throw new Error('tangentDevelopable: no face');
    const m = faceSurfaceToMathSurface(face.surface as Extract<FaceSurface, { kind: 'tangent-developable' }>);
    const at = (t: number, s: number) => pointOnTangentDevelopable(m, Math.min(1, Math.max(0, t)), s);
    return {
        name: 'tangent developable', mesh, face, scale: 6 * f.k,
        target: { p: at(0.45, 0.7), n: fdNormal(at, 0.45, 0.7) }, at,
    };
}

/**
 * A rational bicubic Bézier dome.
 * @internal
 */
export function bicubicPatch(f: Frame): Fixture {
    const mesh = new HalfEdgeMesh();
    const controls: Vector3[] = [], weights: number[] = [];
    for (let i = 0; i < 4; i++) {
        for (let j = 0; j < 4; j++) {
            const x = (i - 1.5) * 1.6, y = (j - 1.5) * 1.6;
            controls.push(f.map(new Vector3(x, y, 1.2 - 0.22 * (x * x + y * y) + 0.15 * x)));
            weights.push(1 + 0.3 * Math.sin(1.7 * i + 0.9 * j));
        }
    }
    const face = mesh.makeRationalBezierBicubicPatchFace(controls, weights);
    if (!face) throw new Error('bicubicPatch: no face');
    const patch = { type: 'rational-bezier-bicubic' as const, controls, weights };
    const at = (u: number, v: number) => pointOnRationalBezierBicubic(patch, Math.min(1, Math.max(0, u)), Math.min(1, Math.max(0, v)));
    return {
        name: 'rational bicubic patch', mesh, face, scale: 6 * f.k,
        target: { p: at(0.4, 0.55), n: fdNormal(at, 0.4, 0.55) }, at,
    };
}

/**
 * The point of a NURBS surface at global `(u, v)`, through the production decomposition and patch evaluator.
 * @internal
 */
export function nurbsPoint(s: NurbsSurfaceBicubic, u: number, v: number): Vector3 {
    const pieces = decomposeNurbsSurfaceToRationalBezierPatches(s);
    const breaks = (knots: readonly number[], count: number) => {
        const out: number[] = [];
        for (let i = 3; i <= count; i++) if (out.length === 0 || knots[i] > out[out.length - 1]) out.push(knots[i]);
        return out;
    };
    const bu = breaks(s.knotsU, s.uCount), bv = breaks(s.knotsV, s.vCount);
    const find = (b: number[], x: number) => Math.max(0, Math.min(b.length - 2, b.findIndex((_, i) => i + 1 < b.length && x <= b[i + 1])));
    const i = find(bu, u), j = find(bv, v);
    const lu = (u - bu[i]) / (bu[i + 1] - bu[i]), lv = (v - bv[j]) / (bv[j + 1] - bv[j]);
    return pointOnRationalBezierBicubic(pieces[i][j], Math.min(1, Math.max(0, lu)), Math.min(1, Math.max(0, lv)));
}

/**
 * A NURBS surface with one interior u-knot (two Bézier pieces).
 * @internal
 */
export function nurbs(f: Frame): Fixture {
    const mesh = new HalfEdgeMesh();
    const controls: Vector3[] = [], weights: number[] = [];
    for (let i = 0; i < 5; i++) {
        for (let j = 0; j < 4; j++) {
            const x = (i - 2) * 1.3, y = (j - 1.5) * 1.5;
            controls.push(f.map(new Vector3(x, y, 0.8 * Math.cos(0.6 * x) - 0.15 * y * y + 0.1 * x * y)));
            weights.push(1 + 0.25 * Math.cos(1.3 * i + 2.1 * j));
        }
    }
    const surface: NurbsSurfaceBicubic = {
        degreeU: 3, degreeV: 3, controls, weights, uCount: 5, vCount: 4,
        knotsU: [0, 0, 0, 0, 0.5, 1, 1, 1, 1], knotsV: [0, 0, 0, 0, 1, 1, 1, 1],
    };
    const face = mesh.makeNurbsSurfaceBicubicFace(surface);
    if (!face) throw new Error('nurbs: no face');
    const at = (u: number, v: number) => nurbsPoint(surface, u, v);
    return {
        name: 'NURBS surface', mesh, face, scale: 6 * f.k,
        target: { p: at(0.62, 0.4), n: fdNormal(at, 0.62, 0.4) }, at,
    };
}

/**
 * A developed-circle decal (`host-patch`, offset 0) on a cylinder wall.
 * @internal
 */
export function hostPatch(f: Frame): Fixture & { wall: Face } {
    const { mesh, wall, implicit } = monogon(f, 1);
    const { disc } = imprintDevelopedCircle(mesh, wall, [0.3, 0.45], 0.6 * f.k);
    const at = (u: number, v: number) => surfaceAt(wall, u, v);
    return {
        name: 'host-patch (offset 0)', mesh, face: disc, wall, scale: 4 * f.k,
        target: { p: at(0.3, 0.45), n: fdNormal(at, 0.3, 0.45) }, implicit, at,
    };
}

/**
 * The raised cap of an Offset bump (`host-patch`, offset ≠ 0) on a cylinder wall.
 * @internal
 */
export function liftedHostPatch(f: Frame): Fixture {
    const R = 2 * f.k, d = 0.5 * f.k;
    const { mesh, wall } = monogon(f, 1);
    const { disc } = imprintDevelopedCircle(mesh, wall, [0.3, 0.45], 0.6 * f.k);
    const out: { topFace?: Face } = {};
    mesh.extrudeFace(disc, d, out);
    const cap = out.topFace!;
    if (cap.surface.kind !== 'host-patch' || cap.surface.offset === 0) throw new Error('liftedHostPatch: no lifted cap');
    const hd = developedArcImplOrNull()!.developHost(wall);
    if (!hd.ok) throw new Error('liftedHostPatch: wall does not develop');
    const off = cap.surface.offset;
    const at = (u: number, v: number) => surfaceAt(wall, u, v).addScaledVector(hd.frontNormal(u, v), off);
    const center = f.map(new Vector3()), axis = f.dir(new Vector3(0, 0, 1));
    return {
        name: 'host-patch (lifted cap)', mesh, face: cap, scale: 4 * f.k,
        target: { p: at(0.3, 0.45), n: fdNormal(at, 0.3, 0.45) },
        // The cap lies on the cylinder of radius R + d (the wall faces out).
        implicit: cylinderImplicit(center, axis, () => R + off, 0),
        at,
    };
}

/**
 * A `trimmed-rail` face: a rectangle of `(u, v)` on a 270° cylinder band, bounded by section arcs and rulings.
 * @internal
 */
export function trimmedRail(f: Frame): Fixture & { rails: RailPairValue } {
    const mesh = new HalfEdgeMesh();
    const R = 2 * f.k, H = 4 * f.k;
    const c0 = f.map(new Vector3()), axis = f.dir(new Vector3(0, 0, 1)), ref = f.dir(new Vector3(1, 0, 0));
    const arc = (c: Vector3): ArcCurve => ({
        type: 'arc', center: c, normal: axis.clone(), refAxis: ref.clone(), radius: R, startAngle: 0, sweepAngle: 1.5 * Math.PI,
    });
    const rails: RailPairValue = { railA: arc(c0.clone()), railB: arc(c0.clone().addScaledVector(axis, H)) };
    const S = (u: number, v: number) => railPairPoint(rails, u, v);
    const [ua, ub, va, vb] = [0.15, 0.75, 0.2, 0.85];
    const section = (v: number, from: number, to: number): ArcCurve => ({
        type: 'arc', center: c0.clone().addScaledVector(axis, v * H), normal: axis.clone(), refAxis: ref.clone(),
        radius: R, startAngle: from * 1.5 * Math.PI, sweepAngle: (to - from) * 1.5 * Math.PI,
    });
    const face = handFace(
        mesh, [S(ua, va), S(ub, va), S(ub, vb), S(ua, vb)],
        () => ({ kind: 'trimmed-rail', rails, sourceKind: 'ruled' }),
        { curves: [section(va, ua, ub), LINE_CURVE, section(vb, ub, ua), LINE_CURVE] },
    );
    return {
        name: 'trimmed-rail', mesh, face, rails, scale: 4 * f.k,
        target: { p: S(0.4, 0.5), n: fdNormal(S, 0.4, 0.5) },
        implicit: cylinderImplicit(c0, axis, () => R, 0),
        at: S,
    };
}

/**
 * Every surface kind.
 * @internal
 */
export const SURFACES: Array<{ name: string; make: (f: Frame) => Fixture }> = [
    { name: 'planar (square with hole)', make: planarSquare },
    { name: 'planar (disc)', make: planarDisc },
    { name: 'cylinder', make: cylinder },
    { name: 'cone (frustum)', make: cone },
    { name: 'twisted quad', make: twistedQuad },
    { name: 'developable bezier', make: developableBezier },
    { name: 'tangent developable', make: tangentDevelopable },
    { name: 'rational bicubic patch', make: bicubicPatch },
    { name: 'NURBS surface', make: nurbs },
    { name: 'host-patch (offset 0)', make: hostPatch },
    { name: 'host-patch (lifted cap)', make: liftedHostPatch },
    { name: 'trimmed-rail', make: trimmedRail },
];
