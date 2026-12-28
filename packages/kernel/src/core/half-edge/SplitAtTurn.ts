/**
 * A freeform face that folds back over itself along a push, split where it
 * turns: along the curve on which its normal is square to the push (the
 * silhouette seen along it). The solid the whole face sweeps would pass
 * through itself; the part that faces along the push sweeps a plain one,
 * and it is all the push adds or removes (what the part that leans back
 * sweeps lies in the solid on a push out, and outside it on a push in).
 *
 * The curve is no curve of the surface's own kind, so it is fitted, as an
 * imported edge is: its ends by bisection along the face's edges, then
 * followed by Newton–Raphson steps on `n(u, v) · dir = 0`, and written as
 * cubic Hermite pieces within the linear tolerance of it.
 * @internal
 */
import { Vector3 } from '../math/linear';
import { faceModel } from '../math/CurveSurfaceIntersection';
import { regionContains, type Region } from '../math/FaceTrimRegion';
import { gridNormal, gridScale, gridSurfaceEval, projectToGrid, type GridSurfaceValue } from '../math/GridSurface';
import { ANGULAR_RESOLUTION, PARAM_RESOLUTION } from '../math/tolerances/basis';
import { toleranceContext } from '../ToleranceContext';
import { sampleHalfEdgeAtParameters } from './EdgeTessellation';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { setEdgeCurve } from './RadialRingCore';

/** Samples of an edge a change of side is looked for between. */
const EDGE_SAMPLES = 32;
/** Steps the curve is followed in, across the surface's size. */
const STEPS_ACROSS = 128;
/** Steps after which a curve that has met no edge is given up. */
const MOST_STEPS = 4096;
/** Newton–Raphson steps onto the curve. */
const NEWTON = 12;
/** Points a fitted piece is checked at, between its ends. */
const CHECKS = 7;

interface OnTurn { p: Vector3; u: number; v: number }
interface Crossing extends OnTurn { h: HalfEdge; t: number }

/** `n · dir` over a surface, its gradient by central differences, and points put onto its zero. */
class Turn {
    private readonly du: number;
    private readonly dv: number;
    readonly scale: number;
    readonly g: GridSurfaceValue;
    readonly dir: Vector3;
    constructor(g: GridSurfaceValue, dir: Vector3) {
        this.g = g;
        this.dir = dir;
        const e = gridSurfaceEval(g);
        this.scale = gridScale(g);
        this.du = (e.u1 - e.u0) * ANGULAR_RESOLUTION;
        this.dv = (e.v1 - e.v0) * ANGULAR_RESOLUTION;
    }
    at(u: number, v: number): number { return gridNormal(this.g, u, v).dot(this.dir); }
    gradient(u: number, v: number): [number, number] {
        const { du, dv } = this;
        return [(this.at(u + du, v) - this.at(u - du, v)) / (2 * du), (this.at(u, v + dv) - this.at(u, v - dv)) / (2 * dv)];
    }
    point(u: number, v: number): Vector3 { return gridSurfaceEval(this.g).point(u, v); }
    /** The curve's unit tangent at `(u, v)`, in space and as `(du, dv)` for a unit of length. */
    tangent(u: number, v: number): { x: Vector3; u: number; v: number } | null {
        const [gu, gv] = this.gradient(u, v);
        const { su, sv } = gridSurfaceEval(this.g).partials(u, v);
        const x = su.clone().multiplyScalar(-gv).addScaledVector(sv, gu);
        const len = x.length();
        return len > 0 ? { x: x.divideScalar(len), u: -gv / len, v: gu / len } : null;
    }
    /** The point of the curve nearest `(u, v)` by Newton–Raphson, stepping square to the curve in space. */
    onto(u: number, v: number): OnTurn | null {
        for (let i = 0; i < NEWTON; i++) {
            const c = this.at(u, v);
            if (Math.abs(c) <= ANGULAR_RESOLUTION * ANGULAR_RESOLUTION) break;
            const t = this.tangent(u, v);
            if (!t) return null;
            // The step along the surface square to the curve: `w = a·S_u + b·S_v`, `w · x = 0`.
            const { su, sv } = gridSurfaceEval(this.g).partials(u, v);
            const a = sv.dot(t.x), b = -su.dot(t.x);
            const [gu, gv] = this.gradient(u, v);
            const slope = gu * a + gv * b;
            if (!(Math.abs(slope) > 0)) return null;
            u -= (c / slope) * a;
            v -= (c / slope) * b;
        }
        return Math.abs(this.at(u, v)) <= ANGULAR_RESOLUTION ? { p: this.point(u, v), u, v } : null;
    }
}

