/**
 * A wall the push's extrude made that lies on a curved face beside it:
 * rule 20's fold, read on a curved surface.
 *
 * Pushing a face whose edge runs along a curved wall (a box joined to a
 * cylinder through a hole in its wall) stands the new wall on that edge,
 * on the wall's own surface. Where the curved wall goes on past the edge
 * on the side the push goes, the two lie on each other over a strip,
 * back to back. Rule 36 reads such an overlap only in a plane and rule 20
 * only between flat faces, so the result passed the validator as a
 * solid whose surface ran over itself.
 *
 * @module
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import type { RailPairValue } from '../math/RailPairSurface';
import { TOLERANCES } from '../math/KernelTolerances';
import { railPairOfFace } from './RailPairOfFace';
import { projectToRailPair, railPairPoint } from '../math/RailPairEval';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { toleranceContext } from '../ToleranceContext';
import { CENTRAL_DIFFERENCE_STEP } from '../math/tolerances/basis';

/** Samples per hole edge when a hole is read in the curved face's `(u, v)`. */
const HOLE_EDGE_SAMPLES = 9;

/**
 * How far into the new wall it is read, in linear tolerances: far enough
 * that a point on the face beside it is not the shared edge, near enough
 * to read the thinnest strip the two can share.
 */
const STEP_IN_TOLERANCES = 10;

/**
 * The first face the extrude made (not in `before`) that lies on a curved
 * face beside it, past the edge they share, as a report naming the two;
 * `null` when there is none. Read at each shared edge's middle: a point
 * just inside the new wall that is on the curved face's patch, and not in
 * one of its holes, is on both.
 * @internal
 */
export function grownWallOnCurvedFace(mesh: HalfEdgeMesh, before: ReadonlySet<string>): string | null {
    const step = STEP_IN_TOLERANCES * toleranceContext.linear;
    for (const wall of mesh.faces.values()) {
        if (before.has(wall.id)) continue;
        const own = railPairOfFace(wall);
        if (!own) continue;
        for (const h of mesh.getFaceHalfEdges(wall, 'all')) {
            const beside = h.twin?.face;
            if (!beside || !before.has(beside.id) || mesh.isFaceOuterLoopPlanar(beside, TOLERANCES.facePlanarity)) continue;
            const pair = railPairOfFace(beside);
            if (!pair) continue;
            const ends = sampleHalfEdgeUniform(h, 3, mesh);
            const mid = ends[1];
            if (!mid) continue;
            const at = projectToRailPair(own.rails, mid);
            if (at.dist > step) continue;
            // A point `step` from the edge, into the wall: toward the middle of its patch.
            const toward = railPairPoint(own.rails, at.u + (0.5 - at.u) * CENTRAL_DIFFERENCE_STEP, at.v + (0.5 - at.v) * CENTRAL_DIFFERENCE_STEP).sub(mid);
            if (toward.length() === 0) continue;
            const q = mid.clone().add(toward.normalize().multiplyScalar(step));
            const onBeside = projectToRailPair(pair.rails, q);
            if (onBeside.dist > step / 2) continue;
            if (inHole(mesh, beside, pair.rails, onBeside)) continue;
            return `Faces ${wall.id} and ${beside.id}: the wall the push made lies on the curved face beside it`;
        }
    }
    return null;
}

/** Whether `(u, v)` of the curved face `face` lies inside one of its holes. */
function inHole(
    mesh: HalfEdgeMesh,
    face: Face,
    rails: RailPairValue,
    at: { u: number; v: number },
): boolean {
    return face.innerLoops.some((_, i) => {
        const ring: [number, number][] = [];
        let near: { u: number; v: number } | undefined;
        for (const h of mesh.getFaceHalfEdges(face, i)) {
            const pts: Vector3[] = h.curve.type === 'line' ? [h.vertex.position] : sampleHalfEdgeUniform(h, HOLE_EDGE_SAMPLES, mesh).slice(1);
            for (const p of pts) {
                const f = projectToRailPair(rails, p, near);
                near = { u: f.u, v: f.v };
                ring.push([f.u, f.v]);
            }
        }
        let inside = false;
        for (let a = 0, b = ring.length - 1; a < ring.length; b = a++) {
            const [ua, va] = ring[a], [ub, vb] = ring[b];
            if ((va > at.v) !== (vb > at.v) && at.u < ((ub - ua) * (at.v - va)) / (vb - va) + ua) inside = !inside;
        }
        return inside;
    });
}
