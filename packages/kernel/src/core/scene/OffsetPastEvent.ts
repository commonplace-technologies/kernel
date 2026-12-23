/**
 * A flat face pushed past the first event of its slide (an edge beside it
 * shrinking to nothing, the face meeting another part of its solid) where a
 * face beside it leans off it. Owner decision 2026-12-23: the push keeps
 * going, every face beside it holding its plane, and a face that shrinks to
 * nothing goes away.
 *
 * The slide is linear in the distance: each corner of the face runs along
 * the line where its two side planes meet. Carried on past the event, the
 * corners give the face's far outline, and the solid the face sweeps is the
 * frustum between the face and that outline, its sides in the side planes.
 * Pushed in, that frustum is carved out of the solid; pulled out, it is
 * grown on. Up to the event it is the slide's own solid, so carrying on has
 * no jump. A face beside that the frustum swallows whole (a chamfer the
 * face passes) goes away with it, and where the face beyond it runs across
 * the face, that face bounds the face from there on, so the plane gone must
 * not come back: where the result has a face in that plane inside the
 * frustum, the frustum ran on through solid the face's true path leaves
 * alone, and the push is refused as before.
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { planeMoveVertexAt, type PlaneMovePlan } from '../half-edge/PlaneResolve';
import { hasCurvedFace } from '../half-edge/ExactCarve';
import { facesAround } from './RuledStanding';
import { TOLERANCES } from '../math/KernelTolerances';
import { hypot2 } from '../math/hypot';

/** The frustum's linear tolerance: the planarity band at the size of the model around it. */
function linearTolerance(f: SlideFrustum): number {
    return TOLERANCES.facePlanarity * Math.max(1, ...f.near.map((p) => p.length()), ...f.far.map((p) => p.length()));
}

/** A plane `n · p = d`, `n` of unit length. */
interface Plane { readonly n: Vector3; readonly d: number }

/**
 * The frustum a flat face sweeps on its slide carried `reach` past its
 * first event: `near` its corners in loop order, `far` where the slide
 * takes each, `normal` its outward normal (`reach` signed along it), and
 * the planes of the faces beside it that the frustum swallows.
 * @internal
 */
export interface SlideFrustum {
    readonly near: readonly Vector3[];
    readonly far: readonly Vector3[];
    readonly normal: Vector3;
    readonly reach: number;
    readonly gone: readonly Plane[];
}

/**
 * The frustum `face` sweeps on its slide (`plan`) carried `distance` on,
 * or `null` where the frustum is no solid or not the slide's: a solid with
 * a curved face (its carve is exact, not composed), a face with holes or a
 * curved edge, a corner that does not slide on a straight line, a corner
 * the plan splits, or a far outline that crosses itself or turns over (an
 * edge of the face itself shrank through nothing).
 * @internal
 */
export function slideFrustum(mesh: HalfEdgeMesh, face: Face, plan: PlaneMovePlan, distance: number): SlideFrustum | null {
    if (face.innerLoops.length > 0 || plan.splits.length > 0 || hasCurvedFace(mesh)) return null;
    const normal = flatFaceNormal(mesh, face)?.normalize();
    if (!normal) return null;
    const edges = mesh.getFaceHalfEdges(face, 'outer');
    if (edges.length < 3 || edges.some((h) => h.curve && h.curve.type !== 'line')) return null;
    const moves = new Map(plan.vertices.map((m) => [m.vertex, m]));
    const near: Vector3[] = [], far: Vector3[] = [];
    for (const h of edges) {
        const m = moves.get(h.vertex);
        if (!m || m.path) return null;
        near.push(h.vertex.position.clone());
        far.push(planeMoveVertexAt(m, distance).clone());
    }
    if (!outlineKeepsItsTurn(near, far, normal)) return null;
    const frustum = { near, far, normal, reach: distance, gone: [] as Plane[] };
    const corners = edges.map((h) => h.vertex);
    const beside = facesAround(corners);
    for (const f of beside) {
        if (f === face) continue;
        const n = flatFaceNormal(mesh, f)?.normalize();
        const ring = mesh.getFaceVertices(f, 'outer');
        if (!n || !ring.every((v) => insideFrustum(frustum, v.position))) continue;
        // Gone, the face beyond it takes its place beside the face. One parallel to the face (the
        // low top past a step) bounds nothing: the face meets that part of its solid, and the
        // frustum's side goes on in the plane it had, as a square wall does. One across it (the
        // top past a chamfer) bounds it from there on: the plane gone must not come back.
        const beyond = mesh.getFaceHalfEdges(f, 'outer').map((h) => h.twin?.face).filter((g): g is Face => !!g && !beside.has(g));
        if (beyond.every((g) => {
            const m = flatFaceNormal(mesh, g)?.normalize();
            return !!m && Math.abs(m.dot(normal)) >= TOLERANCES.coplanarNormalDot;
        })) continue;
        frustum.gone.push({ n, d: n.dot(ring[0].position) });
    }
    return frustum;
}

/** The frustum's outline `t` of the way from the face to its far end. */
function outlineAt(f: SlideFrustum, t: number): Vector3[] {
    return f.near.map((p, i) => p.clone().lerp(f.far[i], t));
}