/** Where `loop` crosses the curve, by bisection along each edge. */
function crossings(turn: Turn, loop: readonly HalfEdge[]): Crossing[] {
    const out: Crossing[] = [];
    let seed: { u: number; v: number } | undefined;
    const read = (h: HalfEdge, t: number, from = seed) => {
        const p = sampleHalfEdgeAtParameters(h, [t])[0], q = projectToGrid(turn.g, p, from);
        return { p, u: q.u, v: q.v, c: turn.at(q.u, q.v) };
    };
    for (const h of loop) {
        let a = read(h, 0), ta = 0;
        for (let i = 1; i <= EDGE_SAMPLES; i++) {
            const tb = i / EDGE_SAMPLES, b = read(h, tb, a);
            if ((a.c > 0) !== (b.c > 0)) {
                let lo = ta, hi = tb, at = a;
                while (hi - lo > PARAM_RESOLUTION) {
                    const mid = (lo + hi) / 2, m = read(h, mid, at);
                    if ((m.c > 0) === (a.c > 0)) lo = mid; else hi = mid;
                    at = m;
                }
                out.push({ h, t: lo, p: at.p, u: at.u, v: at.v });
            }
            a = b; ta = tb; seed = b;
        }
    }
    return out;
}

/** The curve from crossing `from` across the face to the crossing it leaves by. */
function follow(turn: Turn, region: Region, from: Crossing, ends: ReadonlySet<Crossing>): { points: OnTurn[]; to: Crossing } | null {
    const step = turn.scale / STEPS_ACROSS;
    const start = turn.onto(from.u, from.v), t0 = start && turn.tangent(start.u, start.v);
    if (!start || !t0) return null;
    // Into the face: the side on which a short step stays in its region.
    const sides = [1, -1].filter((s) => {
        const q = turn.onto(start.u + s * t0.u * step / 8, start.v + s * t0.v * step / 8);
        return !!q && regionContains(region, q.u, q.v);
    });
    if (sides.length !== 1) return null;
    const points: OnTurn[] = [start];
    let along = t0.x.clone().multiplyScalar(sides[0]);
    for (let i = 0; i < MOST_STEPS; i++) {
        const at = points[points.length - 1], t = turn.tangent(at.u, at.v);
        if (!t) return null;
        const s = t.x.dot(along) < 0 ? -1 : 1;
        along = t.x.clone().multiplyScalar(s);
        const next = turn.onto(at.u + s * t.u * step, at.v + s * t.v * step);
        if (!next) return null;
        if (!regionContains(region, next.u, next.v)) {
            let to: Crossing | null = null;
            for (const c of ends) if (c !== from && at.p.distanceTo(c.p) <= 2 * step && (!to || at.p.distanceTo(c.p) < at.p.distanceTo(to.p))) to = c;
            const last = to && turn.onto(to.u, to.v);
            if (!to || !last) return null;
            if (at.p.distanceTo(last.p) < step / 8 && points.length > 1) points.pop();
            points.push(last);
            return { points, to };
        }
        points.push(next);
    }
    return null;
}

type Cubic = [Vector3, Vector3, Vector3, Vector3];
const cubicAt = (c: Cubic, t: number): Vector3 => {
    const s = 1 - t;
    return c[0].clone().multiplyScalar(s * s * s).addScaledVector(c[1], 3 * s * s * t).addScaledVector(c[2], 3 * s * t * t).addScaledVector(c[3], t * t * t);
};

/** `points` as cubic Hermite pieces within `tol` of the curve, the fewest halving finds; `null` if a single step of the curve is not met. */
function fit(turn: Turn, points: readonly OnTurn[], tol: number): Cubic[] | null {
    const length = [0];
    for (let i = 1; i < points.length; i++) length.push(length[i - 1] + points[i].p.distanceTo(points[i - 1].p));
    const tangentAt = (i: number): Vector3 | null => {
        const t = turn.tangent(points[i].u, points[i].v);
        const j = Math.min(points.length - 1, i + 1), k = j - 1;
        return t && t.x.multiplyScalar(t.x.dot(points[j].p.clone().sub(points[k].p)) < 0 ? -1 : 1);
    };
    const piece = (a: number, b: number): Cubic[] | null => {
        const ta = tangentAt(a), tb = tangentAt(b);
        if (!ta || !tb) return null;
        const k = (length[b] - length[a]) / 3;
        const c: Cubic = [points[a].p.clone(), points[a].p.clone().addScaledVector(ta, k), points[b].p.clone().addScaledVector(tb, -k), points[b].p.clone()];
        let near = points[a], ok = true;
        for (let i = 1; i <= CHECKS && ok; i++) {
            const p = cubicAt(c, i / (CHECKS + 1)), foot = projectToGrid(turn.g, p, near), q = turn.onto(foot.u, foot.v);
            ok = !!q && q.p.distanceTo(p) <= tol;
            if (q) near = q;
        }
        if (ok) return [c];
        if (b - a < 2) return null;
        const mid = (a + b) >> 1, first = piece(a, mid), second = first && piece(mid, b);
        return first && second ? [...first, ...second] : null;
    };
    return piece(0, points.length - 1);
}

