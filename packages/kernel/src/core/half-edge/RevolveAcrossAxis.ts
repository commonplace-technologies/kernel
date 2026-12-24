/**
 * ADR-108 Layer 4 — a Revolve whose profile crosses its axis.
 *
 * Every point of a revolved profile sweeps a circle about the axis, and a
 * point at distance `r` on one side of the axis sweeps the same circle as
 * the point at `r` on the other side. A profile the axis runs through
 * therefore sweeps ONE solid twice over: the faceted revolve
 * (`revolveProfileFaceted`) built it as one shell whose strips cross the
 * axis as bow-ties and whose two halves run through each other. The Revolve
 * tool used to refuse such a profile when it came from the selection
 * (`axis-through-profile`) and, on the click path, built the bow-ties.
 *
 * What the tool means is the solid of revolution of the profile: the union
 * of what each side of the axis sweeps. This module builds exactly that:
 *
 * - **A face** whose plane holds the axis, crossed by the axis along one
 *   segment (its outline meets the axis line at two points): the outline
 *   is cut at those two points into one chain on each side, and each chain
 *   is revolved with its two ends as poles (`revolveOpenProfile`, ADR-028
 *   R2), which closes it into a solid of its own (a sphere-like shell for
 *   a full turn, a wedge with two flat caps for a partial one). The two
 *   solids are separate closed shells of the mesh, each wound outward, so
 *   the live compositor shows their union (ADR-090; ADR-108 ruling 1(b))
 *   and Solidify bakes it. The profile face is consumed, as a revolve
 *   consumes its profile.
 * - **A wire** is cut where it passes through the axis and at each of its
 *   interior vertices that lies on the axis, and each piece is revolved on
 *   its own: an end on the axis is a pole. The pieces are open surfaces;
 *   where they cross each other the self-crossing pass cuts them
 *   (`SelfCrossing.ts`).
 *
 * ADR-028 R4 slice 7: a curved edge (an arc, an ellipse, a cubic Bézier)
 * is cut where it passes from one side of the axis to the other, into the
 * part on each side (a disc centered on its axis is two half discs), and
 * the plan carries each piece's curves; the Revolve composes each piece's
 * walls exact (`RevolveCompose.applyAcrossAxis`). A curve that only
 * touches the axis is not cut (and the Revolve refuses it).
 *
 * An outline the axis meets in more than two places is cut at each into
 * runs, one piece each; the pieces' solids are combined by how their
 * regions nest (`RevolveNesting.ts`) into the face's solid of revolution.
 * A run of the outline's straight edges lying along the axis is one place
 * (a face turned about one of its own edges, whose line also crosses the
 * face: an L turned about its inner corner's edge). A face the axis does
 * not cross but lies along in two stretches or more (a U whose prongs end
 * on it) is planned the same way: its runs nest, the notch's inside the
 * outline's, and the notch's solid is taken away.
 *
 * Still refused, with a sentence (plan §8): an axis that passes through a
 * face out of the face's plane (every point of the face would sweep
 * through the axis line's neighborhood: there is no solid of revolution
 * to keep), an outline lying wholly on the axis, and a face that shares
 * an edge with another face (the profile cannot be consumed without
 * opening its neighbor).
 * @internal
 */
