/**
 * ADR-113 D4 — a wall on a closed solid with twisted faces (a box whose
 * top corner was lifted: its top and the two sides at that corner are
 * bilinear `ruled` quads). The offset of a twisted face is not ruled, so
 * it is RE-FITTED: each corner of the copy is solved, as a flat face's is
 * (`OffsetWall.ts`), in the copies of the planes at that corner, a twisted
 * face giving its tangent plane there; the copy of the twisted face is
 * the bilinear patch through its four new corners, exact as a surface;
 * and what that costs, the wall's thickness away from the corners, is
 * measured and stated (`offset.thickness-varies`), never silent.
 *
 * Every flat face's copy is its plane moved, exactly as before, and an
 * edge between a flat and a twisted copy lies in the flat copy's plane.
 *
 * A ruled quad with arc rails (a Skin between two arcs, the oblique
 * cylinder a push sweeps an arc into) is re-fitted the same way: its
 * corners are solved in their tangent planes, and each arc of its copy
 * is the arc through the copies of its two ends and of its midpoint, the
 * midpoint solved in the tangent planes of the faces either side of it.
 * The copy is the ruled face between its copied rails.
 *
 * Taken for selected `ruled` quads with line and arc edges that no exact
 * plane solve reads (no plane, right cylinder, cone, sphere or torus).
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { framePlanesAt, type FaceFrame } from './PlaneResolveFrames';
import { faceFrames, solvePlaneVertex, type PlaneRate } from './PlaneResolve';
import { TOLERANCES } from '../math/KernelTolerances';
import { APPROXIMATION_REL, RESOLUTION_REL, UNIT_ZERO } from '../math/tolerances/basis';
import { TWIST_NORMAL_STEP, TWIST_TANGENT_STEP } from '../math/tolerances/halfEdge';
import { sampleHalfEdgeAtParameters, sampleHalfEdgeUniform } from './EdgeTessellation';
import { normalAt } from './RuledSurface';
import { arcFromThreePoints, pointOnArc } from '../math/ArcMath';
import type { ArcCurve } from './EdgeCurve';
import { quadraticRoots, type PlaneMoveLimit } from './PlaneResolveLimits';

/**
 * How the wall's planner reads the twisted faces it re-fits: a mean
 * plane for the face (its limits and its neighbors' agreement), and the
 * tangent plane at each corner, which the corner's copy is solved in.
 * @internal
 */
export interface WallTwist {
    readonly faces: readonly Face[];
    frame(face: Face): FaceFrame | undefined;
    planesAt(face: Face, v: Vertex): PlaneRate[] | undefined;
    normalAt(face: Face, v: Vertex): Vector3 | undefined;
    /** Both halves of each arc this re-fits (the plane solve's arcs leave them). */
    readonly arcEdges: ReadonlySet<HalfEdge>;
    /** The copy of the arc `he` at `t`, its ends at `from` and `to`; `null` when `he` is not one of these. */
    arcAt(he: HalfEdge, from: Vector3, to: Vector3, t: number): ArcCurve | null;
    /** The midpoint of the arc `he` and its rate, as the plane solve moves it. */
    midOf(he: HalfEdge): { at: Vector3; rate: Vector3 } | undefined;
}

/** The point at `u` (0 at `from`, 1 at `to`) along `he`'s copy at `t`: its arc's, or the chord's. */
function copyRailAt(twist: WallTwist, he: HalfEdge, from: Vector3, to: Vector3, t: number, u: number): Vector3 {
    const arc = he.curve.type === 'arc' ? twist.arcAt(he, from, to, t) : null;
    if (!arc) return from.clone().lerp(to, u);
    const start = pointOnArc(arc, 0);
    return pointOnArc(arc, start.distanceTo(from) <= start.distanceTo(to) ? u : 1 - u);
}

/** Sampled across each direction of a re-fitted face to measure it. */
const GRID = 9;

