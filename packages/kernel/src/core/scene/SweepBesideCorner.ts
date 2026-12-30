/**
 * Closing what is left open of a straight edge's sweep where solids touch.
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { HalfEdge, HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import { closeWithOwnCorners } from '../arrangement/ArrangementFaceSync';
import { activeWeldTolerance } from '../half-edge/Cutter';

/**
 * Solids that touch along a line have an edge each there, and what is left
 * of a sweep beside it stays open: drawn lines read no plane with two edges
 * on one line. Close the loops left, those edges read as one, between the
 * edges in the quad that the edge from `a` to `b` sweeps under `delta`.
 * Where a corner of one solid stands on an edge of the other, the loop runs
 * along only part of that edge, which no face can: the edge is split at the
 * corner first.
 * @internal
 */
export function closeSweepBesideCorners(mesh: HalfEdgeMesh, a: Vector3, b: Vector3, delta: Vector3): void {
    const tol = activeWeldTolerance();
    const along = b.clone().sub(a);
    const normal = along.clone().cross(delta);
    const area2 = normal.lengthSq();
    const slack = tol * Math.max(along.length(), delta.length()) / Math.sqrt(area2);
    /** Whether `p` lies in the swept quad, its outline too. */
    const inQuad = (p: Vector3): boolean => {
        const d = p.clone().sub(a);
        if (Math.abs(d.dot(normal)) > tol * Math.sqrt(area2)) return false;
        const s = d.clone().cross(delta).dot(normal) / area2;
        const t = along.clone().cross(d).dot(normal) / area2;
        return [s, t].every((x) => x >= -slack && x <= 1 + slack);
    };
    const corners = [...mesh.vertices.values()].filter((v) => inQuad(v.position));
    /** Whether `v` stands on `he`, a straight edge, between its ends. */
    const passes = (he: HalfEdge, v: Vertex): boolean => {
        const p = he.twin!.vertex.position, q = he.vertex.position;
        if (he.curve.type !== 'line' || v.position.distanceTo(p) <= tol || v.position.distanceTo(q) <= tol) return false;
        const d = q.clone().sub(p);
        const t = v.position.clone().sub(p).dot(d) / d.lengthSq();
        return t > 0 && t < 1 && p.clone().addScaledVector(d, t).distanceTo(v.position) <= tol;
    };
    for (const v of corners) {
        for (const he of [...mesh.halfEdges.values()]) if (mesh.halfEdges.get(he.id) === he && he.twin && passes(he, v)) mesh.splitEdge(he, v.position);
    }
    const open = [...mesh.halfEdges.values()].filter((he) => !he.face && he.twin && inQuad(he.vertex.position) && inQuad(he.twin.vertex.position));
    closeWithOwnCorners(mesh, open, {}, undefined, true);
}
