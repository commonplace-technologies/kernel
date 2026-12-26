/**
 * The order `imprintSolids` solves its face pairs in. Any pair whose
 * crossing has no exact form refuses the whole imprint, so the pairs of
 * two freeform faces (a NURBS surface or a trimmed patch, which have no
 * closed-form crossing to chart) go first. Their curves are kept and
 * laid in the all-pairs order, so a result is the same. Only a refusal
 * comes sooner, and where two pairs would each refuse, the first in this
 * order names the reason.
 *
 * ABC 00069097: a push's union of a thread's patch slab with the part
 * solved 1,884 of its 31,842 pairs, over nine minutes, before the one
 * between the moved patch and its neighbor refused.
 *
 * A Boolean the engine refuses is tried again: at another weld, with a
 * mended operand, with the operands swapped (`MeshBoolean.shellsBoolean`).
 * The pair that refused goes first there, so a second try that refuses for
 * the same reason says so at once.
 *
 * After them go the pairs of a freeform face and another kind of face
 * along one of its edges. A push's side wall starts on the edge of the
 * freeform face beside it and can run along that face a little over the
 * tolerance away, which has no clean crossing (ABC 0007 00071608: 1.7e-5
 * at a tolerance of 1.6e-7; 30 s of other pairs came first).
 * @internal
 */
import type { Face, HalfEdge } from './HalfEdgeMesh';

const FREEFORM = new Set(['trimmed-patch', 'nurbs-surface', 'nurbs-surface-bicubic']);

/** The two faces of the pair that last refused, by id, until {@link forgetRefusedPair}. */
let refusedPair: ReadonlySet<string> | null = null;

/**
 * Note that the pair `fa` × `fb` refused the imprint.
 * @internal
 */
export function noteRefusedPair(fa: Face, fb: Face): void {
    refusedPair = new Set([fa.id, fb.id]);
}

/**
 * Forget the pair noted: called as a new Boolean starts, so its order does
 * not depend on the last one's.
 * @internal
 */
export function forgetRefusedPair(): void {
    refusedPair = null;
}

/**
 * Every near pair as `[k, i, j]`: `k` its place in the all-pairs order
 * (`i` over A's faces, then `j` over `near[i]`), freeform pairs first,
 * then the pairs of one with a face of another kind that has two of its
 * corners, each part in the all-pairs order, and before them all the pair
 * noted as refused. The pairs whose boxes are apart are counted into
 * `stats.pruned`.
 * @internal
 */
export function freeformPairsFirst(near: readonly (readonly number[])[], facesA: readonly Face[], facesB: readonly Face[], stats: { pruned: number }): [number, number, number][] {
    const again: [number, number, number][] = [], beside: [number, number, number][] = [], first: [number, number, number][] = [], rest: [number, number, number][] = [];
    const [cornersA, cornersB] = [facesA, facesB].map((faces) => faces.map(cornerPlaces));
    let k = 0;
    for (let i = 0; i < near.length; i++) {
        stats.pruned += facesB.length - near[i].length;
        for (const j of near[i]) {
            const refused = refusedPair !== null && refusedPair.has(facesA[i].id) && refusedPair.has(facesB[j].id);
            const freeA = FREEFORM.has(facesA[i].surface.kind), freeB = FREEFORM.has(facesB[j].surface.kind);
            const along = freeA !== freeB && sharedPlaces(cornersA[i], cornersB[j]) >= 2;
            (refused ? again : freeA && freeB ? first : along ? beside : rest).push([k++, i, j]);
        }
    }
    return [...again, ...first, ...beside, ...rest];
}

/** The places of a face's outer corners. An edge swept from a face starts on that face's own corners, bit for bit. */
function cornerPlaces(face: Face): ReadonlySet<string> {
    const places = new Set<string>();
    let h: HalfEdge | null = face.outerLoop;
    while (h) {
        const { x, y, z } = h.vertex.position;
        places.add(`${x},${y},${z}`);
        h = h.next === face.outerLoop ? null : h.next;
    }
    return places;
}

function sharedPlaces(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
    const [few, many] = a.size < b.size ? [a, b] : [b, a];
    let n = 0;
    for (const p of few) if (many.has(p)) n++;
    return n;
}