/** A straight-edged `ruled` quad whose corners do not lie in one plane. */
function isTwistedQuad(mesh: HalfEdgeMesh, face: Face): boolean {
    if (face.surface.kind !== 'ruled' || face.innerLoops.length > 0) return false;
    const loop = mesh.getFaceHalfEdges(face, 'outer');
    if (loop.length !== 4 || loop.some((h) => h.curve.type !== 'line')) return false;
    const at = cornerNormals(mesh, face);
    if (!at) return false;
    // Twisted: its corners' planes are not one plane (the plane solve's own test).
    const ns = [...at.values()];
    return ns.some((n) => 1 - n.dot(ns[0]) > TOLERANCES.planeResolveAgreement);
}

/** A step along a curved edge, as a fraction of it, to read its tangent at an end. */
const STEP = TWIST_TANGENT_STEP;

/** `he`'s direction of travel at its end (1) or start (0). */
function tangentAt(he: HalfEdge, end: 0 | 1): Vector3 {
    if (he.curve.type === 'line') return he.vertex.position.clone().sub(he.twin!.vertex.position);
    const [p, q] = sampleHalfEdgeAtParameters(he, end === 1 ? [1 - STEP, 1] : [0, STEP]);
    return q.sub(p);
}

/** The face's outline, curved edges sampled: its Newell vector (its front). */
function frontOf(mesh: HalfEdgeMesh, face: Face): Vector3 {
    const pts: Vector3[] = [];
    for (const he of mesh.getFaceHalfEdges(face, 'outer')) {
        if (he.curve.type === 'line') pts.push(he.twin!.vertex.position);
        else pts.push(...sampleHalfEdgeUniform(he, 16, mesh).slice(0, -1));
    }
    const front = new Vector3();
    for (let i = 0; i < pts.length; i++) {
        const p = pts[i], q = pts[(i + 1) % pts.length];
        front.x += (p.y - q.y) * (p.z + q.z);
        front.y += (p.z - q.z) * (p.x + q.x);
        front.z += (p.x - q.x) * (p.y + q.y);
    }
    return front;
}

/** Each corner's unit normal (the cross of its two edges' tangents there), turned to the face's front; `null` at a corner with none. */
function cornerNormals(mesh: HalfEdgeMesh, face: Face): Map<Vertex, Vector3> | null {
    const front = frontOf(mesh, face);
    const out = new Map<Vertex, Vector3>();
    for (const he of mesh.getFaceHalfEdges(face, 'outer')) {
        const n = new Vector3().crossVectors(tangentAt(he, 1), tangentAt(he.next!, 0));
        if (!(n.lengthSq() > 0) || !(n.dot(front) > 0)) return null;
        out.set(he.vertex, n.normalize());
    }
    return out;
}

/** A `ruled` quad with line and arc edges (no full circle) and arc rails or a twist: one this re-fits. */
function isRefitFace(mesh: HalfEdgeMesh, face: Face): boolean {
    if (face.surface.kind !== 'ruled' || face.innerLoops.length > 0) return false;
    const loop = mesh.getFaceHalfEdges(face, 'outer');
    if (loop.length !== 4 || loop.some((h) => (h.curve.type !== 'line' && h.curve.type !== 'arc') || h.twin?.vertex === h.vertex)) return false;
    return loop.some((h) => h.curve.type === 'arc') ? cornerNormals(mesh, face) !== null : isTwistedQuad(mesh, face);
}

/**
 * The re-fit reading of `faces`' twisted and arc-railed quads, or `null`
 * when the selection has none, or an arc of one cannot be re-fitted (the
 * caller keeps its refusal).
 * @internal
 */
