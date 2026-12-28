/**
 * A tongue of a face with no width, folded away before the exact engine is
 * asked again. An imported face's outline can run out along an edge and
 * back along the same line (ABC 00067462: a round wall between two others
 * whose edges with it are one line there, 8 mm long and 1e-17 wide). The
 * solid is sound, but where the other solid crosses the tongue no cut can
 * be made across it, so the pieces either side stay joined
 * (`classify:seams-do-not-divide`).
 *
 * The longer of the tongue's two sides is split where the shorter one
 * ends, the tongue is cut off there, and what is cut off, a hair face, is
 * folded into one edge (`HairFaceFold.ts`): the faces across its two sides
 * become neighbors. Nothing moves by more than the tongue is wide, which is
 * within the tolerance the engines run at. Only tongues that may meet the
 * other operand (their boxes meet) are folded, and only after the exact
 * engine has refused the operands as they are.
 * @internal
 */
import { Box3 } from '../math/linear';
import { sampleHalfEdgeUniform } from '../half-edge/EdgeTessellation';
import { canFold } from '../half-edge/HairFaceFold';
import type { HalfEdge, HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import { splitEdgeForImprint } from '../half-edge/Imprint';
import { edgeHolds, nearestOnEdge } from '../half-edge/ImprintTubes';
import { contractEdge } from '../half-edge/SeamStubContract';
import { cutAcross } from '../half-edge/TongueTips';

/** Points of a tongue's shorter side read against its longer one. */
const SIDE_SAMPLES = 9;

/** A tongue by its two sides: `short` lies along `long`, and the two meet at the tip. */
interface Tongue { short: HalfEdge; long: HalfEdge }

/** The tongue whose tip is where `p` meets the next side of its face, when it is no wider than `width` and may meet `near`. */
function tongueAt(mesh: HalfEdgeMesh, p: HalfEdge, near: Box3, width: number): Tongue | null {
    const q = p.next;
    if (!q || q === p.twin || !p.twin || !q.twin || !canFold(p, q)) return null;
    // The two sides leave the tip together, and one ends on the other or beside its end.
    const from = p.twin.vertex, to = q.vertex;
    if (from === to) return null;
    for (const [short, long, end] of [[p, q, from], [q, p, to]] as Array<[HalfEdge, HalfEdge, Vertex]>) {
        if (end.position.distanceTo(p.vertex.position) <= 2 * width) continue;
        const points = sampleHalfEdgeUniform(short, SIDE_SAMPLES, mesh);
        if (!points.every((s) => edgeHolds(mesh, long, s, width))) continue;
        if (new Box3().setFromPoints(points).expandByScalar(width).intersectsBox(near)) return { short, long };
    }
    return null;
}

/**
 * A copy of `mesh` with each tongue no wider than `width` whose box meets
 * `near` folded into one edge; `null` when none is.
 * @internal
 */
export function foldFlatTongues(mesh: HalfEdgeMesh, near: Box3, width: number): HalfEdgeMesh | null {
    let copy: HalfEdgeMesh | null = null;
    for (const [id, h] of mesh.halfEdges) {
        if (!h.face || !tongueAt(mesh, h, near, width)) continue;
        // On a copy of its own, so that one that will not fold leaves the others.
        const next: HalfEdgeMesh = (copy ?? mesh).clone();
        const at = next.halfEdges.get(id);
        const tongue = at?.face ? tongueAt(next, at, near, width) : null;
        if (tongue && foldTongue(next, tongue, width)) copy = next;
    }
    return copy;
}

/** Cut `t` off where its shorter side ends and fold it into one edge. */
function foldTongue(mesh: HalfEdgeMesh, t: Tongue, width: number): boolean {
    const face = t.short.face!;
    const [keep, end] = t.short.next === t.long ? [t.short.twin!.vertex, t.long.vertex] : [t.short.vertex, t.long.twin!.vertex];
    const p = nearestOnEdge(mesh, t.long, keep.position);
    if (!p) return false;
    const drop = end.position.distanceTo(keep.position) <= width ? end : splitEdgeForImprint(mesh, t.long, p);
    const chord = cutAcross(mesh, face, keep, drop);
    return !!chord && contractEdge(mesh, chord, keep, drop, 2 * width);
}
