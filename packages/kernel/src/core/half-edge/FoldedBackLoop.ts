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
 *
 * An Offset slide makes one where it carries a corner along a side edge
 * past the edge's far end (ABC-0007 00077020): the side face beside it
 * folds back over itself. Validator rule 43 (`foldedBackFaces`, opt-in:
 * `checkFoldedBack`) reads
 * every flat face for it.
 */
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { scaleFor } from '../math/ScaleRelativeTolerance';
import { RESOLUTION_REL } from '../math/tolerances/basis';
import { newellNormal } from './ShortCurvedLoop';
import { isFlatFace } from './FlatFace';

/**
 * How far off one line two edges may lie and still fold back, as a
 * fraction of the face's extent: resolution, not the rule-8g band. A fold
 * lies on its line to rounding (a corner slid along its own edge, a strip
 * closed to nothing); a groove or wall a hair over the 8g band wide is a
 * feature (a 0.4 mm groove on a 300 m site, ADR-126 local tolerance).
 */
const FOLDED_BACK_REL = RESOLUTION_REL;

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
 * face that is not flat. `band` defaults to resolution (`FOLDED_BACK_REL`) of the
 * face's corners' extent. With `skipNoWidth`, a loop of straight edges
 * whose area is no more than `band` times its extent (no wider than the
 * band anywhere) is not read.
 * @internal
 */
export function faceFoldsBack(mesh: HalfEdgeMesh, face: Face, band?: number, skipNoWidth = false): [HalfEdge, HalfEdge] | null {
    if (face.surface.kind !== 'planar' && !(face.surface.kind === 'ruled' && isFlatFace(mesh, face))) return null;
    const loops = loopsOf(mesh, face);
    const pad = band ?? FOLDED_BACK_REL * scaleFor((loops[0] ?? []).map((h) => h.vertex.position));
    for (const all of loops) {
        const pair = loopRunsBack(all, pad, skipNoWidth);
        if (pair) return pair;
    }
    return null;
}

/** The loops of `face` (outer, then inner), each as its half-edges in order, up to a half-edge with no twin. */
function loopsOf(mesh: HalfEdgeMesh, face: Face): HalfEdge[][] {
    const loops: HalfEdge[][] = [];
    for (const start of [face.outerLoop, ...face.innerLoops]) {
        if (!start) continue;
        const loop: HalfEdge[] = [];
        let h: HalfEdge | null = start;
        do {
            if (!h.twin) break;
            loop.push(h);
            h = h.next;
        } while (h && h !== start && loop.length <= mesh.halfEdges.size);
        loops.push(loop);
    }
    return loops;
}

/**
 * Would joining flat faces `a` and `b` into one make a face whose loop
 * runs back along itself (rule 43): a straight edge of one runs back along
 * a straight edge of the other that is not its twin, at resolution of
 * their corners. Two faces either side of a line where a solid touches
 * itself, nothing shared (ADR-034 property 5), each hold one of the two
 * edges along that line: joined, the face would reach the line, run along
 * it, and come back along the other edge, a bridge of no width (Thingi10K
 * 229602: a round groove tangent to an end wall). The edges the two faces
 * share go when they join, so they are not read.
 * @internal
 */
export function joinFoldsBack(mesh: HalfEdgeMesh, a: Face, b: Face): boolean {
    const side = new Map<HalfEdge, Face>();
    for (const f of [a, b]) {
        for (const loop of loopsOf(mesh, f)) {
            for (const h of loop) if (h.twin!.face !== a && h.twin!.face !== b && (!h.curve || h.curve.type === 'line')) side.set(h, f);
        }
    }
    const all = [...side.keys()];
    const pad = FOLDED_BACK_REL * scaleFor(all.map((h) => h.vertex.position));
    return sweepPairs(all, pad, (e, f) => side.get(e) !== side.get(f)) !== null;
}