export function wallTwistOf(mesh: HalfEdgeMesh, faces: readonly Face[]): WallTwist | null {
    const exact = faceFrames(mesh);
    const corners = new Map<Face, Map<Vertex, Vector3>>();
    const mean = new Map<Face, Vector3>();
    for (const face of faces) {
        if (exact(face) || !isRefitFace(mesh, face)) continue;
        corners.set(face, cornerNormals(mesh, face)!);
        mean.set(face, frontOf(mesh, face).normalize());
    }
    if (corners.size === 0) return null;
    const selected = new Set(faces);
    // Each arc of a re-fitted face: its midpoint, and that point's rate.
    const mids = new Map<HalfEdge, { at: Vector3; rate: Vector3; onto?: Patch }>();
    for (const face of corners.keys()) {
        for (const he of mesh.getFaceHalfEdges(face, 'outer')) {
            if (he.curve.type !== 'arc' || mids.has(he)) continue;
            const other = he.twin!.face;
            if (!other) return null;
            const at = sampleHalfEdgeAtParameters(he, [0.5])[0];
            // An arc against a curved face left out (the wall ends flush
            // with it): the midpoint keeps its own tangent plane and slides
            // on the face beside it, landed on it as the copy is built.
            const onto = !selected.has(other) && !exact(other) && isRefitFace(mesh, other) ? patchOf(mesh, other) : null;
            if (!selected.has(other) && !exact(other) && !onto) return null;
            const planes: PlaneRate[] = [];
            for (const [f, h] of [[face, he], [other, he.twin!]] as const) {
                if (corners.has(f)) {
                    const s = f.surface;
                    const side = s.kind === 'ruled' && s.railA === h ? 0 : s.kind === 'ruled' && s.railB === h ? 1 : -1;
                    if (side < 0) return null;
                    const n = normalAt(mesh, f, 0.5, side);
                    if (!(n.lengthSq() > 0)) return null;
                    planes.push({ normal: n.normalize(), rate: 1 });
                    continue;
                }
                if (f === other && onto) {
                    const there = nearestOn(onto, at);
                    const n = there.du.cross(there.dw);
                    if (!(n.lengthSq() > 0)) return null;
                    planes.push({ normal: n.normalize(), rate: 0 });
                    continue;
                }
                const frame = exact(f);
                const asked = frame ? framePlanesAt(frame, at, selected.has(f) ? 1 : 0) : null;
                if (!asked) return null;
                planes.push(...asked);
            }
            const solved = solvePlaneVertex(planes);
            if (!solved.ok) return null;
            const mid = { at, rate: solved.rate, ...(onto ? { onto } : {}) };
            mids.set(he, mid);
            mids.set(he.twin!, mid);
        }
    }
    return {
        faces: [...corners.keys()],
        frame: (face) => (mean.has(face) ? { kind: 'plane', normal: mean.get(face)! } : undefined),
        planesAt: (face, v) => {
            const n = corners.get(face)?.get(v);
            return n ? [{ normal: n, rate: 1 }] : undefined;
        },
        normalAt: (face, v) => corners.get(face)?.get(v),
        arcEdges: new Set(mids.keys()),
        midOf: (he) => mids.get(he),
        arcAt: (he, from, to, t) => {
            const mid = mids.get(he);
            if (!mid) return null;
            // The copy runs the way the arc does: from the copy of the end its curve starts at.
            const start = pointOnArc(he.curve as ArcCurve, 0);
            const forward = start.distanceTo(he.twin!.vertex.position) <= start.distanceTo(he.vertex.position);
            const solvedAt = mid.at.clone().addScaledVector(mid.rate, t);
            const through = mid.onto ? nearestOn(mid.onto, solvedAt).at : solvedAt;
            try {
                return forward ? arcFromThreePoints(from, through, to) : arcFromThreePoints(to, through, from);
            } catch {
                return null;
            }
        },
    };
}

/**
 * The thinnest and thickest the wall is across the re-fitted faces: at a
 * grid of points on each original, the distance to its copy measured
 * along the original's normal (the copy is a bilinear patch through its
 * corners, sampled the same way, corner for corner). `copyOf` maps an
 * original corner to its copy's. A face with arc rails is sampled as the
 * ruled face between its rails, its copy between the copied rails
 * (`twist`, at `t`).
 * @internal
 */
