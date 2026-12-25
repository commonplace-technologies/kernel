/**
 * Whether the lines a split would take into a flat face's new outline
 * cross that outline. `makeFaceEdge` splits a face along a chord to the
 * tip of a run of loose lines drawn into the face; the run becomes part of
 * the new loops. A run that leaves the face across its edge, with no
 * vertex where it crosses, then makes a loop that crosses itself
 * (validator rule 8g; fuzz hunt bucket 2f372b6604: a line from an
 * octagon's corner bent out past the octagon's far side and back to its
 * middle, then a chord from another corner to that middle).
 */
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import type { Vector3 } from '../math/linear';
import { flatPlane, segmentCrossesFlatFaceLoop } from './HoleBridge';
import { LOOP_BOX_PAD_REL } from '../math/tolerances/halfEdge';
import { collectVertexRing } from './VertexRing';

/** The far ends of the loose lines (no face on either side) at `v`. */
function looseNeighbors(mesh: HalfEdgeMesh, v: Vertex): Vertex[] {
    if (!v.halfEdge) return [];
    return collectVertexRing(v, mesh.loopWalkBound(), 'wireRunCrossesFlatFaceLoop')
        .filter((h) => !h.face && !h.twin?.face)
        .map((h) => h.vertex);
}

/**
 * Does the run of loose lines from an end of the chord `v1 → v2` that is
 * not on `face`'s loops back to those loops cross a loop of the flat face
 * `face` ({@link segmentCrossesFlatFaceLoop}, segment by segment)? The run
 * is followed through vertices with exactly two loose lines; it stops at a
 * vertex of the face's loops, a tip, or a fork. `false` for a face that is
 * not flat.
 * @internal
 */
export function wireRunCrossesFlatFaceLoop(mesh: HalfEdgeMesh, face: Face, v1: Vertex, v2: Vertex): boolean {
    const onLoops = new Set(mesh.getFaceVertices(face, 'all'));
    for (const end of [v1, v2]) {
        let prev: Vertex | null = null;
        let v = end;
        const seen = new Set<Vertex>();
        while (!onLoops.has(v) && !seen.has(v)) {
            seen.add(v);
            const next = looseNeighbors(mesh, v).filter((w) => w !== prev && w !== (v === v1 ? v2 : v === v2 ? v1 : null));
            if (next.length !== 1) break;
            if (segmentCrossesFlatFaceLoop(mesh, face, v, next[0])) return true;
            prev = v;
            v = next[0];
        }
    }
    return false;
}

/**
 * Does the chord `v1 → v2` of the flat face `face` cross a straight loose
 * line lying in the face, or pass through one's vertex, between its own
 * ends? The loose lines read are those joined, through loose lines, to the
 * chord's ends or to the face's loops: the lines a split along the chord
 * would take into its new loops or leave in one of its faces. A line the
 * chord crosses with no vertex there then makes a loop that crosses
 * itself, or a loose line that leaves its face across the chord (validator
 * rule 8g; fuzz hunt bucket 2f372b6604: a chord across an octagon through
 * the end of a line drawn into it and across another). Read in the face's
 * plane with the band rule 8g reads its outline with. `false` for a face
 * that is not flat; a curved loose line is not read.
 * @internal
 */
export function chordMeetsLooseLines(mesh: HalfEdgeMesh, face: Face, v1: Vertex, v2: Vertex): boolean {
    const plane = flatPlane(mesh, face);
    if (!plane) return false;
    const band = LOOP_BOX_PAD_REL * plane.extent;
    const a = v1.position;
    const dir = v2.position.clone().sub(a);
    const len = dir.length();
    if (!(len > 2 * band)) return false;
    dir.multiplyScalar(1 / len);
    const across = plane.normal.clone().cross(dir);
    const side = (q: Vector3): number => q.clone().sub(a).dot(across);
    const along = (q: Vector3): number => q.clone().sub(a).dot(dir);
    const offPlane = (q: Vector3): boolean => Math.abs(q.clone().sub(plane.origin).dot(plane.normal)) > band;
    // Strictly inside the chord, clear of both its ends.
    const inside = (t: number): boolean => t > band && t < len - band;
    const seen = new Set<Vertex>();
    const queue: Vertex[] = [v1, v2, ...mesh.getFaceVertices(face, 'all')];
    const read = new Set<HalfEdge>();
    while (queue.length > 0) {
        const v = queue.pop()!;
        if (seen.has(v) || !v.halfEdge) continue;
        seen.add(v);
        for (const h of collectVertexRing(v, mesh.loopWalkBound(), 'chordMeetsLooseLines')) {
            if (h.face || h.twin?.face || read.has(h) || (h.twin && read.has(h.twin))) continue;
            read.add(h);
            const w = h.vertex;
            queue.push(w);
            if (h.curve && h.curve.type !== 'line') continue;
            const p = v.position;
            const q = w.position;
            if (offPlane(p) || offPlane(q)) continue;
            // A vertex of the line on the chord (not one of its ends).
            for (const [x, at] of [[v, p], [w, q]] as const) {
                if (x !== v1 && x !== v2 && Math.abs(side(at)) <= band && inside(along(at))) return true;
            }
            const sp = side(p);
            const sq = side(q);
            if (Math.abs(sp) <= band || Math.abs(sq) <= band || Math.sign(sp) === Math.sign(sq)) continue;
            if (inside(along(p) + (along(q) - along(p)) * (sp / (sp - sq)))) return true;
        }
    }
    return false;
}
