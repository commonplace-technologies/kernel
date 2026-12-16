/**
 * ADR-112 P1 (D3) — edge IDs and part numbers for a paper model.
 *
 * A **seam** is an edge of the model that the pattern cuts but the
 * builder joins: a `cut` edge whose other side is also on the pattern, or
 * a curved `touch` edge (two pieces laid touching at one point, joined
 * along the rest). Both sides of a seam carry the same number, so a
 * builder can find the match. The match is the half-edge twin (or, on a
 * radial edge, the mate face's own use of the edge), so it is exact and
 * needs no reading of the page.
 *
 * Numbers are stable across re-derivation when the caller passes the last
 * assignment back (`previous`, the build sheet's record from ADR-112 P4):
 * a seam keeps its number while its edge exists, and a new seam takes the
 * lowest free number. With no `previous`, numbering follows the pattern's
 * order, which is deterministic for one model and one selection.
 *
 * A **part** is one island of the pattern: one piece of paper to cut out.
 * Parts are numbered the same way, keyed by the face the island was laid
 * from.
 *
 * Gores (ADR-098 P6) carry no edge records yet, so their seams are not
 * numbered here.
 * @internal
 */
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { halfOfFaceOnEdge } from './FlatPattern';
import type { Pattern } from './Unfolding';
import { PAPER_STRAIGHT_REL } from '../math/tolerances/folding';
import { hypot2 } from '../math/hypot';
import { joinGluedRuns } from './GluedRuns';

/**
 * Where one side of a seam is on a pattern: island, piece in it, edge of
 * that piece (indices into `Pattern.islands[i].pieces[j].edges[k]`).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface EdgeRef {
    /** The island's index in the pattern. */
    readonly island: number;
    /** The piece's index in the island. */
    readonly piece: number;
    /** The edge's index in the piece. */
    readonly edge: number;
}

/**
 * A seam: an edge cut on the pattern and joined when built.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface PaperSeam {
    /** The stable key: the two half-edge ids, sorted, joined by `|`. */
    readonly key: string;
    /** The number printed on both sides. */
    readonly id: number;
    /** Both sides; `sides[0]` is the one met first in pattern order. */
    readonly sides: readonly [EdgeRef, EdgeRef];
    /** `true` when both sides' runs are straight segments (a flap can go on it). */
    readonly straight: boolean;
    /**
     * A glued seam (ADR-308): its gap, and each side's flat length on the
     * pattern (model units), which differ by up to about the gap.
     */
    readonly glued?: {
        /** The gap within which the seam's two sides match. */
        readonly gap: number;
        /** Each side's flat length on the pattern, in the order of `sides`. */
        readonly lengths: readonly [number, number];
    };
    /**
     * A run of glued edges between the same two faces, numbered as one
     * seam (ADR-308): each side's edges in its own piece's boundary order,
     * `sides` their first. Absent on a seam of one edge.
     */
    readonly run?: readonly [EdgeRef[], EdgeRef[]];
}

/**
 * The seams and part numbers of a pattern.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface PaperNumbering {
    /** Every seam, numbered. */
    readonly seams: readonly PaperSeam[];
    /** Part number by island index. */
    readonly parts: readonly number[];
    /** Each part's key (the face the island was laid from), by island index. */
    readonly partKeys: readonly string[];
    /** The assignment to keep for next time: seam key → number. */
    readonly seamIds: Map<string, number>;
    /** The assignment to keep for next time: part key → number. */
    readonly partIds: Map<string, number>;
}

/**
 * Previous numbers to keep (ADR-112 D1's build sheet).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface PreviousNumbering {
    /** Seam numbers to keep, by seam key. */
    readonly seamIds?: ReadonlyMap<string, number>;
    /** Part numbers to keep, by part key. */
    readonly partIds?: ReadonlyMap<string, number>;
}

/**
 * The stable key of the edge `halfEdgeId` lies on, or `null` when the
 * half-edge or its mate in `mateFaceId` is not in the mesh.
 * @internal
 */
export function seamKey(mesh: HalfEdgeMesh, halfEdgeId: string, mateFaceId: string): string | null {
    const half = mesh.halfEdges.get(halfEdgeId);
    const mate = mesh.faces.get(mateFaceId);
    if (!half || !mate) return null;
    const other = halfOfFaceOnEdge(mate, half);
    if (!other) return null;
    return other.id === half.id ? half.id : [half.id, other.id].sort().join('|');
}

/**
 * Number the seams and parts of `pattern`.
 * @internal
 */
