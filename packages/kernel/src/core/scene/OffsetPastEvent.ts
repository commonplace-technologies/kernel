/**
 * A flat face pushed past the first event of its slide (an edge beside it
 * shrinking to nothing, an edge of the face itself shrinking to nothing, the
 * face meeting another part of its solid) where a face beside it leans off
 * it. Owner decision 2026-12-23: the push keeps going, every face beside it
 * holding its plane, and a face that shrinks to nothing goes away.
 *
 * Each corner of the face runs along the line where its two side planes
 * meet. Where an edge of the face shrinks to nothing, its two corners meet,
 * and the one corner left runs on along the line where the planes of the
 * edges either side meet (the face's outline moves as a wavefront, its edge
 * events taken in turn, as in a weighted straight skeleton). The solid the
 * face sweeps is the stack of frustums between those outlines, each side in
 * a side plane. Pushed in, it is carved out of the solid; pulled out, it is
 * grown on. Up to the first event it is the slide's own solid, so carrying
 * on has no jump.
 *
 * A face beside that the frustums swallow whole (a chamfer the face passes)
 * goes away with them, and where the face beyond it runs across the face,
 * that face bounds the face from there on, so the plane gone must not come
 * back: where the result has a face in that plane inside the frustums, they
 * ran on through solid the face's true path leaves alone, and the push is
 * refused as before. So too where a corner of the outline would run through
 * an edge of it (a split event), which the stack does not follow.
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import { HalfEdgeMesh as Mesh } from '../half-edge/HalfEdgeMesh';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { type PlaneMovePlan } from '../half-edge/PlaneResolve';
import { hasCurvedFace } from '../half-edge/ExactCarve';
import { addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import '../half-edge/CurvedSurfaceBuilders'; // registers the extrude this stacks layers with
import { contractEdge } from '../half-edge/SeamStubContract';
import { facesAround } from './RuledStanding';
import { TOLERANCES } from '../math/KernelTolerances';
import { hypot2 } from '../math/hypot';

/** A plane `n · p = d`, `n` of unit length. */
interface Plane { readonly n: Vector3; readonly d: number }

/** One frustum of the stack: the outline at signed distance `t0` and where its corners are at `t1`. */
interface Layer { readonly t0: number; readonly t1: number; readonly near: readonly Vector3[]; readonly far: readonly Vector3[] }

/**
 * The solid a flat face sweeps on its slide carried on past its first
 * event: its corners in loop order, the plane beside each edge (edge `i`
 * ends at corner `i`), its outward normal, the signed distance `reach`
 * (along the normal), the frustums to `reach`, and the planes of the faces
 * beside it that the frustums swallow and that must not come back.
 * @internal
 */
export interface SlideFrustum {
    readonly corners: readonly Vector3[];
    readonly rates: readonly Vector3[];
    readonly sides: readonly Plane[];
    readonly normal: Vector3;
    readonly reach: number;
    readonly layers: readonly Layer[];
    readonly gone: readonly Plane[];
    readonly tol: number;
}

/**
 * The stack of frustums `face` sweeps on its slide (`plan`) carried
 * `distance` on, or `null` where it is no solid or not the slide's: a
 * solid with a curved face (its carve is exact, not composed), a face with
 * holes or a curved edge, a side that is not flat, a corner that does not
 * slide on a straight line, a corner the plan splits, or an outline that
 * runs through itself or shrinks to nothing.
 * @internal
 */
