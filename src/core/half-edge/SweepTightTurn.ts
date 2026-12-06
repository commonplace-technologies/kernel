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
 * Not taken (the sweep goes on as before): a path with an edge that is
 * not a line or an arc, a turn between edges that is not smooth, a
 * profile with a hole or an edge that is not a line or an arc, a profile
 * whose plane is not square to the path where it starts, or no tight arc.
 * @internal
 */
import { Matrix4, Vector3 } from 'three';
import type { ArcCurve } from './EdgeCurve';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { revolve, revolveSweepOfDegrees } from './RevolveCompose';
import { extrudeFaceNormal } from './CurvedSurfaceBuilders';
import { closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { toleranceContext } from '../ToleranceContext';
import { WELD_REL } from '../math/ScaleRelativeTolerance';
import { TOLERANCES } from '../math/KernelTolerances';

/** What {@link sweepProfileAlongPath} returns. */
interface SweptFaces { finalCap: Face | null; startCap: Face | null; sideFaces: Face[] }

/** A path edge's start and end, as the path runs. */
function endsOf(he: HalfEdge): [Vector3, Vector3] {
    return [he.twin!.vertex.position, he.vertex.position];
}

/** The signed turn of an arc path edge about its curve's normal, or `null`. */
function arcTurn(he: HalfEdge, tol: number): number | null {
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

/** The rigid motion that carries the profile along one path edge. */
function carry(he: HalfEdge, turn: number | null): Matrix4 {
    const [a, b] = endsOf(he);
    if (turn === null) return new Matrix4().makeTranslation(b.x - a.x, b.y - a.y, b.z - a.z);
    const c = he.curve as ArcCurve;
    return new Matrix4().makeTranslation(c.center.x, c.center.y, c.center.z)
        .multiply(new Matrix4().makeRotationAxis(c.normal.clone().normalize(), turn))
        .multiply(new Matrix4().makeTranslation(-c.center.x, -c.center.y, -c.center.z));
}

/** Unit tangent of a path edge at its start (`0`) or end (`1`). */
function tangent(he: HalfEdge, at: 0 | 1, turn: number | null): Vector3 {
    const [a, b] = endsOf(he);
    if (turn === null) return b.clone().sub(a).normalize();
    const c = he.curve as ArcCurve;
    const p = at === 0 ? a : b;
    return c.normal.clone().normalize().multiplyScalar(Math.sign(turn)).cross(p.clone().sub(c.center)).normalize();
}

/** Points along the profile's outline: its corners, and samples along each arc. */
function outlinePoints(mesh: HalfEdgeMesh, face: Face): Vector3[] | null {
    const pts: Vector3[] = [];
    for (const he of mesh.getFaceHalfEdges(face, 'outer')) {
        const from = he.twin!.vertex.position;
        pts.push(from.clone());
        if (he.curve.type === 'line') continue;
        if (he.curve.type !== 'arc') return null;
        const c = he.curve;
        const n = c.normal.clone().normalize();
        const r0 = from.clone().sub(c.center);
        for (let k = 1; k < 16; k++) pts.push(c.center.clone().add(r0.clone().applyAxisAngle(n, (Math.sign(c.sweepAngle) || 1) * Math.abs(c.sweepAngle) * k / 16)));
    }
    return pts;
}

/**
 * A copy of the profile `face`, moved by `m`, as a face of its own. Its
 * edges are lines and arcs (checked by the caller).
 */
function placedProfile(mesh: HalfEdgeMesh, face: Face, m: Matrix4): Face {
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
        if (he.curve.type === 'arc') {
            const c = he.curve;
            mesh.makeArcEdge(v1, v2, {
                ...c, center: c.center.clone().applyMatrix4(m),
                normal: turn(c.normal),
                refAxis: turn(c.refAxis),
            }, !closing);
        } else {
            mesh.makeFaceEdge(v1, v2, !closing);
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
    if (path.some((he) => !he.twin || (he.curve.type !== 'line' && he.curve.type !== 'arc'))) return null;
    const outline = outlinePoints(mesh, profileFace);
    if (!outline || outline.length < 2) return null;
    let size = 0;
    for (const p of outline) size = Math.max(size, p.distanceTo(outline[0]));
    for (const he of path) { const [a, b] = endsOf(he); size = Math.max(size, a.distanceTo(b)); }
    const tol = Math.max(toleranceContext.linear, WELD_REL * size);

    // The profile's plane must hold the path's start and be square to it.
    const turns = path.map((he) => (he.curve.type === 'arc' ? arcTurn(he, tol) : null));
    if (path.some((he, i) => he.curve.type === 'arc' && turns[i] === null)) return null;
    const start = endsOf(path[0])[0];
    const t0 = tangent(path[0], 0, turns[0]);
    if (outline.some((p) => Math.abs(p.clone().sub(start).dot(t0)) > tol)) return null;
    for (let i = 1; i < path.length; i++) {
        if (tangent(path[i - 1], 1, turns[i - 1]).dot(tangent(path[i], 0, turns[i])) < 1 - TOLERANCES.tangentParallelism) return null;
    }

    // Where the profile is at each edge's start, and which arcs are tight:
    // the arc's axis passes through the profile there.
    const at: Matrix4[] = [new Matrix4()];
    const tight: boolean[] = [];
    for (let i = 0; i < path.length; i++) {
        const he = path[i];
        if (he.curve.type === 'arc') {
            const c = he.curve;
            const out = endsOf(he)[0].clone().sub(c.center).normalize();
            tight.push(outline.some((p) => p.clone().applyMatrix4(at[i]).sub(c.center).dot(out) < -tol));
        } else {
            tight.push(false);
        }
        at.push(carry(he, turns[i]).multiply(at[i]));
    }
    if (!tight.includes(true)) return null;

    // Every piece's profile is placed before anything is built: a piece
    // consumes the profile it starts from.
    const before = new Set(mesh.faces.keys());
    const placed = path.map((_, i) => (i === 0 ? profileFace : placedProfile(mesh, profileFace, at[i])));
    let startCap: Face | null = null;
    let finalCap: Face | null = null;
    for (let i = 0; i < path.length; i++) {
        const he = path[i];
        const face = placed[i];
        if (he.curve.type === 'arc') {
            const c = he.curve;
            const turn = turns[i]!;
            const direction = c.normal.clone().normalize().multiplyScalar(Math.sign(turn));
            revolve(mesh, { kind: 'face', face }, { origin: c.center.clone(), direction }, revolveSweepOfDegrees((Math.abs(turn) * 180) / Math.PI));
            continue;
        }
        // A line: the profile extruded along it, a prism of its own.
        const [a, b] = endsOf(he);
        const along = b.clone().sub(a);
        const sign = Math.sign(extrudeFaceNormal(mesh, face).dot(along)) || 1;
        const base = face.outerLoop!.twin!;
        const out: { topFace?: Face } = {};
        mesh.extrudeFace(face, sign * along.length(), out);
        closeBottomFromNullFaceLoop(mesh, base);
        if (i === 0) startCap = base.face;
        if (i === path.length - 1) finalCap = out.topFace ?? null;
    }
    const sideFaces = [...mesh.faces.values()].filter((f) => !before.has(f.id) && f !== startCap && f !== finalCap);
    return { finalCap, startCap, sideFaces };
}
