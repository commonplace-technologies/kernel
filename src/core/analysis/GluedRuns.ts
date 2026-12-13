/**
 * ADR-308 — a run of glued edges between the same two faces is one seam
 * of a paper model.
 *
 * A seam fitted to a scan follows the scan's triangles, so between two
 * neighboring parts it is a chain of many short edges. Numbered edge by
 * edge, a part would carry a number and a flap on every one of them. Here
 * the glued seams {@link numberPaperModel} found are joined into runs: a
 * glued edge whose successor round its face is also glued, to the same
 * other face, through a corner that only those two faces meet (the other
 * side's predecessor is the successor's twin). Each run becomes one seam:
 * one number, one row of flap tabs along the whole run, one label. A
 * glued seam also reports its gap and the flat length of each side.
 * Unglued seams are left as they are.
 * @internal
 */
import type { HalfEdge, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { edgeGlueGap } from '../half-edge/GluedSeam';
import type { EdgeRef, PaperSeam } from './PaperSeams';
import type { Pattern, Point2 } from './Unfolding';
import { hypot2 } from '../math/hypot';

/** A seam before it is numbered. */
type Found = Omit<PaperSeam, 'id'>;

/**
 * The points of the edges `refs` (consecutive edges of one piece, in that
 * piece's loop order) as one path, each joint once.
 * @internal
 */
export function runPath(pattern: Pattern, refs: readonly EdgeRef[]): Point2[] {
    const out: Point2[] = [];
    for (const r of refs) {
        const path = pattern.islands[r.island].pieces[r.piece].edges[r.edge].path;
        out.push(...(out.length > 0 ? path.slice(1) : path));
    }
    return out;
}

/** The length of a path. */
function pathLength(path: readonly Point2[]): number {
    let len = 0;
    for (let i = 1; i < path.length; i++) len += hypot2(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]);
    return len;
}

/**
 * `found` (in pattern order) with each run of glued seams joined into one
 * seam at the place of its first member; `straight` reads the run as a
 * whole. A run's key is its members' least key.
 * @internal
 */
export function joinGluedRuns(
    mesh: HalfEdgeMesh,
    pattern: Pattern,
    found: readonly Found[],
    isStraight: (path: readonly Point2[]) => boolean,
): Found[] {
    const edgeAt = (r: EdgeRef) => pattern.islands[r.island].pieces[r.piece].edges[r.edge];
    // Each glued seam's two halves, the seam each is on, its partner, and where it is on the pattern.
    const seamOf = new Map<HalfEdge, number>();
    const partner = new Map<HalfEdge, HalfEdge>();
    const refOf = new Map<HalfEdge, EdgeRef>();
    const first: HalfEdge[] = [];
    found.forEach((s, i) => {
        const a = mesh.halfEdges.get(edgeAt(s.sides[0]).halfEdgeId)!;
        const b = mesh.halfEdges.get(edgeAt(s.sides[1]).halfEdgeId)!;
        first.push(a);
        if (edgeGlueGap(a) === undefined) return;
        seamOf.set(a, i); seamOf.set(b, i);
        partner.set(a, b); partner.set(b, a);
        refOf.set(a, s.sides[0]); refOf.set(b, s.sides[1]);
    });
    if (seamOf.size === 0) return [...found];
    // The glued half after `x` round its face, on the same two faces, through a corner only they meet.
    const succ = (x: HalfEdge): HalfEdge | null => {
        const n = x.next, y = partner.get(x);
        if (!n || !y || !partner.has(n) || seamOf.get(n) === seamOf.get(x)) return null;
        const m = partner.get(n)!;
        return m === y.prev && m.face === y.face ? n : null;
    };
    const pred = (x: HalfEdge): HalfEdge | null => (x.prev && partner.has(x.prev) && succ(x.prev) === x ? x.prev : null);
    // Each run, from its first half (a closed ring from the half it was met by).
    const runOf = new Map<number, HalfEdge[]>();
    const done = new Set<number>();
    found.forEach((_, i) => {
        if (done.has(i) || !seamOf.has(first[i])) return;
        let x = first[i];
        for (let p = pred(x); p && p !== first[i]; p = pred(p)) x = p;
        const run: HalfEdge[] = [];
        for (let h: HalfEdge | null = x; h && !done.has(seamOf.get(h)!); h = succ(h)) { run.push(h); done.add(seamOf.get(h)!); }
        runOf.set(Math.min(...run.map((h) => seamOf.get(h)!)), run);
    });
    const out: Found[] = [];
    found.forEach((s, i) => {
        if (!seamOf.has(first[i])) { out.push(s); return; }
        const run = runOf.get(i);
        if (!run) return;
        const side0 = run.map((h) => refOf.get(h)!);
        // The other side runs the other way round its own face.
        const side1 = run.map((h) => refOf.get(partner.get(h)!)!).reverse();
        const p0 = runPath(pattern, side0), p1 = runPath(pattern, side1);
        out.push({
            key: run.map((h) => found[seamOf.get(h)!].key).sort()[0],
            sides: [side0[0], side1[0]],
            straight: isStraight(p0) && isStraight(p1),
            glued: { gap: edgeGlueGap(run[0])!, lengths: [pathLength(p0), pathLength(p1)] },
            ...(run.length > 1 ? { run: [side0, side1] as [EdgeRef[], EdgeRef[]] } : {}),
        });
    });
    return out;
}
