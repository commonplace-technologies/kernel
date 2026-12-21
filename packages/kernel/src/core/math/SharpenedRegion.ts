/**
 * A face region with its evaluator pieces made cheaper to read, for the
 * face × face clip (`FaceFaceIntersection.ts`).
 * @internal
 */
import { memo } from './paramMemo';
import { TOLERANCES } from './KernelTolerances';
import { isKeptPiece, keepPieceTransitions, type Loop2, type Piece2, type Region } from './FaceTrimRegion';

const PARAM_EPS = TOLERANCES.railSurfaceParam;

/**
 * The region with each evaluator piece (`fn`, read by projection at every
 * call) made cheaper: a piece whose samples lie on the straight segment
 * between its ends, at the matching fraction, IS that segment in the
 * domain (a section arc of a rail pair: `v` constant, `u` linear in its
 * angle) and becomes a `seg`; any other keeps its evaluator, memoized.
 * @internal
 */
export function sharpenRegion(r: Region): Region {
    let out = SHARPENED.get(r);
    if (!out) { out = sharpenRegionNow(r); SHARPENED.set(r, out); }
    return out;
}

/**
 * Each region sharpened once: a cached face model's region is the same
 * object for every pair the face is in, and the sharpened region's
 * prepared containment and kept crossings ({@link regionContains}) are
 * kept by its object, so a region sharpened afresh per pair would read
 * every crossing again.
 */
const SHARPENED = new WeakMap<Region, Region>();

function sharpenRegionNow(r: Region): Region {
    const n = 16;
    const piece = (p: Piece2): Piece2 => {
        if (p.kind !== 'fn') return p;
        // A piece the face cache keeps (its points and its crossings by
        // row) is read through as it is.
        const at = isKeptPiece(p) ? p.at : memo(p.at);
        let straight = true;
        for (let i = 1; i < n && straight; i++) {
            const s = i / n, q = at(s);
            const ex = p.a[0] + s * (p.b[0] - p.a[0]), ey = p.a[1] + s * (p.b[1] - p.a[1]);
            straight = Math.abs(q[0] - ex) <= PARAM_EPS && Math.abs(q[1] - ey) <= PARAM_EPS;
        }
        if (straight) return { kind: 'seg', a: p.a, b: p.b };
        if (isKeptPiece(p)) return p;
        const out: Piece2 = { kind: 'fn', at, a: p.a, b: p.b };
        // Memoized, so deterministic in `s`: its crossings by row can be kept.
        keepPieceTransitions(out);
        return out;
    };
    const loop = (l: Loop2): Loop2 => (l.kind === 'path' ? { kind: 'path', pieces: l.pieces.map(piece) } : l);
    return { ...r, outer: r.outer ? loop(r.outer) : null, holes: r.holes.map(loop) };
}
