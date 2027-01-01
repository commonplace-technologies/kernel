/**
 * ADR-108 Layer 4 — a sweep round an arc turn tighter than its profile.
 *
 * Swept round an arc whose axis passes through the profile, the part of
 * the profile beyond the axis sweeps backward, and the walls of the turn
 * run through themselves: a circle swept round a turn of smaller radius
 * than its own is a spindle torus. What the sweep means is the solid the
 * profile passes through, and the turn's part of it is the profile
 * revolved about the arc's axis (`RevolveAcrossAxis`: the part on each
 * side of the axis revolved with its two ends as poles, as two closed
 * shells).
 *
 * So a sweep kept past a tight turn (`tightPath: 'keep'`) along lines and
 * arcs is built in pieces: each run of path edges that are not tight is
 * swept as a solid of its own, and each tight arc is a revolve across its
 * axis. The profile is carried rigidly from one piece to the next (a line
 * moves it, an arc turns it about its axis), so each piece starts on the
 * cap the last one ends on. The pieces are separate closed shells, each
 * wound outward, and the solid is their union, as for a revolve across
 * its axis: the compositor shows it (ADR-090; ADR-108 ruling 1(b)) and
 * Solidify bakes it. Nothing is left crossing itself.
 *
 * An ellipse or Bézier on the path is followed along arcs within `1e-4`
 * of the sweep's size of it (`SweepArcSpline.ts`), tangent at every
 * joint, each arc a piece as above.
 *
 * Not taken (the sweep goes on as before): a path with an edge of another
 * kind, a turn between edges that is not smooth, a profile with a hole or
 * an edge that is not a line, an arc or an ellipse, a profile whose plane
 * is not square to the path where it starts, or no tight arc.
 * @internal
 */