/** The corner of the loop at a crossing: one within `tol` of it, or a new one on its edge. */
function cornerAt(mesh: HalfEdgeMesh, face: Face, p: Vector3, tol: number): Vertex | null {
    const loop = mesh.getFaceHalfEdges(face, 'outer');
    for (const h of loop) if (h.vertex.position.distanceTo(p) <= tol) return h.vertex;
    let best: HalfEdge | null = null, least = Infinity;
    for (const h of loop) {
        const pts = sampleHalfEdgeAtParameters(h, Array.from({ length: EDGE_SAMPLES + 1 }, (_, i) => i / EDGE_SAMPLES));
        for (let i = 0; i < EDGE_SAMPLES; i++) {
            const ab = pts[i + 1].clone().sub(pts[i]), len = ab.lengthSq();
            const t = len > 0 ? Math.min(1, Math.max(0, p.clone().sub(pts[i]).dot(ab) / len)) : 0;
            const d = p.distanceTo(pts[i].clone().addScaledVector(ab, t));
            if (d < least) { least = d; best = h; }
        }
    }
    return best ? mesh.splitEdge(best, p) : null;
}

/**
 * Split trimmed-patch `face` along the curve on which it turns away from
 * `dir`; returns the one part that faces along `dir`, or `null` where the
 * curve is not followed, or more than one part faces that way (the mesh may
 * then be part split: the caller restores it).
 * @internal
 */
export function splitAtTurn(mesh: HalfEdgeMesh, face: Face, dir: Vector3): Face | null {
    const s = face.surface;
    if (s.kind !== 'trimmed-patch' || face.innerLoops.length > 0) return null;
    const model = faceModel(face, { faces: mesh.faces });
    if (typeof model === 'string') return null;
    const turn = new Turn(s.patch, dir), tol = toleranceContext.linear;
    const open = new Set(crossings(turn, mesh.getFaceHalfEdges(face, 'outer')));
    if (open.size === 0 || open.size % 2 !== 0) return null;
    const curves: Array<{ from: Crossing; to: Crossing; pieces: Cubic[] }> = [];
    while (open.size > 0) {
        const from = open.values().next().value as Crossing;
        const run = follow(turn, model.region, from, open);
        const pieces = run && fit(turn, run.points, tol);
        if (!run || !pieces) return null;
        open.delete(from);
        open.delete(run.to);
        curves.push({ from, to: run.to, pieces });
    }
    const parts = new Set<Face>([face]);
    for (const { from, to, pieces } of curves) {
        // The face of the parts so far that both ends lie on.
        const host = [...parts].find((f) => { const l = mesh.getFaceHalfEdges(f, 'outer'); return l.some((h) => onEdge(h, from.p, tol)) && l.some((h) => onEdge(h, to.p, tol)); });
        const a = host && cornerAt(mesh, host, from.p, tol), b = host && a && cornerAt(mesh, host, to.p, tol);
        if (!host || !a || !b || a === b) return null;
        // One chord, cut at the pieces' ends, each cut given its piece.
        let h = mesh.splitFaceAlongCurve(host, a, b, { type: 'line' });
        if (!h.face || !h.twin?.face || h.face === h.twin.face) return null;
        parts.add(h.face); parts.add(h.twin.face);
        for (const c of pieces.slice(0, -1)) {
            const v = mesh.splitEdge(h, c[3]);
            const before = h.vertex === b ? h.prev! : h;
            setPiece(before, c);
            h = before.next!;
            if (h.twin?.vertex !== v) return null;
        }
        setPiece(h, pieces[pieces.length - 1]);
    }
    for (const f of parts) if (f !== face) f.surface = { ...s };
    face.surface = s;
    const ahead = [...parts].filter((f) => facesAlong(mesh, f, turn, s.reversed ? -1 : 1));
    return ahead.length === 1 ? ahead[0] : null;
}

/** `h` given the cubic `c`, its ends on the corners. */
function setPiece(h: HalfEdge, c: Cubic): void {
    const a = h.twin!.vertex.position, b = h.vertex.position;
    setEdgeCurve(h, { type: 'bezier-cubic', controls: [a.clone(), c[1], c[2], b.clone()] });
}

/** Whether `p` lies on `h` within a sample's chord. */
function onEdge(h: HalfEdge, p: Vector3, tol: number): boolean {
    const pts = sampleHalfEdgeAtParameters(h, Array.from({ length: EDGE_SAMPLES + 1 }, (_, i) => i / EDGE_SAMPLES));
    for (let i = 0; i < EDGE_SAMPLES; i++) {
        const ab = pts[i + 1].clone().sub(pts[i]), len = ab.length();
        const t = len > 0 ? Math.min(1, Math.max(0, p.clone().sub(pts[i]).dot(ab) / (len * len))) : 0;
        if (p.distanceTo(pts[i].clone().addScaledVector(ab, t)) <= Math.max(tol, len / 8)) return true;
    }
    return false;
}

/** Whether a part faces along the push: the side its corners and edges off the curve lie on. */
function facesAlong(mesh: HalfEdgeMesh, f: Face, turn: Turn, sign: number): boolean {
    let most = 0, seed: { u: number; v: number } | undefined;
    for (const h of mesh.getFaceHalfEdges(f, 'outer')) for (const p of sampleHalfEdgeAtParameters(h, [0.25, 0.5, 0.75])) {
        const q = projectToGrid(turn.g, p, seed), c = turn.at(q.u, q.v);
        seed = q;
        if (Math.abs(c) > Math.abs(most)) most = c;
    }
    return Math.abs(most) > ANGULAR_RESOLUTION && sign * most > 0;
}
