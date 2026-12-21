/**
 * The preview of a planned wall (`OffsetWall.ts`): its far side and rim
 * as pairs of points. Moved out of `OffsetWall.ts` (file-size ratchet).
 * @module
 */
import type { Vector3 } from '../math/linear';
import type { HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import type { OffsetWallPlan } from './OffsetWall';
import { edgeIn, planeMoveVertexAt, type PlaneMoveSplit, type PlaneMoveVertex } from './PlaneResolve';
import { arcSegmentsAt } from './PlaneResolveFrames';
import { halfEdgesOfEdge } from './RadialRingCore';
import { revolvedHollowSegments } from './RevolvedHollow';

/**
 * The wall's far side and rim at `distance`, as pairs of points (fresh
 * vectors): the copy of every selected edge, a pillar at each corner of
 * the selection's boundary, and the new edge of each split corner. For
 * previews; changes nothing.
 * @internal
 */
export function offsetWallSegments(mesh: HalfEdgeMesh, plan: OffsetWallPlan, distance: number): Vector3[] {
    // Part of an open sheet: the wall of its detached copy.
    if (plan.part) return offsetWallSegments(plan.part.mesh, plan.part.plan, distance);
    if (plan.revolved) return revolvedHollowSegments(plan.revolved, distance);
    const planned = new Map<Vertex, PlaneMoveVertex>(plan.vertices.map((m) => [m.vertex, m]));
    const splitOf = new Map<Vertex, PlaneMoveSplit>(plan.splits.map((sp) => [sp.vertex, sp]));
    const side = distance >= 0 ? 'positive' : 'negative';
    const at = (v: Vertex, he: HalfEdge): Vector3 => {
        const option = splitOf.get(v)?.[side];
        if (option) return v.position.clone().addScaledVector(edgeIn(he, option.stay.edges) ? option.stay.rate : option.go.rate, distance);
        const m = planned.get(v);
        return m ? planeMoveVertexAt(m, distance) : v.position.clone();
    };
    const pairs: Vector3[] = [];
    const seen = new Set<HalfEdge>();
    for (const arc of plan.arcs) {
        for (const x of halfEdgesOfEdge(arc.halfEdge)) seen.add(x); // each edge once (ADR-110)
        pairs.push(...arcSegmentsAt(arc, distance));
    }
    for (const face of plan.faces) {
        for (const he of mesh.getFaceHalfEdges(face, 'all')) {
            if (seen.has(he) || !he.twin) continue;
            for (const x of halfEdgesOfEdge(he)) seen.add(x);
            pairs.push(at(he.twin.vertex, he), at(he.vertex, he));
        }
    }
    for (const he of plan.boundary) {
        if (plan.rings.includes(he)) continue; // a ring has no seam
        pairs.push(he.vertex.position.clone(), at(he.vertex, he));
    }
    for (const split of plan.splits) {
        const option = split[side];
        if (!option) continue;
        pairs.push(
            split.origin.clone().addScaledVector(option.stay.rate, distance),
            split.origin.clone().addScaledVector(option.go.rate, distance),
        );
    }
    return pairs;
}
