/**
 * The island a pipe cut out of a flat floor under ADR-106 Phase 4, as a
 * model saved then holds it: two `surface-intersection` edges round the
 * curve the floor shares with the pipe (charted on the floor's rails and
 * the pipe's), a hole in the floor and a face filling it, both
 * `trimmed-rail` on the floor's rails. No face lies on the pipe: the
 * cutter was held by value. Offset slides such an island along the pipe
 * (`TrimmedRailOffset`'s `tube` edge, decision 2026-10-05).
 *
 * The cut is made by the live K7 `imprint` along a chart built by
 * `surfaceIntersectionAlong`; the two faces are then tagged as Phase 4
 * tagged them. (Phase 4's own single-face cut, `imprintSurfaceIntersection`,
 * was removed on 2026-10-18; Imprint Intersections now draws a plane's cut of a
 * pipe as an arc or an ellipse, ADR-106 Q4, and leaves the island flat.)
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { imprint, surfaceIntersectionAlong } from './Imprint';
import { railPairOfFace } from './RailPairOfFace';
import { loopUV, uvSignedArea } from './TrimmedRail';
import { type RailPairValue, cloneRailPair, flipRailPair, railPairPoint } from '../math/RailPairSurface';

/** @internal */
export interface CutterIsland {
    island: Face;
    /** One half-edge of each of the island's two edges. */
    edges: HalfEdge[];
}

/**
 * Cut the island `pipe` (a rail pair of two whole circles, its rulings
 * crossing the floor) leaves in the flat ruled `floor`. Throws when the
 * curve cannot be charted or does not cut the floor.
 * @internal
 */
export function cutterIsland(mesh: HalfEdgeMesh, floor: Face, pipe: RailPairValue): CutterIsland {
    const carried = railPairOfFace(floor);
    if (!carried) throw new Error('cutterIsland: the floor has no rail pair');
    const outline = mesh.getFaceHalfEdges(floor, 'outer').map((h) => h.vertex.position);
    // The pieces are `trimmed-rail`: their outer loops run counter-clockwise in `(u, v)`.
    const rails = uvSignedArea(loopUV(carried.rails, outline)) < 0 ? flipRailPair(carried.rails) : carried.rails;
    // The floor's plane (Newell), and where each ruling of the pipe meets it.
    const n = new Vector3();
    for (let i = 0; i < outline.length; i++) {
        const a = outline[i], b = outline[(i + 1) % outline.length];
        n.x += (a.y - b.y) * (a.z + b.z);
        n.y += (a.z - b.z) * (a.x + b.x);
        n.z += (a.x - b.x) * (a.y + b.y);
    }
    n.normalize();
    const o = outline[0];
    const point = (s: number): Vector3 => {
        const p = railPairPoint(pipe, s, 0), q = railPairPoint(pipe, s, 1);
        const d = q.clone().sub(p);
        return p.addScaledVector(d, o.clone().sub(p).dot(n) / d.dot(n));
    };
    const curve = surfaceIntersectionAlong(point, rails, pipe);
    if (!curve) throw new Error('cutterIsland: the shared curve could not be charted');
    const done = imprint(mesh, [{ curve, start: point(0), end: point(1) }], [floor]).faces[0];
    const island = done.pieces.find((f) => f !== floor);
    if (!island || done.edges.length === 0) throw new Error(`cutterIsland: the floor was not cut (${done.skipped.map((s) => s.reason).join(', ')})`);
    for (const f of [floor, island]) {
        f.surface = { kind: 'trimmed-rail', rails: cloneRailPair(rails), sourceKind: carried.sourceKind };
    }
    return { island, edges: done.edges };
}
