/**
 * ADR-106 D6 — a cut vertex of the BSP re-fit where the curve two walls
 * share crosses itself.
 *
 * Around such a vertex the faces alternate between the two walls (this
 * wall, the other, this, the other): four branches of the shared curve
 * meet there, and the walls are tangent. Put on the nearest point of one
 * branch (the reading every other cut vertex on the curve gets), the
 * corner lands along that branch, past the crossing by the facets'
 * tangential error, which near a tangency is the square root of their
 * sagitta, not the sagitta. The runs either side then hold points of both
 * branches, no exact curve fits them, and the faces keep their chords
 * (OCCT `bop*_simple ZE2`: two cylinders of one radius whose axes cross,
 * volume 5e-4 off). The vertex goes to the crossing itself
 * ({@link ruledIntersectionCrossing}).
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { Face, HalfEdge, Vertex } from '../half-edge/HalfEdgeMesh';
import { ringNext } from '../half-edge/VertexRing';
import { type RailPairValue, projectToRailPair } from '../math/RailPairSurface';
import type { RuledPair } from '../math/RuledRuledIntersection';
import { ruledIntersectionCrossing } from '../math/RuledIntersectionCrossing';
import { CUT_VERTEX_SNAP_REL } from '../math/tolerances/other';

/**
 * How far from the facets' corner the crossing may be, per unit of the
 * wall's scale: the tangential reach of a cut vertex's sagitta-sized
 * error where the walls are tangent, `√(sagitta · scale)`.
 */
const CROSSING_REACH_REL = Math.sqrt(CUT_VERTEX_SNAP_REL);

/**
 * The crossing `v` belongs at, when the faces at it (`around`, its fan,
 * then over every fan: `outgoingOf`, every half-edge leaving it) alternate between this region's wall (`region`,
 * or another region of the same source `selfId`) and ONE other wall at
 * least twice round, over all its fans; `null` when
 * they do not, or no crossing is found within reach (the caller reads the
 * vertex as before).
 * @internal
 */
export function sharedCurveCrossing(
    v: Vertex,
    around: readonly Face[],
    outgoingOf: (v: Vertex) => readonly HalfEdge[],
    region: ReadonlySet<Face>,
    selfId: number | undefined,
    otherSurface: (f: Face) => { id: number; rails: RailPairValue } | null,
    pairWith: (id: number, rails: RailPairValue) => RuledPair,
    u: number,
    scale: number,
): Vector3 | null {
    let other: { id: number; rails: RailPairValue } | null = null;
    /** Is a face this wall's (true) or the other's (false)? `null`: neither. */
    const sideOf = (f: Face | null): boolean | null => {
        if (!f) return null;
        if (region.has(f)) return true;
        const o = otherSurface(f);
        if (!o) return null;
        if (o.id === selfId) return true;
        if (other && other.id !== o.id) return null;
        other = o;
        return false;
    };
    // Only the two walls in the fan read first (the cheap test: most cut
    // vertices have a flat face, or a third wall, at them).
    if (around.some((f) => sideOf(f) === null)) return null;
    const outgoing = outgoingOf(v);
    if (outgoing.length < 4) return null;
    // Every fan at the vertex: where the walls cross on a cut that keeps
    // the material between them, the vertex is a pinch, two fans of two
    // faces each.
    let changes = 0;
    const seen = new Set<HalfEdge>();
    for (const start of outgoing) {
        if (seen.has(start)) continue;
        const side: boolean[] = [];
        let h: HalfEdge | null = start;
        for (let i = 0; h && !seen.has(h); i++) {
            if (i > outgoing.length) return null;
            seen.add(h);
            const s = sideOf(h.face);
            if (s === null) return null;
            side.push(s);
            h = ringNext(h);
        }
        if (h !== start) return null;
        for (let i = 0; i < side.length; i++) if (side[i] !== side[(i + 1) % side.length]) changes++;
    }
    if (changes < 4 || !other) return null;
    const wall = other as { id: number; rails: RailPairValue };
    const pair = pairWith(wall.id, wall.rails);
    if (pair.parallel) return null;
    const q = projectToRailPair(wall.rails, v.position);
    const x = ruledIntersectionCrossing(pair, u, q.u);
    if (!x || x.point.distanceTo(v.position) > CROSSING_REACH_REL * scale) return null;
    return x.point;
}