/** Whether `p` is inside the frustum or on its boundary, to the linear tolerance. */
function insideFrustum(f: SlideFrustum, p: Vector3): boolean {
    const tol = linearTolerance(f);
    const along = p.clone().sub(f.near[0]).dot(f.normal);
    const t = along / f.reach;
    if (t < -tol / Math.abs(f.reach) || t > 1 + tol / Math.abs(f.reach)) return false;
    const ring = outlineAt(f, Math.min(1, Math.max(0, t)));
    const [u, w] = planeFrame(f.normal);
    const q = [p.dot(u), p.dot(w)] as const;
    const pts = ring.map((r) => [r.dot(u), r.dot(w)] as const);
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const [a, b] = [pts[i], pts[j]];
        if (distanceToSegment(q, a, b) <= tol) return true;
        if ((a[1] > q[1]) !== (b[1] > q[1]) && q[0] < ((b[0] - a[0]) * (q[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
    }
    return inside;
}

/**
 * Whether the carve by the frustum left no face in the plane of a face it
 * swallowed, inside it: the face went away, as its slide takes it.
 * @internal
 */
export function frustumCarveKeepsGoneFacesGone(f: SlideFrustum, carved: HalfEdgeMesh): boolean {
    if (f.gone.length === 0) return true;
    const tol = linearTolerance(f);
    for (const face of carved.faces.values()) {
        const n = flatFaceNormal(carved, face)?.normalize();
        if (!n) continue;
        const ring = carved.getFaceVertices(face, 'outer').map((v) => v.position);
        const middle = ring.reduce((s, p) => s.add(p), new Vector3()).divideScalar(ring.length);
        for (const g of f.gone) {
            if (Math.abs(Math.abs(n.dot(g.n)) - 1) > 1 - TOLERANCES.coplanarNormalDot) continue;
            if (ring.some((p) => Math.abs(g.n.dot(p) - g.d) > tol)) continue;
            if (insideFrustum(f, middle)) return false;
        }
    }
    return true;
}

/**
 * Put each of `vertices` that stands about `travel` along the face's
 * normal from the frustum's face onto the frustum's outline at that depth
 * (`travel` may run past `reach`: a cutter that comes out past a far wall).
 * The straight prism swept from the face becomes the frustum.
 * @internal
 */
export function placeOnFrustum(f: SlideFrustum, vertices: Iterable<Vertex>, travel: number): void {
    const straight = f.near.map((c) => c.clone().addScaledVector(f.normal, travel));
    const ring = outlineAt(f, travel / f.reach);
    for (const v of vertices) {
        if (!(Math.abs(v.position.clone().sub(f.near[0]).dot(f.normal)) > Math.abs(travel) / 2)) continue;
        let best = 0;
        for (let i = 1; i < straight.length; i++) if (straight[i].distanceToSquared(v.position) < straight[best].distanceToSquared(v.position)) best = i;
        v.position.copy(ring[best]);
    }
}

/** Two unit vectors across `n`. */
function planeFrame(n: Vector3): [Vector3, Vector3] {
    const u = Math.abs(n.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
    u.addScaledVector(n, -u.dot(n)).normalize();
    return [u, n.clone().cross(u)];
}

type P = readonly [number, number];

/** Whether `far`, seen along `n`, is a simple polygon turning the same way as `near`. */
function outlineKeepsItsTurn(near: readonly Vector3[], far: readonly Vector3[], n: Vector3): boolean {
    const [u, w] = planeFrame(n);
    const flat = (ps: readonly Vector3[]): P[] => ps.map((p) => [p.dot(u), p.dot(w)] as const);
    const area = (ps: readonly P[]) => ps.reduce((s, [x, y], i) => s + x * ps[(i + 1) % ps.length][1] - ps[(i + 1) % ps.length][0] * y, 0) / 2;
    const [a, b] = [flat(near), flat(far)];
    const [an, bn] = [area(a), area(b)];
    const tol = TOLERANCES.facePlanarity * Math.max(1, ...near.map((p) => p.length()));
    if (Math.sign(an) !== Math.sign(bn) || Math.abs(bn) <= tol * tol) return false;
    const k = b.length;
    for (let i = 0; i < k; i++) {
        if (hypot2(b[(i + 1) % k][0] - b[i][0], b[(i + 1) % k][1] - b[i][1]) <= tol) return false;
        for (let j = i + 2; j < k; j++) {
            if (i === 0 && j === k - 1) continue;
            if (segmentsMeet(b[i], b[(i + 1) % k], b[j], b[(j + 1) % k])) return false;
        }
    }
    return true;
}

function segmentsMeet(p: P, q: P, r: P, s: P): boolean {
    const o = (a: P, b: P, c: P) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    return o(r, s, p) * o(r, s, q) <= 0 && o(p, q, r) * o(p, q, s) <= 0;
}

function distanceToSegment(q: P, a: P, b: P): number {
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const len = dx * dx + dy * dy;
    const t = len > 0 ? Math.min(1, Math.max(0, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / len)) : 0;
    return hypot2(q[0] - a[0] - t * dx, q[1] - a[1] - t * dy);
}