export function refitThickness(
    mesh: HalfEdgeMesh,
    twisted: readonly Face[],
    copyOf: (v: Vertex) => Vertex | undefined,
    twist?: WallTwist,
    t = 0,
): { thinnest: number; thickest: number; refit: true } | null {
    let thinnest = Infinity, thickest = -Infinity;
    const take = (x: number): void => { thinnest = Math.min(thinnest, x); thickest = Math.max(thickest, x); };
    for (const face of twisted) {
        const s = face.surface;
        if (twist && s.kind === 'ruled' && mesh.getFaceHalfEdges(face, 'outer').some((h) => h.curve.type === 'arc')) {
            railThickness(s.railA, s.railB, copyOf, twist, t, take);
            continue;
        }
        const loop = mesh.getFaceVertices(face, 'outer');
        if (loop.length !== 4) continue;
        const c = loop.map((v) => copyOf(v)?.position);
        if (c.some((p) => !p)) continue;
        const p = loop.map((v) => v.position);
        const bilinear = (q: readonly Vector3[], u: number, v: number): Vector3 => new Vector3()
            .addScaledVector(q[0], (1 - u) * (1 - v)).addScaledVector(q[1], u * (1 - v))
            .addScaledVector(q[2], u * v).addScaledVector(q[3], (1 - u) * v);
        // The face's own normal at (u, v): S_u × S_v of the bilinear patch.
        const e01 = p[1].clone().sub(p[0]), e32 = p[2].clone().sub(p[3]);
        const e03 = p[3].clone().sub(p[0]), e12 = p[2].clone().sub(p[1]);
        for (let i = 0; i < GRID; i++) {
            for (let j = 0; j < GRID; j++) {
                const u = i / (GRID - 1), v = j / (GRID - 1);
                const su = e01.clone().multiplyScalar(1 - v).addScaledVector(e32, v);
                const sv = e03.clone().multiplyScalar(1 - u).addScaledVector(e12, u);
                const n = su.cross(sv);
                if (!(n.lengthSq() > 0)) continue;
                n.normalize();
                take(Math.abs(bilinear(c as Vector3[], u, v).sub(bilinear(p, u, v)).dot(n)));
            }
        }
    }
    return Number.isFinite(thinnest) ? { thinnest, thickest, refit: true } : null;
}

/**
 * Feed `take` the wall's thickness at a grid over the ruled face between
 * rails `a` and `b` (its point `(1 − v)·A(u) + v·B(1 − u)`, the rails
 * walked as their half-edges run): the gap to the copy's matching point,
 * along the face's normal there.
 */
function railThickness(
    a: HalfEdge, b: HalfEdge, copyOf: (v: Vertex) => Vertex | undefined, twist: WallTwist, t: number, take: (x: number) => void,
): void {
    const ends = (h: HalfEdge): [Vector3, Vector3] | null => {
        const p = copyOf(h.twin!.vertex)?.position, q = copyOf(h.vertex)?.position;
        return p && q ? [p, q] : null;
    };
    const ca = ends(a), cb = ends(b);
    if (!ca || !cb) return;
    const at = (u: number, v: number): Vector3 =>
        sampleHalfEdgeAtParameters(a, [u])[0].lerp(sampleHalfEdgeAtParameters(b, [1 - u])[0], v);
    const copyAt = (u: number, v: number): Vector3 =>
        copyRailAt(twist, a, ca[0], ca[1], t, u).lerp(copyRailAt(twist, b, cb[0], cb[1], t, 1 - u), v);
    const h = TWIST_NORMAL_STEP;
    for (let i = 0; i < GRID; i++) {
        for (let j = 0; j < GRID; j++) {
            const u = i / (GRID - 1), v = j / (GRID - 1);
            const du = at(Math.min(1, u + h), v).sub(at(Math.max(0, u - h), v));
            const dv = at(u, Math.min(1, v + h)).sub(at(u, Math.max(0, v - h)));
            const n = du.cross(dv);
            if (!(n.lengthSq() > 0)) continue;
            take(Math.abs(copyAt(u, v).sub(at(u, v)).dot(n.normalize())));
        }
    }
}

/** A point of the bilinear patch through `p` (corners in loop order) and its two partials. */
function bilinear(p: readonly Vector3[], u: number, w: number): { at: Vector3; du: Vector3; dw: Vector3 } {
    const at = new Vector3()
        .addScaledVector(p[0], (1 - u) * (1 - w)).addScaledVector(p[1], u * (1 - w))
        .addScaledVector(p[2], u * w).addScaledVector(p[3], (1 - u) * w);
    const du = p[1].clone().sub(p[0]).multiplyScalar(1 - w).addScaledVector(p[2].clone().sub(p[3]), w);
    const dw = p[3].clone().sub(p[0]).multiplyScalar(1 - u).addScaledVector(p[2].clone().sub(p[1]), u);
    return { at, du, dw };
}

