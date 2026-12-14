/**
 * A flat face whose boundary runs back along itself: two straight edges of
 * one loop that lie on one line, point opposite ways and overlap over more
 * than the weld. The face is then two regions joined by a bridge of no
 * width, which no rule of the validator reads as wrong (rule 8g leaves
 * edges lying along each other to the degenerate-face rules, and rule 34
 * reads only faces of no area), but which is not a face: a triangulation
 * of its loop fills the bridge's whole length (fuzz hunt bucket
 * d51db0e2ea).
 *
 * The BSP engine's curved re-fit makes one where a facet of a curved
 * operand cut a strip of a flat face a chord's sag wide (a box top under a
 * cylinder whose wall touches the box's side along the top edge): the
 * re-fit puts the strip's far side back on the true surface, which is the
 * strip's near side, and the strip closes to nothing while it still joins
 * the two pieces of the face either side of it. The re-fit is not accepted
 * then; the faceted assembly, where the strip still has its width, is
 * returned instead (`MeshBoolean.ts`).
 */
import type { Face, HalfEdge, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { scaleFor } from '../math/ScaleRelativeTolerance';
import { LOOP_BOX_PAD_REL } from '../math/tolerances/halfEdge';
import { isFlatFace } from '../half-edge/FlatFace';

/** The parameter of `p` along `a → b`, in lengths of `a → b`, and its distance off that line. */
function onLine(p: HalfEdge['vertex']['position'], a: HalfEdge['vertex']['position'], dx: number, dy: number, dz: number, len2: number): { t: number; off: number } {
    const wx = p.x - a.x, wy = p.y - a.y, wz = p.z - a.z;
    const t = (wx * dx + wy * dy + wz * dz) / len2;
    const ox = wx - t * dx, oy = wy - t * dy, oz = wz - t * dz;
    return { t, off: Math.sqrt(ox * ox + oy * oy + oz * oz) };
}

/**
 * Whether straight edges `e` and `f` lie along one line within `band`,
 * point opposite ways, and overlap over more than `band`.
 */
function runsBackAlong(e: HalfEdge, f: HalfEdge, band: number): boolean {
    const a = e.twin!.vertex.position, b = e.vertex.position;
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
    const len2 = dx * dx + dy * dy + dz * dz;
    if (!(len2 > band * band)) return false;
    const p = onLine(f.twin!.vertex.position, a, dx, dy, dz, len2);
    const q = onLine(f.vertex.position, a, dx, dy, dz, len2);
    if (p.off > band || q.off > band) return false;
    // Opposite ways: f runs from the larger parameter to the smaller.
    if (!(p.t > q.t)) return false;
    const len = Math.sqrt(len2);
    const overlap = (Math.min(1, p.t) - Math.max(0, q.t)) * len;
    return overlap > band;
}

/**
 * The first flat face of `mesh` whose loop (outer or inner) runs back
 * along itself by more than `band`, as `"<face id>: <edge> runs back along
 * <edge>"`, or `null` when none does.
 * @internal
 */
export function foldedBackLoop(mesh: HalfEdgeMesh, band: number): string | null {
    for (const face of mesh.faces.values()) {
        const folded = faceFoldsBack(mesh, face, band);
        if (folded) return `${face.id}: ${folded[0].id} runs back along ${folded[1].id}`;
    }
    return null;
}

/**
 * The two straight edges of a loop (outer or inner) of `face` that run
 * back along each other by more than `band`, or `null`: also `null` for a
 * face that is not flat. `band` defaults to the rule-8g band of the
 * face's corners (`LOOP_BOX_PAD_REL` of their extent).
 * @internal
 */
export function faceFoldsBack(mesh: HalfEdgeMesh, face: Face, band?: number): [HalfEdge, HalfEdge] | null {
    if (face.surface.kind !== 'planar' && !(face.surface.kind === 'ruled' && isFlatFace(mesh, face))) return null;
    const pad = band ?? LOOP_BOX_PAD_REL * scaleFor(mesh.getFaceVertices(face, 'outer').map((v) => v.position));
    for (const start of [face.outerLoop, ...face.innerLoops]) {
        if (!start) continue;
        const loop: HalfEdge[] = [];
        let h: HalfEdge | null = start;
        do {
            if (!h.twin) break;
            if (!h.curve || h.curve.type === 'line') loop.push(h);
            h = h.next;
        } while (h && h !== start && loop.length <= mesh.halfEdges.size);
        for (let i = 0; i < loop.length; i++) {
            for (let j = i + 1; j < loop.length; j++) {
                if (runsBackAlong(loop[i], loop[j], pad)) return [loop[i], loop[j]];
            }
        }
    }
    return null;
}
