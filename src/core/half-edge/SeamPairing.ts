/**
 * Whether two seam edges, one of each operand, are one seam
 * (`sameSeam`), and the seams dropped where two of one operand's shells
 * touch along a line the other operand has one seam on
 * (`alongOwnPartnered`): `SolidImprint` step 4's pairing, moved out.
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { edgeHolds, tubeOf } from './ImprintTubes';
import { frontNormalNear } from './RadialAngles';

const originOf = (h: HalfEdge) => h.twin!.vertex;

/**
 * Whether two faces are of one shell, faces joined across their edges
 * (`twin`), not through a vertex they share: two solids touching along a
 * line, each with its own edge there, are two shells.
 */
function faceShells(mesh: HalfEdgeMesh): (x: Face, y: Face) => boolean {
    const label = new Map<Face, number>();
    let n = 0;
    for (const start of mesh.faces.values()) {
        if (label.has(start)) continue;
        const stack = [start];
        label.set(start, n);
        while (stack.length > 0) {
            const f = stack.pop()!;
            for (const h of mesh.getFaceHalfEdges(f, 'all')) {
                const g = h.twin?.face;
                if (g && !label.has(g)) { label.set(g, n); stack.push(g); }
            }
        }
        n++;
    }
    return (x, y) => label.get(x) === label.get(y);
}

/**
 * How many of `e`'s two faces lie on the other operand beside it: a point
 * of each face a little in from the edge's midpoint, asked of `onOther`.
 */
function facesOnOther(mesh: HalfEdgeMesh, e: HalfEdge, onOther: (p: Vector3) => boolean, tol: number): number {
    let n = 0;
    for (const x of [e, e.twin]) {
        if (!x?.face) continue;
        const pts = sampleHalfEdgeUniform(x, 3, mesh);
        if (pts.length < 3) continue;
        const p0 = pts[0], mid = pts[Math.floor(pts.length / 2)], p1 = pts[pts.length - 1];
        const t = p1.clone().sub(p0);
        const front = frontNormalNear(mesh, x.face, mid);
        if (!front || !(t.lengthSq() > 0)) continue;
        // A face lies to the left of its loop's half-edges, seen from its front.
        const left = front.clone().cross(t).normalize();
        if (onOther(mid.clone().addScaledVector(left, FACE_PROBE_TOLS * tol))) n++;
    }
    return n;
}

/** How many imprint tolerances in from an edge {@link facesOnOther} probes a face. */
const FACE_PROBE_TOLS = 10;

/**
 * Seams to drop where two of `mesh`'s seams lie on one line, each an edge
 * of its own shell (two of the operand's solids touching along the line,
 * each with its own edge, ADR-110), and the other operand has one seam
 * there, which pairs only one: `lonely` was left over, `partnered` took
 * it. The one kept is the edge whose faces lie on the other operand
 * beside it (the shell the other meets across the line); the other's
 * shell meets it only along the line, and its pieces there are classified
 * with the rest of that shell (DeepCAD 0048-00482104: a plank touching a
 * board's edge, the board's face pushed). Where both edges' faces lie on
 * the other alike, neither is dropped and the seam stays unpaired.
 * @internal
 */
export function alongOwnPartnered(
    mesh: HalfEdgeMesh, lonely: readonly HalfEdge[], partnered: readonly HalfEdge[], onOther: (p: Vector3) => boolean, tol: number,
): Set<HalfEdge> {
    const out = new Set<HalfEdge>();
    if (lonely.length === 0 || partnered.length === 0) return out;
    const sameShell = faceShells(mesh);
    for (const h of lonely) {
        const f = h.face ?? h.twin?.face;
        if (!f) continue;
        const p = partnered.find((x) => {
            const g = x.face ?? x.twin?.face;
            return !!g && !out.has(x) && !sameShell(f, g) && sameSeam(mesh, h, mesh, x, tol);
        });
        if (!p) continue;
        // Which shell the other meets across the line is read off which edge's faces lie on it; a tie stays unpaired.
        const onH = facesOnOther(mesh, h, onOther, tol), onP = facesOnOther(mesh, p, onOther, tol);
        if (onH !== onP) out.add(onH > onP ? p : h);
    }
    return out;
}

/**
 * Whether `ha` (of `ma`) and `hb` (of `mb`) are one seam: their ends
 * within `band` and their tubes of each other, and each one's interior
 * samples on the other edge.
 * @internal
 */
export function sameSeam(ma: HalfEdgeMesh, ha: HalfEdge, mb: HalfEdgeMesh, hb: HalfEdge, band: number): boolean {
    return seamEndsAt(ma, ha, mb, hb, band) !== null;
}

/**
 * ADR-309 D1: the one decision of which end of `hb` is which end of `ha`
 * on a seam they share, or `null` when they are no seam (`sameSeam`).
 * `straight`: `hb`'s origin is `ha`'s origin. Where only one assignment
 * puts both pairs of ends within the band, that one; where both do (a seam
 * a band or two long), the one whose chords run the same way, then the one
 * with the shorter sum of end gaps. The sew reads it and asks no more.
 * @internal
 */