/**
 * A face as a patch over the unit square: a ruled quad as the face
 * between its rails (`(1 − w)·A(u) + w·B(1 − u)`, its rails walked as
 * their half-edges run), any other quad the bilinear patch through its
 * corners. Each point comes with its two partials.
 */
interface Patch {
    at(u: number, w: number): { at: Vector3; du: Vector3; dw: Vector3 };
    /** Whether `u` stays in `[0, 1]` (a rail is read only along itself); `w` runs on past the rails along the rulings. */
    readonly railBound: boolean;
}

/** The point at `u` along `he` (0 at its start), its curve and ends as they are now. */
function railNow(he: HalfEdge): (u: number) => Vector3 {
    const from = he.twin!.vertex.position.clone(), to = he.vertex.position.clone();
    if (he.curve.type !== 'arc') return (u) => from.clone().lerp(to, u);
    const arc = { ...he.curve, center: he.curve.center.clone(), normal: he.curve.normal.clone(), refAxis: he.curve.refAxis.clone() };
    const start = pointOnArc(arc, 0);
    const forward = start.distanceTo(from) <= start.distanceTo(to);
    return (u) => pointOnArc(arc, forward ? u : 1 - u);
}

/** `face` as a {@link Patch}; `null` when it is no quad. */
function patchOf(mesh: HalfEdgeMesh, face: Face): Patch | null {
    const s = face.surface;
    if (s.kind === 'ruled' && s.railA.curve.type !== 'line' || s.kind === 'ruled' && s.railB.curve.type !== 'line') {
        // Read off the rails as they are now: the build goes on to change the mesh.
        const a = railNow(s.railA), b = railNow(s.railB);
        const point = (u: number, w: number): Vector3 => a(u).lerp(b(1 - u), w);
        const h = TWIST_NORMAL_STEP;
        return {
            railBound: true,
            at: (u, w) => {
                const u0 = Math.max(0, u - h), u1 = Math.min(1, u + h), w0 = w - h, w1 = w + h;
                return {
                    at: point(u, w),
                    du: point(u1, w).sub(point(u0, w)).divideScalar(u1 - u0),
                    dw: point(u, w1).sub(point(u, w0)).divideScalar(w1 - w0),
                };
            },
        };
    }
    const q = mesh.getFaceVertices(face, 'outer').map((v) => v.position.clone());
    return q.length === 4 ? { railBound: false, at: (u, w) => bilinear(q, u, w) } : null;
}

/** The point of `patch` nearest `p`: the nearest of a grid, then Gauss–Newton (`u` kept on the rails when they bound it). */
function nearestOn(patch: Patch, p: Vector3): { u: number; w: number; at: Vector3; du: Vector3; dw: Vector3 } {
    // The grid runs half the face on past each ruling end too: a wall's end lands on the face extended.
    let u = 0.5, w = 0.5, best = Infinity;
    for (let i = 0; i < GRID; i++) {
        for (let j = 0; j < 2 * GRID - 1; j++) {
            const x = i / (GRID - 1), y = j / (GRID - 1) - 0.5;
            const d = patch.at(x, y).at.distanceToSquared(p);
            if (d < best) { best = d; u = x; w = y; }
        }
    }
    for (let it = 0; it < 20; it++) {
        const f = patch.at(u, w);
        const e = p.clone().sub(f.at);
        const a11 = f.du.dot(f.du), a12 = f.du.dot(f.dw), a22 = f.dw.dot(f.dw);
        const b1 = f.du.dot(e), b2 = f.dw.dot(e);
        const det = a11 * a22 - a12 * a12;
        if (!(det > 0)) break;
        const nu = u + (b1 * a22 - b2 * a12) / det;
        // Past the end of a rail: hold `u` there and step along the ruling alone.
        if (patch.railBound && (nu < 0 || nu > 1)) { u = Math.min(1, Math.max(0, nu)); w += b2 / a22; continue; }
        u = nu;
        w += (b2 * a11 - b1 * a12) / det;
    }
    return { u, w, ...patch.at(u, w) };
}

