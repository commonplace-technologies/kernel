/**
 * Coincident pieces read alike on both sides (ADR-118 D2 step 2): a piece
 * of one cut operand that lies on the other is bounded by seams all round,
 * and the piece of the other operand across those seams lies on the first
 * just as much. Each side's own test can miss it: the on test reads within
 * the solid classifier's band, widened only by the piece's own tolerant
 * edges (`onWithinTolerance`), so an imported flat face whose corners sit
 * off its plane within their tolerance reads `on` against the push's cap,
 * built exactly on that face, while the cap, whose edges are exact, reads
 * `in` against the imported face (ABC 00074548: the cap and its face both
 * kept, a seam with two pieces of the cutter and one of the part).
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';

/** What {@link adoptCoincidentOn} reads and writes of a classified piece. */
interface Classified {
    face: Face;
    side: 'in' | 'out' | 'on';
    sense?: 'same' | 'opposed';
}

/** The half-edges of a face's loops. */
function loopHalves(face: Face): HalfEdge[] {
    const out: HalfEdge[] = [];
    for (const root of [face.outerLoop, ...face.innerLoops]) {
        let h: HalfEdge | null = root;
        for (let k = 0; h && k < 1 << 20; k++) {
            out.push(h);
            h = h.next;
            if (h === root) break;
        }
    }
    return out;
}

/**
 * The piece of the other operand every seam of `face` borders, when every
 * edge of `face` is a seam and one piece across them borders them all.
 */
function counterpart(face: Face, partnerOf: (h: HalfEdge) => HalfEdge | null): Face | null {
    let common: Face[] | null = null;
    for (const h of loopHalves(face)) {
        const p = partnerOf(h);
        if (!p) return null;
        const sides: Face[] = [];
        if (p.face) sides.push(p.face);
        if (p.twin?.face) sides.push(p.twin.face);
        const kept: Face[] = common === null ? sides : (common as Face[]).filter((f) => sides.includes(f));
        if (kept.length === 0) return null;
        common = kept;
    }
    return common !== null && common.length === 1 ? common[0] : null;
}

/**
 * Each piece not read `on` whose counterpart across its seams (both pieces
 * bounded by seams all round, each the other's counterpart) was read `on`
 * takes that reading, sense and all (the relation is symmetric). Changes
 * `a` and `b` in place; returns how many pieces it changed.
 * @internal
 */
export function adoptCoincidentOn(
    meshA: HalfEdgeMesh, meshB: HalfEdgeMesh, a: Classified[], b: Classified[], partnerOf: (h: HalfEdge) => HalfEdge | null,
): number {
    const byFace = new Map<Face, Classified>();
    for (const c of [...a, ...b]) byFace.set(c.face, c);
    let changed = 0;
    for (const [own, other] of [[a, meshB], [b, meshA]] as const) {
        for (const c of own) {
            if (c.side === 'on') continue;
            const f = counterpart(c.face, partnerOf);
            const o = f ? byFace.get(f) : undefined;
            if (!f || !o || o.side !== 'on' || !other.faces.has(f.id) || counterpart(f, partnerOf) !== c.face) continue;
            c.side = 'on';
            c.sense = o.sense;
            changed++;
        }
    }
    return changed;
}