export function seamEndsAt(ma: HalfEdgeMesh, ha: HalfEdge, mb: HalfEdgeMesh, hb: HalfEdge, band: number): 'straight' | 'crossed' | null {
    const tol = band + tubeOf(ha) + tubeOf(hb); // ADR-309 D2: the sum, as the seam finder reads an edge on another.
    const a0 = originOf(ha).position, a1 = ha.vertex.position;
    const b0 = originOf(hb).position, b1 = hb.vertex.position;
    const straight = a0.distanceTo(b0) <= tol && a1.distanceTo(b1) <= tol;
    const crossed = a0.distanceTo(b1) <= tol && a1.distanceTo(b0) <= tol;
    if (!straight && !crossed) return null;
    const pa = sampleHalfEdgeUniform(ha, 5, ma);
    const pb = sampleHalfEdgeUniform(hb, 5, mb);
    // Each side's interior points lie on the other's edge, its ends
    // included: on an edge a few bands long they are within a band of an
    // end, where the interior test refuses them (a seam 3.5 to 6 bands
    // long was left unpartnered).
    if (!(pa.slice(1, -1).every((p) => edgeHolds(mb, hb, p, tol)) && pb.slice(1, -1).every((p) => edgeHolds(ma, ha, p, tol)))) return null;
    if (straight !== crossed) return straight ? 'straight' : 'crossed';
    const way = a1.clone().sub(a0).dot(b1.clone().sub(b0));
    if (way !== 0) return way > 0 ? 'straight' : 'crossed';
    return a0.distanceTo(b0) + a1.distanceTo(b1) <= a0.distanceTo(b1) + a1.distanceTo(b0) ? 'straight' : 'crossed';
}


/**
 * Lonely seams paired with the ends two bands apart: each operand placed
 * its end within a band of the one true point, on opposite sides of it.
 * A cylinder tangent to a box's edge puts the end of the cut along that
 * edge anywhere in the band where the two surfaces stay within it, and
 * each operand solves it on its own (verb soak: a box and an arc wedge
 * whose curved wall grazes the box's top edge, intersected). Read only
 * for seams left lonely after every other pairing, so it turns a refusal
 * into a sew whose result is still validated.
 * @internal
 */
export function pairAcrossTwoBands(ma: HalfEdgeMesh, lonelyA: HalfEdge[], mb: HalfEdgeMesh, lonelyB: HalfEdge[], band: number): Array<{ a: HalfEdge; b: HalfEdge; ends: 'straight' | 'crossed' }> {
    const pairs: Array<{ a: HalfEdge; b: HalfEdge; ends: 'straight' | 'crossed' }> = [], used = new Set<HalfEdge>();
    for (const ha of lonelyA) {
        for (const hb of lonelyB) {
            if (used.has(hb)) continue;
            const ends = seamEndsAt(ma, ha, mb, hb, 2 * band);
            if (ends) { used.add(hb); pairs.push({ a: ha, b: hb, ends }); break; }
        }
    }
    return pairs;
}

/**
 * Split a flat face of `mesh` along each straight seam of the other
 * operand left without a partner whose two ends are corners of that face
 * a few bands apart along its loop, with no edge between them. Where a
 * sliver a few bands wide ends across the other solid's face, one operand
 * cuts the sliver's end along the face's edge and the other reads that cut
 * as lying on its own boundary, within the band of a corner the sliver
 * pokes past the face by (verb soak: a curved wall pushed 1.5e-6 at a
 * tolerance of 3.75e-7). The chord makes the partner. Returns how many
 * faces were split.
 * @internal
 */
export function splitAtLonelyChords(mesh: HalfEdgeMesh, lonely: readonly HalfEdge[], band: number): number {
    const reach = 8 * band;
    const vertexAt = (p: Vector3): Vertex | null => {
        let best: Vertex | null = null, d = band;
        for (const v of mesh.vertices.values()) { const e = v.position.distanceTo(p); if (e <= d) { d = e; best = v; } }
        return best;
    };
    let n = 0;
    for (const h of lonely) {
        if (h.curve.type !== 'line' || !h.twin) continue;
        const p0 = h.twin.vertex.position, p1 = h.vertex.position;
        if (p0.distanceTo(p1) > reach) continue;
        const v0 = vertexAt(p0), v1 = vertexAt(p1);
        if (!v0 || !v1 || v0 === v1) continue;
        for (const f of mesh.faces.values()) {
            if (f.surface.kind !== 'planar' || !f.outerLoop) continue;
            const loop: HalfEdge[] = [];
            let e: HalfEdge = f.outerLoop;
            do { loop.push(e); e = e.next!; } while (e !== f.outerLoop && loop.length <= mesh.halfEdges.size);
            const i0 = loop.findIndex((x) => x.vertex === v0), i1 = loop.findIndex((x) => x.vertex === v1);
            if (i0 < 0 || i1 < 0) continue;
            // The shorter way round the loop between the two corners: a short path of two edges or more.
            const path = (from: number, to: number): number => { let len = 0, k = 0; for (let i = from; i !== to; i = (i + 1) % loop.length, k++) { const x = loop[(i + 1) % loop.length]; len += x.twin!.vertex.position.distanceTo(x.vertex.position); } return k >= 2 && k <= 3 ? len : Infinity; };
            if (Math.min(path(i0, i1), path(i1, i0)) > reach) continue;
            mesh.splitFace(f, v0, v1);
            n++;
            break;
        }
    }
    return n;
}