/** The two straight edges of `all` (one loop) that run back along each other by more than `pad`, or `null`. */
function loopRunsBack(all: readonly HalfEdge[], pad: number, skipNoWidth: boolean): [HalfEdge, HalfEdge] | null {
    const loop = all.filter((h) => !h.curve || h.curve.type === 'line');
    // A loop no wider than the band anywhere (a needle triangle, a strip closed to nothing) is all fold:
    // whether it has area is rule 34's to read. A fold is a spike of a face that has area.
    if (skipNoWidth && loop.length === all.length) {
        const corners = loop.map((h) => h.vertex.position);
        if (newellNormal(corners).length() <= pad * scaleFor(corners)) return null;
    }
    return sweepPairs(loop, pad);
}

/**
 * Would a new face whose loop is `path` (straight edges, in order) run
 * back along itself, as rule 43 reads a face: at resolution of its
 * corners' extent, a loop no wider than that anywhere left to the
 * degenerate-face rules. Read by the quick fill of a free loop
 * (`LoopFill.fillFreeLoop`) before it makes a face: the loop stays lines.
 * @internal
 */
export function candidateLoopFoldsBack(path: readonly HalfEdge[]): boolean {
    return loopRunsBack(path, FOLDED_BACK_REL * scaleFor(path.map((h) => h.vertex.position)), true) !== null;
}

/**
 * Validator rule 43: no flat face's loop runs back along itself
 * (`faceFoldsBack`, at resolution of the face's corners). One error
 * per face, naming the two edges. A loop no wider than resolution
 * anywhere (a needle triangle, a strip closed to nothing) is all fold:
 * whether it has area is rule 34's to read (facet imports keep needles of
 * a hair's area, the Boolean fallback strips a hair wide). A face whose loop
 * does not close, or whose curves cannot be sampled, is left to rules 2,
 * 7c and 7d.
 * @internal
 */
export function foldedBackFaces(mesh: HalfEdgeMesh): string[] {
    const errors: string[] = [];
    for (const [faceId, face] of mesh.faces) {
        let folded: [HalfEdge, HalfEdge] | null = null;
        try { folded = faceFoldsBack(mesh, face, undefined, true); } catch (e) {
            // A broken loop is rule 2's to report, a rail or trim that cannot be sampled rule 7c's or 7d's.
            if (!(e instanceof Error)) throw e;
        }
        if (folded) errors.push(`Face ${faceId}: edge ${folded[1].id} runs back along edge ${folded[0].id} (rule 43)`);
    }
    return errors;
}

/**
 * The first two edges of `loop` that run back along each other, by a
 * sweep along the loop's longest axis: only edges whose spans on that axis
 * overlap (padded by `pad`) are compared, so a face of many edges (a facet
 * import's) costs about n log n, not n².
 */
function sweepPairs(loop: readonly HalfEdge[], pad: number, read: (e: HalfEdge, f: HalfEdge) => boolean = () => true): [HalfEdge, HalfEdge] | null {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const h of loop) {
        const p = h.vertex.position;
        lo[0] = Math.min(lo[0], p.x); lo[1] = Math.min(lo[1], p.y); lo[2] = Math.min(lo[2], p.z);
        hi[0] = Math.max(hi[0], p.x); hi[1] = Math.max(hi[1], p.y); hi[2] = Math.max(hi[2], p.z);
    }
    const axis = [0, 1, 2].reduce((a, k) => (hi[k] - lo[k] > hi[a] - lo[a] ? k : a), 0);
    const at = (h: HalfEdge, end: 'start' | 'end') => (end === 'start' ? h.twin!.vertex.position : h.vertex.position).getComponent(axis);
    const spans = loop.map((h) => ({ h, min: Math.min(at(h, 'start'), at(h, 'end')) - pad, max: Math.max(at(h, 'start'), at(h, 'end')) + pad }));
    spans.sort((a, b) => a.min - b.min);
    for (let i = 0; i < spans.length; i++) {
        for (let j = i + 1; j < spans.length && spans[j].min <= spans[i].max; j++) {
            const e = spans[i].h, f = spans[j].h;
            // An edge and its own twin in one loop is a wire threaded through the face (rule 13, ADR-109), not a fold.
            if (e.twin === f || !read(e, f)) continue;
            if (runsBackAlong(e, f, pad)) return [e, f];
            if (runsBackAlong(f, e, pad)) return [f, e];
        }
    }
    return null;
}