/**
 * A wall that ends flush with an unselected twisted or arc-railed quad (a
 * box opened at its twisted top, its walls thickened; one twisted face of
 * a slab whose arcs run along the faces beside it). The quad gives the
 * plane solve its tangent plane at each corner the wall's end reaches;
 * each such corner of the copy is then landed on the quad itself, along
 * the line its other planes leave it (`land`). The end of the wall there
 * runs through those corners, all on the quad; how far it strays from the
 * quad between them is measured (`gap`) and stated.
 * @internal
 */
export class FlushTwists {
    private readonly patches = new Map<Face, Patch>();
    private readonly normals = new Map<Face, Map<Vertex, Vector3>>();
    /** The tangent plane given to a corner's solve, by its object. */
    private readonly given = new Map<PlaneRate, Face>();
    /** Per landed corner: the quad it lands on and the other planes it keeps. */
    private readonly lands = new Map<Vertex, { face: Face; planes: PlaneRate[] }>();
    private readonly edges = new Map<HalfEdge, Face>();
    private readonly mesh: HalfEdgeMesh;
    constructor(mesh: HalfEdgeMesh) { this.mesh = mesh; }

    get any(): boolean { return this.patches.size > 0; }

    /** The tangent plane at `v` of `other`, a twisted or arc-railed quad beside the boundary edge `he`; `null` when `other` is not one. */
    planesAt(he: HalfEdge, other: Face, v: Vertex): PlaneRate[] | null {
        if (!this.normals.has(other)) {
            const patch = isRefitFace(this.mesh, other) ? patchOf(this.mesh, other) : null;
            if (!patch) return null;
            this.normals.set(other, cornerNormals(this.mesh, other)!);
            this.patches.set(other, patch);
        }
        const n = this.normals.get(other)!.get(v);
        if (!n) return null;
        this.edges.set(he, other);
        const plane = { normal: n, rate: 0 };
        this.given.set(plane, other);
        return [plane];
    }

    /** Record the planes `v`'s copy was solved in; it lands when exactly one such quad and two other planes hold it. */
    note(v: Vertex, planes: readonly PlaneRate[]): void {
        const faces = new Set(planes.filter((p) => this.given.has(p)).map((p) => this.given.get(p)!));
        if (faces.size !== 1) return;
        const rest = planes.filter((p) => !this.given.has(p));
        if (rest.length >= 2) this.lands.set(v, { face: [...faces][0], planes: rest });
    }

    /** `p`, the copy of `v` at `distance` on its tangent plane, landed on the quad; `p` when it cannot be. */
    land(v: Vertex, p: Vector3, distance: number, copy: (at: Vector3) => Vertex): Vertex {
        const job = this.lands.get(v);
        if (!job) return copy(p);
        const patch = this.patches.get(job.face)!;
        // Two independent planes of the rest: the line the corner slides along.
        const [a] = job.planes;
        const b = job.planes.find((x) => new Vector3().crossVectors(a.normal, x.normal).lengthSq() > UNIT_ZERO);
        if (!b) return copy(p);
        const c = (x: PlaneRate) => x.normal.dot(v.position) + x.rate * distance;
        let { u, w } = nearestOn(patch, p);
        for (let i = 0; i < 30; i++) {
            const s = patch.at(u, w);
            const fa = a.normal.dot(s.at) - c(a), fb = b.normal.dot(s.at) - c(b);
            const j11 = a.normal.dot(s.du), j12 = a.normal.dot(s.dw), j21 = b.normal.dot(s.du), j22 = b.normal.dot(s.dw);
            const det = j11 * j22 - j12 * j21;
            if (!(Math.abs(det) > 0)) return copy(p);
            u -= (fa * j22 - fb * j12) / det;
            w -= (fb * j11 - fa * j21) / det;
        }
        const on = patch.at(u, w).at;
        const off = job.planes.reduce((m, x) => Math.max(m, Math.abs(x.normal.dot(on) - c(x))), 0);
        // Converged, on every plane it keeps, and near where the solve put it.
        if (!(off <= RESOLUTION_REL * (1 + Math.abs(distance) + on.length())) || on.distanceTo(p) > Math.abs(distance)) return copy(p);
        return copy(on);
    }