export function slideFrustum(mesh: HalfEdgeMesh, face: Face, plan: PlaneMovePlan, distance: number): SlideFrustum | null {
    if (face.innerLoops.length > 0 || plan.splits.length > 0 || hasCurvedFace(mesh)) return null;
    const normal = flatFaceNormal(mesh, face)?.normalize();
    if (!normal) return null;
    const edges = mesh.getFaceHalfEdges(face, 'outer');
    if (edges.length < 3 || edges.some((h) => h.curve && h.curve.type !== 'line')) return null;
    const moves = new Map(plan.vertices.map((m) => [m.vertex, m]));
    const corners: Vector3[] = [], rates: Vector3[] = [], sides: Plane[] = [];
    for (const h of edges) {
        const m = moves.get(h.vertex);
        const beside = h.twin?.face;
        const n = beside ? flatFaceNormal(mesh, beside)?.normalize() : null;
        if (!m || m.path || !n) return null;
        corners.push(h.vertex.position.clone());
        rates.push(m.rate.clone());
        sides.push({ n, d: n.dot(h.vertex.position) });
    }
    const tol = TOLERANCES.facePlanarity * Math.max(1, ...corners.map((p) => p.length()), Math.abs(distance));
    const base = { corners, rates, sides, normal, reach: distance, tol };
    const layers = frustumLayers(base, distance);
    if (!layers) return null;
    const frustum = { ...base, layers, gone: [] as Plane[] };
    const beside = facesAround(edges.map((h) => h.vertex));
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

type Wavefront = Pick<SlideFrustum, 'corners' | 'rates' | 'sides' | 'normal' | 'tol'>;

/**
 * The frustums from the face to signed distance `travel`, each edge event
 * (an edge shrinking to nothing) ending one; `null` where the outline runs
 * through itself, shrinks below a triangle, or its two sides at a corner
 * left meet in no line across the face.
 */
function frustumLayers(w: Wavefront, travel: number): Layer[] | null {
    const rs = w.rates.map((r) => r.clone());
    let ps = w.corners.map((p) => p.clone()), sides = [...w.sides];
    const layers: Layer[] = [];
    let t = 0;
    const dir = Math.sign(travel);
    for (let guard = 0; guard <= w.corners.length; guard++) {
        // The first edge to shrink to nothing: edge i ends at corner i, starts at corner i − 1.
        let first = Infinity, which = -1;
        for (let i = 0; i < ps.length; i++) {
            const j = (i - 1 + ps.length) % ps.length;
            const dp = ps[i].clone().sub(ps[j]), dr = rs[i].clone().sub(rs[j]);
            const rr = dr.lengthSq();
            if (rr === 0) continue;
            const s = -dp.dot(dr) / rr;
            if (!(s * dir > -w.tol) || dp.clone().addScaledVector(dr, s).length() > w.tol) continue;
            if (Math.abs(s) < first) [first, which] = [Math.abs(s), i];
        }
        const step = Math.max(0, Math.min(first, Math.abs(travel - t)));
        const at = ps.map((p, i) => p.clone().addScaledVector(rs[i], dir * step));
        // Two edges gone at one distance: the second takes no layer of its own.
        if (step > w.tol || layers.length === 0) layers.push({ t0: t, t1: t + dir * step, near: ps, far: at.map((p) => p.clone()) });
        if (!outlineKeepsItsTurn(w.corners, dropCoincident(at, w.tol), w.normal, w.tol)) return null;
        t += dir * step;
        if (which < 0 || Math.abs(travel - t) <= w.tol) return layers;
        // Corners which − 1 and which meet; the one left runs where the sides either side of the edge meet.
        const j = (which - 1 + ps.length) % ps.length;
        const [a, b] = [sides[j].n, sides[(which + 1) % ps.length].n];
        const line = a.clone().cross(b);
        const along = line.dot(w.normal);
        if (ps.length <= 3 || Math.abs(along) < TOLERANCES.planeResolveMinDet) return null;
        rs[j] = line.divideScalar(along);
        ps = at;
        ps.splice(which, 1); rs.splice(which, 1);
        sides = sides.filter((_, k) => k !== which);
        // Edge `which` is gone: corner j now ends edge j and starts edge which + 1 (now at index which).
    }
    return null;
}

/** `ps` with each corner that coincides with the one before it left out. */
function dropCoincident(ps: readonly Vector3[], tol: number): Vector3[] {
    return ps.filter((p, i) => p.distanceTo(ps[(i - 1 + ps.length) % ps.length]) > tol);
}

/** The outline at signed distance `t`. */
function outlineAt(f: SlideFrustum, t: number): Vector3[] {
    const layer = f.layers.find((l) => (t - l.t0) * Math.sign(f.reach) <= Math.abs(l.t1 - l.t0) + f.tol) ?? f.layers[f.layers.length - 1];
    const span = layer.t1 - layer.t0;
    const s = span === 0 ? 0 : (t - layer.t0) / span;
    return layer.near.map((p, i) => p.clone().lerp(layer.far[i], s));
}

/** Whether `p` is inside the frustums or on their boundary, to their tolerance. */
function insideFrustum(f: SlideFrustum, p: Vector3): boolean {
    const t = p.clone().sub(f.corners[0]).dot(f.normal);
    if ((t * Math.sign(f.reach)) < -f.tol || Math.abs(t) > Math.abs(f.reach) + f.tol) return false;
    const ring = outlineAt(f, Math.sign(f.reach) * Math.min(Math.abs(f.reach), Math.max(0, t * Math.sign(f.reach))));
    const [u, w] = planeFrame(f.normal);
    const q = [p.dot(u), p.dot(w)] as const;
    const pts = ring.map((r) => [r.dot(u), r.dot(w)] as const);
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const [a, b] = [pts[i], pts[j]];
        if (distanceToSegment(q, a, b) <= f.tol) return true;
        if ((a[1] > q[1]) !== (b[1] > q[1]) && q[0] < ((b[0] - a[0]) * (q[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
    }
    return inside;
}

/**
 * Whether the result left no face in the plane of a face the frustums
 * swallowed, inside them: the face went away, as its slide takes it.
 * @internal
 */
export function frustumCarveKeepsGoneFacesGone(f: SlideFrustum, result: HalfEdgeMesh): boolean {
    if (f.gone.length === 0) return true;
    for (const face of result.faces.values()) {
        const n = flatFaceNormal(result, face)?.normalize();
        if (!n) continue;
        const ring = result.getFaceVertices(face, 'outer').map((v) => v.position);
        const middle = ring.reduce((s, p) => s.add(p), new Vector3()).divideScalar(ring.length);
        for (const g of f.gone) {
            if (Math.abs(Math.abs(n.dot(g.n)) - 1) > 1 - TOLERANCES.coplanarNormalDot) continue;
            if (ring.some((p) => Math.abs(g.n.dot(p) - g.d) > f.tol)) continue;
            if (insideFrustum(f, middle)) return false;
        }
    }
    return true;
}

/**
 * The solid of the frustums carried to signed distance `travel` (past
 * `reach`: a cutter that comes out past a far wall), on its own; `null`
 * where it is no solid that far.
 * @internal
 */
export function frustumSolid(f: SlideFrustum, travel: number): HalfEdgeMesh | null {
    const layers = frustumLayers(f, travel);
    if (!layers) return null;
    const mesh = new Mesh();
    try {
        addPolygonPrismShell(mesh, f.corners, layers[0].t1);
        const cap = [...mesh.faces.values()].find((x) => mesh.getFaceVertices(x, 'outer').every((v) => Math.abs(v.position.clone().sub(f.corners[0]).dot(f.normal) - layers[0].t1) <= f.tol));
        if (!cap || !stackOn(mesh, cap, f, layers, true)) return null;
        return mesh;
    } catch {
        return null;
    }
}

/**
 * Grow the frustums on `face` of `mesh` (the face itself): each layer
 * extruded from the cap the one before left, its new corners put where the
 * slide takes them, and an edge shrunk to nothing contracted. `false`
 * where a step fails (the mesh then partly built: the caller restores it).
 * @internal
 */
export function growFrustum(mesh: HalfEdgeMesh, face: Face, f: SlideFrustum): boolean {
    try {
        return stackOn(mesh, face, f, f.layers, false);
    } catch {
        return false;
    }
}

/** The stack from `cap` on: the first layer already standing (`built`), or extruded from `cap`. */
function stackOn(mesh: HalfEdgeMesh, start: Face, f: SlideFrustum, layers: readonly Layer[], built: boolean): boolean {
    const before = new Set(built ? [] : mesh.faces.keys());
    let cap: Face | undefined = start;
    for (let i = 0; i < layers.length; i++) {
        const layer = layers[i];
        if (!cap) return false;
        let top: Vertex[];
        if (i === 0 && built) top = mesh.getFaceVertices(cap, 'outer');
        else {
            const made: { topFace?: Face } = {};
            top = mesh.extrudeFace(cap, Math.abs(layer.t1 - layer.t0), made);
            cap = made.topFace;
        }
        // Each new corner where the slide takes the corner it was swept from.
        const straight = layer.near.map((p) => p.clone().addScaledVector(f.normal, layer.t1 - layer.t0));
        for (const v of top) {
            let best = 0;
            for (let k = 1; k < straight.length; k++) if (straight[k].distanceToSquared(v.position) < straight[best].distanceToSquared(v.position)) best = k;
            v.position.copy(layer.far[best]);
        }
        if (i === layers.length - 1) break;
        if (!cap) return false;
        for (let again = true; again;) {
            again = false;
            for (const h of mesh.getFaceHalfEdges(cap, 'outer')) {
                const from = h.prev?.vertex;
                if (!from || from.position.distanceTo(h.vertex.position) > f.tol) continue;
                if (!contractEdge(mesh, h, from, h.vertex, 0)) return false;
                again = true;
                break;
            }
        }
    }
    // Every side lies in a side plane: a wall the extrude made ruled is flat (one an edge shrank away is a triangle).
    for (const x of mesh.faces.values()) {
        if (before.has(x.id)) continue;
        if (x.surface.kind === 'ruled') x.surface = { kind: 'planar' };
        mesh.reindexFace(x);
    }
    return true;
}

/** Two unit vectors across `n`. */
function planeFrame(n: Vector3): [Vector3, Vector3] {
    const u = Math.abs(n.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
    u.addScaledVector(n, -u.dot(n)).normalize();
    return [u, n.clone().cross(u)];
}

type P = readonly [number, number];

/** Whether `far`, seen along `n`, is a simple polygon turning the same way as `near`. */
function outlineKeepsItsTurn(near: readonly Vector3[], far: readonly Vector3[], n: Vector3, tol: number): boolean {
    if (far.length < 3) return false;
    const [u, w] = planeFrame(n);
    const flat = (ps: readonly Vector3[]): P[] => ps.map((p) => [p.dot(u), p.dot(w)] as const);
    const area = (ps: readonly P[]) => ps.reduce((s, [x, y], i) => s + x * ps[(i + 1) % ps.length][1] - ps[(i + 1) % ps.length][0] * y, 0) / 2;
    const [a, b] = [flat(near), flat(far)];
    const [an, bn] = [area(a), area(b)];
    if (Math.sign(an) !== Math.sign(bn) || Math.abs(bn) <= tol * tol) return false;
    const k = b.length;
    for (let i = 0; i < k; i++) {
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