import { say } from '../messages/say';
import { sentencesAtLoad } from '../messages/sayAtLoad';
import { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { revolveOpenProfile } from './Revolve';
import { revolveRunNesting, type RevolveRunNesting } from './RevolveNesting';
import { isProfileCurve, pointOnProfileCurve, subCurve, type ProfileCurve } from './RevolvePatch';
import { toleranceContext } from '../ToleranceContext';
import { WELD_REL } from '../math/ScaleRelativeTolerance';
import { TOLERANCES } from '../math/KernelTolerances';

/**
 * Why a profile across its axis cannot be revolved (plan §8).
 * @internal
 */
export type RevolveAcrossAxisRefusal = 'axis-pierces-face' | 'axis-crosses-outline-often' | 'profile-shares-edges';

/**
 * A sentence a user can act on, per refusal (ADR-108 D9).
 * @internal
 */
export const REVOLVE_ACROSS_AXIS_MESSAGES: Readonly<Record<RevolveAcrossAxisRefusal, string>> = {
    'axis-pierces-face': sentencesAtLoad(say('axis-pierces-face')),
    'axis-crosses-outline-often': sentencesAtLoad(say('axis-crosses-outline-often')),
    'profile-shares-edges': sentencesAtLoad(say('profile-shares-edges')),
};

/**
 * The profile, as the Revolve tool holds it.
 * @internal
 */
export type RevolveAcrossAxisProfile =
    | { kind: 'face'; face: Face }
    | { kind: 'wire'; vertices: Vertex[]; edgeIds: string[] };

/**
 * The pieces to revolve, each a run of positions whose ends on the axis
 * are poles, and what of the profile to consume.
 * @internal
 */
export interface RevolveAcrossAxisPlan {
    kind: 'face' | 'wire';
    chains: Vector3[][];
    /**
     * ADR-028 R4 slice 7 — the curve of each piece's segment `k` (from
     * `chains[i][k]` to the next point), `null` where straight; absent when
     * every segment is.
     */
    curves?: (ProfileCurve | null)[][];
    /** Ids handed to `deleteEntities` before the pieces are built. */
    consumeIds: string[];
    /** Vertex ids to delete afterwards if nothing holds them. */
    vertexIds: string[];
    /** The pole tolerance the pieces were cut with. */
    tol: number;
    /**
     * A face its axis meets in more than two places: for each piece, its
     * side and depth (`RevolveNesting.ts`), by which the pieces' solids
     * combine into the face's solid of revolution. Absent for two pieces,
     * which are the two sides' solids as they stand.
     */
    nesting?: readonly RevolveRunNesting[];
}

/**
 * The outcome of {@link planRevolveAcrossAxis}.
 * @internal
 */
export type RevolveAcrossAxisPlanResult =
    | { kind: 'plan'; plan: RevolveAcrossAxisPlan }
    | { kind: 'refused'; reason: RevolveAcrossAxisRefusal; message: string };

interface Axis { origin: Vector3; direction: Vector3 }

/** The perpendicular part of `p − origin` (the radial vector). */
function radial(p: Vector3, a: Axis, d: Vector3): Vector3 {
    const w = p.clone().sub(a.origin);
    return w.addScaledVector(d, -w.dot(d));
}

/** The point where segment `p → q` passes through the axis line, if it does (strictly inside). */
function axisCrossing(p: Vector3, q: Vector3, a: Axis, d: Vector3, tol: number): Vector3 | null {
    const w0 = radial(p, a, d), w1 = radial(q, a, d);
    const l0 = w0.length(), l1 = w1.length();
    if (l0 <= tol || l1 <= tol) return null;
    if (w0.dot(w1) >= 0) return null;
    // The radial vector is linear along the segment; it passes through zero
    // only when the two ends' radial vectors are opposite.
    if (w0.clone().cross(w1).length() > tol * (l0 + l1)) return null;
    const t = l0 / (l0 + l1);
    return p.clone().lerp(q, t);
}

function extentOf(points: readonly Vector3[], a: Axis): number {
    let e = 0;
    for (const p of [...points, a.origin]) e = Math.max(e, Math.abs(p.x), Math.abs(p.y), Math.abs(p.z));
    return e;
}

/**
 * Where segment `p → q` carrying `curve` passes through the axis line,
 * strictly inside: the walk parameters `s` in (0, 1) (from `p`), each with
 * its point. `u` is the reference side: a point's signed distance from the
 * axis is its radial vector along `u`. A curve is sampled and each change
 * of side found by bisection; one that only touches the axis is not a
 * crossing.
 */
function crossingsOf(
    p: Vector3, q: Vector3, curve: ProfileCurve | null, a: Axis, d: Vector3, u: Vector3, tol: number,
): { s: number; at: Vector3 }[] {
    if (!curve) {
        const x = axisCrossing(p, q, a, d, tol);
        return x ? [{ s: radial(p, a, d).length() / (radial(p, a, d).length() + radial(q, a, d).length()), at: x }] : [];
    }
    const forward = pointOnProfileCurve(curve, 0).distanceToSquared(p) <= pointOnProfileCurve(curve, 1).distanceToSquared(p);
    const at = (s: number) => pointOnProfileCurve(curve, forward ? s : 1 - s);
    const side = (s: number) => {
        const v = radial(at(s), a, d).dot(u);
        return Math.abs(v) <= tol ? 0 : Math.sign(v);
    };
    const out: { s: number; at: Vector3 }[] = [];
    let prevS = 0;
    let prev = side(0);
    for (let k = 1; k <= CURVE_CROSSING_SAMPLES; k++) {
        const s = k / CURVE_CROSSING_SAMPLES;
        const cur = side(s);
        if (prev !== 0 && cur !== 0 && cur !== prev) {
            let lo = prevS, hi = s;
            for (let it = 0; it < 60; it++) {
                const mid = (lo + hi) / 2;
                if (mid === lo || mid === hi) break;
                const m = radial(at(mid), a, d).dot(u);
                if (Math.sign(m) === prev) lo = mid; else hi = mid;
            }
            const sx = (lo + hi) / 2;
            // The cut is on the axis: its foot, so both pieces end on one point.
            const x = at(sx);
            out.push({ s: sx, at: x.sub(radial(x, a, d)) });
        }
        if (cur !== 0) { prev = cur; prevS = s; }
    }
    return out;
}

/** How finely a curved profile edge is sampled for the axis crossing it. */
const CURVE_CROSSING_SAMPLES = 64;

/** The part of `curve` (walked from `p`) between walk parameters `s0 < s1`. */
function pieceOf(curve: ProfileCurve, p: Vector3, s0: number, s1: number): ProfileCurve {
    const forward = pointOnProfileCurve(curve, 0).distanceToSquared(p) <= pointOnProfileCurve(curve, 1).distanceToSquared(p);
    return forward ? subCurve(curve, s0, s1) : subCurve(curve, 1 - s1, 1 - s0);
}

/**
 * A reference side for the axis: the radial direction of the profile
 * point farthest from it (a curve's samples included).
 */
function sideOf(points: readonly Vector3[], curves: readonly (ProfileCurve | null)[], a: Axis, d: Vector3): Vector3 {
    let best = new Vector3();
    const consider = (p: Vector3) => { const r = radial(p, a, d); if (r.lengthSq() > best.lengthSq()) best = r; };
    points.forEach(consider);
    for (const c of curves) if (c) for (let k = 1; k < 8; k++) consider(pointOnProfileCurve(c, k / 8));
    return best.lengthSq() > 0 ? best.normalize() : best;
}

/**
 * Split a run of positions at the axis: every point where a segment
 * passes through the axis, and every interior point on it, ends one piece
 * and starts the next. `closed`: the run is a loop (a face's outline).
 * `curves[k]` is the curve of the segment from point `k` to the next
 * (ADR-028 R4 slice 7: a curve is cut where it crosses, into the parts
 * either side). Returns the run, which of its points are on the axis, and
 * the curve of each of its segments.
 */
function cutAtAxis(
    points: readonly Vector3[], curves: readonly (ProfileCurve | null)[], closed: boolean, a: Axis, d: Vector3, tol: number,
): { run: Vector3[]; on: boolean[]; runCurves: (ProfileCurve | null)[] } {
    const run: Vector3[] = [];
    const on: boolean[] = [];
    const runCurves: (ProfileCurve | null)[] = [];
    const n = points.length;
    const segs = closed ? n : n - 1;
    const u = sideOf(points, curves, a, d);
    for (let i = 0; i < n; i++) {
        const p = points[i];
        const isOn = radial(p, a, d).length() <= tol;
        run.push(p.clone());
        on.push(isOn);
        if (i >= segs) continue;
        const q = points[(i + 1) % n];
        const curve = curves[i] ?? null;
        const xs = crossingsOf(p, q, curve, a, d, u, tol);
        let s0 = 0;
        for (const x of xs) {
            runCurves.push(curve ? pieceOf(curve, p, s0, x.s) : null);
            run.push(x.at);
            on.push(true);
            s0 = x.s;
        }
        runCurves.push(curve ? (xs.length ? pieceOf(curve, p, s0, 1) : curve) : null);
    }
    return { run, on, runCurves };
}

/**
 * Whether a wire meets its axis anywhere but at its two ends: a segment
 * passing through the axis line, or an interior corner on it. Such a wire
 * is revolved in pieces ({@link planRevolveAcrossAxis}); `revolveOpenProfile`
 * alone would make bow-tie strips or refuse the interior pole.
 * @internal
 */
export function wireMeetsAxis(points: readonly Vector3[], axis: Axis, curves: readonly (ProfileCurve | null)[] = []): boolean {
    if (points.length < 2) return false;
    const d = axis.direction.clone().normalize();
    const tol = Math.max(toleranceContext.linear, WELD_REL * extentOf(points, axis));
    const { on } = cutAtAxis(points, curves, false, axis, d, tol);
    return on.some((x, i) => x && i > 0 && i < on.length - 1);
}

/**
 * ADR-028 R4 slice 7 — whether a curved edge of a closed profile passes
 * through the axis between its ends (from one side to the other; a curve
 * that only touches it does not). The corner test
 * (`axisPassesThroughProfile`) cannot see it: a disc centered on its axis
 * has its one corner on one side.
 * @internal
 */
export function profileCurveCrossesAxis(
    points: readonly Vector3[], curves: readonly (ProfileCurve | null)[], axis: Axis,
): boolean {
    if (!curves.some((c) => c)) return false;
    const d = axis.direction.clone().normalize();
    const tol = Math.max(toleranceContext.linear, WELD_REL * extentOf(points, axis));
    const u = sideOf(points, curves, axis, d);
    const n = points.length;
    return curves.some((c, k) => !!c && crossingsOf(points[k], points[(k + 1) % n], c, axis, d, u, tol).length > 0);
}

/**
 * The places a closed run (`on[i]`: point `i` lies on the axis;
 * `runCurves[i]`: the curve from point `i` to the next, `null` straight)
 * meets the axis, in run order: a lone point on it, or a run of straight
 * segments lying along it, entered at `from` and left at `to` (equal for
 * a point). `null` when every point is on the axis.
 */
function axisMeetings(on: readonly boolean[], runCurves: readonly (ProfileCurve | null)[]): { from: number; to: number }[] | null {
    const n = on.length;
    const along = (i: number) => on[i] && on[(i + 1) % n] && !runCurves[i];
    // Start just after a point that does not reach the next along the axis.
    let start = -1;
    for (let i = 0; i < n; i++) if (!along(i)) { start = (i + 1) % n; break; }
    if (start < 0) return null;
    const out: { from: number; to: number }[] = [];
    for (let k = 0; k < n; k++) {
        const i = (start + k) % n;
        if (!on[i]) continue;
        const last = out.at(-1);
        const prev = (i + n - 1) % n;
        if (last && k > 0 && last.to === prev && along(prev)) last.to = i;
        else out.push({ from: i, to: i });
    }
    return out;
}

/**
 * Plan a revolve of a profile its axis crosses (see the module doc), or
 * say why it cannot be. A profile the axis does not cross plans as one
 * piece (a wire) or is not this module's (a face: `revolveProfileFaceted`
 * revolves it).
 * @internal
 */
export function planRevolveAcrossAxis(
    mesh: HalfEdgeMesh, profile: RevolveAcrossAxisProfile, axis: Axis, options: { detached?: boolean } = {},
): RevolveAcrossAxisPlanResult {
    const d = axis.direction.clone().normalize();
    const refuse = (reason: RevolveAcrossAxisRefusal): RevolveAcrossAxisPlanResult =>
        ({ kind: 'refused', reason, message: REVOLVE_ACROSS_AXIS_MESSAGES[reason] });

    if (profile.kind === 'wire') {
        const pts = profile.vertices.map((v) => v.position);
        const wireCurves: (ProfileCurve | null)[] = [];
        for (let k = 0; k + 1 < profile.vertices.length; k++) {
            const c = mesh.findHalfEdge(profile.vertices[k], profile.vertices[k + 1])?.curve;
            wireCurves.push(c && isProfileCurve(c) ? c : null);
        }
        const tol = Math.max(toleranceContext.linear, WELD_REL * extentOf(pts, axis));
        const { run, on, runCurves } = cutAtAxis(pts, wireCurves, false, axis, d, tol);
        const chains: Array<{ p: Vector3[]; c: (ProfileCurve | null)[]; off: boolean }> = [];
        let cur = { p: [run[0]], c: [] as (ProfileCurve | null)[], off: !on[0] };
        for (let i = 1; i < run.length; i++) {
            cur.p.push(run[i]);
            cur.c.push(runCurves[i - 1]);
            if (!on[i] || runCurves[i - 1]) cur.off = true;
            if (on[i] && i < run.length - 1) { chains.push(cur); cur = { p: [run[i]], c: [], off: false }; }
        }
        chains.push(cur);
        // A piece lying on the axis sweeps nothing.
        const kept = chains.filter((c) => c.p.length >= 2 && c.off);
        return {
            kind: 'plan',
            plan: {
                kind: 'wire', chains: kept.map((c) => c.p), consumeIds: [...profile.edgeIds],
                vertexIds: profile.vertices.map((v) => v.id), tol,
                ...(kept.some((c) => c.c.some((x) => x)) ? { curves: kept.map((c) => c.c) } : {}),
            },
        };
    }

    const face = profile.face;
    const verts = mesh.getFaceVertices(face);
    // The outline as segments: `pts[i]` starts `loop[i]`, which carries `faceCurves[i]`.
    const loop = mesh.getFaceHalfEdges(face, 'outer');
    const pts = loop.map((_h, i) => loop[(i + loop.length - 1) % loop.length].vertex.position);
    const faceCurves = loop.map((h) => (isProfileCurve(h.curve) ? h.curve : null));
    const tol = Math.max(toleranceContext.linear, WELD_REL * extentOf(pts, axis));

    // The face's plane must hold the axis.
    const n = new Vector3();
    for (let i = 0; i < pts.length; i++) {
        const p = pts[i], q = pts[(i + 1) % pts.length];
        n.x += (p.y - q.y) * (p.z + q.z);
        n.y += (p.z - q.z) * (p.x + q.x);
        n.z += (p.x - q.x) * (p.y + q.y);
    }
    n.normalize();
    const planeHoldsAxis = Math.abs(n.dot(d)) < TOLERANCES.sinThetaDegeneracy
        && Math.abs(n.dot(axis.origin.clone().sub(pts[0]))) <= tol * 10;
    if (!planeHoldsAxis) return refuse('axis-pierces-face');

    const { run, on, runCurves } = cutAtAxis(pts, faceCurves, true, axis, d, tol);
    // Where the outline meets the axis: a point, or a run of straight
    // edges lying along it (the profile turned about one of its own
    // edges, whose line also crosses the face elsewhere). A run is one
    // meeting: the outline enters it at `from` and leaves at `to`.
    const meetings = axisMeetings(on, runCurves);
    if (meetings === null || meetings.length < 2) return refuse('axis-crosses-outline-often');
    const chainOf = (from: number, to: number): { p: Vector3[]; c: (ProfileCurve | null)[] } => {
        const p: Vector3[] = [];
        const c: (ProfileCurve | null)[] = [];
        for (let i = from; ; i = (i + 1) % run.length) {
            p.push(run[i]);
            if (i === to) break;
            c.push(runCurves[i]);
        }
        return { p, c };
    };
    // One run for each stretch of the outline between two places it meets the axis.
    const sides = meetings.map((m, k) => chainOf(m.to, meetings[(k + 1) % meetings.length].from));
    const chains = sides.map((x) => x.p);
    // Each side must be a piece of its own: something strictly off the
    // axis (a corner, or a curve between the two cuts).
    if (sides.some((x) => x.p.length < 3 && !x.c.some((c) => c))) return refuse('axis-crosses-outline-often');

    if (face.innerLoops.length > 0) return refuse('profile-shares-edges');
    const edges = mesh.getFaceHalfEdges(face, 'outer');
    // A piece of an open sheet is detached from it before it is built
    // (`RevolveSharedProfile.ts`): the plan is made again then.
    if (!options.detached && edges.some((h) => h.twin?.face)) return refuse('profile-shares-edges');

    const consumeIds = [face.id, ...edges.map((h) => h.id)];
    const nesting = revolveRunNesting(sides, axis.origin, d, sideOf(pts, faceCurves, axis, d));
    return {
        kind: 'plan',
        plan: {
            kind: 'face', chains, consumeIds, vertexIds: verts.map((v) => v.id), tol,
            ...(faceCurves.some((c) => c) ? { curves: sides.map((x) => x.c) } : {}),
            ...(nesting.length > 2 || nesting.some((x) => x.depth > 0) ? { nesting } : {}),
        },
    };
}

/** Signed volume of a set of faces (a closed shell), by the corner fan of each loop about a point. */
function signedVolume(mesh: HalfEdgeMesh, faces: readonly Face[]): number {
    let c = new Vector3();
    let n = 0;
    for (const f of faces) for (const v of mesh.getFaceVertices(f)) { c = c.add(v.position); n++; }
    if (n === 0) return 0;
    c.divideScalar(n);
    let vol = 0;
    for (const f of faces) {
        const vs = mesh.getFaceVertices(f).map((v) => v.position.clone().sub(c));
        for (let i = 1; i + 1 < vs.length; i++) vol += vs[0].dot(vs[i].clone().cross(vs[i + 1]));
    }
    return vol / 6;
}

/**
 * Build a planned revolve: consume the profile, then revolve each piece.
 * A face's pieces are wound outward (each closed shell's signed volume is
 * positive). Returns the faces made and how many pieces were revolved.
 * Throws (as `revolveOpenProfile` does) on a degenerate piece; the caller
 * runs it inside a command that rolls back.
 * @internal
 */
export function revolveAcrossAxis(
    mesh: HalfEdgeMesh, plan: RevolveAcrossAxisPlan, axis: Axis, segments: number, sweepRadians: number,
): { faces: Face[]; pieces: number; pieceFaces: Face[][] } {
    // Both halves of each consumed edge: a profile corner that also ends a
    // wire survives the profile, and a half left behind would have no twin.
    const consume = new Set(plan.consumeIds);
    for (const id of plan.consumeIds) { const t = mesh.halfEdges.get(id)?.twin; if (t) consume.add(t.id); }
    if (consume.size > 0) mesh.deleteEntities(consume);
    const orphans = new Set<string>();
    for (const id of plan.vertexIds) {
        const v = mesh.vertices.get(id);
        if (v && !v.halfEdge) orphans.add(id);
    }
    if (orphans.size > 0) mesh.deleteEntities(orphans);

    const faces: Face[] = [];
    const pieceFaces: Face[][] = [];
    for (const chain of plan.chains) {
        const build = (pts: Vector3[]): Face[] => {
            const verts = pts.map((p) => mesh.addVertex(p.clone()));
            const r = revolveOpenProfile(
                mesh, verts, { origin: axis.origin.clone(), direction: axis.direction.clone() },
                segments, sweepRadians, plan.tol,
            );
            return [...r.sideFaces, ...r.capFaces];
        };
        if (plan.kind === 'wire') { const made = build(chain); faces.push(...made); pieceFaces.push(made); continue; }
        // A face's piece is a closed shell: wind it outward. Revolving the
        // chain the other way round winds it the other way.
        let made = build(chain);
        if (signedVolume(mesh, made) < 0) {
            const doomed = new Set<string>();
            for (const f of made) {
                doomed.add(f.id);
                for (const v of mesh.getFaceVertices(f)) doomed.add(v.id);
            }
            mesh.deleteEntities(doomed);
            made = build([...chain].reverse());
        }
        faces.push(...made);
        pieceFaces.push(made);
    }
    return { faces, pieces: plan.chains.length, pieceFaces };
}