    /**
     * How far the wall's ends beside the quads stray from them: at a grid
     * of points on each rim (`rims[i]` built on `boundary[i]`), the
     * distance to its quad, as `endGap`. Empty when nothing strays past a
     * millionth of the quad's size.
     */
    gap(rims: readonly Face[], boundary: readonly HalfEdge[]): { endGap?: number } {
        let worst = 0, stated = false;
        boundary.forEach((he, i) => {
            const face = this.edges.get(he);
            const rim = rims[i] ? patchOf(this.mesh, rims[i]) : null;
            if (!face || !rim) return;
            const patch = this.patches.get(face)!;
            const size = patch.at(0, 0).at.distanceTo(patch.at(1, 1).at) + patch.at(1, 0).at.distanceTo(patch.at(0, 1).at);
            let here = 0;
            for (let s = 0; s < GRID; s++) {
                for (let t = 0; t < GRID; t++) {
                    const point = rim.at(s / (GRID - 1), t / (GRID - 1)).at;
                    here = Math.max(here, nearestOn(patch, point).at.distanceTo(point));
                }
            }
            if (here > APPROXIMATION_REL * size) stated = true;
            worst = Math.max(worst, here);
        });
        return stated ? { endGap: worst } : {};
    }
}

/**
 * `min` and `max` narrowed to where a re-fitted face's copy turns over.
 * Its corners move at rates that differ in direction, so an edge can turn
 * over without shrinking to nothing, which the edge limits read: its chord
 * `Δo + t·Δw` (`Δo` the edge's, `Δw` its ends' rates apart) is square to
 * `Δo` at `t = −|Δo|² / (Δo·Δw)`. And an arc's copy, through the copies of
 * its ends and of its midpoint, runs the long way round once the midpoint's
 * copy leaves the stretch between the ends' (`(M − P)·(Q − P)` reaches zero
 * at either end `P`). Past either the copy is inside out (fuzz hunt
 * a039bd23a4).
 * @internal
 */
export function withRefitTurnLimits(
    mesh: HalfEdgeMesh,
    twist: WallTwist,
    rateOf: (v: Vertex) => Vector3 | undefined,
    limits: { min: PlaneMoveLimit | null; max: PlaneMoveLimit | null },
): { min: PlaneMoveLimit | null; max: PlaneMoveLimit | null } {
    let { min, max } = limits;
    const consider = (t: number, face: Face, a: Vertex, b: Vertex): void => {
        if (!Number.isFinite(t) || t === 0) return;
        const limit: PlaneMoveLimit = { t, reason: 'face-inverts', faceIds: [face.id], vertexIds: [a.id, b.id] };
        if (t > 0 && (!max || t < max.t)) max = limit;
        if (t < 0 && (!min || t > min.t)) min = limit;
    };
    for (const face of twist.faces) {
        for (const he of mesh.getFaceHalfEdges(face, 'outer')) {
            const a = he.twin!.vertex, b = he.vertex;
            const ra = rateOf(a), rb = rateOf(b);
            if (!ra || !rb) continue;
            const dO = b.position.clone().sub(a.position);
            const along = dO.dot(rb.clone().sub(ra));
            if (along !== 0) consider(-dO.lengthSq() / along, face, a, b);
            const mid = he.curve.type === 'arc' ? twist.midOf(he) : undefined;
            if (!mid) continue;
            for (const [p, rp, q, rq] of [[a, ra, b, rb], [b, rb, a, ra]] as const) {
                const u0 = mid.at.clone().sub(p.position), ur = mid.rate.clone().sub(rp);
                const v0 = q.position.clone().sub(p.position), vr = rq.clone().sub(rp);
                for (const t of quadraticRoots(ur.dot(vr), u0.dot(vr) + ur.dot(v0), u0.dot(v0))) consider(t, face, a, b);
            }
        }
    }
    return { min, max };
}