import { Matrix4, Vector3 } from '../math/linear';
import type { ArcCurve } from './EdgeCurve';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { revolve, revolveSweepOfDegrees } from './RevolveCompose';
import { extrudeFaceNormal } from './CurvedSurfaceBuilders';
import { closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { toleranceContext } from '../ToleranceContext';
import { WELD_REL } from '../math/ScaleRelativeTolerance';
import { TOLERANCES } from '../math/KernelTolerances';
import { isBezierKind } from './EdgeCurve';
import { arcSplineOf } from './SweepArcSpline';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { SWEEP_ARC_SPLINE_FIT_REL } from '../math/tolerances/halfEdge';

/** What {@link sweepProfileAlongPath} returns. */
interface SweptFaces { finalCap: Face | null; startCap: Face | null; sideFaces: Face[] }

/** A path edge's start and end, as the path runs. */
function endsOf(he: HalfEdge): [Vector3, Vector3] {
    return [he.twin!.vertex.position, he.vertex.position];
}

/**
 * The signed turn of an arc path edge about its curve's normal, or `null`.
 * @internal
 */
export function arcTurn(he: HalfEdge, tol: number): number | null {
    const c = he.curve as ArcCurve;
    const [a, b] = endsOf(he);
    for (const turn of [c.sweepAngle, -c.sweepAngle]) {
        const m = new Matrix4().makeTranslation(c.center.x, c.center.y, c.center.z)
            .multiply(new Matrix4().makeRotationAxis(c.normal.clone().normalize(), turn))
            .multiply(new Matrix4().makeTranslation(-c.center.x, -c.center.y, -c.center.z));
        if (a.clone().applyMatrix4(m).distanceTo(b) <= tol) return turn;
    }
    return null;
}

/**
 * One piece of the path as it is swept: a line, or an arc turned by `turn`
 * about its normal (a path edge's own, or one of the arcs an ellipse or
 * Bézier edge is followed along, `SweepArcSpline.ts`).
 * @internal
 */
export interface Leg { from: Vector3; to: Vector3; arc: ArcCurve | null; turn: number | null }

/**
 * The rigid motion that carries the profile along one leg.
 * @internal
 */
export function carry(leg: Leg): Matrix4 {
    const { from: a, to: b, arc: c, turn } = leg;
    if (!c || turn === null) return new Matrix4().makeTranslation(b.x - a.x, b.y - a.y, b.z - a.z);
    return new Matrix4().makeTranslation(c.center.x, c.center.y, c.center.z)
        .multiply(new Matrix4().makeRotationAxis(c.normal.clone().normalize(), turn))
        .multiply(new Matrix4().makeTranslation(-c.center.x, -c.center.y, -c.center.z));
}

/**
 * Unit tangent of a leg at its start (`0`) or end (`1`).
 * @internal
 */
export function tangent(leg: Leg, at: 0 | 1): Vector3 {
    const { from: a, to: b, arc: c, turn } = leg;
    if (!c || turn === null) return b.clone().sub(a).normalize();
    const p = at === 0 ? a : b;
    return c.normal.clone().normalize().multiplyScalar(Math.sign(turn)).cross(p.clone().sub(c.center)).normalize();
}

/**
 * The legs of `path`: a line or an arc as it is, an ellipse or Bézier
 * along arcs within `fit` of it; `null` for another kind of edge, an arc
 * whose ends its turn does not match, or a curve the arcs cannot follow.
 */
function legsOf(path: readonly HalfEdge[], tol: number, fit: number): Leg[] | null {
    const legs: Leg[] = [];
    for (const he of path) {
        if (!he.twin) return null;
        const [a, b] = endsOf(he);
        if (he.curve.type === 'line') { legs.push({ from: a, to: b, arc: null, turn: null }); continue; }
        if (he.curve.type === 'arc') {
            const turn = arcTurn(he, tol);
            if (turn === null) return null;
            legs.push({ from: a, to: b, arc: he.curve, turn });
            continue;
        }
        const spline = arcSplineOf(he, fit);
        if (!spline) return null;
        for (const l of spline) legs.push({ ...l, turn: l.arc ? l.arc.sweepAngle : null });
    }
    return legs;
}

/** Points along the profile's outline: its corners, and samples along each arc or ellipse. */
function outlinePoints(mesh: HalfEdgeMesh, face: Face): Vector3[] | null {
    const pts: Vector3[] = [];
    for (const he of mesh.getFaceHalfEdges(face, 'outer')) {
        pts.push(he.twin!.vertex.position.clone());
        if (he.curve.type === 'line') continue;
        if (he.curve.type !== 'arc' && he.curve.type !== 'ellipse') return null;
        pts.push(...sampleHalfEdgeUniform(he, 17, mesh).slice(1, -1));
    }
    return pts;
}

/**
 * A copy of the profile `face`, moved by `m`, as a face of its own. Its
 * edges are lines and arcs (checked by the caller).
 * @internal
 */
export function placedProfile(mesh: HalfEdgeMesh, face: Face, m: Matrix4): Face {
    const loop = mesh.getFaceHalfEdges(face, 'outer');
    const normal = new Vector3();
    // `m` is rigid: a direction turns with it (`transformDirection`).
    const turn = (v: Vector3) => v.clone().transformDirection(m);
    if (loop.length === 1) {
        const c = loop[0].curve as ArcCurve;
        const seam = turn(loop[0].vertex.position.clone().sub(c.center));
        normal.copy(turn(c.normal));
        const made = mesh.makeCircleEdge(c.center.clone().applyMatrix4(m), c.radius, normal, seam);
        return made.face;
    }
    const before = new Set(mesh.faces.keys());
    const verts: Vertex[] = loop.map((he) => mesh.addVertex(he.twin!.vertex.position.clone().applyMatrix4(m)));
    for (let i = 0; i < loop.length; i++) {
        const he = loop[i];
        const v1 = verts[i];
        const v2 = verts[(i + 1) % verts.length];
        const closing = i === loop.length - 1;
        // A profile of two edges (a half disc, a half oval) is a digon.
        const digon = loop.length === 2;
        if (he.curve.type === 'arc') {
            const c = he.curve;
            mesh.makeArcEdge(v1, v2, {
                ...c, center: c.center.clone().applyMatrix4(m),
                normal: turn(c.normal),
                refAxis: turn(c.refAxis),
            }, !closing, digon);
        } else if (he.curve.type === 'ellipse') {
            // The semi-axes keep their lengths: `m` is rigid.
            const c = he.curve;
            mesh.makeArcEdge(v1, v2, {
                ...c, center: c.center.clone().applyMatrix4(m),
                axisU: turn(c.axisU).multiplyScalar(c.axisU.length()),
                axisV: turn(c.axisV).multiplyScalar(c.axisV.length()),
            }, !closing, digon);
        } else {
            mesh.makeFaceEdge(v1, v2, !closing, digon);
        }
    }
    const made = [...mesh.faces.values()].filter((f) => !before.has(f.id));
    if (made.length !== 1) throw new Error('sweepProfileAlongPath: the profile could not be placed at a tight turn.');
    return made[0];
}

/**
 * Sweep `profileFace` along `path` in pieces when it is kept past an arc
 * turn tighter than the profile (see the module), or `null` when this
 * sweep is not one: the caller sweeps it as before.
 * @internal
 */
export function sweepPastTightTurns(
    mesh: HalfEdgeMesh,
    profileFace: Face,
    path: readonly HalfEdge[],
): SweptFaces | null {
    if (profileFace.innerLoops.length > 0 || !profileFace.outerLoop) return null;
    const curvedKinds = (he: HalfEdge) => he.curve.type === 'ellipse' || isBezierKind(he.curve);
    if (path.some((he) => !he.twin || (he.curve.type !== 'line' && he.curve.type !== 'arc' && !curvedKinds(he)))) return null;
    const outer = mesh.getFaceHalfEdges(profileFace, 'outer');
    if (outer.length === 1 && outer[0].curve.type !== 'arc') return null;
    const outline = outlinePoints(mesh, profileFace);
    if (!outline || outline.length < 2) return null;
    let size = 0;
    for (const p of outline) size = Math.max(size, p.distanceTo(outline[0]));
    for (const he of path) {
        const pts = curvedKinds(he) ? sampleHalfEdgeUniform(he, 9, mesh) : endsOf(he);
        for (const p of pts) size = Math.max(size, p.distanceTo(endsOf(path[0])[0]));
    }
    const tol = Math.max(toleranceContext.linear, WELD_REL * size);
    const legs = legsOf(path, tol, Math.max(tol, SWEEP_ARC_SPLINE_FIT_REL * size));
    if (!legs) return null;

    // The profile's plane must hold the path's start and be square to it.
    const start = legs[0].from;
    const t0 = tangent(legs[0], 0);
    if (outline.some((p) => Math.abs(p.clone().sub(start).dot(t0)) > tol)) return null;
    for (let i = 1; i < legs.length; i++) {
        if (tangent(legs[i - 1], 1).dot(tangent(legs[i], 0)) < 1 - TOLERANCES.tangentParallelism) return null;
    }

    // Where the profile is at each leg's start, and which arcs are tight:
    // the arc's axis passes through the profile there.
    const at: Matrix4[] = [new Matrix4()];
    const tight: boolean[] = [];
    for (let i = 0; i < legs.length; i++) {
        const c = legs[i].arc;
        if (c) {
            const out = legs[i].from.clone().sub(c.center).normalize();
            tight.push(outline.some((p) => p.clone().applyMatrix4(at[i]).sub(c.center).dot(out) < -tol));
        } else {
            tight.push(false);
        }
        at.push(carry(legs[i]).multiply(at[i]));
    }
    if (!tight.includes(true)) return null;

    // Every piece's profile is placed before anything is built: a piece
    // consumes the profile it starts from.
    const before = new Set(mesh.faces.keys());
    const placed = legs.map((_, i) => (i === 0 ? profileFace : placedProfile(mesh, profileFace, at[i])));
    let startCap: Face | null = null;
    let finalCap: Face | null = null;
    for (let i = 0; i < legs.length; i++) {
        const { arc: c, turn } = legs[i];
        const face = placed[i];
        if (c && turn !== null) {
            const direction = c.normal.clone().normalize().multiplyScalar(Math.sign(turn));
            revolve(mesh, { kind: 'face', face }, { origin: c.center.clone(), direction }, revolveSweepOfDegrees((Math.abs(turn) * 180) / Math.PI));
            continue;
        }
        // A line: the profile extruded along it, a prism of its own.
        const along = legs[i].to.clone().sub(legs[i].from);
        const sign = Math.sign(extrudeFaceNormal(mesh, face).dot(along)) || 1;
        const base = face.outerLoop!.twin!;
        const out: { topFace?: Face } = {};
        mesh.extrudeFace(face, sign * along.length(), out);
        closeBottomFromNullFaceLoop(mesh, base);
        if (i === 0) startCap = base.face;
        if (i === legs.length - 1) finalCap = out.topFace ?? null;
    }
    const sideFaces = [...mesh.faces.values()].filter((f) => !before.has(f.id) && f !== startCap && f !== finalCap);
    return { finalCap, startCap, sideFaces };
}