export function numberPaperModel(mesh: HalfEdgeMesh, pattern: Pattern, previous: PreviousNumbering = {}): PaperNumbering {
    // Where every half-edge sits on the pattern.
    const where = new Map<string, EdgeRef>();
    pattern.islands.forEach((island, i) => island.pieces.forEach((piece, j) => piece.edges.forEach((e, k) => {
        if (!where.has(e.halfEdgeId)) where.set(e.halfEdgeId, { island: i, piece: j, edge: k });
    })));

    const found: Omit<PaperSeam, 'id'>[] = [];
    const seen = new Set<string>();
    pattern.islands.forEach((island, i) => island.pieces.forEach((piece, j) => piece.edges.forEach((e, k) => {
        if (e.role === 'fold') return;
        for (const mateFaceId of e.mateFaceIds) {
            const half = mesh.halfEdges.get(e.halfEdgeId);
            const mate = mesh.faces.get(mateFaceId);
            if (!half || !mate) continue;
            const other = halfOfFaceOnEdge(mate, half);
            if (!other || other.id === half.id) continue;
            const there = where.get(other.id);
            if (!there) continue;
            const key = [half.id, other.id].sort().join('|');
            if (seen.has(key)) return;
            seen.add(key);
            const otherEdge = pattern.islands[there.island].pieces[there.piece].edges[there.edge];
            found.push({
                key,
                sides: [{ island: i, piece: j, edge: k }, there],
                straight: isStraight(e.path) && isStraight(otherEdge.path),
            });
            return;
        }
    })));

    // ADR-308: a run of glued edges is one seam.
    const seams = joinGluedRuns(mesh, pattern, found, isStraight);
    const seamIds = assign(seams.map((s) => s.key), previous.seamIds);
    const partKeys = pattern.islands.map((island, i) => island.pieces[0]?.faceId ?? `island-${i}`);
    // A part new to the numbering takes its number in build order (ADR-112 D9).
    const partIds = assign(buildOrder(pattern, seams).map((i) => partKeys[i]), previous.partIds);
    return {
        seams: seams.map((s) => ({ ...s, id: seamIds.get(s.key)! })),
        parts: partKeys.map((k) => partIds.get(k)!),
        partKeys,
        seamIds,
        partIds,
    };
}

/**
 * The parts (island indices) in an order to build them in (ADR-112 D9):
 * the largest first, as the base; then, each time, the part sharing the
 * most seams with those already placed (the larger on a tie), so every
 * part after the first is glued to something already built where it can
 * be. A part sharing no seam with any placed part starts again from the
 * largest left.
 * @internal
 */
export function buildOrder(pattern: Pattern, seams: readonly Pick<PaperSeam, 'sides'>[]): number[] {
    const n = pattern.islands.length;
    const area = pattern.islands.map((island) => island.pieces.reduce((sum, p) => sum + p.loops.reduce((a, ring, r) => {
        let twice = 0;
        for (let i = 0; i < ring.length; i++) {
            const [x0, y0] = ring[i], [x1, y1] = ring[(i + 1) % ring.length];
            twice += x0 * y1 - x1 * y0;
        }
        return a + (r === 0 ? 1 : -1) * Math.abs(twice) / 2;
    }, 0), 0));
    const shared = Array.from({ length: n }, () => new Map<number, number>());
    for (const s of seams) {
        const [a, b] = [s.sides[0].island, s.sides[1].island];
        if (a === b) continue;
        shared[a].set(b, (shared[a].get(b) ?? 0) + 1);
        shared[b].set(a, (shared[b].get(a) ?? 0) + 1);
    }
    const placed = new Set<number>();
    const order: number[] = [];
    const links = new Array<number>(n).fill(0);
    while (order.length < n) {
        let best = -1;
        for (let i = 0; i < n; i++) {
            if (placed.has(i)) continue;
            if (best < 0 || links[i] > links[best] || (links[i] === links[best] && area[i] > area[best])) best = i;
        }
        placed.add(best);
        order.push(best);
        for (const [j, k] of shared[best]) if (!placed.has(j)) links[j] += k;
    }
    return order;
}

/**
 * Numbers for `keys` (in order): a key in `previous` keeps its number
 * unless an earlier key took it; every other key takes the lowest free
 * number from 1.
 */
function assign(keys: readonly string[], previous?: ReadonlyMap<string, number>): Map<string, number> {
    const out = new Map<string, number>();
    const used = new Set<number>();
    for (const key of keys) {
        if (out.has(key)) continue;
        const n = previous?.get(key);
        if (n !== undefined && Number.isInteger(n) && n > 0 && !used.has(n)) {
            out.set(key, n);
            used.add(n);
        }
    }
    let next = 1;
    for (const key of keys) {
        if (out.has(key)) continue;
        while (used.has(next)) next++;
        out.set(key, next);
        used.add(next);
    }
    return out;
}

/** Is a run of points one straight segment (its interior on the chord)? */
function isStraight(path: readonly (readonly [number, number])[]): boolean {
    if (path.length < 2) return false;
    if (path.length === 2) return true;
    const [ax, ay] = path[0];
    const [bx, by] = path[path.length - 1];
    const len = hypot2(bx - ax, by - ay);
    if (!(len > 0)) return false;
    const tol = len * STRAIGHT_REL;
    return path.every(([x, y]) => Math.abs(((bx - ax) * (y - ay) - (by - ay) * (x - ax)) / len) <= tol);
}

/**
 * How far off its chord a run's point may lie, relative to the chord, and
 * still be a straight seam: a flap is folded by hand, so a part in a
 * million is straight.
 */
const STRAIGHT_REL = PAPER_STRAIGHT_REL;
