/**
 * The push of a flat face into its part past where a face beside it runs
 * out, where the part only curves or leans away beneath it: the face goes on
 * as one flat cut across the part (a side flat of a disc, past the short
 * facet beside it and on to a slot's wall). What the push removes is then
 * the piece of the part above that cut that the face stands on, taken whole.
 *
 * It is that piece only where nothing else in it comes to a top of its own but
 * under the pushed face, which sweeps the floor of a hole there away: a ledge or the crown of a round wall lower down holds its own surface, and a
 * post standing in a slot is not swept, but the cut would take them too. Nor
 * where the piece goes on above the face, as a wall beside it does.
 * @internal
 */
import type { EdgeCurve } from '../half-edge/EdgeCurve';
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from '../half-edge/HalfEdgeMesh';
import { addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { curvedFaceNormalAt } from '../half-edge/CurvedFanSort';
import { findSolidShells, solidShellsKeepingIds } from '../half-edge/DisjointShells';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { densifiedLoop } from '../half-edge/FaceRegionLoop';
import { pointInFaceTrimmedTriState } from '../half-edge/PointLocation';
import * as libm from '../math/fdlibm';
import { Vector3 } from '../math/linear';
import { TOLERANCES } from '../math/KernelTolerances';
import { ANGULAR_RESOLUTION, APPROXIMATION_REL } from '../math/tolerances/basis';
import { RAIL_SWEEP_HELD, railSweepOrNull } from './railSweepLoader';

/** The corners of a face's loops, those of its curved edges filled in. */
const pointsOf = (mesh: HalfEdgeMesh, face: Face): Vector3[] =>
    [face.outerLoop, ...face.innerLoops].flatMap((loop, i) => (loop ? densifiedLoop(mesh, mesh.getFaceHalfEdges(face, i === 0 ? 'outer' : i - 1)) : []));

/** The two circles a round wall runs between, whole or trimmed; `null` for any other curved face. */
function railCircles(face: Face): readonly EdgeCurve[] | null {
    if (face.surface.kind === 'ruled') return [face.surface.railA.curve, face.surface.railB.curve];
    if (face.surface.kind !== 'trimmed-rail') return null;
    const { railA, railB } = face.surface.rails;
    return railA.type === 'arc' && railB.type === 'arc' ? [railA, railB] : null;
}

/**
 * Whether the curved `face` turns to face `n` nowhere but level with the
 * pushed face (`height` 0), which a rounding runs on from. Read of a cylinder or
 * a cone only, whose normal is the same all along a ruling, so its outline
 * shows every one: over its crown the normal swings through `n`.
 */
function staysOffCrown(mesh: HalfEdgeMesh, face: Face, n: Vector3, height: (p: Vector3) => number, near: number): boolean {
    const [a, b] = railCircles(face) ?? [];
    if (a?.type !== 'arc' || b?.type !== 'arc') return false;
    const between = b.center.clone().sub(a.center), axis = a.normal;
    if (new Vector3().crossVectors(axis, b.normal).length() > ANGULAR_RESOLUTION) return false;
    if (new Vector3().crossVectors(axis, between).length() > APPROXIMATION_REL * Math.max(a.radius, b.radius, between.length())) return false;
    const points = pointsOf(mesh, face), normals = points.map((p) => curvedFaceNormalAt(mesh, face, p)?.normalize());
    const atCrown = normals.map((m) => !!m && m.dot(n) > 0 && new Vector3().crossVectors(m, n).length() <= TOLERANCES.planeResolveAgreement);
    if (points.some((p, i) => atCrown[i] && height(p) < -near)) return false;
    return normals.every((m, i) => {
        const j = (i + 1) % normals.length, next = normals[j];
        if (atCrown[i] || atCrown[j]) return !!m && !!next;
        if (!m || !next || m.dot(n) <= 0 || next.dot(n) <= 0) return !!m && !!next;
        return m.angleTo(n) + n.angleTo(next) - m.angleTo(next) > ANGULAR_RESOLUTION;
    });
}

/** Whether `face` of the piece lies whole under the pushed one, seen along `n`. */
function liesUnder(mesh: HalfEdgeMesh, face: Face, pushed: Face, height: (p: Vector3) => number, n: Vector3, near: number): boolean {
    const shadow = pointsOf(mesh, face).map((p) => p.clone().addScaledVector(n, -height(p)));
    const middle = shadow.reduce((sum, p) => sum.add(p), new Vector3()).divideScalar(shadow.length);
    // Read a hair inside its own outline: a hole through the part ends on the outline of the pushed face.
    return shadow.every((p) => pointInFaceTrimmedTriState(mesh, p.addScaledVector(middle.clone().sub(p).normalize(), 2 * near), pushed) === 'inside');
}

/**
 * Whether a face at a corner of the `pushed` one shows, before anything is
 * cut, that the piece above `depth` (negative) is not the push of the face:
 * curved, neither cylinder nor cone (the ball corner between three rounded
 * edges), and reaching out from under the pushed face above that depth. The
 * piece would hold that part of it and {@link sliceBeneath} give it up.
 */
function cornerStandsOut(mesh: HalfEdgeMesh, pushed: Face, height: (p: Vector3) => number, depth: number, n: Vector3, near: number): boolean {
    const corners = new Set(mesh.getFaceVertices(pushed, 'all'));
    return [...mesh.faces.values()].some((face) => {
        if (face === pushed || flatFaceNormal(mesh, face) || railCircles(face) || !mesh.getFaceVertices(face, 'all').some((v) => corners.has(v))) return false;
        const shadow = pointsOf(mesh, face).filter((p) => height(p) > depth + near).map((p) => p.clone().addScaledVector(n, -height(p)));
        // A point is out only where it is out by more than the hair `liesUnder` allows, whichever way that is taken.
        const middle = shadow.reduce((sum, p) => sum.add(p), new Vector3()).divideScalar(Math.max(shadow.length, 1));
        return shadow.some((p) => pointInFaceTrimmedTriState(mesh, p, pushed) === 'outside'
            && pointInFaceTrimmedTriState(mesh, p.clone().addScaledVector(middle.clone().sub(p).normalize(), 4 * near), pushed) === 'outside');
    });
}

/**
 * Whether edges that stay above `depth` (negative) lead from the `pushed` face
 * to a corner higher than it: nothing cuts them, so the piece above that depth
 * goes on above the face and {@link sliceBeneath} would give it up.
 */
function goesOnAbove(mesh: HalfEdgeMesh, pushed: Face, height: (p: Vector3) => number, depth: number, near: number): boolean {
    const from = new Map<Vertex, HalfEdge[]>();
    for (const h of mesh.halfEdges.values()) {
        const start = h.twin?.vertex, out = start && from.get(start);
        if (out) out.push(h);
        else if (start) from.set(start, [h]);
    }
    const queue = [...mesh.getFaceVertices(pushed, 'outer')], seen = new Set(queue);
    for (const v of queue) {
        for (const h of from.get(v) ?? []) {
            const at = height(h.vertex.position);
            if (seen.has(h.vertex) || at <= depth + near) continue;
            if (h.curve.type !== 'line' && densifiedLoop(mesh, [h]).some((p) => height(p) <= depth + near)) continue;
            if (at > near) return true;
            seen.add(h.vertex);
            queue.push(h.vertex);
        }
    }
    return false;
}

/** The angle from `a` round to `b`, both square to the unit `about`, counterclockwise: 0 to a full turn. */
function turnFrom(a: Vector3, b: Vector3, about: Vector3): number {
    const angle = libm.atan2(new Vector3().crossVectors(a, b).dot(about), a.dot(b));
    return angle < 0 ? angle + 2 * Math.PI : angle;
}

/**
 * Whether every corner of `mesh` has a way up it to one of the pushed
 * face's (`height` 0, up along `n`): along an edge, or across a face that
 * goes on above the corner (over the head of a window). One with none is the
 * top of something that stands on its own (a post in a slot), which the face
 * does not sweep.
 */
function allRiseToFace(mesh: HalfEdgeMesh, n: Vector3, height: (p: Vector3) => number, near: number): boolean {
    const level = new Map<Vertex, Vertex[]>(), rises = new Set<Vertex>();
    for (const face of mesh.faces.values()) {
        const flat = flatFaceNormal(mesh, face)?.normalize();
        for (const loop of [face.outerLoop, ...face.innerLoops].map((_, i) => mesh.getFaceHalfEdges(face, i === 0 ? 'outer' : i - 1))) {
            loop.forEach((he, i) => {
                const before = loop[(i + loop.length - 1) % loop.length], from = before.vertex, at = height(from.position);
                const [out, back] = [densifiedLoop(mesh, [he])[0], densifiedLoop(mesh, [before]).at(-2) ?? before.twin?.vertex.position];
                if (at > -near || height(out) > at + near) { rises.add(from); return; }
                if (Math.abs(height(he.vertex.position) - at) <= near) level.set(from, [...level.get(from) ?? [], he.vertex]);
                const front = flat ?? curvedFaceNormalAt(mesh, face, from.position);
                if (!front || !back) return;
                const up = n.clone().addScaledVector(front, -n.dot(front)), inFace = (p: Vector3): Vector3 => p.clone().sub(from.position).projectOnPlane(front);
                if (up.length() > ANGULAR_RESOLUTION && turnFrom(inFace(out), up, front) < turnFrom(inFace(out), inFace(back), front)) rises.add(from);
            });
        }
    }
    for (let more = true; more;) {
        more = false;
        for (const [v, beside] of level) if (!rises.has(v) && beside.some((w) => rises.has(w))) { rises.add(v); more = true; }
    }
    return [...mesh.vertices.values()].every((v) => rises.has(v));
}

/**
 * Whether a round face beside the flat `face` carries it on without a crease
 * (a rounded edge, a slab's round end): it holds its surface as a chamfer does,
 * yet has no line in the face's plane for the edge between them to slide along.
 * @internal
 */
export function runsIntoRounding(mesh: HalfEdgeMesh, face: Face): boolean {
    const n = flatFaceNormal(mesh, face)?.normalize();
    return !!n && mesh.getFaceHalfEdges(face, 'outer').some((h) => {
        const beside = h.twin?.face;
        if (!beside || flatFaceNormal(mesh, beside)) return false;
        const m = curvedFaceNormalAt(mesh, beside, h.vertex.position)?.normalize();
        return !!m && m.dot(n) > 0 && new Vector3().crossVectors(m, n).length() <= TOLERANCES.planeResolveAgreement;
    });
}

/**
 * The push of the flat `face` into its part by `distance` (negative), as one
 * cut across the part that takes the piece the face stands on; whether it was
 * made. `false`, the mesh untouched, where that is not the push of the face
 * (see the file's own note) or is not cut exactly.
 * @internal
 */
export function sliceBeneath(mesh: HalfEdgeMesh, face: Face, distance: number): boolean {
    const drill = distance < 0 && !RAIL_SWEEP_HELD ? railSweepOrNull() : null;
    if (!drill) return false;
    const n = flatFaceNormal(mesh, face)?.normalize(), rim = mesh.getFaceVertices(face, 'outer').map((v) => v.position);
    if (!n || rim.length === 0) return false;
    const at = rim[0], height = (p: Vector3): number => p.clone().sub(at).dot(n);
    let size = 0;
    for (const v of mesh.vertices.values()) size = Math.max(size, v.position.distanceTo(at));
    const near = APPROXIMATION_REL * size;
    if (goesOnAbove(mesh, face, height, distance, near) || cornerStandsOut(mesh, face, height, distance, n, near)) return false;
    const u = new Vector3(Math.abs(n.x) < Math.SQRT1_2 ? 1 : 0, Math.abs(n.x) < Math.SQRT1_2 ? 0 : 1, 0).cross(n).normalize().multiplyScalar(4 * size);
    const v = new Vector3().crossVectors(n, u);
    const middle = at.clone().addScaledVector(n, distance), beneath = new HalfEdgeMesh();
    addPolygonPrismShell(beneath, [[-1, 1], [1, 1], [1, -1], [-1, -1]].map(([a, b]) => middle.clone().addScaledVector(u, a).addScaledVector(v, b)), 4 * size);
    const above = mesh.clone();
    if (drill.carveCutterExactly(above, beneath) !== null) return false;
    const level = (m: HalfEdgeMesh, f: Face): boolean => {
        const normal = flatFaceNormal(m, f)?.normalize();
        return !!normal && normal.dot(n) > 0 && new Vector3().crossVectors(normal, n).length() <= ANGULAR_RESOLUTION;
    };
    const isPushed = (m: HalfEdgeMesh, f: Face): boolean => {
        const own = m.getFaceVertices(f, 'outer');
        return own.length === rim.length && f.innerLoops.length === face.innerLoops.length && own.every((w) => rim.some((p) => p.distanceTo(w.position) <= near));
    };
    for (const piece of solidShellsKeepingIds(above, findSolidShells(above).solids)) {
        const faces = [...piece.faces.values()], facing = faces.filter((f) => level(piece, f));
        const pushed = facing.find((f) => isPushed(piece, f));
        if (!pushed) continue;
        const tops = faces.filter((f) => f !== pushed && (flatFaceNormal(piece, f) ? facing.includes(f) : !staysOffCrown(piece, f, n, height, near)));
        if (!tops.every((f) => liesUnder(piece, f, pushed, height, n, near))) return false;
        if (faces.some((f) => pointsOf(piece, f).some((p) => height(p) > near)) || !allRiseToFace(piece, n, height, near)) return false;
        return drill.carveCutterExactly(mesh, piece) === null;
    }
    return false;
}
