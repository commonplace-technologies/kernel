/**
 * Candidate points for a face too thin for the interior search's grid
 * (`ExactSolidClassify.interiorSamplePoint`): a strip a few millionths
 * across in a box of unit size falls between the grid's points at every
 * size the search tries (fuzz verb soak: a curved wall pushed 1.5e-6 into
 * another solid leaves a sliver face that wide). The strip's middle lies
 * half-way between points of its two long sides, so the candidates are
 * the middles of pairs of points read off the region's loops: each
 * piece's ends and middle.
 * @internal
 */
import type { P2, Piece2, Region } from '../math/FaceTrimRegion';
import * as libm from '../math/fdlibm';

/** Points read off the loops at most; a longer loop is read at even steps. */
const MAX_POINTS = 48;

/** The middle of a piece, on it. */
function pieceMiddle(p: Piece2): P2 {
    if (p.kind === 'fn') return p.at(0.5);
    if (p.kind === 'arc') {
        const t = p.a0 + 0.5 * p.sweep;
        return [p.c[0] + p.r * libm.cos(t), p.c[1] + p.r * libm.sin(t)];
    }
    return [0.5 * (p.a[0] + p.b[0]), 0.5 * (p.a[1] + p.b[1])];
}

/**
 * The middles of pairs of points on `region`'s loops (ends and middles of
 * their pieces), for the search to try where its grid found no point
 * inside the face.
 * @internal
 */
export function thinStripCandidates(region: Region): P2[] {
    const pts: P2[] = [];
    for (const l of [region.outer, ...region.holes]) {
        if (!l || l.kind !== 'path') continue;
        for (const p of l.pieces) pts.push(p.a, pieceMiddle(p));
    }
    const step = Math.max(1, Math.ceil(pts.length / MAX_POINTS));
    const kept = pts.filter((_, i) => i % step === 0);
    const out: P2[] = [];
    for (let i = 0; i < kept.length; i++) {
        for (let j = i + 1; j < kept.length; j++) out.push([0.5 * (kept[i][0] + kept[j][0]), 0.5 * (kept[i][1] + kept[j][1])]);
    }
    return out;
}
